// Voxel grids: read as NumPy writes them (the files are make_fixture.py's), and drawn as their outer faces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { readNpy, readNpz, type NpyArray } from "../src/webview/npz";
import { decodeVoxels, isVoxelGrid, voxelGeometry } from "../src/webview/voxels";

const bytes = (name: string) => new Uint8Array(readFileSync(join(__dirname, "../../test/fixtures/voxels", name)));
const lone = (name: string) => new Map([["array", readNpy(bytes(name))]]);
const array = (shape: number[], data: NpyArray["data"], dtype: string): NpyArray => ({ shape, data, dtype });
const ints = (shape: number[], values: number[]) => array(shape, Int32Array.from(values), "i4");
const grid = (arrays: Record<string, NpyArray>) => decodeVoxels(new Map(Object.entries(arrays)));
const faces = (g: ReturnType<typeof grid>) => voxelGeometry(g).index!.count / 6;

test("the same grid comes out of every way NumPy saves it", async () => {
  const dense = decodeVoxels(lone("dense.npy"));
  assert.ok(dense.cells.length > 60);
  for (const arrays of [lone("argwhere.npy"), lone("labelled.npy"), await readNpz(bytes("trellis.npz"))]) {
    assert.ok(isVoxelGrid(arrays));
    assert.deepEqual(decodeVoxels(arrays).cells, dense.cells);
  }
  assert.deepEqual(decodeVoxels(lone("labelled.npy")).colors, dense.colors, "a class has one colour, in either form");
  assert.ok(voxelGeometry(decodeVoxels(lone("labelled.npy"))).hasAttribute("_label"), "and is a value to colour it by");
  assert.equal(decodeVoxels(lone("argwhere.npy")).colors, undefined);
});

test("half floats and Fortran order are read as the numbers they are", async () => {
  const { data } = (await readNpz(bytes("trellis.npz"))).get("patchtokens")!;
  assert.equal(data[0], -2);
  assert.equal(data.at(-1), 2);
  assert.ok(Math.abs((data[1] as number) - (-2 + 4 / (data.length - 1))) < 2e-3);
});

test("only outer faces are drawn, looking outward, and each once", () => {
  assert.equal(faces(grid({ voxels: ints([1, 1, 1], [1]) })), 6);
  assert.equal(faces(grid({ voxels: ints([2, 1, 1], [1, 1]) })), 10);
  assert.equal(faces(grid({ voxels: ints([3, 3, 3], Array(27).fill(1)) })), 54);
  assert.equal(faces(grid({ coords: ints([3, 3], [0, 0, 0, 0, 0, 0, 1, 1, 0]) })), 12, "a cell given twice is one");
  assert.equal(faces(grid({ coords: ints([2, 3], [-5, 0, 0, 90000, 90000, 90000]) })), 12, "few cells, far apart");

  const g = voxelGeometry(grid({ voxels: ints([1, 1, 1], [1]) }));
  const at = (name: string, i: number) => new THREE.Vector3().fromBufferAttribute(g.getAttribute(name) as THREE.BufferAttribute, g.index!.getX(i));
  for (let i = 0; i < g.index!.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at("position", i + k));
    const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    assert.ok(normal.distanceTo(at("normal", i)) < 1e-6);
    assert.ok(a.clone().subScalar(0.5).dot(normal) > 0);
  }
});

test("cells are placed by voxel_size and origin", () => {
  const f = (values: number[]) => array([values.length], Float64Array.from(values), "f8");
  const g = voxelGeometry(grid({ coords: ints([1, 3], [2, 0, 1]), voxel_size: f([0.5, 1, 2]), origin: f([10, 0, -1]) }));
  g.computeBoundingBox();
  assert.deepEqual([g.boundingBox!.min.toArray(), g.boundingBox!.max.toArray()], [[11, 0, 1], [11.5, 1, 3]]);
  assert.throws(() => grid({ voxels: ints([1, 1, 1], [1]), voxel_size: f([0]) }), /voxel_size/);
});

test("colours are bytes or fractions, one per voxel", () => {
  const voxels = ints([1, 1, 2], [0, 1]);
  assert.deepEqual([...grid({ voxels, colors: ints([1, 1, 2, 3], [9, 9, 9, 255, 128, 0]) }).colors!], [255, 128, 0]);
  const floats = array([1, 4], Float32Array.from([1, 0.5, 0, 1]), "f4");
  assert.deepEqual([...grid({ coords: ints([1, 3], [0, 0, 0]), colors: floats }).colors!], [255, 128, 0]);
  assert.throws(() => grid({ voxels, colors: floats }), /colors is \(1, 1, 2, 3\)/);
});

test("what is empty: 0, half a probability, a value named, Occ3D's 17", () => {
  const cells = (arrays: Record<string, NpyArray>) => grid(arrays).cells.length / 3;
  assert.equal(cells({ occupancy: array([1, 1, 3], Float32Array.from([0.2, 0.5, 0.9]), "f4") }), 1);
  assert.equal(cells({ voxels: ints([1, 1, 3], [0, 255, 7]), empty: ints([], [255]) }), 2);
  assert.equal(cells({ semantics: ints([1, 1, 3], [0, 17, 7]), mask_lidar: ints([1, 1, 3], [1, 1, 1]) }), 2);
  assert.throws(() => cells({ voxels: ints([1, 1, 2], [0, 0]) }), /No occupied voxel/);
});

test("a batch index is no coordinate", () => {
  assert.deepEqual([...grid({ coords: ints([2, 4], [0, 1, 2, 3, 0, 4, 5, 6]) }).cells], [1, 2, 3, 4, 5, 6]);
});

test("what is no voxel grid is left alone", () => {
  const is = (arrays: Record<string, NpyArray>) => isVoxelGrid(new Map(Object.entries(arrays)));
  const tracks = array([2, 5, 3], new Float32Array(30), "f4");
  assert.ok(!is({ array: tracks }));
  assert.ok(!is({ obj_xyz: tracks, frames: ints([2], [0, 1]) }));
  assert.ok(!is({ array: array([4, 4, 3], new Uint8Array(48), "u1") }), "an image");
  assert.ok(!is({ vertices: array([3, 3], new Float32Array(9), "f4"), faces: ints([1, 3], [0, 1, 2]) }), "a mesh");
});
