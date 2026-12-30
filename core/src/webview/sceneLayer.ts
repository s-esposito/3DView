// The scene-source abstraction. A scene is a list of SceneLayers; each is either
// a COLMAP reconstruction (points + cameras + box) or an asset (a mesh, a bare
// point cloud, a 3DGS splat cloud, or 3D point tracks). The Viewer owns the list
// and treats every layer uniformly for
// visibility, bounds, and disposal.
import * as THREE from "three";
import type { ModelData, CameraView, Bounds, ColorBy, ColorMap, ItemReport } from "../shared/messages";
import { countBroken, problemsOf, type Facts } from "./contents";
import { CameraLayer } from "./cameraLayer";
import { bulkOf } from "./framing";
import { carry } from "./carry";
import { ItemValues, clean, valueOf, type Values } from "./values";
import type { SplatRenderMode } from "./splats";
import { DEFAULT_TRACK_SMOOTHING, DEFAULT_TRACK_LINE_WIDTH } from "./tracks";
import { ThumbnailLoader } from "./textures";
import {
  buildPoints,
  buildBox,
  computeLocalBounds,
  DEFAULT_POINT_SIZE,
  FRUSTUM_COLOR,
  disposeObject,
} from "./builders";
import type { PointCloud } from "./builders";

/** How one scene item is drawn: its Appearance section in the Inspector. Each item has its own;
 *  a temporal item one for all its frames. */
export interface Appearance {
  /** Screen-pixel size of a bare point cloud: a reconstruction's, a plain PLY's, or a 3DGS
   *  asset's in "points" mode. */
  pointSize: number;
  /** Reach of the camera frustums, in the item's units; null: as measured (Viewer.measureFrustums). */
  frustumScale: number | null;
  /** Frustum wireframe thickness, in screen pixels. */
  frustumLineWidth: number;
  /** Frustum wireframe base color, as 0xRRGGBB. */
  frustumColor: number;
  /** Point-track trail length in time steps; Infinity draws the whole trajectory. */
  trackTrail: number;
  /** Point-track line opacity, 0..1. */
  trackOpacity: number;
  /** Fraction of point tracks drawn, 0..1 — a stable random subset. */
  trackDensity: number;
  /** Point-track trail thickness in screen pixels. */
  trackLineWidth: number;
  /** Gaussian smoothing of each trajectory along time, in steps; 0 = raw. */
  trackSmoothing: number;
  /** What it is coloured by, in which colours, and the values these are for (dataColors.ts); null: nothing, and as measured. */
  colorBy: ColorBy | null;
  colorMap: ColorMap;
  colorRange: [number, number] | "shared" | null;
}

/** Tracks start whole, opaque and undecimated, thick enough to read, and lightly smoothed along time. */
export const DEFAULT_APPEARANCE: Appearance = {
  pointSize: DEFAULT_POINT_SIZE,
  frustumScale: null,
  frustumLineWidth: 3,
  frustumColor: FRUSTUM_COLOR,
  trackTrail: Number.POSITIVE_INFINITY,
  trackOpacity: 1,
  trackDensity: 1,
  trackLineWidth: DEFAULT_TRACK_LINE_WIDTH,
  trackSmoothing: DEFAULT_TRACK_SMOOTHING,
  colorBy: null,
  colorMap: "viridis",
  colorRange: null,
};

/** What an asset draws: its appearance, and the scene-wide 3DGS render mode. */
export interface AssetOptions extends Appearance {
  /** How 3DGS clouds render: real splatting, solid ellipsoids, or bare centers. */
  splatMode: SplatRenderMode;
}

export const DEFAULT_ASSET_OPTIONS: AssetOptions = { ...DEFAULT_APPEARANCE, splatMode: "splatting" };

/** The scene-wide display switches. */
export interface DisplayToggles {
  points: boolean;
  frustums: boolean;
  images: boolean;
  box: boolean;
}

/** What a reconstruction draws: its appearance (the frustum size worked out) under the switches. */
export interface DisplayOptions extends Appearance, DisplayToggles {
  frustumScale: number;
}

/** Whether an item has a size of its own. */
export const hasScale = (l: SceneLayer): boolean => !l.aside || l.kind === "section";

/** One source of content in the scene. */
export interface SceneLayer {
  readonly id: string;
  readonly kind: "reconstruction" | "asset" | "light" | "environment" | "text" | "camera" | "section" | "group";
  /** It is about the scene, not a part of it (a light, a text, a camera…): not in its extent, and but for a section it has no scale (`hasScale`). */
  readonly aside?: true;
  /** Display name in the Scene list; editable via Viewer.renameItem. */
  label: string;
  /** Source location (e.g. asset file URI) for the Scene-list hover tooltip; undefined when unknown. */
  readonly source?: string;
  /** Root object added under the Viewer's `root` group. */
  readonly object: THREE.Object3D;
  /** Per-item visibility (the Scene list show/hide). */
  visible: boolean;
  setVisible(visible: boolean): void;
  /** Toggle this layer's bounding box (the global "Box" display option). */
  setBoxVisible(visible: boolean): void;
  /** Render meshes as wireframe (the global "Wireframe" option); no-op otherwise. */
  setWireframe(on: boolean): void;
  /** Light mesh materials (the global "Shaded" option); off = unlit albedo. No-op otherwise. */
  setShaded(on: boolean): void;
  /** Apply an asset's options (3DGS mode, points, tracks).
   *  Rebuilds only what actually changed; a no-op for reconstructions. */
  applyAssetOptions(opts: AssetOptions): void;
  /** Local-space bounds for fit-to-view, or undefined if not yet known. */
  bounds(): Bounds | undefined;
  dispose(): void;
}

/**
 * A layer that already holds every frame of a sequence and can redraw itself as any
 * of them. This is what lets a temporal item swap the data under ONE layer instead
 * of attaching a layer per frame — `AssetLayer` implements it for 3DGS sequences,
 * where a fresh object per frame would hold the frame back until a re-sort landed
 * (see `swapSplatCloud`).
 */
export interface FrameSource extends SceneLayer {
  /** Frames held; 0 when this layer holds a lone asset. */
  readonly frameCount: number;
  /** Redraw as frame `index` of the sequence. */
  showFrame(index: number): void;
}

/** A COLMAP reconstruction: colored points, camera frustums, and a bounding box. */
export class ReconstructionLayer implements SceneLayer {
  readonly kind = "reconstruction" as const;
  readonly object = new THREE.Group();
  readonly cameras: CameraLayer;
  visible = true;

  points?: PointCloud;
  /** The values that its points can be coloured by. */
  get values(): Values {
    return this.itemValues.at(0);
  }
  private readonly itemValues: ItemValues;
  private carried?: string;

  valuesOf(name: string): Float32Array[] {
    return this.itemValues.of(name);
  }

  get valueCounts(): number[] {
    return this.points ? [this.data.count] : [];
  }

  giveValues(given: Values[] | null): void {
    this.itemValues.give(given);
    this.carryValue(this.carried);
  }

  private carryValue(name: string | undefined): void {
    const values = this.values.get(name ?? "");
    if (values && this.points) carry(this.points, values);
    this.carried = name;
  }

  private box?: THREE.Box3Helper;
  private readonly localBounds: Bounds;
  // What the frustums currently on screen were built from, so a rebuild that would
  // change nothing can be skipped (NaN: nothing built yet).
  private builtScale = NaN;
  private builtImages = false;
  private known?: Facts;

  constructor(
    readonly id: string,
    public label: string,
    readonly data: ModelData,
    opts: DisplayOptions,
    onTextureChange: () => void = () => {},
    readonly source?: string
  ) {
    this.localBounds = computeLocalBounds(data);
    this.itemValues = new ItemValues([new Map(Object.entries(data.values ?? {}).map(([name, values]) => [name, clean(values)]))]);
    this.cameras = new CameraLayer(new ThumbnailLoader(), id, onTextureChange);
    this.object.add(this.cameras.object);

    if (data.count > 0) {
      this.points = buildPoints(data, opts.pointSize);
      this.object.add(this.points);
      this.box = buildBox(data.bounds);
      this.object.add(this.box);
    }
    this.rebuildCameras(opts);
    this.applyOptions(opts);
  }

  /** Its geometry for a collision shape (static only: a reconstruction is an environment): its
   *  points, in the layer's frame. */
  collisionGeometry(): { points: Float32Array } {
    return { points: this.data.positions };
  }

  /** What is in it, and what is wrong with it; worked out once. */
  get facts(): Facts {
    return (this.known ??= this.look());
  }

  private look(): Facts {
    const { count, positions, cameras } = this.data, centers = cameras.flatMap((c) => c.center);
    const broken = (xyz: ArrayLike<number>) => countBroken(new THREE.BufferAttribute(Float32Array.from(xyz), 3));
    return {
      contents: { points: count, photos: cameras.length },
      problems: [...problemsOf(count + cameras.length, broken(positions), count, "points"), ...problemsOf(1, broken(centers), cameras.length, "photos' places")],
    };
  }

  /** The points that it fills the view with, in the layer's frame; null: it has none. */
  get outline(): Float32Array | null {
    return this.data.count > 0 ? bulkOf(this.data.positions) : null;
  }

  /** Where each photo was taken, and which way it looks, with the item at `place`. */
  photos(place: THREE.Matrix4): NonNullable<ItemReport["photos"]> {
    return this.data.cameras.map(({ name, center, worldFromCamera: r }) => ({
      image: name,
      position: new THREE.Vector3(...center).applyMatrix4(place).toArray(),
      direction: new THREE.Vector3(r[2], r[5], r[8]).transformDirection(place).toArray(),
    }));
  }

  get pointCount(): number {
    return this.data.count;
  }
  get cameraCount(): number {
    return this.data.cameras.length;
  }
  cameraView(index: number): CameraView | undefined {
    return this.data.cameras[index];
  }

  bounds(): Bounds {
    return this.localBounds;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.object.visible = visible;
  }

  setBoxVisible(visible: boolean): void {
    if (this.box) {
      this.box.visible = visible;
    }
  }

  // Reconstructions are points + lines: no meshes to wireframe or shade, and none
  // of the asset content options apply.
  setWireframe(): void {}
  setShaded(): void {}
  applyAssetOptions(): void {}

  /** Apply the options that don't require rebuilding geometry. */
  applyOptions(opts: DisplayOptions): void {
    if (this.points) {
      this.points.visible = opts.points;
      this.points.pointSize = opts.pointSize;
      const name = valueOf(opts.colorBy);
      if (name !== this.carried) this.carryValue(name);
    }
    if (this.box) {
      this.box.visible = opts.box;
    }
    this.cameras.setVisible(opts.frustums);
    this.cameras.setLineWidth(opts.frustumLineWidth);
    this.cameras.setColor(opts.frustumColor);
  }

  /**
   * Rebuild frustums (needed when frustum scale or the images toggle changes).
   * Skipped when neither did: a rebuild re-creates every frustum's geometry and
   * drops the textures loaded so far, so it must not happen for a call that would
   * produce the same thing — which is what lets the Viewer re-apply the whole scene
   * state to any layer, at any time, without thinking about cost.
   */
  rebuildCameras(opts: DisplayOptions): void {
    if (this.builtScale !== opts.frustumScale || this.builtImages !== opts.images) {
      this.builtScale = opts.frustumScale;
      this.builtImages = opts.images;
      this.cameras.build(this.data, opts.frustumScale, opts.images, opts.frustumLineWidth, opts.frustumColor);
    }
    this.cameras.setVisible(opts.frustums);
  }

  /** Caller must have updated world matrices; distances are measured through this
   *  layer's own matrix, so its placement in the scene counts. */
  refreshTextures(viewerPosition: THREE.Vector3): void {
    this.cameras.refreshTextures(viewerPosition, this.object.matrixWorld);
  }

  dispose(): void {
    disposeObject(this.points);
    disposeObject(this.box);
    this.cameras.clear();
    disposeObject(this.object);
  }
}
