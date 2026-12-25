import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { evenScale } from "../src/webview/groupLayer";
import { frameOf, Mount, placeInScene, putInScene, scaleInScene, toItsFrame } from "../src/webview/mount";
import { above, asTree, below, canHang } from "../src/webview/sceneTree";
import { reframe } from "../src/webview/timeline/edit";

const PARENTS: Record<string, string> = { wheel: "car", car: "group", lamp: "car" };
const parentOf = (id: string) => PARENTS[id] ?? null;

test("what an item is attached to, and what is attached to it", () => {
  assert.deepEqual(above("wheel", parentOf), ["car", "group"]);
  assert.deepEqual(below("group", ["wheel", "tree", "car", "lamp"], parentOf), ["wheel", "car", "lamp"]);
  assert.ok(!canHang("car", "car", parentOf));
  assert.ok(!canHang("group", "wheel", parentOf)); // it would hang from itself
  assert.ok(canHang("wheel", "lamp", parentOf));
  assert.deepEqual(above("a", (id) => (id === "a" ? "b" : "a")), ["b", "a"]); // ends, should there be a circle
});

test("the list as a tree: each after its parent, in the list's own order", () => {
  const rows = asTree(["wheel", "tree", "group", "lamp", "car", "stray"].map((id) => ({ id })), (id) => (id === "stray" ? "gone" : parentOf(id)));
  assert.deepEqual(rows.map((r) => `${r.depth} ${r.item.id}`), ["0 tree", "0 group", "1 car", "2 wheel", "2 lamp", "0 stray"]);
});

const near = (a: THREE.Vector3, b: number[]) => assert.ok(a.distanceTo(new THREE.Vector3(...b)) < 1e-6, `${a.toArray()}, expected ${b}`);

/** A root turned as Upright turns it, a parent in it, and a child on a mount. */
function attached(scaled: boolean) {
  const root = new THREE.Group(), parent = new THREE.Group(), child = new THREE.Group();
  root.rotation.x = Math.PI;
  const mount = new Mount(() => parent, () => scaled);
  root.add(parent, mount.add(child));
  parent.position.set(1, 2, 3);
  parent.rotation.y = Math.PI / 2;
  parent.scale.setScalar(2);
  child.position.set(1, 0, 0);
  root.updateMatrixWorld(true);
  return { root, parent, child };
}

test("an attached item goes along with the other, whatever moves it, at its own size", () => {
  const { root, parent, child } = attached(false);
  near(new THREE.Vector3().setFromMatrixPosition(placeInScene(child)), [1, 2, 2]);
  assert.equal(scaleInScene(child).x.toFixed(6), "1.000000");
  parent.position.x = 5; // no word to the mount
  near(child.getWorldPosition(new THREE.Vector3()), [5, -2, -2]);
  root.updateMatrixWorld(); // as three does before a draw
  near(new THREE.Vector3().setFromMatrixPosition(child.matrixWorld), [5, -2, -2]);
  assert.equal(frameOf(parent), null);
});

test("in a group it takes its scale too", () => {
  const { child } = attached(true);
  near(new THREE.Vector3().setFromMatrixPosition(placeInScene(child)), [1, 2, 1]);
  assert.equal(scaleInScene(child).x.toFixed(6), "2.000000");
});

test("a place in the scene, given to an attached item", () => {
  const { child } = attached(true);
  const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.5, 0.1));
  putInScene(child, new THREE.Vector3(7, 8, 9), turn);
  const place = placeInScene(child);
  near(new THREE.Vector3().setFromMatrixPosition(place), [7, 8, 9]);
  assert.ok(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(place)).angleTo(turn) < 1e-6);
  near(toItsFrame(child, new THREE.Vector3(7, 8, 9)), child.position.toArray());
});

test("a mount whose item is not there keeps its place", () => {
  const root = new THREE.Group(), child = new THREE.Group();
  let parent: THREE.Group | undefined = new THREE.Group();
  root.add(new Mount(() => parent, () => true).add(child), parent);
  parent.position.x = 4;
  near(child.getWorldPosition(new THREE.Vector3()), [4, 0, 0]);
  parent = undefined;
  near(child.getWorldPosition(new THREE.Vector3()), [4, 0, 0]);
});

test("a group's scale is one number", () => {
  assert.equal(evenScale([2, 2, 2]).toFixed(9), "2.000000000");
  assert.equal(evenScale([4, 2, 1]).toFixed(9), "2.000000000"); // the same volume
});

test("keys go to another frame: the item is where it was", () => {
  const to = new THREE.Matrix4().compose(new THREE.Vector3(1, 0, 0), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2), new THREE.Vector3(1, 1, 1));
  const timeline = {
    duration: 4,
    tracks: [
      { items: ["a", "b"], property: "position" as const, keys: [{ t: 0, value: [0, 0, 0] as [number, number, number] }, { t: 2, value: [1, 0, 0] as [number, number, number] }] },
      { items: ["a"], property: "rotation" as const, keys: [{ t: 0, value: [0, 0, 0] as [number, number, number] }] },
      { items: ["a"], property: "orbit" as const, keys: [{ t: 0, value: 0 }] },
      { items: ["a"], property: "visible" as const, keys: [{ t: 0, value: true }] },
    ],
  };
  const { tracks } = reframe(timeline, "a", to, [0, 0, 2]);
  assert.deepEqual(tracks.map((t) => [t.property, t.items?.join()]), [["position", "b"], ["position", "a"], ["rotation", "a"], ["orbit", "a"], ["visible", "a"]]);
  assert.deepEqual(tracks[0].keys, timeline.tracks[0].keys);
  near(new THREE.Vector3(...(tracks[1].keys![1].value as [number, number, number])), [1, 0, -1]);
  assert.equal(Math.round((tracks[2].keys![0].value as number[])[1]), 90);
  near(new THREE.Vector3(...(tracks[3].center as [number, number, number])), [3, 0, 0]);
  assert.equal(reframe(timeline, "c", to, [0, 0, 0]), timeline);
});
