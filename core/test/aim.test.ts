import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { aim, middleOf, turnTo } from "../src/webview/aim";
import type { SceneLayer } from "../src/webview/sceneLayer";
import { mergeShot, ShotLayer, type ShotSettings } from "../src/webview/shotLayer";

const BASE: ShotSettings = { projection: "perspective", fov: 60, orthoHeight: 2, size: [1920, 1080], focus: 5, blur: 0, lookAt: null, autofocus: false };
const UP = new THREE.Vector3(0, -1, 0); // COLMAP's y is down
const V = (...v: [number, number, number]) => new THREE.Vector3(...v);
const near = (a: THREE.Vector3, b: THREE.Vector3) => assert.ok(a.distanceTo(b) < 1e-6, `${a.toArray()}, expected ${b.toArray()}`);
const ahead = (o: THREE.Object3D) => V(0, 0, 1).applyQuaternion(o.quaternion), down = (o: THREE.Object3D) => V(0, 1, 0).applyQuaternion(o.quaternion);

test("turned to a point, its picture is upright", () => {
  const o = new THREE.Object3D();
  o.position.set(1, 2, 3);
  turnTo(o, V(1, 2, 9), UP);
  near(ahead(o), V(0, 0, 1));
  near(down(o), V(0, 1, 0));
  turnTo(o, V(-4, 7, 1), UP);
  near(ahead(o), V(-5, 5, -2).normalize());
  assert.ok(Math.abs(V(1, 0, 0).applyQuaternion(o.quaternion).y) < 1e-9 && down(o).y > 0);
});

test("at the point itself, it stays turned as it is", () => {
  const o = new THREE.Object3D();
  turnTo(o, V(0, 0, 0), UP);
  near(ahead(o), V(0, 0, 1));
});

test("straight down, its own way up stays", () => {
  const o = new THREE.Object3D();
  turnTo(o, V(1, 0, 0), UP);
  turnTo(o, V(0, 4, 0), UP);
  near(ahead(o), V(0, 1, 0));
  near(down(o), V(-1, 0, 0)); // what was ahead is at the top
  turnTo(o, V(0, 0, 1), UP);
  turnTo(o, V(0, -4, 0), UP);
  near(down(o), V(0, 0, 1)); // up there, at the bottom
});

test("the middle of an item, turned, scaled and in another's frame", () => {
  const parent = new THREE.Group(), object = new THREE.Group();
  parent.position.set(10, 0, 0);
  parent.add(object);
  object.scale.setScalar(2);
  object.rotation.z = Math.PI / 2;
  const layer = (aside?: true) => ({ aside, object, bounds: () => ({ min: [0, 0, 0], max: [2, 0, 0] }) }) as unknown as SceneLayer;
  near(middleOf(layer(), object), V(10, 2, 0));
  near(middleOf(layer(true), object), V(10, 0, 0));
});

test("aimed for a draw, sharp there, and taken back", () => {
  const shot = new ShotLayer("c", "C", mergeShot(BASE, { lookAt: [0, 0, 3] }), 1), before = shot.settings;
  const back = aim(shot, V(0, 0, 3), UP);
  assert.equal(shot.settings.focus, 3);
  back();
  assert.equal(shot.settings, before);
  assert.deepEqual([...shot.object.quaternion], [0, 0, 0, 1]);
  aim(shot, shot.object.position, UP); // where it is itself: nothing to turn to
  assert.deepEqual([...shot.object.quaternion], [0, 0, 0, 1]);
});

test("the focus follows what it looks at, until it is given", () => {
  const at = mergeShot(BASE, { lookAt: { item: "x" } });
  assert.deepEqual([at.lookAt, at.autofocus], [{ item: "x" }, true]);
  assert.equal(mergeShot(at, { blur: 0.1 }).autofocus, true);
  assert.deepEqual([mergeShot(at, { focus: 2 }).autofocus, mergeShot(at, { focus: -2 }).autofocus], [false, true]);
  assert.equal(mergeShot(BASE, { lookAt: { item: "x" }, focus: 2 }).autofocus, false);
  assert.equal(mergeShot(BASE, { ...at }).autofocus, true); // as saved
  assert.equal(mergeShot(BASE, { autofocus: true }).autofocus, false); // on what?
  assert.deepEqual([mergeShot(at, { lookAt: null }).lookAt, mergeShot(at, { lookAt: null }).autofocus], [null, false]);
  assert.deepEqual(mergeShot(at, { lookAt: [1, 2] as never }).lookAt, { item: "x" });
});
