// Unit tests for the 3DGS render modes. Everything under test is CPU-side geometry
// (instance transforms, culling, budget), so it runs under plain `node --test` with
// no WebGL context. Decoding itself is Spark's job and needs a real file + WASM
// worker, so it is not covered here.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { Splats } from "@sparkjsdev/radix/core";
import type { ExtSplats } from "@sparkjsdev/radix/core";
import { PackedSplats } from "@sparkjsdev/spark";

import {
  decodeSplats,
  hasMaterial,
  readMaterial,
  buildSplatObject,
  swapSplatCloud,
  unpackSplatCloud,
  SplatObject,
  MAX_ELLIPSOIDS,
  SplatCloud,
} from "../src/webview/splats";
import { disposeObject, PointCloud } from "../src/webview/builders";

/** A synthetic cloud: splat i sits at (i, 2i, -i), rotated 90° about z, orange. */
function makeCloud(
  count: number,
  opacityAt: (i: number) => number,
  scaleAt: (i: number) => number
): SplatCloud {
  const centers = new Float32Array(count * 3);
  const colors = new Uint8Array(count * 3);
  const scales = new Float32Array(count * 3);
  const quats = new Float32Array(count * 4);
  const opacities = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    centers.set([i, 2 * i, -i], i * 3);
    colors.set([255, 128, 0], i * 3);
    scales.set([scaleAt(i), scaleAt(i) * 2, scaleAt(i) * 3], i * 3);
    quats.set([0, 0, Math.SQRT1_2, Math.SQRT1_2], i * 4);
    opacities[i] = opacityAt(i);
  }
  return {
    count,
    // Spark's packed buffer: not read by the modes below, but part of a cloud.
    packed: new Uint32Array(count * 4),
    packedCount: count,
    encoding: new PackedSplats().splatEncoding, // Spark's default
    unpacked: { count, centers, colors, scales, quats, opacities },
    bounds: { min: [0, 0, -(count - 1)], max: [count - 1, 2 * (count - 1), 0] },
  };
}

/** A cloud whose packed buffer is filled with `fill`, so a swap is visible. */
function packedCloud(rows: number, fill: number): SplatCloud {
  const count = rows * 2048;
  const cloud = makeCloud(1, () => 1, () => 0.1);
  cloud.packed = new Uint32Array(count * 4).fill(fill);
  cloud.packedCount = count;
  return cloud;
}

test("points mode draws every splat center", () => {
  const points = buildSplatObject(makeCloud(10, () => 1, () => 0.1), "points");
  assert.ok(points instanceof PointCloud);
  assert.equal(points.count, 10);
});

test("ellipsoid mode instances one oriented ellipsoid per splat", () => {
  const mesh = buildSplatObject(
    makeCloud(10, () => 1, () => 0.1),
    "ellipsoids"
  ) as THREE.InstancedMesh;
  assert.equal(mesh.isInstancedMesh, true);
  assert.equal(mesh.count, 10);

  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(3, matrix);
  matrix.decompose(position, quaternion, scale);
  assert.deepEqual(position.toArray(), [3, 6, -3]);
  // Radii are the per-axis σ at ELLIPSOID_SIGMA (2): 0.1/0.2/0.3 → 0.2/0.4/0.6.
  assert.ok(
    Math.abs(scale.x - 0.2) < 1e-6 && Math.abs(scale.y - 0.4) < 1e-6 && Math.abs(scale.z - 0.6) < 1e-6,
    `unexpected instance scale ${scale.toArray().join(",")}`
  );
  assert.ok(Math.abs(quaternion.z - Math.SQRT1_2) < 1e-6, "instance rotation not preserved");

  // Colors are sRGB bytes, decoded to Three's linear working space: 128 → ~0.216.
  const color = new THREE.Color();
  mesh.getColorAt(3, color);
  const g = new THREE.Color().setRGB(0, 128 / 255, 0, THREE.SRGBColorSpace).g;
  assert.ok(Math.abs(color.r - 1) < 1e-6 && Math.abs(color.g - g) < 1e-6 && color.b === 0);
  assert.ok(Math.abs(g - 0.2158605) < 1e-6, `unexpected linear value ${g}`);

  // Preset (not lazily rescanned per instance) and large enough to not cull the cloud.
  assert.ok(mesh.boundingSphere != null);
  assert.ok(
    mesh.boundingSphere.center.distanceTo(new THREE.Vector3(9, 18, 0)) <= mesh.boundingSphere.radius
  );
});

test("ellipsoid mode drops near-transparent splats", () => {
  const cloud = makeCloud(100, (i) => (i % 2 === 0 ? 0.9 : 0.01), () => 0.1);
  const mesh = buildSplatObject(cloud, "ellipsoids") as THREE.InstancedMesh;
  assert.equal(mesh.count, 50);
});

test("ellipsoid mode caps the count, keeping the most significant splats", () => {
  // Over budget, all opaque, with size growing by index — the largest must survive.
  const over = 100_000;
  const cloud = makeCloud(MAX_ELLIPSOIDS + over, () => 1, (i) => 1e-4 + i * 1e-9);
  const mesh = buildSplatObject(cloud, "ellipsoids") as THREE.InstancedMesh;
  assert.equal(mesh.count, MAX_ELLIPSOIDS);
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(0, matrix);
  // Centers encode the source index in x, so the first kept splat is the cutoff one:
  // everything below it (the smallest `over` splats) must have been dropped.
  assert.ok(
    new THREE.Vector3().setFromMatrixPosition(matrix).x >= over * 0.99,
    "budget kept low-significance splats"
  );
  // Tessellation drops with the count: detail 0 is 20 triangles, and the geometry
  // is welded down to the icosahedron's 12 shared vertices (60 unwelded) — the per-
  // instance vertex work is what this multiplies by 400k.
  assert.equal(mesh.geometry.getIndex()?.count, 60, "geometry should be indexed");
  assert.equal(mesh.geometry.getAttribute("position").count, 12);
  assert.equal(mesh.geometry.getAttribute("uv"), undefined, "UVs are unused ballast");
});

test("disposeObject frees an ellipsoid mesh's per-instance buffers", () => {
  const mesh = buildSplatObject(
    makeCloud(4, () => 1, () => 0.1),
    "ellipsoids"
  ) as THREE.InstancedMesh;
  let disposed = 0;
  mesh.addEventListener("dispose", () => disposed++);
  disposeObject(mesh);
  assert.equal(disposed, 1);
});

// --- swapping a sequence's frame under one mesh -----------------------------

test("swapping a frame writes into the object's buffer, not the frame's", () => {
  const a = packedCloud(1, 111);
  const b = packedCloud(1, 222);
  b.encoding = { ...b.encoding!, rgbMax: 4 }; // the decoder picks one per file
  // What AssetLayer hands the object: a buffer of its own, seeded with frame A.
  const buffer = a.packed!.slice();
  const object = new SplatObject(buffer, a.packedCount, a.encoding!);

  assert.equal(swapSplatCloud(object, b), true);
  assert.equal(buffer[0], 222, "the object now holds frame B");
  assert.equal(a.packed![0], 111, "frame A's decoded data is untouched");
  assert.equal(b.packed![0], 222, "and so is frame B's");
  assert.equal(object.packed, buffer, "still the object's own array");
  assert.equal(object.version, 1, "flagged for re-upload");
  const meta = object.data.bundles.splats.meta as { encoding: { rgbMax: number } };
  assert.equal(meta.encoding.rgbMax, 4, "and drawn under frame B's encoding");
});

test("a swap is refused when a frame exceeds the object's capacity, and pads shorter frames with zeros", () => {
  const small = packedCloud(1, 111);
  const large = packedCloud(3, 222);
  const smallObj = new SplatObject(small.packed!.slice(), small.packedCount, small.encoding!);
  assert.equal(swapSplatCloud(smallObj, large), false, "frame exceeds buffer capacity");
  assert.equal(swapSplatCloud(new THREE.Group(), small), false, "not a splat object");
  assert.equal(swapSplatCloud(undefined, small), false, "nothing to swap");

  // Variable-count 4DGS sequence: buffer sized to maxCount accepts shorter frames and zero-fills the tail.
  const maxBuf = large.packed!.slice();
  const maxObj = new SplatObject(maxBuf, large.packedCount, large.encoding!);
  assert.equal(swapSplatCloud(maxObj, small), true, "shorter frame fits max-sized buffer");
  assert.equal(maxBuf[0], 111, "active splat words copied");
  assert.equal(maxBuf[small.packedCount * 4 - 1], 111, "last active splat word copied");
  assert.equal(maxBuf[small.packedCount * 4], 0, "first tail word zero-filled");
  assert.ok(maxBuf.subarray(small.packedCount * 4).every((v) => v === 0), "entire tail zero-filled (opacity = 0)");
});

/** A PLY header (no body: only the header is read) with these vertex properties. */
const plyHeader = (props: string[]) =>
  new TextEncoder().encode(["ply", "format binary_little_endian 1.0", "element vertex 1",
    ...props.map((p) => `property float ${p}`), "end_header", ""].join("\n"));

test("a material keeps roughness, metallic and the subsurface weight, per Gaussian", async () => {
  const names = ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1",
    "scale_2", "rot_0", "rot_1", "rot_2", "rot_3", "roughness", "metallic", "sss"];
  const ply = (props: string[], rows: Record<string, number>[]) => {
    const header = new TextEncoder().encode(["ply", "format binary_little_endian 1.0", `element vertex ${rows.length}`,
      ...props.map((p) => `property float ${p}`), "end_header", ""].join("\n"));
    const bytes = new Uint8Array(header.length + rows.length * props.length * 4);
    bytes.set(header);
    const view = new DataView(bytes.buffer, header.length);
    rows.forEach((row, i) => props.forEach((p, j) => view.setFloat32((i * props.length + j) * 4, row[p] ?? 0, true)));
    return bytes;
  };
  const rows = [
    { nz: -1, rot_0: 1, roughness: 0.2, metallic: 1, sss: 0 },
    { nz: -1, rot_0: 1, roughness: 0.6, metallic: 0, sss: 0.4 },
    { nz: -1, rot_0: 1, roughness: 1, metallic: 0, sss: 1.5 }, // out of range: clamped
  ];
  const data = await readMaterial(ply(names, rows));
  const pbr = rows.map((_, i) => Splats.loadPbr(data.bundles.extSplats as ExtSplats, i, Splats.makePbr()));
  assert.deepEqual(pbr.map((p) => p.metallic), [1, 0, 0]);
  assert.deepEqual(pbr.map((p) => Math.round(p.roughness * 10) / 10), [0.2, 0.6, 1]);
  assert.deepEqual([...data.bundles.subsurface.channels.value.data.slice(0, 3)], [0, Math.fround(0.4), 1]);
  // Without the property every weight is 0, the bundle still there for the shader.
  const none = await readMaterial(ply(names.slice(0, -1), rows));
  assert.deepEqual([...none.bundles.subsurface.channels.value.data.slice(0, 3)], [0, 0, 0]);
});

test("a PLY carries a material when it declares roughness or metallic, not for its normals alone", () => {
  const gs = ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity"];
  assert.equal(hasMaterial(plyHeader(gs)), false); // a plain 3DGS file: zero normals
  assert.equal(hasMaterial(plyHeader([...gs, "roughness", "sss"])), true);
  assert.equal(hasMaterial(plyHeader([...gs, "metallic"])), true);
  assert.equal(hasMaterial(plyHeader([...gs, "roughness_scale"])), false);
  assert.equal(hasMaterial(new TextEncoder().encode("solid cube\nfacet normal 0 0 1")), false);
});

test("decodeSplats decodes material PLYs in a single pass with lazy CPU unpacking", async () => {
  const names = [
    "x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
    "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3",
    "roughness", "metallic", "sss",
  ];
  const rows: Record<string, number>[] = [
    { x: -1, y: 2, z: 0.5, nz: -1, opacity: 4, scale_0: -2, scale_1: -2, scale_2: -2, rot_0: 1, roughness: 0.3, metallic: 0, sss: 0.5 },
    { x: 3, y: -4, z: 1.5, nz: -1, opacity: 4, scale_0: -1, scale_1: -1, scale_2: -1, rot_0: 1, roughness: 0.8, metallic: 1, sss: 0 },
  ];
  const header = new TextEncoder().encode(
    ["ply", "format binary_little_endian 1.0", `element vertex ${rows.length}`,
      ...names.map((p) => `property float ${p}`), "end_header", ""].join("\n")
  );
  const bytes = new Uint8Array(header.length + rows.length * names.length * 4);
  bytes.set(header);
  const view = new DataView(bytes.buffer, header.length);
  rows.forEach((row, i) => names.forEach((p, j) => view.setFloat32((i * names.length + j) * 4, row[p] ?? 0, true)));

  const phases: string[] = [];
  const cloud = await decodeSplats(bytes, "mat.ply", (p) => phases.push(p));
  assert.deepEqual(phases, ["Reading material"], "skips Spark decode on material PLYs");
  assert.equal(cloud.packed, undefined, "no duplicate Spark packed buffer allocated");
  assert.equal(cloud.unpacked, undefined, "CPU arrays are not unpacked until requested");
  assert.equal(cloud.count, 2);
  assert.deepEqual(cloud.bounds, { min: [-1, -4, 0.5], max: [3, 2, 1.5] });

  // Splatting mode uses material directly without triggering lazy unpack.
  const splatObj = buildSplatObject(cloud, "splatting");
  assert.ok(splatObj instanceof SplatObject);
  assert.equal(splatObj.lit, true);
  assert.equal(cloud.unpacked, undefined, "splatting mode keeps CPU arrays unallocated");

  // Points & ellipsoids trigger lazy unpack once and cache the result.
  const pts = buildSplatObject(cloud, "points");
  assert.ok(pts instanceof PointCloud);
  assert.equal(pts.count, 2);
  assert.ok(cloud.unpacked != null, "points mode materializes unpacked arrays");
  const firstUnpacked = cloud.unpacked;
  assert.equal(unpackSplatCloud(cloud), firstUnpacked, "cached on subsequent calls");

  const ellipsoids = buildSplatObject(cloud, "ellipsoids") as THREE.InstancedMesh;
  assert.equal(ellipsoids.isInstancedMesh, true);
  assert.equal(ellipsoids.count, 2);
});
