// Gaussian splatting, drawn by Radix (https://sparkjs.dev/radix/). One Radix
// SplatRenderer per viewer projects and sorts every splat object together and draws
// them in a single call; this feeds it from the scene. Just before each frame the
// visible SplatObjects are gathered and handed over as a collection, each drawn
// through its own matrixWorld, so show/hide, per-item transforms and the upright flip
// apply with nothing to keep in sync. In a split view each pane draws its own objects, from GPU
// arrays they share.
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { GpuArrays, SplatCollection, SplatRenderer } from "@sparkjsdev/radix";
import type { AnySplatObject, SplatView } from "@sparkjsdev/radix";
import { SplatObject } from "./splats";
import type { SceneLighting } from "./lighting";

/** A splat object as Radix holds it: uploaded once, re-uploaded when it changes. */
interface Uploaded {
  record: AnySplatObject;
  arrays: GpuArrays;
  version: number;
  relight: boolean;
  worked: boolean;
  refs: number;
}

/** Radix takes the size splats are projected for from the render target, which is the whole view:
 *  in a pane, only its part of it counts. */
class PaneSplatRenderer extends SplatRenderer {
  override onBeforeRender(...args: Parameters<SplatRenderer["onBeforeRender"]>): void {
    const { renderer } = this;
    const target = renderer.getRenderTarget();
    if (!target || target.viewport.z === target.width && target.viewport.w === target.height) {
      super.onBeforeRender(...args);
      return;
    }
    const pane = Object.create(target, { width: { value: target.viewport.z }, height: { value: target.viewport.w } });
    renderer.getRenderTarget = () => pane;
    try {
      super.onBeforeRender(...args);
    } finally {
      delete (renderer as Partial<WebGPURenderer>).getRenderTarget; // back to the class's own
      if (renderer.getRenderTarget() !== target) renderer.setRenderTarget(target); // Radix went back to the pane's
    }
  }
}

/** What one pane draws. */
interface Pane {
  objects: SplatObject[];
  records: AnySplatObject[];
  /** What sections do to them (`Sections.keyOf`). */
  cuts: string;
  /** Its Radix view, whose splats are sorted on their own: of a pane before it with the same
   *  objects and cuts, if any. 0, the first pane's, is the camera's own view. */
  view: number;
}

const same = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export class SplatDrawer {
  /** Goes in the scene (not `root`): it draws every object through that object's own
   *  matrixWorld, so its own placement must stay the identity. */
  readonly mesh: SplatRenderer;
  private readonly uploaded = new Map<SplatObject, Uploaded>();
  private panes: Pane[] = [];
  private shown = 0;
  private worked = false;
  private autoSort: SplatRenderer["autoSort"];

  /** `onDirty` fires when a sort lands after the frame it was for (the WebGL2
   *  backend sorts on a worker) — exactly when the last frame went stale. */
  constructor(
    private readonly renderer: WebGPURenderer,
    onDirty: () => void,
    /** The scene lighting lit splat objects are drawn under (their splats carry a material). */
    private readonly lighting: SceneLighting
  ) {
    this.mesh = new PaneSplatRenderer({
      renderer,
      sortBits: 16,
      viewKey: (camera) => this.panes[this.shown]?.view || camera,
      onInvalidate: onDirty,
    });
    this.autoSort = this.mesh.autoSort;
  }

  /** Whether sorts land after the frame that asked (WebGL2's worker sort) rather
   *  than within it (WebGPU sorts on the GPU, in the same frame). */
  get sortsLater(): boolean {
    return this.mesh.sortMode === "cpu";
  }

  /** Whether a sort that a draw of `camera`'s view asked for has still to land: until then its splats have an old order,
   *  and those that just came in are not drawn at all. */
  sorting(camera: THREE.Camera): boolean {
    return this.panes.some(({ view }) => this.mesh.views.get(view || camera)?.["autoSorting"]);
  }

  /** Set WebGL2 autoSort thresholds relative to scene radius to avoid readPixels stalls
   *  during sub-pixel damping glides while keeping sorting scale-invariant. */
  setSceneScale(radius: number): void {
    this.mesh.autoSort = this.autoSort = { distance: Math.max(radius * 0.002, 1e-6), angle: 0.005 };
  }

  /** While `on`, a camera that moves keeps the order it has. */
  holdOrder(on: boolean): void {
    this.mesh.autoSort = on ? false : this.autoSort;
  }

  /** Sort what each pane shows as `camera` sees it, now, where sorts land later: the next draw has
   *  these orders. `enter` puts what moves where a pane has it. Call after a draw (which gathers), and `endVideo` once done with the camera, or
   *  `sortAsNeeded` where it is the view's own. */
  async sortFor(camera: THREE.Camera, enter: (pane: number) => void): Promise<void> {
    await Promise.all(this.panes.map(async (pane, i) => {
      if (pane.view !== i) return; // sorted with the pane it shares its order with
      enter(i);
      const view = this.mesh.viewFor(pane.view || camera, { autoSort: false });
      view.apply(await view.sort(camera));
    }));
  }

  /** Free a temporary camera's own order, and sort the panes for the view's camera again. */
  endVideo(camera: THREE.Camera): void {
    this.mesh.views.get(camera)?.dispose();
    this.sortAsNeeded();
    this.mesh.requestSort();
  }

  /** The panes sort by themselves again as the camera moves, after `sortFor`. */
  sortAsNeeded(): void {
    this.mesh.views.forEach((view) => (view.autoSort = undefined));
  }

  /** Re-sort before the next draw: splat objects moved relative to each other (physics). */
  requestSort(): void {
    this.mesh.requestSort();
  }

  /**
   * Hand Radix what each pane shows now (`splatsIn`; one list without a split). Call before every
   * frame, then `show` before each pane's render. An object seen for
   * the first time is uploaded; one rewritten in place (a sequence frame) is
   * re-uploaded and re-sorted. WebGPU sorts within the frame, so it is re-uploaded into
   * the same GPU arrays. The WebGL2 backend sorts on a worker and keeps drawing the last
   * order it got until the next lands, so there the frame goes into arrays of its own:
   * the previous frame stays on screen with its own order until the new one's is in,
   * rather than the new splats drawn in the old order (a flicker on every frame).
   * An object that drops out (hidden, removed, an undrawn frame) is forgotten here;
   * Radix releases it — and its GPU arrays with it — once no pending sort needs it.
   * `worked`: whether plain splats have more to them than their baked colours: shadows, a section that cuts, or data. `apart`: the
   * panes have objects in different places (physics), so none can draw in another's order. Nor in that of one with other `cuts`
   * (`Sections.keyOf`): what a section hides is not in the order at all, so another cut is a new sort.
   */
  gather(shown: { objects: SplatObject[]; cuts: string }[], worked: boolean, apart: boolean): void {
    this.worked = worked;
    const all = new Set(shown.flatMap(({ objects }) => objects));
    for (const object of all) {
      const known = this.uploaded.get(object);
      if (!known) {
        this.uploaded.set(object, this.upload(object));
        continue;
      }
      if (known.version !== object.version) {
        this.mesh.requestSort();
        if (this.sortsLater || Object.keys(object.data.bundles).some((name) => !(name in known.arrays.bundles))) {
          this.uploaded.set(object, this.upload(object)); // the old arrays: Radix's release
          continue;
        }
        known.arrays.upload(object.data);
        known.version = object.version;
      }
      if (!object.lit && (known.relight !== object.relight || known.worked !== worked)) {
        // Rebind plain 3DGS between its arrays as they are, worked on and relit, without re-uploading them.
        known.relight = object.relight;
        known.worked = worked;
        known.record = this.makeRecord(object, known);
      }
    }
    for (const object of this.uploaded.keys()) {
      if (!all.has(object)) this.uploaded.delete(object);
    }
    const before = this.panes;
    this.panes = [];
    let kept: SplatView | undefined;
    shown.forEach(({ objects, cuts }, i) => {
      const records = objects.map((o) => this.uploaded.get(o)!.record);
      const twin = apart ? undefined : this.panes.find((p) => p.cuts === cuts && same(p.records, records));
      this.panes.push({ objects, cuts, records, view: twin ? twin.view : i });
      const was = before[i];
      if (was && was.cuts !== cuts) this.mesh.requestSort();
      if (twin || (was?.view === i && same(was.records, records))) return;
      // Radix frees an object's arrays once no collection holds it: one does while it changes panes.
      kept ??= this.mesh.viewFor("kept", { collection: new SplatCollection([...this.uploaded.values()].map((u) => u.record)) });
      const collection = new SplatCollection(records);
      if (i === 0) this.mesh.collection = collection;
      else this.mesh.viewFor(i, { collection });
    });
    before.forEach(({ view }, i) => {
      if (i > 0 && view === i && this.panes[i]?.view !== i) this.mesh.views.get(i)?.dispose();
    });
    kept?.dispose();
  }

  /** Draw pane `i` of those gathered in the next render. */
  show(i: number): void {
    this.shown = i;
    // An empty collection does not stop Radix drawing what it last sorted: with every splat
    // object hidden (the scene's only one, say), the mesh itself must go.
    this.mesh.visible = this.panes[i].objects.length > 0;
  }

  /** What the pane shown draws, with the GPU arrays each object is drawn from. */
  get visible(): ReadonlyMap<SplatObject, GpuArrays> {
    return new Map(this.panes[this.shown].objects.map((object) => [object, this.uploaded.get(object)!.arrays]));
  }

  /** Whether some pane draws `object`. */
  holds(object: SplatObject): boolean {
    return this.uploaded.has(object);
  }

  private upload(object: SplatObject): Uploaded {
    const arrays = GpuArrays.fromData(this.renderer, object.data);
    const uploaded: Uploaded = {
      record: undefined as unknown as AnySplatObject,
      arrays,
      version: object.version,
      relight: object.relight,
      worked: this.worked,
      refs: 0,
    };
    uploaded.record = this.makeRecord(object, uploaded);
    return uploaded;
  }

  private makeRecord(object: SplatObject, uploaded: Uploaded): AnySplatObject {
    uploaded.refs += 1;
    const arrays = uploaded.arrays;
    const placement = {
      matrixWorld: () => object.parts?.placement() ?? object.matrixWorld,
      release: () => {
        if (--uploaded.refs === 0) {
          arrays.dispose();
          object.parts?.poses.dispose();
        }
      },
    };
    if (object.lit) {
      return SplatCollection.object({
        count: arrays.count,
        generator: this.lighting.generator,
        data: { splats: arrays, object },
        ...placement,
      });
    }
    if (object.relight) {
      return SplatCollection.object({
        count: arrays.count,
        generator: this.lighting.packedGenerator,
        data: { splats: arrays, object },
        ...placement,
      });
    }
    if (uploaded.worked || object.parts) {
      return SplatCollection.object({
        count: arrays.count,
        generator: this.lighting.bakedGenerator,
        data: { splats: arrays, object },
        ...placement,
      });
    }
    return SplatCollection.arrays(arrays, placement);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.uploaded.clear();
    this.panes = [];
  }
}

/** The splat objects `root` shows. */
export function splatsIn(root: THREE.Object3D): SplatObject[] {
  const splats: SplatObject[] = [];
  root.traverseVisible((object) => {
    if (object instanceof SplatObject) splats.push(object);
  });
  return splats;
}
