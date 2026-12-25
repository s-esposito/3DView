// Unit tests for the scene-math helpers in webview/builders. Pure geometry, no
// WebGL — these run under plain `node --test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { PointsNodeMaterial } from "three/webgpu";

import {
  transformBounds,
  unionBounds,
  sphereFromBounds,
  frustumScaleFromDepth,
  frustumScaleFromSpacing,
  buildPlyPoints,
  buildColoredPoints,
  buildImagePlane,
  setImagePlaneImage,
  srgbBytesToLinear,
  estimatePointSpacing,
  setPointsSize,
  cloudColor,
  CLOUD_PALETTE,
  DEFAULT_POINT_SIZE,
  NEAR_FRACTION,
} from "../src/webview/builders";
import { computeBounds } from "../src/colmap";
import type { Bounds, CameraView, ModelData } from "../src/shared/messages";

const UNIT: Bounds = { min: [-1, -1, -1], max: [1, 1, 1] };

test("transformBounds leaves bounds alone under the identity", () => {
  const out = transformBounds(UNIT, new THREE.Matrix4());
  assert.deepEqual(out.min, [-1, -1, -1]);
  assert.deepEqual(out.max, [1, 1, 1]);
});

test("transformBounds follows a translation", () => {
  const out = transformBounds(UNIT, new THREE.Matrix4().makeTranslation(10, -2, 0.5));
  assert.deepEqual(out.min, [9, -3, -0.5]);
  assert.deepEqual(out.max, [11, -1, 1.5]);
});

test("transformBounds grows the box when a flat item is rotated", () => {
  // A 2x2 plate lying in XZ, tipped 45° about x: its y extent must open up.
  const plate: Bounds = { min: [-1, 0, -1], max: [1, 0, 1] };
  const out = transformBounds(plate, new THREE.Matrix4().makeRotationX(Math.PI / 4));
  assert.ok(Math.abs(out.max[1] - Math.SQRT1_2) < 1e-6, `max y ${out.max[1]}`);
  assert.ok(Math.abs(out.min[1] + Math.SQRT1_2) < 1e-6, `min y ${out.min[1]}`);
  assert.ok(Math.abs(out.max[0] - 1) < 1e-6, "the rotation axis extent is unchanged");
});

test("unionBounds spans placed items and falls back to a unit box", () => {
  const a = transformBounds(UNIT, new THREE.Matrix4().makeTranslation(5, 0, 0));
  const b = transformBounds(UNIT, new THREE.Matrix4().makeTranslation(-5, 0, 0));
  assert.deepEqual(unionBounds([a, b]).min, [-6, -1, -1]);
  assert.deepEqual(unionBounds([a, b]).max, [6, 1, 1]);
  assert.deepEqual(unionBounds([]).max, [1, 1, 1]);
});

test("sphereFromBounds encloses the box, plus any margin", () => {
  const sphere = sphereFromBounds(UNIT);
  assert.deepEqual(sphere.center.toArray(), [0, 0, 0]);
  // Radius is the half space diagonal, so the box's corners sit on the surface
  // (float-exact comparison would land a rounding step either side of it).
  assert.ok(Math.abs(sphere.radius - Math.sqrt(3)) < 1e-12, `radius ${sphere.radius}`);
  assert.ok(sphere.containsPoint(new THREE.Vector3(1, 1, 0.999)), "interior must be inside");
  assert.equal(sphereFromBounds(UNIT, 2).radius, sphere.radius + 2);
  // Degenerate (single point) bounds still get a usable, non-zero radius.
  assert.ok(sphereFromBounds({ min: [3, 3, 3], max: [3, 3, 3] }).radius > 0);
});

// --- frustumScaleFromDepth -------------------------------------------------
// A camera at the origin looking down +z, image 100x100, fx = fy = 50 (so the
// image spans ±1 unit at unit depth). `worldFromCamera` is the identity: camera
// axes and world axes coincide.
function cameraAtOrigin(center: [number, number, number] = [0, 0, 0]): CameraView {
  return {
    imageId: 1, cameraId: 1, name: "cam.png", model: "PINHOLE",
    center, worldFromCamera: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    fx: 50, fy: 50, cx: 50, cy: 50, width: 100, height: 100,
  };
}

function modelOf(points: number[][], cameras: CameraView[]): ModelData {
  const positions = Float32Array.from(points.flat());
  return {
    count: points.length,
    positions,
    colors: new Uint8Array(points.length * 3),
    cameras,
    bounds: computeBounds(positions),
  };
}

test("frustumScaleFromDepth sizes off what the camera sees, not the scene extent", () => {
  // A wall of points 4 units ahead, plus one far outlier that blows the scene
  // diagonal up to ~1000 — the value must follow the wall, not the outlier.
  const wall = Array.from({ length: 40 }, (_, i) => [(i - 20) / 40, 0, 4]);
  const data = modelOf([...wall, [0, 0, 1000]], [cameraAtOrigin()]);
  const scale = frustumScaleFromDepth(data);
  // The wall is 4 units out, so the scale is that depth, scaled down to taste.
  assert.ok(Math.abs(scale - NEAR_FRACTION * 4) < 1e-6, `got ${scale}`);
});

test("frustumScaleFromDepth ignores points behind the camera or outside the image", () => {
  // Nearer than the wall, but neither is imaged: one is behind, one is far off
  // to the side (x = 10 at z = 2 projects to u = 300, past the 100px width).
  const wall = Array.from({ length: 40 }, (_, i) => [(i - 20) / 40, 0, 8]);
  const data = modelOf([...wall, [0, 0, -1], [10, 0, 2]], [cameraAtOrigin()]);
  assert.ok(Math.abs(frustumScaleFromDepth(data) - NEAR_FRACTION * 8) < 1e-6);
});

test("frustumScaleFromDepth follows the tightest camera", () => {
  // Same wall at z = 8, seen by a second camera standing at z = 6 — 2 units out.
  const wall = Array.from({ length: 40 }, (_, i) => [(i - 20) / 40, 0, 8]);
  const data = modelOf(wall, [cameraAtOrigin(), cameraAtOrigin([0, 0, 6])]);
  assert.ok(Math.abs(frustumScaleFromDepth(data) - NEAR_FRACTION * 2) < 1e-6);
});

test("frustumScaleFromDepth reports 0 when there is nothing to measure", () => {
  // 0, not a guess: the caller owns what to fall back to (one slider step).
  assert.equal(frustumScaleFromDepth(modelOf([], [cameraAtOrigin()])), 0, "no cloud");
  assert.equal(frustumScaleFromDepth(modelOf([[0, 0, 4]], [])), 0, "no cameras");
  // Cameras that see nothing: the cloud sits behind this one.
  assert.equal(frustumScaleFromDepth(modelOf([[0, 0, -4]], [cameraAtOrigin()])), 0, "out of view");
});

test("frustumScaleFromSpacing caps frustum size for dense multi-camera rigs", () => {
  assert.equal(frustumScaleFromSpacing([cameraAtOrigin(), cameraAtOrigin([1, 0, 0])]), 0, "too few cameras");
  // 8 cameras spaced 0.5 units apart with width/fx = 100/50 = 2 -> cap = 0.75 * 0.5 / 2 = 0.1875.
  const cams = Array.from({ length: 8 }, (_, i) => cameraAtOrigin([i * 0.5, 0, 0]));
  assert.ok(Math.abs(frustumScaleFromSpacing(cams) - 0.1875) < 1e-6);
});


/** A 3-point cloud geometry, optionally carrying its own per-vertex colors. */
function cloudGeometry(withColor: boolean): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 4, 0]);
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  if (withColor) {
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(9).fill(0.5), 3));
  }
  return geometry;
}

test("cloudColor cycles the palette, giving neighbours different colors", () => {
  assert.equal(cloudColor(0), CLOUD_PALETTE[0]);
  assert.notEqual(cloudColor(0), cloudColor(1));
  // Wraps rather than running off the end, so item N always gets a color.
  assert.equal(cloudColor(CLOUD_PALETTE.length), CLOUD_PALETTE[0]);
  assert.equal(cloudColor(CLOUD_PALETTE.length + 3), CLOUD_PALETTE[3]);
});

test("srgbBytesToLinear decodes sRGB bytes to linear, keeping the ends exact", () => {
  const out = srgbBytesToLinear(new Uint8Array([0, 128, 255]));
  assert.equal(out[0], 0);
  assert.equal(out[2], 65535);
  // sRGB 128/255 is ~21.6% linear light, not 50%: the decode Three applies to sRGB textures.
  assert.ok(Math.abs(out[1] / 65535 - 0.2158605) < 1e-4, `unexpected linear value ${out[1] / 65535}`);
});

test("buildColoredPoints feeds linear vertex colors, matching the PLY loader's decode", () => {
  const points = buildColoredPoints(
    new Float32Array([0, 0, 0, 1, 1, 1]),
    new Uint8Array([255, 128, 0, 10, 20, 30]),
    { min: [0, 0, 0], max: [1, 1, 1] },
    DEFAULT_POINT_SIZE
  );
  const color = points.points.getAttribute("color");
  const expected = new THREE.Color().setRGB(10 / 255, 20 / 255, 30 / 255, THREE.SRGBColorSpace);
  assert.ok(color.normalized);
  assert.ok(Math.abs(color.getX(1) - expected.r) < 1e-4, `r ${color.getX(1)} vs ${expected.r}`);
  assert.ok(Math.abs(color.getY(1) - expected.g) < 1e-4, `g ${color.getY(1)} vs ${expected.g}`);
  assert.ok(Math.abs(color.getZ(1) - expected.b) < 1e-4, `b ${color.getZ(1)} vs ${expected.b}`);
});

/** A flat n×n grid of points `spacing` apart, in the XZ plane (like a floor). */
function gridPositions(n: number, spacing: number, offset = 0): Float32Array {
  const out = new Float32Array(n * n * 3);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      out.set([offset + i * spacing, 0, offset + j * spacing], (i * n + j) * 3);
    }
  }
  return out;
}

test("estimatePointSpacing finds a grid's spacing", () => {
  assert.ok(Math.abs(estimatePointSpacing(gridPositions(200, 0.01)) - 0.01) < 1e-6);
  // Far from the origin and coarse: the grid search adapts its cell size.
  assert.ok(Math.abs(estimatePointSpacing(gridPositions(30, 2.5, 1000)) - 2.5) < 1e-3);
});

test("estimatePointSpacing ignores coincident points", () => {
  const grid = gridPositions(50, 0.1);
  const doubled = new Float32Array(grid.length * 2);
  doubled.set(grid);
  doubled.set(grid, grid.length);
  assert.ok(Math.abs(estimatePointSpacing(doubled) - 0.1) < 1e-6);
});

test("estimatePointSpacing measures sparse clusters by their own spacing", () => {
  // Two dense patches far apart: the spacing is within a patch, not between them.
  const a = gridPositions(40, 0.05);
  const b = gridPositions(40, 0.05, 500);
  const both = new Float32Array(a.length + b.length);
  both.set(a);
  both.set(b, a.length);
  assert.ok(Math.abs(estimatePointSpacing(both) - 0.05) < 1e-6);
});

test("estimatePointSpacing is 0 when there is nothing to measure", () => {
  assert.equal(estimatePointSpacing(new Float32Array([1, 2, 3])), 0);
  assert.equal(estimatePointSpacing(new Float32Array([1, 2, 3, 1, 2, 3])), 0);
});

/** A cloud's material, as the node material it is (Sprite types it as SpriteMaterial). */
const materialOf = (cloud: THREE.Sprite) => cloud.material as unknown as PointsNodeMaterial;

test("adapt swaps in a world-sized material for a render, and restore puts the live one back", () => {
  const cloud = buildPlyPoints(cloudGeometry(true), 0xff0000);
  const live = materialOf(cloud);
  const adaptive = cloud.adapt(0.02);
  assert.notEqual(materialOf(cloud), live, "a copy; the live material is left alone");
  assert.notEqual(materialOf(cloud).sizeNode, live.sizeNode, "sized by its own node");
  assert.equal(materialOf(cloud).colorNode, live.colorNode, "same per-point colors");
  adaptive.fit(new THREE.PerspectiveCamera(90), 2, 40);
  adaptive.restore();
  assert.equal(materialOf(cloud), live);
});

test("a PointCloud draws one instance per point and spans its points' bounds", () => {
  const cloud = buildColoredPoints(
    new Float32Array([0, 0, 0, 2, 4, 6, 1, 1, 1]),
    new Uint8Array(9),
    { min: [0, 0, 0], max: [2, 4, 6] },
    DEFAULT_POINT_SIZE
  );
  assert.equal(cloud.count, 3);
  assert.equal(cloud.frustumCulled, false, "three would cull it as a unit quad");
  const box = new THREE.Box3().setFromObject(cloud);
  assert.deepEqual(box.max.toArray(), [2, 4, 6]);
  // Without known bounds it measures them, for Box3.setFromObject's sake (PLY assets).
  const ply = new THREE.Box3().setFromObject(buildPlyPoints(cloudGeometry(false), 0));
  assert.equal(ply.isEmpty(), false);
});

test("buildPlyPoints keeps a cloud's own colors when it has them", () => {
  const cloud = buildPlyPoints(cloudGeometry(true), 0xff0000);
  assert.notEqual(materialOf(cloud).colorNode, null, "per-point colors");
  // White base, so the per-vertex colors come through unmodulated.
  assert.equal(materialOf(cloud).color.getHex(), 0xffffff);
  assert.equal(cloud.pointSize, DEFAULT_POINT_SIZE);
});

test("buildPlyPoints gives an uncolored cloud the fallback color", () => {
  const cloud = buildPlyPoints(cloudGeometry(false), 0xa78bfa);
  assert.equal(materialOf(cloud).colorNode, null);
  assert.equal(materialOf(cloud).color.getHex(), 0xa78bfa);
});

test("setPointsSize resizes point clouds and leaves other objects alone", () => {
  const group = new THREE.Group();
  const points = buildPlyPoints(cloudGeometry(false), 0x38bdf8);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  group.add(points, mesh);

  setPointsSize(group, 4);
  assert.equal(points.pointSize, 4);
  assert.equal((mesh.material as THREE.MeshBasicMaterial & { size?: number }).size, undefined);
});

test("an image plane writes depth only while it shows an image, and is drawn before splats", () => {
  const plane = buildImagePlane([[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]);
  const material = plane.material as THREE.Material;
  assert.ok(plane.renderOrder < 0, "before the other transparent draws");
  assert.equal(material.depthWrite, false, "an invisible plane hides nothing");
  setImagePlaneImage(material, new THREE.Texture());
  assert.equal(material.depthWrite, true);
  setImagePlaneImage(material, null);
  assert.equal(material.depthWrite, false);
});
