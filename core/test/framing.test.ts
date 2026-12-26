import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { frame, type Framing } from "../src/webview/framing";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = v(0, -1, 0); // the scene's: y down
const cloud = (() => { // long, lopsided, off the origin
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Float32Array.from({ length: 900 }, (_, i) => [4 + 3 * random() ** 3, 1 + random(), -2 + 5 * random()][i % 3]);
})();
const middle = new THREE.Box3().setFromArray(cloud).getCenter(v(0, 0, 0));

/** A camera that looks along `ahead`. */
const looking = (ahead: THREE.Vector3) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(v(0, 0, 0), ahead, UP));

/** How far out in the picture its points come, across and down (1: its edge), as a three.js camera sees them. */
function reach(points: Float32Array, how: Framing, turnBy = 0): [number, number] {
  const { position, height } = frame(points, how)!, { fov, aspect } = how;
  const camera = fov === null
    ? new THREE.OrthographicCamera(-height * aspect / 2, height * aspect / 2, height / 2, -height / 2, 0.001, 1000)
    : new THREE.PerspectiveCamera(fov, aspect, 0.001, 1000);
  camera.position.copy(position);
  camera.quaternion.copy(how.turned);
  camera.updateMatrixWorld();
  let [x, y] = [0, 0];
  for (let i = 0; i < points.length; i += 3) {
    const p = v(points[i], points[i + 1], points[i + 2]).sub(middle).applyAxisAngle(v(0, 1, 0), turnBy).add(middle).project(camera);
    assert.ok(p.z < 1);
    [x, y] = [Math.max(x, Math.abs(p.x)), Math.max(y, Math.abs(p.y))];
  }
  return [x, y];
}

for (const fov of [35, null]) {
  test(`the points fill the picture up to its margin: ${fov ? "perspective" : "orthographic"}`, () => {
    for (const ahead of [v(0, 0, 1), v(-1, 0.4, 0.3), v(0, 1, 0)]) {
      for (const [aspect, margin] of [[16 / 9, 0], [0.5, 0.1]]) {
        const [x, y] = reach(cloud, { turned: looking(ahead), up: UP, fov, aspect, margin, middle });
        assert.ok(Math.abs(Math.max(x, y) - (1 - 2 * margin)) < 1e-3, `${x}, ${y}`);
      }
    }
  });
}

test("for a whole turn: never out of the picture, and at times at its edge; it looks at the axis", () => {
  const ahead = v(0, 0.3, 1).normalize(), how = { turned: looking(ahead), up: UP, fov: 30, aspect: 1, margin: 0, middle, turn: true };
  const reaches = Array.from({ length: 90 }, (_, i) => Math.max(...reach(cloud, how, i * Math.PI / 45)));
  assert.ok(Math.max(...reaches) < 1.001 && Math.max(...reaches) > 0.97, String(Math.max(...reaches)));
  const { position, focus } = frame(cloud, how)!, at = position.addScaledVector(ahead, focus);
  assert.ok(Math.hypot(at.x - middle.x, at.z - middle.z) < 1e-6);
});

test("nothing to frame, or a single point", () => {
  const how = { turned: looking(v(0, 0, 1)), up: UP, fov: 30, aspect: 1, margin: 0.05, middle: v(0, 0, 0) };
  assert.equal(frame(new Float32Array(), how), null);
  assert.equal(frame(new Float32Array([NaN, 0, 0]), how), null);
  assert.ok(frame(new Float32Array([0, 0, 0]), how)!.focus > 0);
});
