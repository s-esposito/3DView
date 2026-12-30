// Voxel grids: a NumPy file (.npz, or a bare .npy) that says which cells of a grid are occupied, drawn as cubes.
//
// The arrays, by name:
//   voxels        (X, Y, Z)     dense: occupied where not 0 (a float: over 0.5)
//   coords        (N, 3)        or sparse: the integer cell of each voxel
//   colors        (X, Y, Z, 3) / (N, 3)   optional: 0-255, or floats of 0-1; a fourth value (alpha) is not read
//   labels        (N,)          optional: a class per voxel of a sparse grid, a colour each. A dense grid of integers
//                               holds its own
//   voxel_size    ()  or (3,)   optional: a cell's edge, 1
//   origin        (3,)          optional: the corner of cell (0, 0, 0), at 0
//   empty         ()            optional: the value of an empty cell, 0
// What tools write is read as it is: `occupancy` and `semantics` (Occ3D-nuScenes: 17 is free) for `voxels`, `indices`
// (TRELLIS) for `coords`, either shape under any of these names, and any name where it is the file's one array
// (np.save). Four columns are x, y, z, label (SurroundOcc), or a batch index and the three (a sparse tensor's: all 0).
//
// Drawn as one mesh of the faces between an occupied cell and an empty one; so a solid grid costs its surface.
import * as THREE from "three";
import { classColor } from "./dataColors";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { abs, materialColor, normalWorldGeometry, vec3 } from "three/tsl";
import type { Bounds } from "../shared/messages";
import { srgbBytesToLinear } from "./builders";
import type { NpyArray } from "./npz";

type V3 = [number, number, number];

export interface VoxelGrid {
  /** The occupied cells, x y z each, no two the same. */
  cells: Int32Array;
  /** sRGB, three bytes a voxel; undefined: it has none. */
  colors?: Uint8Array;
  /** Each voxel's class; undefined: the file has none. */
  labels?: Int32Array;
  size: V3;
  origin: V3;
}

/** Faces drawn at most: 600 MB on the GPU, and as many in the page while it is built. */
const MAX_FACES = 4_000_000;

const NAMES = ["voxels", "occupancy", "semantics", "coords", "indices"];

const isDense = (a?: NpyArray): boolean => a?.shape.length === 3 && typeof a.data[0] !== "string";
const isInteger = (a: NpyArray) => /^([iu]\d|b1)$/.test(a.dtype);
const isSparse = (a?: NpyArray): boolean =>
  a?.shape.length === 2 && (a.shape[1] === 3 || a.shape[1] === 4) && isInteger(a) && a.dtype !== "b1";

/** The array that says which cells are occupied, if this is a voxel grid. A lone (n, n, 3) of no telling name is none:
 *  point tracks, or an image. */
function source(arrays: Map<string, NpyArray>): { name: string; array: NpyArray; dense: boolean } | undefined {
  const [lone] = arrays.size === 1 ? arrays.keys() : [];
  for (const name of [...NAMES, lone]) {
    const array = arrays.get(name)!;
    if (isSparse(array)) return { name, array, dense: false };
    if (isDense(array) && (name !== lone || NAMES.includes(name) || array.shape[2] > 4)) return { name, array, dense: true };
  }
  return undefined;
}

export function isVoxelGrid(arrays: Map<string, NpyArray>): boolean {
  return source(arrays) !== undefined;
}

export function decodeVoxels(arrays: Map<string, NpyArray>): VoxelGrid {
  const { name, array, dense } = source(arrays)!;
  const size = numbers(arrays, "voxel_size") ?? [1];
  if (![1, 3].includes(size.length) || !size.every((s) => s > 0)) throw new Error("voxel_size is one positive number, or three");
  const origin = numbers(arrays, "origin") ?? [0, 0, 0];
  if (origin.length !== 3) throw new Error("origin is three numbers");
  // Occ3D's files name no empty value, and hold these masks beside `semantics`.
  const occ3d = name === "semantics" && (arrays.has("mask_lidar") || arrays.has("mask_camera"));
  const empty = numbers(arrays, "empty")?.[0] ?? (occ3d ? 17 : 0);

  const { cells, rows, labels } = dense ? denseCells(array, empty) : sparseCells(array, arrays.get("labels"), empty);
  if (rows.length === 0) throw new Error(`No occupied voxel in ${name} (${array.shape.join(", ")})`);
  return {
    cells,
    colors: colorsOf(arrays.get("colors"), array, dense, rows) ?? labelColors(labels),
    labels,
    size: (size.length === 3 ? size : [size[0], size[0], size[0]]) as V3,
    origin: origin as V3,
  };
}

/** A small array's numbers (a scalar's one). */
function numbers(arrays: Map<string, NpyArray>, name: string): number[] | undefined {
  const a = arrays.get(name);
  if (!a) return undefined;
  const out = Array.from(a.data as ArrayLike<number | bigint>, Number);
  if (out.length === 0 || !out.every(Number.isFinite)) throw new Error(`${name} holds no numbers`);
  return out;
}

/** The occupied cells, each one's place in the file's arrays (`rows`), and its class where there are any. */
interface Cells {
  cells: Int32Array;
  rows: Uint32Array;
  labels?: Int32Array;
}

function denseCells(array: NpyArray, empty: number): Cells {
  const [nx, ny, nz] = array.shape;
  const float = /^f/.test(array.dtype);
  const data = (array.data instanceof BigInt64Array ? Int32Array.from(array.data, Number) : array.data) as ArrayLike<number>;
  let n = 0;
  for (let i = 0; i < data.length; i++) if (float ? data[i] > 0.5 : data[i] !== empty) n++;
  const cells = new Int32Array(3 * n), rows = new Uint32Array(n);
  for (let x = 0, i = 0, k = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) {
      for (let z = 0; z < nz; z++, i++) {
        if (float ? !(data[i] > 0.5) : data[i] === empty) continue;
        cells[3 * k] = x;
        cells[3 * k + 1] = y;
        cells[3 * k + 2] = z;
        rows[k++] = i;
      }
    }
  }
  return { cells, rows, labels: float || array.dtype === "b1" ? undefined : Int32Array.from(rows, (i) => data[i]) };
}

function sparseCells(array: NpyArray, named: NpyArray | undefined, empty: number): Cells {
  const [count, columns] = array.shape;
  const data = array.data as ArrayLike<number | bigint>;
  const at = (row: number, column: number) => Number(data[row * columns + column]);
  let batched = columns === 4;
  for (let i = 0; batched && i < count; i++) batched = at(i, 0) === 0;
  const first = batched ? 1 : 0;
  if (named && named.data.length !== count) throw new Error(`labels has ${named.data.length} values for ${count} voxels`);
  const label = named ? (i: number) => Number(named.data[i]) : columns === 4 && !batched ? (i: number) => at(i, 3) : undefined;

  const cells = new Int32Array(3 * count), rows = new Uint32Array(count);
  for (let i = 0; i < count; i++) for (let a = 0; a < 3; a++) cells[3 * i + a] = at(i, first + a);
  const box = boxOf(cells), taken = cellSet(box);
  let n = 0;
  for (let i = 0; i < count; i++) {
    const key = keyOf(box, cells, i);
    if (label?.(i) === empty || taken.has(key)) continue; // or the same cell twice
    taken.add(key);
    cells.copyWithin(3 * n, 3 * i, 3 * i + 3);
    rows[n++] = i;
  }
  const kept = rows.subarray(0, n);
  return { cells: cells.subarray(0, 3 * n), rows: kept, labels: label && Int32Array.from(kept, label) };
}

function colorsOf(colors: NpyArray | undefined, array: NpyArray, dense: boolean, rows: Uint32Array): Uint8Array | undefined {
  if (!colors) return undefined;
  const cells = dense ? array.shape : array.shape.slice(0, 1), channels = colors.shape.at(-1)!;
  if (colors.shape.length !== cells.length + 1 || cells.some((n, i) => colors.shape[i] !== n) || (channels !== 3 && channels !== 4)) {
    throw new Error(`colors is (${[...cells, 3].join(", ")}) for this grid, not (${colors.shape.join(", ")})`);
  }
  const data = colors.data as ArrayLike<number | bigint>, scale = /^f/.test(colors.dtype) ? 255 : 1;
  const out = new Uint8ClampedArray(3 * rows.length);
  rows.forEach((row, k) => {
    for (let c = 0; c < 3; c++) out[3 * k + c] = Number(data[row * channels + c]) * scale;
  });
  return new Uint8Array(out.buffer);
}

/** A colour per class, the same for a class in every file; none for a grid of one class: it is as good as without. */
function labelColors(labels: Int32Array | undefined): Uint8Array | undefined {
  if (!labels || labels.every((l) => l === labels[0])) return undefined;
  const colors = new Map<number, number[]>();
  const out = new Uint8Array(3 * labels.length);
  let label = NaN, rgb: number[] | undefined;
  for (let k = 0; k < labels.length; k++) {
    if (labels[k] !== label) rgb = colors.get((label = labels[k])); // most have their neighbour's
    if (!rgb) colors.set(label, (rgb = classColor(label).map((v) => Math.round(255 * v))));
    out.set(rgb, 3 * k);
  }
  return out;
}

/** The cells a grid spans, with a margin of one, so that a neighbour of a cell has a key of its own. */
interface Box {
  min: V3;
  dims: V3;
}

function boxOf(cells: Int32Array): Box {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < cells.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = cells[i + a];
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  }
  return { min: min.map((v) => v - 1) as V3, dims: max.map((v, a) => v - min[a] + 3) as V3 };
}

const keyOf = ({ min, dims }: Box, cells: Int32Array, i: number) =>
  ((cells[3 * i] - min[0]) * dims[1] + (cells[3 * i + 1] - min[1])) * dims[2] + (cells[3 * i + 2] - min[2]);

/** A set of a box's cells: a byte each, or where that would be a lot (few cells far apart), a Set. */
function cellSet({ dims }: Box): { has(key: number): boolean; add(key: number): unknown } {
  const volume = dims[0] * dims[1] * dims[2];
  if (!(volume <= 2 ** 27)) return new Set<number>();
  const bytes = new Uint8Array(volume);
  return { has: (key) => bytes[key] === 1, add: (key) => (bytes[key] = 1) };
}

/** A cube's faces: the way each looks, and its corners, counter-clockwise from outside. */
const FACES: readonly { normal: V3; corners: readonly V3[] }[] = [
  { normal: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { normal: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { normal: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  { normal: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { normal: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { normal: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
];

/** The grid's outer faces as one geometry: four vertices a face, as each has its own normal and colour. */
export function voxelGeometry({ cells, colors, labels, size, origin }: VoxelGrid): THREE.BufferGeometry {
  const count = cells.length / 3;
  const box = boxOf(cells), taken = cellSet(box);
  for (let i = 0; i < count; i++) taken.add(keyOf(box, cells, i));
  const steps = FACES.map(({ normal: [x, y, z] }) => (x * box.dims[1] + y) * box.dims[2] + z); // to the neighbour's key
  let faces = 0;
  for (let i = 0; i < count; i++) {
    const key = keyOf(box, cells, i);
    for (let f = 0; f < 6; f++) if (!taken.has(key + steps[f])) faces++;
  }
  if (faces > MAX_FACES) {
    throw new Error(`Too many voxels: ${faces.toLocaleString("en")} outer faces, of ${MAX_FACES.toLocaleString("en")} at most. Save a coarser grid`);
  }

  const positions = new Float32Array(12 * faces), normals = new Float32Array(12 * faces);
  const rgb = colors && new Uint8Array(12 * faces), label = labels && new Float32Array(4 * faces), index = new Uint32Array(6 * faces);
  let v = 0, at = 0;
  for (let i = 0; i < count; i++) {
    const key = keyOf(box, cells, i);
    for (let f = 0; f < 6; f++) {
      if (taken.has(key + steps[f])) continue;
      const { normal, corners } = FACES[f];
      for (const t of [0, 1, 2, 0, 2, 3]) index[at++] = v + t;
      for (const corner of corners) {
        for (let a = 0; a < 3; a++) {
          positions[3 * v + a] = origin[a] + (cells[3 * i + a] + corner[a]) * size[a];
          normals[3 * v + a] = normal[a];
          if (rgb) rgb[3 * v + a] = colors[3 * i + a];
        }
        if (label) label[v] = labels[i];
        v++;
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  if (rgb) geometry.setAttribute("color", new THREE.BufferAttribute(srgbBytesToLinear(rgb), 3, true));
  if (label) geometry.setAttribute("_label", new THREE.BufferAttribute(label, 1)); // as a glTF has a value of its own (carry.ts)
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

/** The grid as a mesh, in `fallbackColor` where it has no colours. */
export function buildVoxels(grid: VoxelGrid, fallbackColor: number): { object: THREE.Mesh; bounds: Bounds } {
  const geometry = voxelGeometry(grid);
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const material = new THREE.MeshStandardMaterial({
    vertexColors: !!grid.colors, color: grid.colors ? 0xffffff : fallbackColor, roughness: 1, metalness: 0,
  });
  return { object: new THREE.Mesh(geometry, material), bounds: { min: min.toArray(), max: max.toArray() } };
}

/** The material of a grid without lights: a cube's sides each a shade of the colour, or cells of one colour would be
 *  a flat shape. By the way a side looks in the scene, so the top is the lightest however the item is turned. */
export function unlitVoxels(lit: THREE.MeshStandardMaterial): THREE.MeshBasicMaterial {
  const material = new MeshBasicNodeMaterial({ color: lit.color.clone(), vertexColors: lit.vertexColors, wireframe: lit.wireframe });
  const n = abs(normalWorldGeometry);
  material.colorNode = materialColor.mul(n.mul(n).dot(vec3(0.72, 1, 0.5)));
  return material as unknown as THREE.MeshBasicMaterial;
}
