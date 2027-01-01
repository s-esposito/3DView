// 3D Gaussian Splatting: decode a splat file into a plain CPU-side cloud (Spark
// parses the file with WASM in a worker), then build one of three render modes:
//   - "splatting"  — real Gaussian splatting, rendered by Radix (per-viewpoint
//                    sorted, alpha falloff). See `splatDrawer.ts`, which owns the
//                    one Radix renderer every SplatObject draws through.
//   - "ellipsoids" — each Gaussian as a solid oriented ellipsoid (the unit sphere
//                    transformed by T(center)·R(quat)·S(σ·scales)), drawn as one
//                    instanced icosphere per Gaussian. Opaque, so the z-buffer
//                    handles occlusion and no per-viewpoint work is needed.
//   - "points"     — one colored point per Gaussian center; cheap, scales to any file.
// The last two are self-built approximations, useful for seeing the Gaussians as
// data (and as a fallback where splatting is too slow).
//
// The decoded cloud is kept so switching modes rebuilds without re-decoding — and
// that includes Spark's own packed buffer, which `SplatObject` adopts as-is.
import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { unpackSplat, PackedSplats } from "@sparkjsdev/spark";
import { ArrayData, Encoding, Splats } from "@sparkjsdev/radix/core";
import type { ExtSplats } from "@sparkjsdev/radix/core";
import type { Bounds } from "../shared/messages";
import { buildColoredPoints, DEFAULT_POINT_SIZE, PointCloud, sphereFromBounds } from "./builders";
import { decodeMaterialSync, hasMaterial, readMaterial, PER_SPLAT } from "./materialDecode";
import type { SplatParts } from "./splatParts";
import { plyValues, type Values } from "./values";
import materialWorkerCode from "material-worker-source";

export { hasMaterial, readMaterial, PER_SPLAT };

/** How a decoded splat cloud is rendered, in decreasing fidelity — also the order
 *  the E key cycles and the control panel lists. */
export const SPLAT_RENDER_MODES = ["splatting", "ellipsoids", "points"] as const;
export type SplatRenderMode = (typeof SPLAT_RENDER_MODES)[number];

/**
 * Ellipsoid radii, in σ of the Gaussian. A rendered splat fades out well past 1σ,
 * so the 1σ isosurface reads gappy; 2σ approximates the extent an actual splat
 * covers. Purely a look knob — nothing downstream depends on it.
 */
const ELLIPSOID_SIGMA = 2;

/** Gaussians fainter than this contribute almost nothing but cost a full ellipsoid. */
const MIN_OPACITY = 0.05;

/**
 * Ellipsoid budget. Sized to draw a typical full 3DGS reconstruction (~1M
 * Gaussians) rather than quietly halving it: 20M triangles at the 20-triangle
 * (detail 0) icosphere, and ~76 MB of instance matrix + color buffers. Lower it if
 * a big scene drags while orbiting.
 */
export const MAX_ELLIPSOIDS = 1_000_000;

type SplatEncoding = PackedSplats["splatEncoding"];

interface MaterialDecodeResult {
  material: ArrayData;
  count: number;
  bounds: Bounds;
}

let materialWorker: Worker | null = null;
let materialWorkerFailed = false;
let materialJobId = 0;
const materialJobs = new Map<
  number,
  { resolve: (r: MaterialDecodeResult) => void; reject: (err: Error) => void }
>();

function getMaterialWorker(): Worker | null {
  if (materialWorker) return materialWorker;
  if (materialWorkerFailed || typeof Worker === "undefined" || typeof Blob === "undefined" || !materialWorkerCode) {
    return null;
  }
  try {
    const url = URL.createObjectURL(new Blob([materialWorkerCode], { type: "text/javascript" }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = (
      e: MessageEvent<{ id: number; transferable?: unknown; count?: number; bounds?: Bounds; error?: string }>
    ) => {
      const { id, transferable, count, bounds, error } = e.data;
      const job = materialJobs.get(id);
      if (!job) return;
      materialJobs.delete(id);
      if (error !== undefined || !transferable || count === undefined || !bounds) {
        job.reject(new Error(error ?? "Material worker returned empty result"));
        return;
      }
      try {
        const material = ArrayData.fromTransferable(transferable as Parameters<typeof ArrayData.fromTransferable>[0]);
        job.resolve({ material, count, bounds });
      } catch (err) {
        job.reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    worker.onerror = (ev) => {
      const err = new Error(ev.message || "Material decoder worker failed");
      for (const job of materialJobs.values()) job.reject(err);
      materialJobs.clear();
      worker.terminate();
      materialWorker = null;
      materialWorkerFailed = true;
    };
    materialWorker = worker;
    return worker;
  } catch {
    materialWorkerFailed = true;
    return null;
  }
}

/** Decode a material PLY off the main thread when Web Workers are available, transferring
 *  both input PLY bytes and decoded Radix buffers with zero copy. Falls back cleanly to
 *  in-process decoding under Node tests or restricted environments. */
async function decodeMaterialOffThread(input: Uint8Array): Promise<MaterialDecodeResult> {
  const worker = getMaterialWorker();
  if (!worker) {
    return decodeMaterialSync(input);
  }
  const buffer =
    input.byteOffset === 0 && input.byteLength === input.buffer.byteLength
      ? (input.buffer as ArrayBuffer)
      : input.slice().buffer;
  const id = ++materialJobId;
  return new Promise<MaterialDecodeResult>((resolve, reject) => {
    materialJobs.set(id, { resolve, reject });
    worker.postMessage({ id, buffer }, [buffer]);
  });
}

/** Unpacked CPU-side Gaussian attributes, materialized lazily on first use (ellipsoids,
 *  points mode, or physics collision geometry) rather than at load time. */
export interface UnpackedSplats {
  readonly count: number;
  readonly centers: Float32Array; // 3n — xyz
  readonly colors: Uint8Array; // 3n — rgb, base (SH DC) color
  readonly scales: Float32Array; // 3n — per-axis σ, in world units
  readonly quats: Float32Array; // 4n — orientation, xyzw
  readonly opacities: Float32Array; // n — 0..1
  /** Which of the file's these are, where some of its were broken and are left out. */
  readonly rows?: Uint32Array;
}

/** A decoded 3DGS cloud, kept CPU-side so render modes rebuild without re-decoding. */
export interface SplatCloud {
  /**
   * Spark's own packed buffer for plain 3DGS files — the source "splatting" mode renders
   * from without a copy or a second parse. Absent on material PLYs, which are decoded
   * directly into `material` in a single pass.
   */
  packed?: Uint32Array;
  packedCount: number;
  /** How `packed` is quantized (color and log-scale ranges, SH maxima). Present whenever
   *  `packed` is set. */
  encoding?: SplatEncoding;
  /** Number of finite Gaussians. */
  count: number;
  /** What else its file has of each Gaussian (`packedCount` of them, or the material's count), by name. */
  values?: Values;
  /** AABB over finite centers (computed eagerly without allocating unpacked arrays). */
  bounds: Bounds;
  /**
   * The file's Gaussians with their material, when it carries one (a PLY with `roughness`
   * or `metallic`, beside `nx ny nz`): Radix's "ext" layout, read by Radix's own PLY reader
   * (Spark's packed buffer has no room for it), and its subsurface weight (PER_SPLAT).
   * "splatting" mode draws these directly, lit by the scene's lighting (lighting.ts).
   */
  material?: ArrayData;
  /**
   * Unpacked CPU arrays, populated lazily on first call to `unpackSplatCloud(cloud)`
   * (or supplied directly by synthetic test clouds). Avoids ~47 MB/M-splat idle RAM in
   * the default "splatting" mode.
   */
  unpacked?: UnpackedSplats;
}

/**
 * Decode a splat file into a `SplatCloud`.
 *
 * Material PLYs (`roughness` or `metallic`) are decoded in a single pass straight into
 * Radix's `extSplats` + `subsurface` bundles, skipping Spark's WASM decoder entirely.
 * Plain 3DGS files decode via Spark's WASM worker into `packed`. In both cases only the
 * finite count and AABB are scanned eagerly; the 5 unpacked CPU arrays are materialized
 * lazily on demand (`unpackSplatCloud`) when switching to ellipsoids/points or physics.
 */
export async function decodeSplats(
  input: Uint8Array,
  name: string,
  onPhase?: (phase: string) => void
): Promise<SplatCloud> {
  const values = plyValues(input); // before the worker takes the bytes
  if (hasMaterial(input)) {
    onPhase?.("Reading material");
    const { material, count, bounds } = await decodeMaterialOffThread(input);
    if (count < material.count) {
      console.warn(`3DView: dropped ${material.count - count} splat(s) with non-finite centers`);
    }
    return {
      packedCount: material.count,
      count,
      bounds,
      material,
      values,
    };
  }
  onPhase?.("Decoding splats");
  // Decoding only: the PackedSplats is dropped once its arrays are taken, and it
  // allocates no GPU textures until something draws it.
  const { packedArray, numSplats, splatEncoding } = await new PackedSplats({
    fileBytes: input,
    fileName: name,
  }).initialized;
  if (!packedArray) {
    throw new Error(`Spark decoded no splats from ${name}`);
  }
  const { count, bounds } = scanPackedBounds(packedArray, numSplats);
  if (count < numSplats) {
    console.warn(`3DView: dropped ${numSplats - count} splat(s) with non-finite centers`);
  }
  return {
    packed: packedArray,
    packedCount: numSplats,
    encoding: splatEncoding,
    count,
    bounds,
    values,
  };
}

/** Materialize (and cache) the CPU-side Gaussian arrays for ellipsoids, points, or physics. */
export function unpackSplatCloud(cloud: SplatCloud): UnpackedSplats {
  if (cloud.unpacked) {
    return cloud.unpacked;
  }
  if (cloud.material) {
    cloud.unpacked = unpackExtSplats(cloud.material);
    return cloud.unpacked;
  }
  if (cloud.packed && cloud.encoding) {
    cloud.unpacked = unpackPackedSplats(cloud.packed, cloud.packedCount, cloud.encoding);
    return cloud.unpacked;
  }
  throw new Error("SplatCloud has neither packed nor material data to unpack");
}

function finishBounds(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number
): Bounds {
  return Number.isFinite(minX)
    ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
    : { min: [-1, -1, -1], max: [1, 1, 1] };
}

/** The bounds of the finite centers, compared as the half floats they are: only the six found are decoded. */
function scanPackedBounds(packed: Uint32Array, numSplats: number): { count: number; bounds: Bounds } {
  // A half's bits in the order of its values: those of a negative one count down.
  const inOrder = (half: number) => (half & 0x8000 ? -(half & 0x7fff) : half);
  const infinite = 0x7c00; // and NaN
  let minX = infinite, minY = infinite, minZ = infinite;
  let maxX = -infinite, maxY = -infinite, maxZ = -infinite;
  let count = 0;
  for (let i = 0; i < numSplats; i++) {
    const xy = packed[i * 4 + 1];
    const x = inOrder(xy & 0xffff), y = inOrder(xy >>> 16), z = inOrder(packed[i * 4 + 2] & 0xffff);
    if (Math.abs(x) >= infinite || Math.abs(y) >= infinite || Math.abs(z) >= infinite) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    count++;
  }
  const decode = (order: number) => Encoding.decodeHalf(order < 0 ? -order | 0x8000 : order);
  return { count, bounds: finishBounds(decode(minX), decode(minY), decode(minZ), decode(maxX), decode(maxY), decode(maxZ)) };
}

function unpackPackedSplats(
  packedArray: Uint32Array,
  numSplats: number,
  splatEncoding: SplatEncoding
): UnpackedSplats {
  const centers = new Float32Array(numSplats * 3);
  const colors = new Uint8Array(numSplats * 3);
  const scales = new Float32Array(numSplats * 3);
  const quats = new Float32Array(numSplats * 4);
  const opacities = new Float32Array(numSplats);
  const rows = new Uint32Array(numSplats);
  let n = 0;
  for (let i = 0; i < numSplats; i++) {
    const s = unpackSplat(packedArray, i, splatEncoding); // reused output object; copy immediately
    const { x, y, z } = s.center;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }
    centers[n * 3] = x;
    centers[n * 3 + 1] = y;
    centers[n * 3 + 2] = z;
    colors[n * 3] = to255(s.color.r);
    colors[n * 3 + 1] = to255(s.color.g);
    colors[n * 3 + 2] = to255(s.color.b);
    scales[n * 3] = s.scales.x;
    scales[n * 3 + 1] = s.scales.y;
    scales[n * 3 + 2] = s.scales.z;
    quats[n * 4] = s.quaternion.x;
    quats[n * 4 + 1] = s.quaternion.y;
    quats[n * 4 + 2] = s.quaternion.z;
    quats[n * 4 + 3] = s.quaternion.w;
    opacities[n] = s.opacity;
    rows[n] = i;
    n++;
  }
  return {
    count: n,
    centers: trim(centers, n * 3),
    colors: trim(colors, n * 3),
    scales: trim(scales, n * 3),
    quats: trim(quats, n * 4),
    opacities: trim(opacities, n),
    rows: n < numSplats ? rows.slice(0, n) : undefined,
  };
}

function unpackExtSplats(material: ArrayData): UnpackedSplats {
  const bundle = material.bundles.extSplats as ExtSplats;
  const numSplats = material.count;
  const centers = new Float32Array(numSplats * 3);
  const colors = new Uint8Array(numSplats * 3);
  const scales = new Float32Array(numSplats * 3);
  const quats = new Float32Array(numSplats * 4);
  const opacities = new Float32Array(numSplats);
  const rows = new Uint32Array(numSplats);
  const s = Splats.makeSplat();
  let n = 0;
  for (let i = 0; i < numSplats; i++) {
    Splats.load(bundle, i, s);
    const { x, y, z } = s.center;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }
    centers[n * 3] = x;
    centers[n * 3 + 1] = y;
    centers[n * 3 + 2] = z;
    colors[n * 3] = to255(s.rgb.r);
    colors[n * 3 + 1] = to255(s.rgb.g);
    colors[n * 3 + 2] = to255(s.rgb.b);
    scales[n * 3] = s.scales.x;
    scales[n * 3 + 1] = s.scales.y;
    scales[n * 3 + 2] = s.scales.z;
    quats[n * 4] = s.quaternion.x;
    quats[n * 4 + 1] = s.quaternion.y;
    quats[n * 4 + 2] = s.quaternion.z;
    quats[n * 4 + 3] = s.quaternion.w;
    opacities[n] = s.opacity;
    rows[n] = i;
    n++;
  }
  return {
    count: n,
    centers: trim(centers, n * 3),
    colors: trim(colors, n * 3),
    scales: trim(scales, n * 3),
    quats: trim(quats, n * 4),
    opacities: trim(opacities, n),
    rows: n < numSplats ? rows.slice(0, n) : undefined,
  };
}

/** Shrink an over-allocated array to `length`, without copying when it already fits
 *  — the usual case, and these arrays run to hundreds of MB on a big cloud. */
function trim<T extends Float32Array | Uint8Array>(array: T, length: number): T {
  return array.length === length ? array : (array.slice(0, length) as T);
}

/** Build the renderable object for a decoded cloud in the requested mode. */
export function buildSplatObject(cloud: SplatCloud, mode: SplatRenderMode): THREE.Object3D {
  if (mode === "splatting") {
    return cloud.material
      ? new SplatObject(cloud.material)
      : new SplatObject(cloud.packed!, cloud.packedCount, cloud.encoding!);
  }
  return mode === "ellipsoids" ? buildSplatEllipsoids(cloud) : buildSplatPoints(cloud);
}

/** How many splats a splatExtent is measured on. */
const EXTENT_SAMPLES = 1024;

const quantile = (sorted: number[], q: number) => sorted[Math.round(q * (sorted.length - 1))];

/**
 * The box the bulk of some centres fill, given their x, y and z (sorted here). Real captures trail
 * a few far splats (a room of ±2 with bounds of 60), and a shadow map stretched over those has no
 * detail left, so it is the middle 90% of each axis, grown by half its length each way: all of a
 * compact object, and a scene's centre.
 */
export function bulkBox(axes: number[][]): THREE.Box3 {
  const box = new THREE.Box3();
  if (axes[0].length === 0) {
    return box;
  }
  axes.forEach((values, axis) => {
    values.sort((a, b) => a - b);
    const [lo, hi] = [quantile(values, 0.05), quantile(values, 0.95)];
    const grow = (hi - lo) / 2;
    const margin = grow / 10; // a sample misses the very ends
    box.min.setComponent(axis, Math.max(lo - grow, quantile(values, 0) - margin));
    box.max.setComponent(axis, Math.min(hi + grow, quantile(values, 1) + margin));
  });
  return box;
}

/** bulkBox of a splat object's visible splats (of those from `start` on, before `end`), in its own frame, measured on a sample. */
export function splatExtent(data: ArrayData, start = 0, end = data.count): THREE.Box3 {
  const { bundle } = Splats.get(data);
  const splat = Splats.makeSplat();
  const axes: number[][] = [[], [], []];
  const stride = Math.max(1, Math.floor((end - start) / EXTENT_SAMPLES));
  for (let i = start; i < end; i += stride) {
    const { center: c, opacity } = Splats.load(bundle, i, splat);
    if (opacity > 0 && Number.isFinite(c.x + c.y + c.z)) {
      [c.x, c.y, c.z].forEach((v, axis) => axes[axis].push(v));
    }
  }
  return bulkBox(axes);
}

/**
 * The real thing: a splat object, drawn by the Viewer's Radix renderer (see
 * `splatDrawer.ts`) with a per-viewpoint sort and proper alpha falloff.
 *
 * It holds the packed buffer as Radix array data and nothing else. Radix's packed
 * layout is Spark's byte for byte, so the decoded buffer is adopted as-is and
 * switching into this mode neither re-fetches nor re-parses the file. No GPU state
 * lives here: the drawer uploads `data` the first time it draws this, and again
 * whenever `version` moves. It gathers the visible splat objects from the scene
 * before each frame and draws each through its own `matrixWorld`, so the Scene
 * list's show/hide and the per-item transform apply to splats like anything else.
 *
 * The buffer is taken by reference, not copied: a lone asset passes its cloud's own
 * array, while a sequence passes a buffer of its own that it writes each frame into
 * (see `swapSplatCloud`).
 */
export class SplatObject extends THREE.Object3D {
  /** Bumped whenever the buffer is rewritten in place, so the drawer re-uploads it. */
  version = 0;
  readonly data: ArrayData;
  /** Its splats carry a material (a decoded cloud's `material`), so the drawer lights them. */
  readonly lit: boolean;
  /** Opt-in relighting for plain packed 3DGS (`!lit`), using each Gaussian's thinnest axis as its normal. */
  relight = false;
  /** Diffuse wrap (translucency) for this lit/relit splat object (0 = none). Read per-object in bind(). */
  wrap = 0;
  /** Its roughness and metalness as setMaterial gives them, null at their defaults: of a lit object, what
   *  the file's are multiplied by (1, 1); of a relit one, its own (1, 0). Read as `wrap` is. */
  roughness: number | null = null;
  metalness: number | null = null;

  /** The parts that it moves in, each of whose splats are in that part's frame; none: they are all in its own. */
  parts?: SplatParts;

  constructor(packed: Uint32Array, count: number, encoding: SplatEncoding);
  constructor(material: ArrayData);
  constructor(source: Uint32Array | ArrayData, count = 0, encoding?: SplatEncoding) {
    super();
    this.lit = source instanceof ArrayData;
    if (source instanceof ArrayData) {
      this.data = source;
      return;
    }
    const packed = source;
    this.data = new ArrayData({ count, capacity: packed.length / 4 });
    this.data.addBundle("splats", Splats.PACKED, {
      data: { packed: packed as Uint32Array<ArrayBuffer> },
      meta: { encoding: radixEncoding(encoding!) },
    });
  }

  private measured?: { boxes: THREE.Box3[]; version: number };

  /** Where the bulk of its splats is, of the frame it holds now: a box for all of them, or for each part that shows, and what
   *  places that. */
  get extents(): { box: THREE.Box3; of: THREE.Object3D }[] {
    const { data, parts } = this;
    if (this.measured?.version !== this.version) {
      const boxes = parts ? parts.nodes.map((_, i) => splatExtent(data, parts.starts[i], parts.starts[i + 1])) : [splatExtent(data)];
      this.measured = { boxes, version: this.version };
    }
    return this.measured!.boxes.map((box, i) => ({ box, of: parts?.nodes[i] ?? this })).filter(({ of }) => of === this || of.visible);
  }

  /** The packed buffer the drawer uploads. */
  get packed(): Uint32Array {
    return this.data.bundles.splats.channels.packed.data as Uint32Array;
  }
}

/** The part of Spark's encoding a packed buffer is quantized with; Radix reads the
 *  same four ranges (the rest are Spark's spherical-harmonic and LoD settings). */
function radixEncoding({ rgbMin, rgbMax, lnScaleMin, lnScaleMax }: SplatEncoding) {
  return { rgbMin, rgbMax, lnScaleMin, lnScaleMax };
}

/**
 * Redraw an existing splat object from another frame of the same capture, in place.
 * True when it took; false when the object isn't a splat object (the ellipsoid and
 * point modes build their own geometry), either is lit (a material's frames are
 * rebuilt, each drawing its own decoded arrays), or the frame's layout differs, and
 * the caller must rebuild instead.
 *
 * The point is what it avoids. A fresh object per frame changes the set the drawer
 * hands Radix, which then uploads new GPU arrays and, on the WebGL2 backend, keeps
 * showing the previous set until a worker sort for the new one lands — a slideshow.
 * Rewriting the same object keeps the set and its GPU arrays: the frame is uploaded
 * into them and shown at once, and the re-sort follows behind it (one frame of
 * slightly stale ordering, imperceptible when consecutive frames are the same
 * Gaussians in motion). Written INTO the object's own buffer, which is why it must
 * own one (`AssetLayer.buildFrameObject`) — each frame's decoded array stays intact.
 */
export function swapSplatCloud(object: THREE.Object3D | undefined, cloud: SplatCloud): boolean {
  if (!(object instanceof SplatObject) || object.lit || cloud.material || !cloud.packed || !cloud.encoding) {
    return false;
  }
  const packed = object.packed;
  const usedWords = Math.min(cloud.packed.length, cloud.packedCount * 4);
  if (usedWords > packed.length || cloud.packedCount > object.data.count) {
    return false;
  }
  packed.set(cloud.packed.subarray(0, usedWords));
  if (usedWords < packed.length) {
    // Zero-fill trailing slots so variable-count frames hide extra splats (alpha = 0).
    packed.fill(0, usedWords);
  }
  object.data.bundles.splats.meta.encoding = radixEncoding(cloud.encoding);
  object.version++;
  return true;
}

/** Whether two decoded frames can be swapped for one another on the same mesh:
 *  both are plain packed 3DGS clouds (variable Gaussian counts are supported by
 *  sizing the shared buffer to the sequence's maximum and zero-filling tails). */
export function sameSplatLayout(a: SplatCloud, b: SplatCloud): boolean {
  return Boolean(a.packed && b.packed && !a.material && !b.material);
}

/** The cloud's centers as a colored `PointCloud` — base color only, no covariance.
 *  3DGS clouds have no per-point size of their own, so they start at the shared
 *  default and follow the "Point size" slider from there, like any other cloud. */
function buildSplatPoints(cloud: SplatCloud): PointCloud {
  const { centers, colors, rows } = unpackSplatCloud(cloud);
  const points = buildColoredPoints(centers, colors, cloud.bounds, DEFAULT_POINT_SIZE);
  points.userData.rows = rows;
  return points;
}

/**
 * Each Gaussian as a solid oriented ellipsoid, in one `THREE.InstancedMesh` (a
 * single draw call). Lit like any mesh, so the global Shaded / Wireframe toggles
 * apply to it through the AssetLayer's usual shading pairs.
 *
 * Geometry-bound rather than fill-bound: the icosphere's tessellation drops as the
 * Gaussian count rises, and `selectEllipsoids` caps how many are drawn at all.
 */
function buildSplatEllipsoids(cloud: SplatCloud): THREE.InstancedMesh {
  const unpacked = unpackSplatCloud(cloud);
  const indices = selectEllipsoids(unpacked);
  const n = indices.length;
  const geometry = ellipsoidGeometry(ellipsoidDetail(n));
  // Matte, but Standard rather than Lambert, which no environment lights: the ambient light is one.
  const material = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  const mesh = new THREE.InstancedMesh(geometry, material, n);
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage); // built once, never animated
  mesh.userData.rows = unpacked.rows ? indices.map((i) => unpacked.rows![i]) : indices; // of the file's (carry.ts)

  const matrix = new THREE.Matrix4();
  const center = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const color = new THREE.Color();
  let maxRadius = 0;
  for (let i = 0; i < n; i++) {
    const s = indices[i];
    center.set(unpacked.centers[s * 3], unpacked.centers[s * 3 + 1], unpacked.centers[s * 3 + 2]);
    quat.set(
      unpacked.quats[s * 4],
      unpacked.quats[s * 4 + 1],
      unpacked.quats[s * 4 + 2],
      unpacked.quats[s * 4 + 3]
    );
    scale.set(
      unpacked.scales[s * 3] * ELLIPSOID_SIGMA,
      unpacked.scales[s * 3 + 1] * ELLIPSOID_SIGMA,
      unpacked.scales[s * 3 + 2] * ELLIPSOID_SIGMA
    );
    maxRadius = Math.max(maxRadius, scale.x, scale.y, scale.z);
    mesh.setMatrixAt(i, matrix.compose(center, quat, scale));
    // sRGB-encoded rgb, decoded to linear as the points path does for vertex colors.
    color.setRGB(
      unpacked.colors[s * 3] / 255,
      unpacked.colors[s * 3 + 1] / 255,
      unpacked.colors[s * 3 + 2] / 255,
      THREE.SRGBColorSpace
    );
    mesh.setColorAt(i, color);
  }
  // Preset from the centers' AABB (grown by the largest ellipsoid) so Three doesn't
  // rescan every instance matrix on first render.
  mesh.boundingSphere = sphereFromBounds(cloud.bounds, maxRadius);
  const sample = Array.from({ length: Math.min(n, EXTENT_SAMPLES) }, (_, k) => indices[Math.floor((k * n) / Math.min(n, EXTENT_SAMPLES))]);
  mesh.userData.extent = bulkBox([0, 1, 2].map((axis) => sample.map((i) => unpacked.centers[3 * i + axis]))); // for shadow maps
  return mesh;
}

/**
 * The instanced unit sphere. Indexed and attribute-minimal, because every saved
 * vertex is multiplied by the instance count: dropping the unused UVs and welding
 * the duplicate corners takes detail 0 from 60 vertices to 12 (the same 20
 * triangles). `IcosahedronGeometry` hands us flat per-face normals at detail 0,
 * which would block the weld — but on a unit sphere the smooth normal *is* the
 * position, so we substitute that first (and get rounder ellipsoids for free).
 */
function ellipsoidGeometry(detail: number): THREE.BufferGeometry {
  const geometry = new THREE.IcosahedronGeometry(1, detail);
  geometry.deleteAttribute("uv"); // no maps on these materials
  geometry.setAttribute("normal", geometry.getAttribute("position").clone());
  return mergeVertices(geometry);
}

/**
 * Which Gaussians to draw as ellipsoids: those above `MIN_OPACITY`, and — if that
 * still exceeds `MAX_ELLIPSOIDS` — only the most visually significant of them
 * (opacity × ellipsoid volume). Both cuts are logged rather than applied silently.
 */
function selectEllipsoids(cloud: UnpackedSplats): Uint32Array {
  const kept = new Uint32Array(cloud.count);
  let keptCount = 0;
  for (let i = 0; i < cloud.count; i++) {
    if (cloud.opacities[i] >= MIN_OPACITY) {
      kept[keptCount++] = i;
    }
  }
  if (keptCount < cloud.count) {
    console.warn(
      `3DView: ${cloud.count - keptCount} splat(s) below opacity ${MIN_OPACITY} not drawn as ellipsoids`
    );
  }
  if (keptCount <= MAX_ELLIPSOIDS) {
    return kept.subarray(0, keptCount);
  }
  // Over budget: keep the top-MAX_ELLIPSOIDS by significance. Find the cutoff by
  // sorting the significance values (a native typed-array sort) rather than the
  // indices, then take splats at or above it — ties may fill the budget early.
  const significance = new Float32Array(keptCount);
  for (let i = 0; i < keptCount; i++) {
    significance[i] = splatSignificance(cloud, kept[i]);
  }
  const cutoff = significance.slice().sort()[keptCount - MAX_ELLIPSOIDS];
  const selected = new Uint32Array(MAX_ELLIPSOIDS);
  let n = 0;
  for (let i = 0; i < keptCount && n < MAX_ELLIPSOIDS; i++) {
    if (significance[i] >= cutoff) {
      selected[n++] = kept[i];
    }
  }
  console.warn(
    `3DView: ellipsoid budget ${MAX_ELLIPSOIDS} — drawing the ${n} most significant of ${keptCount} splat(s)`
  );
  return selected.subarray(0, n);
}

/** How much a Gaussian contributes on screen: opacity × ellipsoid volume (∝ σx·σy·σz). */
function splatSignificance(cloud: UnpackedSplats, i: number): number {
  return (
    cloud.opacities[i] * cloud.scales[i * 3] * cloud.scales[i * 3 + 1] * cloud.scales[i * 3 + 2]
  );
}

/** Icosphere tessellation, chosen against the splat count: an IcosahedronGeometry
 *  of detail d has 20·(d+1)² triangles — 180 / 80 / 20 here. */
function ellipsoidDetail(count: number): number {
  if (count <= 20_000) {
    return 2;
  }
  return count <= 150_000 ? 1 : 0;
}

function to255(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}
