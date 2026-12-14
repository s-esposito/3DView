// Unit tests for Blender-parity camera math (webview/blenderCamera.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

import {
  nearestCardinalView,
  orthoHalfHeight,
  perspectiveDistance,
  resizeOrthoCamera,
  standardViewDirection,
  STEP_ANGLE_RAD,
  stepOrbitOffset,
  syncOrthoFromPerspective,
  syncPerspectiveFromOrtho,
} from "../src/webview/blenderCamera";

test("standardViewDirection returns expected cardinal directions", () => {
  assert.deepEqual(standardViewDirection("front").toArray(), [0, 0, 1]);
  assert.deepEqual(standardViewDirection("back").toArray(), [0, 0, -1]);
  assert.deepEqual(standardViewDirection("right").toArray(), [1, 0, 0]);
  assert.deepEqual(standardViewDirection("left").toArray(), [-1, 0, 0]);
  assert.ok(standardViewDirection("top").y > 0.9999);
  assert.ok(standardViewDirection("bottom").y < -0.9999);
});

test("nearestCardinalView snaps any offset vector to its dominant axis", () => {
  assert.equal(nearestCardinalView(new THREE.Vector3(0.1, 0.2, 5)), "front");
  assert.equal(nearestCardinalView(new THREE.Vector3(-0.3, 0.1, -4)), "back");
  assert.equal(nearestCardinalView(new THREE.Vector3(3, 1, 0.5)), "right");
  assert.equal(nearestCardinalView(new THREE.Vector3(-3, 2, -1)), "left");
  assert.equal(nearestCardinalView(new THREE.Vector3(0.4, 2.5, -0.2)), "top");
  assert.equal(nearestCardinalView(new THREE.Vector3(0.4, -2.5, 0.2)), "bottom");
});

test("stepOrbitOffset preserves radius and clamps away from poles", () => {
  const start = new THREE.Vector3(0, 0, 10);
  // 6 steps of 15° around Y = 90° (+X).
  let v = start.clone();
  for (let i = 0; i < 6; i++) {
    v = stepOrbitOffset(v, STEP_ANGLE_RAD, 0);
  }
  assert.ok(Math.abs(v.x - 10) < 1e-4 && Math.abs(v.z) < 1e-4, `expected (10,0,0), got ${v.toArray()}`);
  assert.ok(Math.abs(v.length() - 10) < 1e-5, "radius preserved");

  // Pitching way past the north pole clamps cleanly without flipping.
  const top = stepOrbitOffset(start, 0, -Math.PI);
  assert.ok(top.y > 9.999 && Math.abs(top.length() - 10) < 1e-4);
});

test("Perspective ↔ Orthographic sync round-trips framing without jumping", () => {
  const target = new THREE.Vector3(1, 2, -3);
  const persp = new THREE.PerspectiveCamera(60, 16 / 9, 0.01, 1000);
  persp.position.set(1, 2, 7); // distance 10 along +Z
  persp.lookAt(target);

  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
  syncOrthoFromPerspective(ortho, persp, target, 4);

  const expectedHalfH = orthoHalfHeight(10, 60);
  assert.ok(Math.abs(ortho.top - expectedHalfH) < 1e-5);
  assert.ok(Math.abs(ortho.right - expectedHalfH * (16 / 9)) < 1e-5);
  assert.ok(ortho.near > 0, "positive near plane keeps splats in front of camera");

  // Zoom in 2× in ortho, then switch back to perspective: distance should halve to 5.
  ortho.zoom = 2;
  ortho.updateProjectionMatrix();
  assert.ok(Math.abs(perspectiveDistance(ortho.top, ortho.zoom, 60) - 5) < 1e-5);

  syncPerspectiveFromOrtho(persp, ortho, target);
  assert.ok(Math.abs(persp.position.distanceTo(target) - 5) < 1e-5);
  assert.ok(Math.abs(persp.position.z - (target.z + 5)) < 1e-5);

  resizeOrthoCamera(ortho, 2);
  assert.ok(Math.abs(ortho.right / ortho.top - 2) < 1e-5);
});
