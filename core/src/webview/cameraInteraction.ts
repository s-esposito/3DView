// Camera-frustum interaction: hover highlighting and click-to-select; the Viewer then
// looks through the photo's camera. Picking spans all
// reconstruction layers (each frustum group is stamped with its layer id). Kept
// separate from the Viewer so scene composition and interaction evolve apart.
import * as THREE from "three";
import type { CameraView } from "../shared/messages";
import type { ReconstructionLayer } from "./sceneLayer";
import type { CameraHit } from "./cameraLayer";

const CLICK_DRAG_TOLERANCE_PX = 5;
// A fingertip wobbles more than a mouse between touching down and lifting off.
const TAP_DRAG_TOLERANCE_PX = 12;
// Frustums are fat lines (LineSegments2); their pick width is the material
// linewidth plus this margin (both screen px), so thin frustums stay clickable.
const FRUSTUM_PICK_MARGIN_PX = 8;

/** A point in a pane (0-based; the whole view is pane 0). */
export interface PanePoint {
  pane: number;
  ndc: THREE.Vector2;
}

export interface InteractionDeps {
  dom: HTMLElement;
  /** Currently active camera (Perspective or Orthographic), used for picking. */
  getCamera: () => THREE.PerspectiveCamera | THREE.OrthographicCamera;
  /** Read the scene with everything where it is drawn: the timeline shows it elsewhere than it is set. */
  asDrawn: <T>(read: () => T) => T;
  /** Current reconstruction layers (cameras live in these): all, or those a pane shows. */
  reconstructions: (pane?: number) => ReconstructionLayer[];
  /** Where a point of the window is in the view: in which pane of a split, and there in normalized
   *  device coordinates. Null between panes. */
  locate: (clientX: number, clientY: number) => PanePoint | null;
  /** Notified with the photo's camera a click selected, by its reconstruction's layer, to look through it. */
  onPick: (layerId: string, image: string) => void;
  /** Notified with the selected camera, and null once there is none. */
  onSelect: (cam: CameraView | null) => void;
  /** Request a redraw (hover/selection change colors without moving the camera). */
  requestRender: () => void;
  /** A click that hit no camera, as a world-space ray from the eye in a pane (it selects an item, or
   *  shoots / blasts a physics object, by the Viewer's click mode). `more`: with Shift, which selects it beside what is. */
  onMiss?: (ray: THREE.Ray, pane: number, more: boolean) => void;
  /** Asked first about a click: true when it was for this (a surface to focus on), whatever is there. */
  takesClick?: (ray: THREE.Ray, pane: number) => boolean;
  /** True when this click belongs to something else (the gizmo): it neither picks nor misses. */
  ignoreClick?: () => boolean;
}

export class CameraInteraction {
  private readonly raycaster = new THREE.Raycaster();
  private pointerDown?: { x: number; y: number };
  /** Pointers currently down: a second finger makes the gesture a pinch, not a tap. */
  private readonly activePointers = new Set<number>();
  private hovered?: CameraHit;
  private selected?: CameraHit;

  constructor(private readonly deps: InteractionDeps) {
    this.raycaster.params.Line2 = { threshold: FRUSTUM_PICK_MARGIN_PX };
    const el = deps.dom;
    el.addEventListener("pointerdown", (e) => {
      // Only left-clicks (or touch) arm a pick/select click: middle-click orbit and
      // right-click pan should never accidentally select or shoot.
      if (e.pointerType === "mouse" && e.button !== 0) {
        return;
      }
      if (e.isPrimary) {
        this.activePointers.clear(); // a new gesture: forget any pointer whose up was lost
      }
      this.activePointers.add(e.pointerId);
      this.pointerDown = this.activePointers.size === 1 ? { x: e.clientX, y: e.clientY } : undefined;
    });
    el.addEventListener("pointerup", (e) => {
      this.activePointers.delete(e.pointerId);
      this.onPointerUp(e);
    });
    el.addEventListener("pointercancel", (e) => {
      this.activePointers.delete(e.pointerId);
      this.pointerDown = undefined;
    });
    el.addEventListener("pointermove", (e) => this.onPointerMove(e));
  }

  /** The photo selected: its reconstruction's layer, and its image's name. */
  get photo(): { layerId: string; image: string } | undefined {
    const { selected } = this, cam = selected && this.layer(selected.layerId)?.cameraView(selected.index);
    return cam && { layerId: selected.layerId, image: cam.name };
  }

  /** Clear the selection highlight (frustum back to its normal color); the view stays. */
  clearSelection(): void {
    if (!this.selected) return;
    this.layer(this.selected.layerId)?.cameras.clearSelection();
    this.selected = undefined;
    this.deps.onSelect(null);
    this.deps.requestRender();
  }

  /** A sequence shows another frame: the photo of the same name is the one selected there. */
  handleFrame(from: ReconstructionLayer, to: ReconstructionLayer): void {
    const image = this.selected?.layerId === from.id ? from.cameraView(this.selected.index)?.name : undefined;
    const index = image === undefined ? -1 : to.data.cameras.findIndex((c) => c.name === image);
    from.cameras.clearSelection();
    if (index >= 0) {
      to.cameras.select(index);
      this.selected = { layerId: to.id, index };
      this.deps.onSelect(to.cameraView(index)!);
    }
    this.handleRemoved(from.id);
  }

  /** Drop hover/selection that referenced a layer being removed. */
  handleRemoved(layerId: string): void {
    if (this.selected?.layerId === layerId) {
      this.clearSelection();
    }
    if (this.hovered?.layerId === layerId) {
      this.hovered = undefined;
    }
  }

  // --- Pointer handling -----------------------------------------------------
  private onPointerUp(e: PointerEvent): void {
    if (!this.pointerDown) {
      return;
    }
    const moved = Math.hypot(e.clientX - this.pointerDown.x, e.clientY - this.pointerDown.y);
    this.pointerDown = undefined;
    const tolerance = e.pointerType === "touch" ? TAP_DRAG_TOLERANCE_PX : CLICK_DRAG_TOLERANCE_PX;
    if (moved > tolerance || this.deps.ignoreClick?.()) {
      return; // an orbit drag, or a click on the gizmo — not a click here
    }
    const at = this.deps.locate(e.clientX, e.clientY);
    if (!at) {
      return;
    }
    const { hit, ray } = this.deps.asDrawn(() => {
      this.raycaster.setFromCamera(at.ndc, this.deps.getCamera());
      return { hit: this.pick(at), ray: this.raycaster.ray.clone() };
    });
    if (this.deps.takesClick?.(ray, at.pane)) return;
    if (hit) this.select(hit);
    else this.deps.onMiss?.(ray, at.pane, e.shiftKey);
  }

  private onPointerMove(e: PointerEvent): void {
    if (e.buttons !== 0 || e.pointerType === "touch") {
      return; // ignore movement while orbiting; a finger has no hover
    }
    const at = this.deps.locate(e.clientX, e.clientY);
    this.setHover(at && this.deps.asDrawn(() => this.pick(at)));
  }

  /** Resolve the camera at a point across the reconstructions visible there. */
  private pick(at: PanePoint): CameraHit | null {
    const objects = this.deps
      .reconstructions(at.pane)
      .filter((l) => isShown(l.cameras.object))
      .map((l) => l.cameras.object);
    if (objects.length === 0) {
      return null;
    }
    this.raycaster.setFromCamera(at.ndc, this.deps.getCamera());
    for (const hit of this.raycaster.intersectObjects(objects, true)) {
      if (!isShown(hit.object)) continue; // the photo looked through
      let obj: THREE.Object3D | null = hit.object;
      while (obj && obj.userData.cameraIndex === undefined) {
        obj = obj.parent;
      }
      if (obj && typeof obj.userData.cameraIndex === "number") {
        return { layerId: obj.userData.layerId as string, index: obj.userData.cameraIndex };
      }
    }
    return null;
  }

  private layer(id: string): ReconstructionLayer | undefined {
    return this.deps.reconstructions().find((l) => l.id === id);
  }

  // --- Hover / selection ----------------------------------------------------
  private setHover(hit: CameraHit | null): void {
    if (sameHit(hit, this.hovered)) {
      return;
    }
    if (this.hovered) {
      this.layer(this.hovered.layerId)?.cameras.setHover(-1);
    }
    if (hit) {
      this.layer(hit.layerId)?.cameras.setHover(hit.index);
    }
    this.hovered = hit ?? undefined;
    document.body.style.cursor = hit ? "pointer" : "default";
    this.deps.requestRender();
  }

  /** Select a photo, as a click on its frustum does. */
  selectPhoto(layerId: string, image: string): void {
    const index = this.layer(layerId)?.data.cameras.findIndex((c) => c.name === image) ?? -1;
    if (index >= 0) this.select({ layerId, index });
  }

  private select(hit: CameraHit): void {
    const layer = this.layer(hit.layerId);
    const cam = layer?.cameraView(hit.index);
    if (!layer || !cam) {
      return;
    }
    this.clearSelection();
    layer.cameras.select(hit.index);
    this.selected = hit;
    this.deps.onPick(hit.layerId, cam.name);
    this.deps.onSelect(cam);
    this.deps.requestRender();
  }
}

/** Visible all the way up the graph. Three's raycaster ignores `.visible`, so this
 *  filter is what keeps hidden frustums unpickable — and it must walk the ancestors:
 *  a temporal item's frame is itself visible while the sequence around it is not. */
function isShown(object: THREE.Object3D | null): boolean {
  for (let o = object; o; o = o.parent) {
    if (!o.visible) {
      return false;
    }
  }
  return true;
}

function sameHit(a: CameraHit | null, b: CameraHit | undefined): boolean {
  return a?.layerId === b?.layerId && a?.index === b?.index;
}
