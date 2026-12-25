import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { evenScale } from "../src/webview/groupLayer";
import { frameOf, Mount, placeInScene, putInScene, scaleInScene, toItsFrame } from "../src/webview/mount";
import { above, asTree, below, canHang, moveBefore, putBack } from "../src/shared/sceneTree";
import { reframe } from "../src/webview/timeline/edit";
import { dropAt } from "../src/webview/ui/rowDrag";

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
  const mount = new Mount(() => (parent.parent ? parent : undefined), () => (scaled ? null : 1));
  root.add(parent, mount.add(child));
  parent.position.set(1, 2, 3);
  parent.rotation.y = Math.PI / 2;
  parent.scale.setScalar(2);
  child.position.set(1, 0, 0);
  root.updateMatrixWorld(true);
  return { root, parent, child };
}

test("a dragged row: between rows, on one, at the end; and the order it makes", () => {
  // a, a group g with b and c, d
  const parents: Record<string, string | null> = { a: null, g: null, b: "g", c: "g", d: null };
  const rows = Object.keys(parents).map((id, i) => ({ id, parent: parents[id], top: 20 * i, bottom: 20 * i + 20 }));
  const at = (y: number, can: (parent: string | null) => boolean = () => true) => {
    const drop = dropAt(rows, y, can);
    return drop && [drop.how, drop.parent, drop.before];
  };
  assert.deepEqual([-5, 2, 10, 18, 38, 58, 78].map((y) => at(y)), [
    ["before", null, "a"], ["before", null, "a"], ["in", "a", null], ["after", null, "g"], ["after", "g", "b"], ["after", "g", "c"], ["after", "g", null],
  ]);
  assert.deepEqual([at(98), at(110)], [["after", null, null], ["end", null, null]]);
  const notInG = (parent: string | null) => parent !== "g";
  assert.deepEqual([at(30, notInG), at(45, notInG), at(50, notInG)], [null, ["in", "b", null], ["in", "b", null]]);

  const order = ["a", "g", "b", "c", "d"];
  assert.deepEqual(moveBefore(order, ["d"], "a"), ["d", "a", "g", "b", "c"]);
  assert.deepEqual(moveBefore(order, ["c", "a"], null), ["g", "b", "d", "a", "c"]);
  assert.deepEqual(moveBefore(order, ["b"], "b"), order); // onto its own place
});

test("an attached item goes along with the other, whatever moves it; in a group at its scale too", () => {
  const { root, parent, child } = attached(false), grouped = attached(true).child;
  near(new THREE.Vector3().setFromMatrixPosition(placeInScene(child)), [1, 2, 2]);
  near(new THREE.Vector3().setFromMatrixPosition(placeInScene(grouped)), [1, 2, 1]);
  assert.deepEqual([child, grouped].map((o) => scaleInScene(o).x.toFixed(6)), ["1.000000", "2.000000"]);
  parent.position.x = 5; // no word to the mount
  near(child.getWorldPosition(new THREE.Vector3()), [5, -2, -2]);
  root.updateMatrixWorld(); // as three does before a draw
  near(new THREE.Vector3().setFromMatrixPosition(child.matrixWorld), [5, -2, -2]);
  assert.equal(frameOf(parent), null);
  parent.removeFromParent(); // what it goes along with is being read again: it stays
  near(child.getWorldPosition(new THREE.Vector3()), [5, -2, -2]);
});

test("a place in the scene, given to an attached item", () => {
  const { child } = attached(true);
  const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.5, 0.1));
  putInScene(child, new THREE.Vector3(7, 8, 9), turn);
  const place = placeInScene(child);
  near(new THREE.Vector3().setFromMatrixPosition(place), [7, 8, 9]);
  assert.ok(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(place)).angleTo(turn) < 1e-6);
  near(toItsFrame(child, new THREE.Vector3(7, 8, 9)), child.position.toArray());
  assert.equal(evenScale([4, 2, 1]).toFixed(9), "2.000000000"); // a group's one scale: the same volume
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

test("what comes back is where it was in the list, whatever came or went meanwhile", () => {
  const was = ["a", "b", "c", "d"];
  assert.deepEqual(putBack(["a", "d"], was, ["b", "c"]), was);
  assert.deepEqual(putBack(["d", "new", "a"], was, ["c"]), ["d", "new", "a", "c"]); // after the nearest before it
  assert.deepEqual(putBack(["d"], was, ["a", "b"]), ["a", "b", "d"]);
});
