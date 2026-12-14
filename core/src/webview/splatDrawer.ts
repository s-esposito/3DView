// Gaussian splatting, drawn by Radix (https://sparkjs.dev/radix/). One Radix
// SplatRenderer per viewer projects and sorts every splat object together and draws
// them in a single call; this feeds it from the scene. Just before each frame the
// visible SplatObjects are gathered and handed over as a collection, each drawn
// through its own matrixWorld, so show/hide, per-item transforms and the upright flip
// apply with nothing to keep in sync.
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { GpuArrays, SplatCollection, SplatRenderer } from "@sparkjsdev/radix";
import type { AnySplatObject } from "@sparkjsdev/radix";
import { SplatObject } from "./splats";
import type { SceneLighting } from "./lighting";

/** A splat object as Radix holds it: uploaded once, re-uploaded when it changes. */
interface Uploaded {
  record: AnySplatObject;
  arrays: GpuArrays;
  version: number;
}

export class SplatDrawer {
  /** Goes in the scene (not `root`): it draws every object through that object's own
   *  matrixWorld, so its own placement must stay the identity. */
  readonly mesh: SplatRenderer;
  private readonly uploaded = new Map<SplatObject, Uploaded>();
  private drawn: SplatObject[] = [];
  private sortLanded?: () => void;

  /** `onDirty` fires when a sort lands after the frame it was for (the WebGL2
   *  backend sorts on a worker) — exactly when the last frame went stale. */
  constructor(
    private readonly renderer: WebGPURenderer,
    onDirty: () => void,
    /** The scene lighting lit splat objects are drawn under (their splats carry a material). */
    private readonly lighting: SceneLighting
  ) {
    this.mesh = new SplatRenderer({
      renderer,
      onInvalidate: () => {
        onDirty();
        this.sortLanded?.();
      },
    });
  }

  /** Whether sorts land after the frame that asked (WebGL2's worker sort) rather
   *  than within it (WebGPU sorts on the GPU, in the same frame). */
  get sortsLater(): boolean {
    return this.mesh.sortMode === "cpu";
  }

  /** Re-sort before the next draw: splat objects moved relative to each other (physics). */
  requestSort(): void {
    this.mesh.requestSort();
  }

  /** Resolves when the next sort lands, or after `ms` if none does. */
  nextSort(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.sortLanded = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.sortLanded = done;
    });
  }

  /**
   * Hand Radix what `scene` shows now. Call before every render. An object seen for
   * the first time is uploaded; one rewritten in place (a sequence frame) is
   * re-uploaded and re-sorted. WebGPU sorts within the frame, so it is re-uploaded into
   * the same GPU arrays. The WebGL2 backend sorts on a worker and keeps drawing the last
   * order it got until the next lands, so there the frame goes into arrays of its own:
   * the previous frame stays on screen with its own order until the new one's is in,
   * rather than the new splats drawn in the old order (a flicker on every frame).
   * An object that drops out (hidden, removed, an undrawn frame) is forgotten here;
   * Radix releases it — and its GPU arrays with it — once no pending sort needs it.
   */
  gather(scene: THREE.Object3D): void {
    const visible: SplatObject[] = [];
    scene.traverseVisible((object) => {
      if (object instanceof SplatObject) {
        visible.push(object);
      }
    });
    let replaced = false;
    for (const object of visible) {
      const known = this.uploaded.get(object);
      if (!known) {
        this.uploaded.set(object, this.upload(object));
      } else if (known.version !== object.version) {
        if (this.sortsLater) {
          this.uploaded.set(object, this.upload(object)); // the old arrays: Radix's release
          replaced = true;
        } else {
          known.arrays.upload(object.data);
          known.version = object.version;
        }
        this.mesh.requestSort();
      }
    }
    if (replaced || visible.length !== this.drawn.length || visible.some((o, i) => o !== this.drawn[i])) {
      for (const object of this.uploaded.keys()) {
        if (!visible.includes(object)) {
          this.uploaded.delete(object);
        }
      }
      this.drawn = visible;
      this.mesh.collection = new SplatCollection(visible.map((o) => this.uploaded.get(o)!.record));
    }
    // An empty collection does not stop Radix drawing what it last sorted: with every splat
    // object hidden (the scene's only one, say), the mesh itself must go.
    this.mesh.visible = visible.length > 0;
  }

  private upload(object: SplatObject): Uploaded {
    const arrays = GpuArrays.fromData(this.renderer, object.data);
    const placement = { matrixWorld: () => object.matrixWorld, release: () => arrays.dispose() };
    const record = object.lit
      ? SplatCollection.object({
          count: arrays.count,
          generator: this.lighting.generator,
          data: { splats: arrays, wrap: () => object.wrap },
          ...placement,
        })
      : SplatCollection.arrays(arrays, placement);
    return { record, arrays, version: object.version };
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.uploaded.clear();
    this.drawn = [];
  }
}
