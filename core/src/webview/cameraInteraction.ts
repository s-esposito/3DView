// Camera-frustum interaction: hover highlighting, click-to-select, and flying
// the viewer camera into a selected camera's point of view. Picking spans all
// reconstruction layers (each frustum group is stamped with its layer id). Kept
// separate from the Viewer so scene composition and interaction evolve apart.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { CameraView } from "../shared/messages";
import type { ReconstructionLayer } from "./sceneLayer";
import type { CameraHit } from "./cameraLayer";

export const DEFAULT_FOV = 60;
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
  /** Perspective camera, used when entering/exiting a COLMAP camera's POV. */
  perspCamera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  root: THREE.Group;
  /** Current reconstruction layers (cameras live in these): all, or those a pane shows. */
  reconstructions: (pane?: number) => ReconstructionLayer[];
  /** Where a point of the window is in the view: in which pane of a split, and there in normalized
   *  device coordinates. Null between panes. */
  locate: (clientX: number, clientY: number) => PanePoint | null;
  /** World-space diagonal of the scene, for the POV pivot distance. */
  boundsDiagonal: () => number;
  /** Called right before flying into a reconstruction camera (switches back to perspective); false: stay
   *  where the view is, and only select the camera. */
  onEnterPov?: () => boolean;
  /** Notified with the selected camera on POV entry, and null on exit. */
  onSelect: (cam: CameraView | null) => void;
  /** Request a redraw (hover/selection change colors without moving the camera). */
  requestRender: () => void;
  /** A click that hit no camera, as a world-space ray from the eye in a pane (it selects an item, or
   *  shoots / blasts a physics object, by the Viewer's click mode). */
  onMiss?: (ray: THREE.Ray, pane: number) => void;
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
  private povActive = false;
  /** The field of view before the POV, to go back to. */
  private freeFov = DEFAULT_FOV;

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

  /** Leave point-of-view mode, if in it (the Viewer then moves the camera). */
  exitPov(): void {
    this.deselect();
  }

  /** The photo selected: its reconstruction's layer, and its image's name. */
  get photo(): { item: string; image: string } | undefined {
    const { selected } = this, cam = selected && this.layer(selected.layerId)?.cameraView(selected.index);
    return cam && { item: selected.layerId, image: cam.name };
  }

  /** Run `read` with the lens and the up the view has outside a POV. */
  withOwnLens<T>(read: () => T): T {
    const { perspCamera: camera } = this.deps, { fov } = camera, up = camera.up.clone();
    if (!this.povActive) return read();
    camera.fov = this.freeFov;
    camera.up.set(0, 1, 0);
    camera.updateProjectionMatrix();
    try {
      return read();
    } finally {
      camera.fov = fov;
      camera.up.copy(up);
      camera.updateProjectionMatrix();
    }
  }

  /** Clear the selection highlight (frustum back to its normal color) but keep
   * the current view — used when the info popup is closed. */
  clearSelection(): void {
    if (this.selected) {
      this.layer(this.selected.layerId)?.cameras.clearSelection();
      this.selected = undefined;
    }
    this.deps.onSelect(null);
    this.deps.requestRender();
  }

  /** Drop hover/selection that referenced a layer being removed. */
  handleRemoved(layerId: string): void {
    if (this.selected?.layerId === layerId) {
      this.deselect();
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
    if (hit) this.select(hit);
    else this.deps.onMiss?.(ray, at.pane);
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

  private select(hit: CameraHit): void {
    const layer = this.layer(hit.layerId);
    const cam = layer?.cameraView(hit.index);
    if (!layer || !cam) {
      return;
    }
    this.deselect();
    layer.cameras.select(hit.index);
    this.selected = hit;
    if (this.deps.onEnterPov?.() !== false) {
      this.flyTo(cam, layer.object);
      this.povActive = true;
    }
    this.deps.onSelect(cam);
    this.deps.requestRender();
  }

  private deselect(): void {
    this.clearSelection(); // clear highlight + selection, hide popup, request render
    if (this.povActive) {
      this.deps.perspCamera.fov = this.freeFov;
      this.deps.perspCamera.up.set(0, 1, 0);
      this.deps.getCamera().up.set(0, 1, 0); // orthographic since
      this.deps.perspCamera.updateProjectionMatrix();
      this.povActive = false;
    }
  }

  /** Position the viewer camera at a reconstruction camera, looking where it did.
   *  Poses are layer-local, so they go through the layer's own world matrix — which
   *  carries both the root's upright flip and the item's placement. */
  private flyTo(cam: CameraView, layerObject: THREE.Object3D): void {
    const { perspCamera: camera, controls, root } = this.deps;
    const toWorld = this.deps.asDrawn(() => {
      root.updateMatrixWorld(true); // also refreshes layerObject.matrixWorld
      return layerObject.matrixWorld.clone();
    });
    const m = cam.worldFromCamera; // row-major, maps camera dir -> world (local)
    const center = new THREE.Vector3(cam.center[0], cam.center[1], cam.center[2]).applyMatrix4(
      toWorld
    );
    // COLMAP camera looks down +z; image +y is down, so view-up is -y axis.
    const forward = new THREE.Vector3(m[2], m[5], m[8]).transformDirection(toWorld).normalize();
    const up = new THREE.Vector3(-m[1], -m[4], -m[7]).transformDirection(toWorld).normalize();
    const diag = this.deps.boundsDiagonal();
    const back = diag * 0.1; // sit a bit behind the lens so the frustum is in view
    const targetDist = diag * 0.15;

    this.freeFov = camera.fov;
    camera.up.copy(up);
    // Behind the camera center, looking along its view direction.
    camera.position.copy(center).addScaledVector(forward, -back);
    controls.target.copy(center.clone().addScaledVector(forward, targetDist));
    if (cam.fy > 0) {
      const fovY = THREE.MathUtils.radToDeg(2 * Math.atan(cam.height / 2 / cam.fy));
      if (Number.isFinite(fovY) && fovY > 1 && fovY < 170) {
        camera.fov = fovY;
      }
    }
    camera.updateProjectionMatrix();
    controls.update();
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
