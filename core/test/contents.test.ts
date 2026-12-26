import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { Bounds } from "../src/shared/messages";
import { factsOf, farOff, finiteBox } from "../src/webview/contents";

const mesh = (geometry: THREE.BufferGeometry) => new THREE.Mesh(geometry);
const kinds = (object: THREE.Object3D) => factsOf(object).problems.map((p) => p.kind);
/** Its faces the other way round. */
const flipped = (geometry: THREE.BufferGeometry) => {
  geometry.index!.array.reverse();
  return geometry;
};

test("what is in an object, and what is wrong with it", () => {
  const { contents, problems } = factsOf(new THREE.Group().add(mesh(new THREE.BoxGeometry()), mesh(new THREE.PlaneGeometry())));
  assert.deepEqual([contents, problems], [{ triangles: 14, vertices: 28 }, []]);
  assert.deepEqual(kinds(new THREE.Group()), ["empty"]);

  const holed = new THREE.BoxGeometry();
  holed.getAttribute("position").setX(0, NaN);
  assert.deepEqual(kinds(mesh(holed)), ["notFinite"]);
  assert.deepEqual(finiteBox(mesh(holed)), new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5)));
});

test("inside out: closed, with its faces turned in, wherever it is", () => {
  const far = (g: THREE.BufferGeometry) => g.translate(5000, 0, 0);
  assert.deepEqual(kinds(mesh(flipped(new THREE.SphereGeometry()))), ["insideOut"]);
  assert.deepEqual(kinds(mesh(far(flipped(new THREE.BoxGeometry())))), ["insideOut"]);
  // As it should be, open, or flat: nothing to say.
  for (const g of [new THREE.TorusGeometry(), far(new THREE.BoxGeometry()), flipped(new THREE.PlaneGeometry()), flipped(new THREE.SphereGeometry(1, 16, 8, 0, 6.3, 0, 1.5))]) {
    assert.deepEqual(kinds(mesh(g)), []);
  }
});

test("far off the others, if they are enough to say so", () => {
  const at = (x: number, r = 1): Bounds => ({ min: [x - r, -r, -r], max: [x + r, r, r] });
  assert.deepEqual(farOff([at(0), at(3), null, at(6), at(250)]), [false, false, false, false, true]);
  assert.deepEqual(farOff([at(0), at(3), at(6), at(0, 500)]), [false, false, false, false]); // a ground
  assert.deepEqual(farOff([at(0), at(250)]), [false, false]);
});
