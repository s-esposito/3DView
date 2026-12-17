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
import { glowLength } from "./shadows";

/** A splat object as Radix holds it: uploaded once, re-uploaded when it changes. */
interface Uploaded {
  record: AnySplatObject;
  arrays: GpuArrays;
  version: number;
  relight: boolean;
  shadowed: boolean;
  refs: number;
}

export class SplatDrawer {
  /** Goes in the scene (not `root`): it draws every object through that object's own
   *  matrixWorld, so its own placement must stay the identity. */
  readonly mesh: SplatRenderer;
  private readonly uploaded = new Map<SplatObject, Uploaded>();
  private readonly scratchVisible: SplatObject[] = [];
  private drawn: SplatObject[] = [];
  private shadows = false;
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
      sortBits: 16,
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

  /** Set WebGL2 autoSort thresholds relative to scene radius to avoid readPixels stalls
   *  during sub-pixel damping glides while keeping sorting scale-invariant. */
  setSceneScale(radius: number): void {
    this.mesh.autoSort = { distance: Math.max(radius * 0.002, 1e-6), angle: 0.005 };
  }

  /** Give a dedicated video-export camera exact sorting (`distance: 0, angle: 0`) so
   *  renderSettled never skips a sort on fine camera-path steps. */
  prepareVideoView(camera: THREE.Camera): void {
    this.mesh.viewFor(camera, { autoSort: { distance: 0, angle: 0 } });
  }

  /** Free a temporary camera's Radix SplatView (and its GPU index/key arrays) once done. */
  disposeView(camera: THREE.Camera): void {
    this.mesh.views.get(camera)?.dispose();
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
   * `shadows`: whether a sun casts any, which plain splats' baked colours then receive.
   */
  gather(root: THREE.Object3D, shadows: boolean): void {
    this.shadows = shadows;
    const visible = this.scratchVisible;
    visible.length = 0;
    root.traverseVisible((object) => {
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
      } else if (!object.lit && (known.relight !== object.relight || known.shadowed !== shadows)) {
        // Rebind plain 3DGS between its arrays as they are, shadowed and relit, without re-uploading them.
        known.relight = object.relight;
        known.shadowed = shadows;
        known.record = this.makeRecord(object, known);
        replaced = true;
      }
    }
    if (replaced || visible.length !== this.drawn.length || visible.some((o, i) => o !== this.drawn[i])) {
      for (const object of this.uploaded.keys()) {
        if (!visible.includes(object)) {
          this.uploaded.delete(object);
        }
      }
      this.drawn = visible.slice();
      this.mesh.collection = new SplatCollection(visible.map((o) => this.uploaded.get(o)!.record));
    }
    // An empty collection does not stop Radix drawing what it last sorted: with every splat
    // object hidden (the scene's only one, say), the mesh itself must go.
    this.mesh.visible = visible.length > 0;
  }

  /** What was last gathered, with the GPU arrays each object is drawn from. */
  get visible(): ReadonlyMap<SplatObject, GpuArrays> {
    return new Map(this.drawn.map((object) => [object, this.uploaded.get(object)!.arrays]));
  }

  private upload(object: SplatObject): Uploaded {
    const arrays = GpuArrays.fromData(this.renderer, object.data);
    const uploaded: Uploaded = {
      record: undefined as unknown as AnySplatObject,
      arrays,
      version: object.version,
      relight: object.relight,
      shadowed: this.shadows,
      refs: 0,
    };
    uploaded.record = this.makeRecord(object, uploaded);
    return uploaded;
  }

  private makeRecord(object: SplatObject, uploaded: Uploaded): AnySplatObject {
    uploaded.refs += 1;
    const arrays = uploaded.arrays;
    const placement = {
      matrixWorld: () => object.matrixWorld,
      release: () => {
        if (--uploaded.refs === 0) {
          arrays.dispose();
        }
      },
    };
    const glow = () => glowLength(object);
    if (object.lit) {
      return SplatCollection.object({
        count: arrays.count,
        generator: this.lighting.generator,
        data: { splats: arrays, wrap: () => object.wrap, glow },
        ...placement,
      });
    }
    if (object.relight) {
      return SplatCollection.object({
        count: arrays.count,
        generator: this.lighting.packedGenerator,
        data: { splats: arrays, wrap: () => object.wrap, glow },
        ...placement,
      });
    }
    if (uploaded.shadowed) {
      return SplatCollection.object({
        count: arrays.count,
        generator: this.lighting.bakedGenerator,
        data: { splats: arrays },
        ...placement,
      });
    }
    return SplatCollection.arrays(arrays, placement);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.uploaded.clear();
    this.drawn = [];
  }
}
