// The asset layer: holds at most one loaded asset under a container group,
// mirroring CameraLayer so the Viewer treats all scene sources uniformly. An
// asset is a mesh (glTF/GLB/OBJ/PLY), a bare point cloud (PLY), a 3D Gaussian
// Splatting cloud (.ply / .splat / .spz / .ksplat), or 3D point tracks or a voxel grid
// (.npz / .npy), or a picture or video on a plane (picture.ts, video.ts). Mesh asset siblings (.bin, .mtl, textures) resolve relative to the file's
// webview URI; splats are decoded via Spark (see splats.ts) and drawn as centers or
// ellipsoids per the current render mode; tracks become trajectory polylines
// (tracks.ts).
//
// Mesh shading: each mesh keeps its loaded material (lit PBR, incl. GLB
// textures) plus a derived unlit "albedo" material (base-color texture + color,
// no lighting). The "Shaded" toggle swaps between them; unlit is the default.
// Splat ellipsoids are lit meshes too, so they pick this up for free.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { MTLLoader } from "three/examples/jsm/loaders/MTLLoader.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { LineSegments2 } from "three/examples/jsm/lines/webgpu/LineSegments2.js";
import { sideFileUrl } from "./sideFiles";
import type { Bounds, Facing, MaterialParams } from "../shared/messages";
import { extOf } from "../shared/messages";
import {
  buildBox,
  buildPlyPoints,
  disposeObject,
  eachMaterial,
  setPointsSize,
  unionBounds,
} from "./builders";
import {
  decodeSplats,
  buildSplatObject,
  hasMaterial,
  swapSplatCloud,
  unpackSplatCloud,
  SplatObject,
} from "./splats";
import type { SplatCloud, SplatRenderMode } from "./splats";
import { readNpy, readNpz } from "./npz";
import { carry, countOf, takeValues } from "./carry";
import { ItemValues, NO_VALUES, plyValues, valueOf, type Values } from "./values";
import {
  decodeTracks,
  buildTrackLines,
  setTrackTrail,
  setTrackOpacity,
  setTrackLineWidth,
  trackSteps,
} from "./tracks";
import type { TrackSet } from "./tracks";
import { buildVoxels, decodeVoxels, isVoxelGrid, unlitVoxels, type VoxelGrid } from "./voxels";
import {
  fetchBytesWithProgress,
  yieldToPaint,
  type ProgressCallback,
} from "./loadingTracker";
import { buildChunkedObject, decodeChunkedObject, isChunkedObject } from "./physics/chunkedObject";
import { isGnmBody, isGnmModel, readGnmModel } from "./gnm/model";
import { isSmplModel } from "./smplx/model";
import { GnmFigure } from "./gnm/figure";
import { expressionDecoder } from "./gnm/expressions";
import { isGnmAnimation } from "./gnm/animation";
import { factsOf, finiteBox, problemsOf, type Facts } from "./contents";
import { bulkOf } from "./framing";
import { GltfClips } from "./gltfClips";
import { loadPicture, pictureBounds, pictureMesh, turnToCamera } from "./picture";
import { Video } from "./video";
import { PhysicsRun } from "./physics/run";
import type { CollisionGeometry } from "./physics/rigidObject";
import { PointCloud } from "./builders";
import { DEFAULT_ASSET_OPTIONS } from "./sceneLayer";
import type { LightString, LightStringSettings } from "./lightString";
import type { Primitive } from "./primitives";
import { FILE_SURFACE, SEE_THROUGH_ORDER, applySurface, mergeSurface, readFileMaterial, shownSurface, type FileMaterial, type ShownSurface, type Surface } from "./surface";
import type { AssetOptions, FrameSource } from "./sceneLayer";

/** A single loaded asset — mesh, point cloud, 3DGS splat or point tracks — as a scene layer. */
export class AssetLayer implements FrameSource {
  readonly kind = "asset" as const;
  readonly object = new THREE.Group();
  visible = true;

  private current?: THREE.Object3D;
  /** Where the content (and the box) hang: the layer's group, or a rigid body's holder while
   *  the item is a dynamic physics object (rigidObject.ts). */
  private holder?: THREE.Object3D;
  private currentBounds?: Bounds;
  private box?: THREE.Box3Helper;
  private known?: Facts;
  /** Per-mesh material pairs backing the Shaded / Wireframe toggles; empty for splat points. */
  private shadingPairs: ShadingPair[] = [];
  /** Decoded source data, kept so an option change rebuilds without re-decoding:
   *  the 3DGS cloud for a splat, the trajectories for point tracks. */
  private cloud?: SplatCloud;
  /** Every frame of an adopted splat sequence; `cloud` is the one on screen. */
  private clouds?: SplatCloud[];
  /** The buffer a sequence's splat mesh renders from — sized to the largest frame in
   *  the sequence, written by each swap (shorter frames zero-fill the tail). */
  private frameBuffer?: Uint32Array;
  private frameMaxWords = 0;
  private frameMaxCount = 0;
  private tracks?: TrackSet;
  /** Whether the loaded asset is a bare point cloud. Recorded at load time beside
   *  `cloud`/`tracks` rather than read back off the built object, so the answer does
   *  not depend on the scene graph's shape or on the current 3DGS render mode. */
  private isCloud = false;
  /** Of a voxel grid, its cells, which it collides as: else a mesh in all but its name (voxels.ts). */
  private voxels?: VoxelGrid;
  private gnmFigure?: GnmFigure;
  /** A glTF's animations, and where its timeline is: frame `clipFrame` at `rate` frames a second. */
  private clips?: GltfClips;
  private itemValues = new ItemValues();
  /** A video (video.ts), on the same timeline. */
  private video?: Video;
  private isPicture = false;
  private _facing: Facing = "fixed";
  private clipFrame = 0;
  private rate = 10;
  /** A chunked object's physics (physics/run.ts). */
  private physicsRun?: PhysicsRun;
  /** A primitive's mesh and material (primitives.ts). */
  private shape?: Primitive;
  /** A string of lights (lightString.ts). */
  private bulbs?: LightString;
  /** The asset options this layer's content was last built/updated for. */
  private opts: AssetOptions = DEFAULT_ASSET_OPTIONS;
  // Mirrors of the scene-wide shading state, so a rebuilt splat object comes back
  // in the same state the Viewer last set (its materials are new objects).
  private wireframe = false;
  private shaded = false;
  /** Per-asset translucency (diffuse wrap) for lit/relit splats; applied to SplatObject on attach. */
  private _wrap = 0;
  /** Opt-in relighting for plain 3DGS assets (thinnest-axis normal); applied to SplatObject on attach. */
  private _relight = false;
  /** A mesh's or splat's material, where it is not the file's own (setMaterial); applied on attach. */
  private _surface = FILE_SURFACE;

  constructor(
    readonly id: string,
    public label: string,
    /** Asset file URI (of a `blob:`, the file's name), surfaced as the Scene-list hover tooltip. */
    readonly source: string,
    /** Color for a point cloud that carries none of its own. One palette entry per
     *  scene item, so a sequence's frames all come up the same color. Required: a
     *  default here would silently hand two clouds the same color. */
    private readonly fallbackColor: number
  ) {}

  bounds(): Bounds | undefined {
    const shaped = this.gnmFigure?.mesh.geometry.boundingBox; // as it is posed now
    return shaped ? { min: shaped.min.toArray(), max: shaped.max.toArray() } : this.currentBounds;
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

  setWireframe(on: boolean): void {
    // Apply to both the lit material and its unlit twin so the active one is right.
    // No-op for splat point clouds (they have no shading pairs).
    this.wireframe = on;
    const apply = (m: THREE.Material) => {
      (m as THREE.MeshBasicMaterial).wireframe = on;
    };
    for (const pair of this.shadingPairs) {
      eachMaterial(pair.lit, apply);
      eachMaterial(pair.unlit, apply);
    }
    this.shape?.show(this.shaded, on);
  }

  setShaded(on: boolean): void {
    // Swap each mesh between its loaded (lit) material and its unlit albedo twin.
    // No-op for splat point clouds (they have no shading pairs).
    this.shaded = on;
    for (const pair of this.shadingPairs) {
      pair.mesh.material = on ? pair.lit : pair.unlit;
    }
    this.shape?.show(on, this.wireframe);
    this.bulbs?.show(on);
  }

  /** True once loaded, if this asset is a 3DGS cloud (so the render mode applies). */
  get isSplat(): boolean {
    return this.cloud != null;
  }

  /** True once loaded, if this asset's splats carry a material (the light shades them). */
  get isLit(): boolean {
    return this.cloud?.material != null;
  }

  /** Per-asset translucency (diffuse wrap, >= 0) for lit/relit splats. */
  get wrap(): number {
    return this._wrap;
  }

  setWrap(wrap: number): void {
    this._wrap = Math.max(0, wrap);
    if (this.current instanceof SplatObject) {
      this.current.wrap = this._wrap;
    }
  }

  /** Opt-in relighting state for plain packed 3DGS assets (always true for native material PLYs). */
  get relight(): boolean {
    return this.isLit || this._relight;
  }

  setRelight(on: boolean): void {
    this._relight = on;
    if (this.current instanceof SplatObject && !this.current.lit) {
      this.current.relight = on;
    }
  }

  /** A loaded asset's material as setMaterial changes it (surface.ts), of a splat its roughness and
   *  metalness alone; undefined for what has none: points, tracks, a primitive (its own settings), one
   *  still loading. */
  get surface(): Surface | undefined {
    const { roughness, metalness } = this._surface;
    if (this.isSplat) return { ...FILE_SURFACE, roughness, metalness };
    return this.shadingPairs.length > 0 ? this._surface : undefined;
  }

  /** `surface` as it is drawn, for the panel's controls. */
  get shownSurface(): ShownSurface | undefined {
    const { surface } = this;
    if (!surface) return undefined;
    if (this.isSplat) {
      return { color: null, roughness: surface.roughness ?? 1, metalness: surface.metalness ?? (this.isLit ? 1 : 0), opacity: null, textures: null };
    }
    return shownSurface(this.shadingPairs.flatMap((p) => p.lit), this.shadingPairs.flatMap((p) => p.file), surface);
  }

  setSurface(params: MaterialParams): void {
    this._surface = mergeSurface(this._surface, params);
    this.drawSurface(this._surface);
  }

  private drawSurface(surface: Surface): void {
    if (this.isSplat) {
      // Its ellipsoids and points are drawn matte.
      if (this.current instanceof SplatObject) {
        this.current.roughness = surface.roughness;
        this.current.metalness = surface.metalness;
      }
      return;
    }
    for (const { mesh, lit, unlit, file } of this.shadingPairs) {
      mesh.renderOrder = surface.opacity < 1 ? SEE_THROUGH_ORDER : 0;
      const twins = [unlit].flat();
      [lit].flat().forEach((material, i) => applySurface(material, twins[i], file[i], surface));
    }
  }

  /** What it holds, once loaded (the Scene list's type). */
  get type(): "physics" | "splats" | "points" | "tracks" | "voxels" | "mesh" | "image" | "video" | "head" | "body" | "lightString" {
    if (this.physicsRun) return "physics";
    if (this.gnmFigure) return this.gnmFigure.kind;
    if (this.bulbs) return "lightString";
    if (this.cloud) return "splats";
    if (this.isCloud) return "points";
    if (this.voxels) return "voxels";
    if (this.isPicture) return this.video ? "video" : "image";
    return this.trackSteps > 0 ? "tracks" : "mesh";
  }

  /** The primitive it holds (addPrimitive); undefined for a file's content. */
  get primitive(): Primitive | undefined {
    return this.shape;
  }

  /** The string of lights it holds (addLightString); undefined for everything else. */
  get lightString(): LightString | undefined {
    return this.bulbs;
  }

  /** Take in a string of lights: no file, so in at once. */
  adoptLightString(bulbs: LightString): void {
    this.bulbs = bulbs;
    this.currentBounds = bulbs.bounds;
    this.attachCurrent(bulbs.object);
    this.box = buildBox(bulbs.bounds);
    this.object.add(this.box);
  }

  /** Its string of lights as `settings` have it. */
  setLightString(settings: LightStringSettings): void {
    this.bulbs!.set(settings);
    this.currentBounds = this.bulbs!.bounds;
    this.setBoxBounds(this.currentBounds);
  }

  /** Take in a primitive: no file, so in at once. Its materials are its own (no shading pairs). */
  adoptPrimitive(primitive: Primitive): void {
    this.shape = primitive;
    const { geometry } = primitive.mesh;
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    this.currentBounds = { min: min.toArray(), max: max.toArray() };
    this.attachCurrent(primitive.mesh);
    this.box = buildBox(this.currentBounds);
    this.object.add(this.box);
  }

  /** The GNM Head or Body it holds, once loaded; undefined for every other asset. */
  get figure(): GnmFigure | undefined {
    return this.gnmFigure;
  }

  /** True once loaded, if this asset is a chunked object: splats, always drawn as such. */
  get isChunked(): boolean {
    return this.physicsRun != null;
  }

  /** A chunked object's physics; undefined for every other asset. */
  get physics(): PhysicsRun | undefined {
    return this.physicsRun;
  }

  /** Move the box to ``bounds`` (a chunked object's pieces, as they move). */
  setBoxBounds(bounds: Bounds): void {
    this.box?.box.min.fromArray(bounds.min);
    this.box?.box.max.fromArray(bounds.max);
  }

  /** True once loaded, if this asset is a bare point cloud (so "Point size" applies).
   *  A 3DGS asset in the "points" mode follows the same size, but is not this: the
   *  flag must not turn over as the render mode cycles. */
  get isPointCloud(): boolean {
    return this.isCloud;
  }

  /** Frames in the splat sequence this layer holds, in its figure's (gnm/figure.ts) animation, its glTF clip or its
   *  video (one each 1/fps of it); 0 when it holds a lone asset. */
  get frameCount(): number {
    if (this.gnmFigure) return this.gnmFigure.animation?.frameCount ?? 0;
    const { duration } = this;
    if (duration !== undefined) return Math.floor(duration * this.rate + 1e-6) + 1;
    return this.clouds?.length ?? 0;
  }

  /** How long a glTF clip or a video plays, in seconds: from its first frame to its last. */
  get duration(): number | undefined {
    return this.clips?.duration ?? this.video?.span;
  }

  /** Whether it is a timeline of its own, one layer reshaped per frame: a figure playing an animation, a
   *  glTF with clips, a video (a splat sequence's timeline is its TemporalLayer's). */
  get hasTimeline(): boolean {
    return !!(this.gnmFigure?.animation || this.clips || this.video);
  }

  /** A video keeps to the time, whatever the timeline's frames are: it is drawn between them too. */
  get keepsTime(): boolean {
    return this.video !== undefined;
  }

  /** Whether the frame it was last put on is not drawn yet: a video's, until decoded; `ready` then waits for it. */
  ready(): Promise<void> | undefined {
    return this.video?.ready();
  }

  get frame(): number {
    return this.gnmFigure?.frame ?? this.clipFrame;
  }

  /** Draw frame `frame` of its own timeline, clamped. */
  setFrame(frame: number): void {
    if (this.gnmFigure) return this.gnmFigure.setFrame(frame);
    if (!this.clips && !this.video) return;
    this.clipFrame = Math.min(Math.max(Math.round(frame), 0), this.frameCount - 1);
    this.drawAt(this.clipFrame);
  }

  /** Draw it at a position between two frames (playback with interpolation); setFrame draws a frame again. */
  drawAt(position: number): void {
    if (this.gnmFigure) this.gnmFigure.drawAt(position);
    this.clips?.pose(position / this.rate);
    this.video?.show(position / this.rate);
  }

  /** Be at a position in it, between two frames or on one (the scene's timeline). A clip and a video go by
   *  their share of the whole: their end need not be on a frame of the item's. */
  goTo(position: number): void {
    if (this.gnmFigure) return this.gnmFigure.goTo(position);
    this.clipFrame = Math.round(position);
    this.drawAt((position / Math.max(1, this.frameCount - 1)) * (this.duration ?? 0) * this.rate);
  }

  /** The timeline's frames per second: a glTF clip or a video has one frame each 1/fps (the time it shows is kept). */
  setRate(fps: number): void {
    if (fps === this.rate) return;
    const seconds = this.clipFrame / this.rate;
    this.rate = fps;
    if (this.clips || this.video) this.setFrame(seconds * fps);
  }

  /** Texture a figure: its atlas (gnm/atlas.ts) on its lit and unlit materials, or none (grey again). */
  setAtlas(atlas: THREE.Texture | undefined): void {
    for (const file of this.shadingPairs.flatMap((pair) => pair.file)) {
      if (file.maps.map !== atlas) file.maps.map?.dispose();
      file.maps.map = atlas;
      file.color.set(atlas ? 0xffffff : 0xcccccc);
    }
    this.drawSurface(this._surface);
  }

  /** A glTF's clips, by name, and the one playing; undefined without any. */
  get clipNames(): string[] | undefined {
    return this.clips?.names;
  }

  get clip(): number {
    return this.clips?.clip ?? 0;
  }

  /** Play clip `index` of the glTF instead, from where the timeline is (held within it). */
  setClip(index: number): void {
    if (!this.clips) return;
    this.clips.setClip(index, this.clipFrame / this.rate);
    this.setFrame(this.clipFrame);
    this.currentBounds = boundsOf(this.clips.extent);
    this.setBoxBounds(this.currentBounds);
  }

  /**
   * Adopt a decoded splat sequence — one capture's timesteps, already checked to
   * share a packed layout — and draw its first frame. Used instead of `load` when a
   * temporal item can render every frame from a single mesh; a sequence of one is
   * also how a pre-decoded lone frame is taken in without fetching it twice.
   */
  adoptSplatFrames(clouds: SplatCloud[], opts: AssetOptions): void {
    this.itemValues = new ItemValues(clouds.map(({ values }) => values ?? NO_VALUES));
    this.clouds = clouds;
    this.opts = { ...opts };
    this.cloud = clouds[0];
    this.frameBuffer = undefined;
    this.frameMaxWords = clouds.reduce((m, c) => Math.max(m, c.packed?.length ?? 0), 0);
    this.frameMaxCount = clouds.reduce((m, c) => Math.max(m, c.packedCount), 0);
    // The union across frames, so the box and fit-to-view hold still while playing.
    this.currentBounds = unionBounds(clouds.map((c) => c.bounds));
    this.attachCurrent(this.buildFrameObject(clouds[0]));
    this.box = buildBox(this.currentBounds);
    this.object.add(this.box);
  }

  /**
   * Draw frame `index` of the adopted sequence. In the splatting mode the frame is
   * written into the existing splat object rather than built into a new one, which is
   * what makes playback keep up (see `swapSplatCloud`). The other modes own their
   * geometry, so they rebuild — as they already do on a mode switch.
   */
  showFrame(index: number): void {
    const cloud = this.clouds?.[index];
    if (!cloud || cloud === this.cloud) {
      return;
    }
    this.cloud = cloud;
    if (swapSplatCloud(this.current, cloud)) this.carryValue();
    else this.rebuild(this.buildFrameObject(cloud));
  }

  /**
   * The object for `cloud` in the current mode. A sequence's splatting mesh is built
   * over a buffer of this layer's own, because swapping frames writes into it —
   * building it over a frame's decoded array would corrupt that frame the first time
   * another one was shown. The other modes, and a lit cloud (drawn from its own
   * material arrays, never written), rebuild per frame and share nothing.
   */
  private buildFrameObject(cloud: SplatCloud): THREE.Object3D {
    if (!this.clouds || this.opts.splatMode !== "splatting" || cloud.material || !cloud.packed || !cloud.encoding) {
      return buildSplatObject(cloud, this.opts.splatMode);
    }
    const words = Math.max(this.frameMaxWords, cloud.packed.length);
    const count = Math.max(this.frameMaxCount, cloud.packedCount);
    this.frameBuffer ??= new Uint32Array(words);
    const usedWords = Math.min(cloud.packed.length, cloud.packedCount * 4);
    this.frameBuffer.set(cloud.packed.subarray(0, usedWords));
    if (usedWords < this.frameBuffer.length) {
      this.frameBuffer.fill(0, usedWords);
    }
    return new SplatObject(this.frameBuffer, count, cloud.encoding);
  }

  /** The values that it can be coloured by. */
  get values(): Values {
    return this.itemValues.at(this.clouds && this.cloud ? this.clouds.indexOf(this.cloud) : 0);
  }

  /** One of them, in each of its frames. */
  valuesOf(name: string): Float32Array[] {
    return this.itemValues.of(name);
  }

  /** How many numbers each of its frames needs to be coloured by them; none where it cannot be. */
  get valueCounts(): number[] {
    if (this.cloud) return (this.clouds ?? [this.cloud]).map(({ packedCount }) => packedCount);
    return this.current && ["mesh", "points"].includes(this.type) ? [countOf(this.current)] : [];
  }

  /** Values from beside its file, for each frame; null: none. */
  giveValues(given: Values[] | null): void {
    this.itemValues.give(given);
    this.carryValue();
  }

  /** Have what is drawn carry the value that it is coloured by. */
  private carryValue(): void {
    const values = this.values.get(valueOf(this.opts.colorBy) ?? "");
    if (!values || !this.current) return;
    if (carry(this.current, values)) for (const { lit, unlit } of this.shadingPairs) for (const m of [lit, unlit]) eachMaterial(m, (one) => (one.needsUpdate = true));
  }

  /** Time steps in this asset's point tracks, or 0 if it holds none. */
  get trackSteps(): number {
    return trackSteps(this.current);
  }

  /**
   * Apply this asset's options. Geometry is rebuilt only for the three that
   * change which primitives exist or where they are — the 3DGS render mode, track
   * density and track smoothing — and each rebuilds from data this layer already
   * holds, so nothing is re-decoded. Trail length, opacity and thickness are applied
   * every time; they are just as cheap to re-apply as to compare, and a rebuild must
   * restore them anyway. Point size is not — it walks the object — so it goes through
   * the same changed-only check as the rebuilds, and `attachCurrent` covers them.
   */
  applyAssetOptions(opts: AssetOptions): void {
    const previous = this.opts;
    this.opts = { ...opts };
    if (this.cloud && opts.splatMode !== previous.splatMode) {
      this.rebuild(this.buildFrameObject(this.cloud));
      return; // attachCurrent re-applies the rest
    }
    if (
      this.tracks &&
      (opts.trackDensity !== previous.trackDensity ||
        opts.trackSmoothing !== previous.trackSmoothing)
    ) {
      this.rebuild(buildTrackLines(this.tracks, opts.trackDensity, opts.trackSmoothing));
      return;
    }
    if (opts.pointSize !== previous.pointSize) {
      setPointsSize(this.current, opts.pointSize);
    }
    if (valueOf(opts.colorBy) !== valueOf(previous.colorBy)) this.carryValue();
    setTrackTrail(this.current, opts.trackTrail);
    setTrackOpacity(this.current, opts.trackOpacity);
    setTrackLineWidth(this.current, opts.trackLineWidth);
  }

  /** Swap in freshly built content in place of the current object. */
  private rebuild(object: THREE.Object3D): void {
    this.disposeCurrent();
    this.attachCurrent(object);
  }

  /** Load the asset file (until `signal` stops it) and add it (plus a bounding box) under this layer's group.
   *  Content that has options (3DGS mode, track density) is built for `opts`;
   *  `onProgress` reports the current phase (download %, then "Decoding"). */
  async load(
    uri: string,
    name: string,
    opts: AssetOptions,
    onProgress?: Progress,
    signal?: AbortSignal
  ): Promise<void> {
    const { object, bounds, cloud, tracks, isCloud, voxels, physics, figure, clips, video, isPicture, values } = await loadAsset(
      uri,
      name,
      opts,
      this.fallbackColor,
      onProgress,
      signal
    );
    this.cloud = cloud;
    this.tracks = tracks;
    this.isCloud = isCloud ?? false;
    this.itemValues = new ItemValues([values ?? cloud?.values ?? (cloud || tracks || figure || physics ? NO_VALUES : takeValues(object))]);
    this.voxels = voxels;
    this.physicsRun = physics;
    this.gnmFigure = figure;
    this.clips = clips;
    this.video = video;
    this.isPicture = isPicture ?? false;
    if (video) video.onDraw = () => this.onRedraw?.();
    this.opts = { ...opts };
    this.currentBounds = bounds;
    this.attachCurrent(object);
    if (!bounds) return;
    this.box = buildBox(bounds);
    if (figure) this.box.box = figure.mesh.geometry.boundingBox!; // rewritten in place as it moves
    (this.holder ?? this.object).add(this.box);
  }

  /** Hang the content and the box on a moving body's ``holder`` (rigidObject.ts), or back on
   *  the layer's group (none); a rebuilt content goes where they are. */
  mountOn(holder: THREE.Object3D | undefined): void {
    this.holder = holder;
    for (const o of [this.current, this.box]) if (o) (holder ?? this.object).add(o);
  }

  /** What is in it, and what is wrong with it; worked out once (a sequence's splats: of the frame shown). */
  get facts(): Facts {
    if (this.cloud) {
      const { count, packedCount } = this.cloud;
      return { contents: { splats: count }, problems: problemsOf(count, packedCount - count, packedCount, "splats") };
    }
    if (this.tracks) return { contents: { tracks: this.tracks.count }, problems: problemsOf(this.tracks.count, 0, 0, "") };
    if (!this.current || this.bulbs) return { contents: {}, problems: [] };
    this.known ??= factsOf(this.current);
    if (this.voxels) return { contents: { ...this.known.contents, voxels: this.voxels.cells.length / 3 }, problems: [] };
    return this.known;
  }

  /** How many splats, vertices or points its collision geometry comes from (cheap: no copy). */
  get geometrySize(): number {
    if (this.cloud) return this.cloud.count;
    let n = 0;
    this.current?.traverse((o) => {
      if (o.userData.overlay) return; // a primitive's catcher: its geometry is the mesh's
      const g = o instanceof PointCloud ? o.points : o instanceof THREE.Mesh || o instanceof THREE.Points ? o.geometry : undefined;
      if (g) n += g.getAttribute("position").count;
    });
    return n;
  }

  /** Its geometry for a collision shape, in the layer's frame: a 3DGS asset's splat centres (the
   *  visibly opaque ones), else a mesh's triangles, else a cloud's points (asked only of those:
   *  Viewer.physicsModes). */
  collisionGeometry(): CollisionGeometry | null {
    const current = this.current;
    if (!current) return null;
    if (this.voxels) return { grid: this.voxels };
    this.object.updateWorldMatrix(true, true);
    const toLayer = this.object.matrixWorld.clone().invert();
    const v = new THREE.Vector3();
    /** An attribute's xyz (read through it: interleaved or quantized glTF data too) into ``out``. */
    const transform = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, m: THREE.Matrix4,
      out: Float32Array, at: number) => {
      for (let i = 0; i < attr.count; i++) out.set(v.fromBufferAttribute(attr, i).applyMatrix4(m).toArray(), at + 3 * i);
    };
    if (this.cloud) {
      const { count, centers, opacities } = unpackSplatCloud(this.cloud);
      let keptCount = 0;
      for (let i = 0; i < count; i++) {
        if (opacities[i] > 0.1) keptCount++;
      }
      const points = new Float32Array(keptCount * 3);
      const mat = toLayer.clone().multiply(current.matrixWorld);
      for (let i = 0, out = 0; i < count; i++) {
        if (opacities[i] <= 0.1) continue;
        v.set(centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2]).applyMatrix4(mat);
        points[out++] = v.x;
        points[out++] = v.y;
        points[out++] = v.z;
      }
      return { points };
    }
    const meshes: THREE.Mesh[] = [], clouds: THREE.BufferGeometry[] = [], cloudOwners: THREE.Object3D[] = [];
    current.traverse((o) => {
      if (o.userData.overlay) return; // a primitive's catcher: its geometry is the mesh's
      if (o instanceof THREE.Mesh) meshes.push(o);
      else if (o instanceof THREE.Points || o instanceof PointCloud) {
        clouds.push(o instanceof PointCloud ? o.points : o.geometry);
        cloudOwners.push(o);
      }
    });
    if (meshes.length) {
      const sizes = meshes.map((m) => m.geometry.getAttribute("position").count);
      const positions = new Float32Array(3 * sizes.reduce((a, b) => a + b, 0));
      const index: number[] = [];
      let base = 0;
      meshes.forEach((m, k) => {
        const g = m.geometry;
        transform(g.getAttribute("position"), toLayer.clone().multiply(m.matrixWorld), positions, 3 * base);
        if (g.index) for (const i of g.index.array) index.push(base + i);
        else for (let i = 0; i < sizes[k]; i++) index.push(base + i);
        base += sizes[k];
      });
      return { positions, index };
    }
    if (clouds.length) {
      const total = clouds.reduce((n, g) => n + g.getAttribute("position").count, 0);
      const points = new Float32Array(3 * total);
      let at = 0;
      clouds.forEach((g, k) => {
        transform(g.getAttribute("position"), toLayer.clone().multiply(cloudOwners[k].matrixWorld), points, at);
        at += 3 * g.getAttribute("position").count;
      });
      return { points };
    }
    return null;
  }

  /** The points that it fills the view with, in the layer's frame; null: its box is what there is to say. */
  get outline(): Float32Array | null {
    if (this.clips || this.bulbs || this.voxels) return null; // it moves, or is not where its vertices are
    const shape = this.collisionGeometry();
    if (!shape || "grid" in shape) return null;
    return "points" in shape ? (this.cloud ? bulkOf(shape.points) : shape.points) : shape.positions;
  }

  /** Which way a picture or a video faces; undefined for anything else. */
  get facing(): Facing | undefined {
    return this.isPicture ? this._facing : undefined;
  }

  setFacing(facing: Facing): void {
    const mesh = this.current;
    if (!this.isPicture || !(mesh instanceof THREE.Mesh)) return;
    this._facing = facing;
    if (facing === "fixed") {
      mesh.matrixAutoUpdate = true;
      mesh.updateMatrix();
    }
    this.currentBounds = pictureBounds(mesh.geometry.parameters.width, facing);
    this.setBoxBounds(this.currentBounds);
  }

  /** Before each draw with `camera`: turn a picture that faces it. */
  face(camera: THREE.Camera): void {
    if (this.isPicture && this._facing !== "fixed") turnToCamera(this.current as THREE.Mesh, this.object, this._facing, camera);
  }

  /** Told when it shows something else by itself: a video's frame, once decoded. */
  onRedraw?: () => void;

  dispose(): void {
    this.disposeCurrent();
    disposeObject(this.object); // also disposes the box (a child of object)
    this.currentBounds = undefined;
    this.box = undefined;
    this.cloud = undefined;
    this.clouds = undefined;
    this.isCloud = false;
    this.physicsRun?.dispose();
    this.physicsRun = undefined;
    this.frameBuffer = undefined;
    this.tracks = undefined;
    this.gnmFigure = undefined; // its model: 150 MB, a body's 200
    this.clips?.dispose();
    this.clips = undefined;
    this.video?.dispose();
    this.video = undefined;
  }

  /** Add a freshly built object as the layer's content, in the state last set. */
  private attachCurrent(object: THREE.Object3D): void {
    this.current = object;
    this.shadingPairs = this.shape || this.bulbs ? [] : collectShadingPairs(object, this.voxels ? unlitVoxels : toUnlit);
    (this.holder ?? this.object).add(object);
    this.drawSurface(this._surface);
    this.setWireframe(this.wireframe);
    this.setShaded(this.shaded);
    if (object instanceof SplatObject) {
      object.wrap = this._wrap;
      if (!object.lit) object.relight = this._relight;
    }
    this.carryValue();
    setPointsSize(object, this.opts.pointSize);
    setTrackTrail(object, this.opts.trackTrail);
    setTrackOpacity(object, this.opts.trackOpacity);
    setTrackLineWidth(object, this.opts.trackLineWidth);
  }

  /** Free the current content's GPU resources, leaving the group (and box) in place. */
  private disposeCurrent(): void {
    // Each unlit twin reuses its lit material's textures, so dispose the unlit
    // material objects here (not their shared maps) and re-activate the lit
    // material so disposeObject frees the textures + geometry exactly once: all of
    // them, so those a surface without textures took off go back on first.
    this.drawSurface(FILE_SURFACE);
    for (const pair of this.shadingPairs) {
      eachMaterial(pair.unlit, (m) => m.dispose());
      pair.mesh.material = pair.lit;
    }
    this.shadingPairs = [];
    this.bulbs?.dispose();
    this.shape?.dispose(); // its materials not in use too
    disposeObject(this.current);
    this.current = undefined;
  }
}

/** A loaded mesh paired with its as-loaded (lit) material and a derived unlit twin. */
interface ShadingPair {
  mesh: THREE.Mesh;
  // Both keep the mesh's original scalar-or-array shape, so reassigning one to
  // `mesh.material` re-renders correctly (an array needs geometry groups; a lone
  // material does not).
  lit: THREE.Material | THREE.Material[];
  unlit: THREE.Material | THREE.Material[];
  /** What each lit material was loaded with (surface.ts). */
  file: FileMaterial[];
}

/** Walk an object's meshes, pairing each loaded material with an unlit albedo twin. */
function collectShadingPairs(object: THREE.Object3D, toTwin: (lit: THREE.MeshStandardMaterial) => THREE.Material): ShadingPair[] {
  const pairs: ShadingPair[] = [];
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    // Fat lines (point tracks) are meshes too — instanced quads — but their material
    // is no lit surface: an unlit twin would draw the bare quads.
    if (!mesh.isMesh || child instanceof LineSegments2) {
      return;
    }
    const lit = mesh.material as THREE.MeshStandardMaterial | THREE.MeshStandardMaterial[];
    const unlit = Array.isArray(lit) ? lit.map(toTwin) : toTwin(lit);
    pairs.push({ mesh, lit, unlit, file: [lit].flat().map(readFileMaterial) });
  });
  return pairs;
}

/**
 * An unlit (albedo) twin of a lit material: the base-color texture + color factor
 * with no lighting. Reuses the source's `map` texture (shared, not cloned), so it
 * shows GLB/PBR albedo exactly; carries over transparency/cutout and sidedness.
 */
function toUnlit(mat: THREE.Material): THREE.MeshBasicMaterial {
  // Any lit mesh material (Standard/Physical) carries .map and .color.
  const m = mat as THREE.MeshStandardMaterial;
  return new THREE.MeshBasicMaterial({
    map: m.map,
    color: m.color.clone(),
    vertexColors: m.vertexColors,
    transparent: m.transparent,
    opacity: m.opacity,
    alphaTest: m.alphaTest,
    side: m.side,
    wireframe: m.wireframe,
  });
}

interface LoadedAsset {
  object: THREE.Object3D;
  /** Undefined: there is nothing in it. */
  bounds: Bounds | undefined;
  /** Set only for 3DGS files: the decoded cloud, retained for render-mode switches. */
  cloud?: SplatCloud;
  /** Set only for track files: the decoded trajectories, retained for re-thinning. */
  tracks?: TrackSet;
  /** Set only for a PLY that turned out to be a bare point cloud rather than a mesh. */
  isCloud?: boolean;
  /** Set only for a voxel grid (an .npz or .npy). */
  voxels?: VoxelGrid;
  /** Of a mesh or a cloud: what else its file has of each vertex, by name (a splat's are its cloud's). */
  values?: Values;
  /** Set only for a chunked object (an .npz from export_chunks.py): its physics. */
  physics?: PhysicsRun;
  /** Set only for a GNM Head or Body (an .npz of GNM's): the model behind its mesh. */
  figure?: GnmFigure;
  /** Set only for a glTF with animations. */
  clips?: GltfClips;
  /** Set only for a picture or a video (picture.ts), and of the latter the video. */
  isPicture?: boolean;
  video?: Video;
}

/** Reports structured loading progress (phase + optional 0..1 fraction + byte detail). */
type Progress = ProgressCallback;

/** An .obj's meshes in the PBR material: OBJLoader's own, Phong (an .mtl's too), takes no light from
 *  an environment. */
function matte(group: THREE.Group): THREE.Group {
  const standard = (m: THREE.Material) => {
    if (!("isMeshPhongMaterial" in m)) return m; // lines, points
    const { name, color, map, normalMap, bumpMap, alphaMap, transparent, opacity, side, vertexColors, flatShading } =
      m as THREE.MeshPhongMaterial;
    return new THREE.MeshStandardMaterial({
      name, color, map, normalMap, bumpMap, alphaMap, transparent, opacity, side, vertexColors, flatShading,
      roughness: 1, metalness: 0,
    });
  };
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) mesh.material = Array.isArray(mesh.material) ? mesh.material.map(standard) : standard(mesh.material);
  });
  return group;
}

const plyLoader = new PLYLoader();

function loadAsset(
  uri: string,
  name: string,
  opts: AssetOptions,
  fallbackColor: number,
  onProgress?: Progress,
  signal?: AbortSignal
): Promise<LoadedAsset> {
  const ext = extOf(name);
  switch (ext) {
    case "glb":
    case "gltf":
      return loadGltf(uri, onProgress, signal);
    case "obj":
      return loadObj(uri, onProgress, signal).then((group) => finalize(matte(group)));
    case "ply":
      return loadPly(uri, name, opts.splatMode, fallbackColor, onProgress, signal);
    case "splat":
    case "spz":
    case "ksplat":
      return loadSplat(uri, name, opts.splatMode, onProgress, signal);
    case "npz":
    case "npy":
      return loadNumpy(uri, ext === "npy", opts, fallbackColor, onProgress, signal);
    case "png":
    case "jpg":
    case "jpeg":
    case "webp":
      return loadFlat(uri, onProgress, signal, async (bytes) => ({ mesh: await loadPicture(bytes, name) }));
    case "mp4":
    case "webm":
      return loadFlat(uri, onProgress, signal, async (bytes) => {
        const video = await Video.open(bytes, name);
        return { mesh: pictureMesh(video.texture, video.width / video.height, false), video };
      });
    default:
      return Promise.reject(new Error(`Unsupported asset format: .${ext}`));
  }
}

/**
 * Fetch and decode one splat file into a cloud, building nothing to draw — how a
 * temporal item takes in a sequence it may render from a single mesh. Rejects when
 * the file is a mesh rather than 3DGS, so the caller can fall back to loading each
 * frame as its own layer.
 */
export async function loadSplatCloud(
  uri: string,
  name: string,
  onProgress?: Progress,
  signal?: AbortSignal
): Promise<SplatCloud> {
  const bytes = await fetchBytesWithProgress(uri, onProgress, signal);
  if (name.toLowerCase().endsWith(".ply") && !isSplatPly(bytes)) {
    throw new Error(`${name} is a mesh, not a 3DGS file`);
  }
  onProgress?.({ phase: hasMaterial(bytes) ? "Reading material" : "Decoding splats", fraction: null });
  await yieldToPaint();
  return decodeSplats(bytes, name, (phase) => onProgress?.({ phase, fraction: null }));
}

/** The file by our own fetch: three's loaders share one download among those who ask for a URL at a time, so
 *  stopping one item's would fail another's. */
async function loadGltf(uri: string, onProgress?: Progress, signal?: AbortSignal): Promise<LoadedAsset> {
  const bytes = await fetchBytesWithProgress(uri, onProgress, signal);
  onProgress?.({ phase: "Decoding", fraction: null });
  const file = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
  const gltf = await new GLTFLoader(abortable(signal, (url) => sideFileUrl(uri, url))).parseAsync(file, THREE.LoaderUtils.extractUrlBase(uri));
  const clips = gltf.animations.length > 0 ? new GltfClips(gltf.scene, gltf.animations) : undefined;
  return { ...finalize(gltf.scene, clips?.extent), clips };
}

/** A picture or a video, made of its file's bytes by `make`. */
async function loadFlat(
  uri: string, onProgress: Progress | undefined, signal: AbortSignal | undefined,
  make: (bytes: Uint8Array<ArrayBuffer>) => Promise<{ mesh: THREE.Mesh; video?: Video }>
): Promise<LoadedAsset> {
  const bytes = await fetchBytesWithProgress(uri, onProgress, signal);
  onProgress?.({ phase: "Decoding", fraction: null });
  const { mesh, video } = await make(bytes);
  return { ...finalize(mesh), isPicture: true, video };
}

/** An .obj with the materials of its `mtllib` (colours, textures), found next to it, or among the
 *  files dropped with it; without one, or when it cannot be loaded, the meshes are plain grey. */
async function loadObj(uri: string, onProgress?: Progress, signal?: AbortSignal): Promise<THREE.Group> {
  const obj = new TextDecoder().decode(await fetchBytesWithProgress(uri, onProgress, signal));
  const loader = new OBJLoader();
  let textures = Promise.resolve();
  const lib = /^\s*mtllib\s+(.+?)\s*$/m.exec(obj)?.[1];
  if (lib) {
    const manager = abortable(signal, (url) => sideFileUrl(uri, url));
    let url = lib;
    try {
      url = new URL(lib, new URL(uri, location.href)).href;
    } catch { /* a blob: URL is no folder: the dropped files resolve it */ }
    const materials = await new MTLLoader(manager).loadAsync(url).catch((err) => {
      console.warn(`3DView: ${lib} not loaded, so the .obj is untextured:`, err);
      return undefined;
    });
    if (materials) {
      // Its textures, in before the mesh counts as loaded (missing ones too: onLoad follows errors).
      manager.onStart = () => { textures = new Promise((done) => { manager.onLoad = done; }); };
      materials.preload();
      loader.setMaterials(materials);
    }
  }
  const group = loader.parse(obj);
  await textures;
  return group;
}

let loads = 0;
/** A loading manager whose downloads (all but an .obj's textures) `signal` stops. three has the loads of one URL share
 *  a download, so each asset asks for its own (the fragment is not sent): stopped for one, it goes on for another. */
function abortable(signal?: AbortSignal, find = (url: string) => url): THREE.LoadingManager {
  const manager = new THREE.LoadingManager(), own = `#${++loads}`;
  manager.setURLModifier((url) => (/^(data|blob):/i.test(find(url)) ? find(url) : find(url) + own));
  signal?.addEventListener("abort", () => manager.abort());
  return manager;
}

/**
 * A .ply may be a mesh, a plain point cloud, or a 3DGS splat cloud. Fetch it once
 * and disambiguate by header: a 3DGS PLY carries `f_dc_0` (the SH DC color term),
 * which a mesh/normal-cloud PLY never has. Splats go through Spark; the rest reuse
 * three's PLYLoader.
 */
async function loadPly(
  uri: string,
  name: string,
  splatMode: SplatRenderMode,
  fallbackColor: number,
  onProgress?: Progress,
  signal?: AbortSignal
): Promise<LoadedAsset> {
  const bytes = await fetchBytesWithProgress(uri, onProgress, signal);
  if (isSplatPly(bytes)) {
    onProgress?.({ phase: hasMaterial(bytes) ? "Reading material" : "Decoding splats", fraction: null });
    await yieldToPaint();
    return buildSplatLayer(bytes, name, splatMode, onProgress);
  }
  onProgress?.({ phase: "Parsing PLY", fraction: null });
  await yieldToPaint();
  const geometry = plyLoader.parse(bytes.buffer);
  // Faces or not is what tells a mesh from a cloud, and only here is it known.
  const faces = geometry.getIndex();
  const isCloud = faces == null || faces.count === 0;
  // Corners of their own (a texture per face) have three write the vertices anew, in another order.
  const count = geometry.getAttribute("position").count;
  const values = new Map([...plyValues(bytes)].filter(([, { length }]) => length === count));
  return { ...finalize(plyToObject(geometry, isCloud, fallbackColor)), isCloud, values };
}

/** Load a Spark-supported splat file (.splat/.spz/.ksplat) as a 3DGS cloud. */
async function loadSplat(
  uri: string,
  name: string,
  splatMode: SplatRenderMode,
  onProgress?: Progress,
  signal?: AbortSignal
): Promise<LoadedAsset> {
  const bytes = await fetchBytesWithProgress(uri, onProgress, signal);
  onProgress?.({ phase: "Decoding splats", fraction: null });
  await yieldToPaint();
  return buildSplatLayer(bytes, name, splatMode, onProgress);
}

/**
 * True if a PLY header looks like a 3D Gaussian Splatting file rather than a mesh
 * or plain point cloud. Covers both flavors Spark decodes:
 *   - uncompressed 3DGS — has the SH DC term `f_dc_0`;
 *   - PlayCanvas/SuperSplat **compressed** (`element chunk …`) — has `packed_position`.
 * A mesh / normal point-cloud PLY has neither (it has `x`/`y`/`z`, faces, colors).
 */
function isSplatPly(bytes: Uint8Array): boolean {
  // The header is ASCII and short; scan a generous prefix up to "end_header".
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const end = head.indexOf("end_header");
  const header = end >= 0 ? head.slice(0, end) : head;
  return header.includes("f_dc_0") || header.includes("packed_position");
}

/**
 * Load a NumPy file: 3D point tracks — an archive of trajectory arrays (`.npz`) or a single
 * (steps, tracks, 3) array (`.npy`) — a voxel grid (voxels.ts), or, told apart by an `.npz`'s keys, a chunked
 * object (physics/chunkedObject.ts) or a GNM figure. All parse in-process — no worker, no wasm.
 */
async function loadNumpy(
  uri: string,
  bare: boolean,
  { trackDensity, trackSmoothing }: AssetOptions,
  fallbackColor: number,
  onProgress?: Progress,
  signal?: AbortSignal
): Promise<LoadedAsset> {
  const bytes = await fetchBytesWithProgress(uri, onProgress, signal);
  onProgress?.({ phase: "Decoding", fraction: null });
  await yieldToPaint();
  const arrays = bare ? new Map([["array", readNpy(bytes)]]) : await readNpz(bytes);
  if (isChunkedObject(arrays)) {
    const chunked = decodeChunkedObject(arrays);
    const { object, bounds, chunks } = buildChunkedObject(chunked);
    return { object, bounds, physics: new PhysicsRun(chunked.scene, chunks) };
  }
  if (isGnmModel(arrays)) {
    const decoder = expressionDecoder(); // read while the model is built
    const figure = new GnmFigure(isGnmBody(arrays) ? "body" : "head", readGnmModel(arrays), await decoder);
    return { ...finalize(figure.mesh), figure };
  }
  if (isGnmAnimation(arrays)) {
    throw new Error("a GNM animation: open it from a GNM head's or body's Inspector (Animation)");
  }
  if (isSmplModel(arrays)) throw new Error("SMPL-X is not supported yet");
  if (isVoxelGrid(arrays)) {
    const grid = decodeVoxels(arrays);
    return { ...buildVoxels(grid, fallbackColor), voxels: { ...grid, colors: undefined, labels: undefined } }; // the mesh has them
  }
  const set = decodeTracks(arrays);
  return { object: buildTrackLines(set, trackDensity, trackSmoothing), bounds: set.bounds, tracks: set };
}

/** Decode a splat file (Spark, WASM in a worker) and build it in `splatMode`. */
async function buildSplatLayer(
  input: Uint8Array,
  name: string,
  splatMode: SplatRenderMode,
  onProgress?: Progress
): Promise<LoadedAsset> {
  const cloud = await decodeSplats(input, name, (phase) => onProgress?.({ phase, fraction: null }));
  return { object: buildSplatObject(cloud, splatMode), bounds: cloud.count > 0 ? cloud.bounds : undefined, cloud };
}

/** Build the right object for a parsed PLY. An uncolored *mesh* keeps the neutral
 *  grey — it is told apart by its shading, not its tint; an uncolored cloud is the
 *  case the palette exists for (see `buildPlyPoints`). */
function plyToObject(
  geometry: THREE.BufferGeometry,
  isCloud: boolean,
  fallbackColor: number
): THREE.Object3D {
  if (isCloud) {
    return buildPlyPoints(geometry, fallbackColor);
  }
  const hasColor = geometry.getAttribute("color") != null;
  if (!geometry.getAttribute("normal")) {
    geometry.computeVertexNormals();
  }
  return new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({
      vertexColors: hasColor,
      color: hasColor ? 0xffffff : 0xcccccc,
      metalness: 0,
      roughness: 1,
    })
  );
}

function finalize(object: THREE.Object3D, box = new THREE.Box3().setFromObject(object)): LoadedAsset {
  if (box.isEmpty()) return { object, bounds: undefined };
  const sound = [...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite) ? box : finiteBox(object);
  return { object, bounds: sound.isEmpty() ? undefined : boundsOf(sound) };
}

function boundsOf(box: THREE.Box3): Bounds {
  return box.isEmpty()
    ? { min: [-1, -1, -1], max: [1, 1, 1] }
    : {
        min: [box.min.x, box.min.y, box.min.z],
        max: [box.max.x, box.max.y, box.max.z],
      };
}
