import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { lensOf, lensPoint, samplesOf, toLensPoint } from "../src/webview/lens";

const SHARP = { projection: "perspective", blur: 0, focus: 4, fov: 40 } as const;
const BLURRED = { ...SHARP, blur: 0.02 };
const size = { width: 1200, height: 800 };

function camera(): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(40, 1.5, 0.01, 100);
  c.position.set(1, 2, 3);
  c.lookAt(0, 0.5, -1);
  c.updateMatrixWorld();
  return c;
}
/** Where a point `depth` before the middle of the lens lies in the picture, in shares of its height. */
function at(c: THREE.PerspectiveCamera, depth: number, sample: number, lens = lensOf(BLURRED)): THREE.Vector2 {
  const point = new THREE.Vector3(0.3, 0.2, -1).multiplyScalar(depth).applyMatrix4(c.matrixWorld);
  const { lens: place } = lensPoint(sample), back = toLensPoint(c, { lens: place, shift: [0, 0] }, lens, size);
  c.updateMatrixWorld();
  const p = point.project(c);
  back();
  c.updateMatrixWorld();
  return new THREE.Vector2(p.x * 1.5, p.y).multiplyScalar(0.5);
}

test("the points of a lens fill it evenly, the first in its middle", () => {
  assert.deepEqual(lensPoint(0), { lens: [0, 0], shift: [0, 0] });
  const points = Array.from({ length: 256 }, (_, i) => lensPoint(i).lens);
  assert.ok(points.every(([x, y]) => Math.hypot(x, y) <= 1));
  assert.ok(Math.abs(points.filter(([x, y]) => Math.hypot(x, y) < Math.SQRT1_2).length - 128) < 4, "half of it, half of them");
  for (const k of [0, 1]) assert.ok(Math.abs(points.reduce((sum, p) => sum + p[k], 0) / 256) < 0.02);
});

test("what is at the focus stays, a far-off point is as wide as the blur", () => {
  const c = camera(), [x0, y0] = at(c, 4, 0).toArray();
  let widest = 0;
  for (let i = 1; i < 256; i++) {
    const p = at(c, 4, i);
    assert.ok(Math.hypot(p.x - x0, p.y - y0) < 1e-6);
    widest = Math.max(widest, at(c, 90000, i).distanceTo(at(c, 90000, 0)));
  }
  assert.ok(Math.abs(2 * widest - 0.02) < 5e-4, String(widest));
});

test("the camera is put back", () => {
  const c = camera();
  c.updateMatrixWorld();
  const state = () => [...c.position.toArray(), ...c.projectionMatrix.elements, ...c.matrixWorld.elements], before = state();
  at(c, 3, 7);
  assert.deepEqual(state(), before);
});

test("how many drawings a picture is of", () => {
  assert.equal(samplesOf(undefined, 64), 1);
  assert.equal(samplesOf({ settings: SHARP }, 64), 1);
  assert.equal(samplesOf({ settings: BLURRED }, 64), 64);
  assert.equal(samplesOf({ settings: { ...BLURRED, projection: "orthographic" } }, 64), 1);
  assert.equal(samplesOf({ settings: BLURRED }, 64, 5), 5);
  for (const wrong of [0, 1.5, NaN, 5000]) assert.throws(() => samplesOf(undefined, 64, wrong), /samples/);
});
