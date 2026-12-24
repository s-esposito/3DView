import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { assetsAmong } from "../src/shared/messages";
import { pictureBounds, turnToCamera } from "../src/webview/picture";
import { fade } from "../src/webview/surface";
import { FrameReader, type Frame } from "../src/webview/video";

const RATE = 30;
/** A video of `count` frames at 30 a second, and what a reader of it drew, read and closed. */
function reader(count: number, keep = 0) {
  const drawn: number[] = [], starts: number[] = [], open = new Set<Frame>();
  const frame = (k: number): Frame => {
    const f = { timestamp: k / RATE, close: () => void open.delete(f) };
    open.add(f);
    return f;
  };
  async function* read(from: number) {
    starts.push(from);
    for (let k = Math.min(count - 1, Math.floor(from * RATE + 1e-6)); k < count; k++) yield frame(k);
  }
  const opening = keep ? { frames: Array.from({ length: keep }, (_, k) => frame(k)), end: keep / RATE } : undefined;
  return { drawn, starts, open, frames: new FrameReader(read, (f) => drawn.push(Math.round(f.timestamp * RATE)), opening) };
}
/** Within frame `k`. */
const at = (k: number) => (k + 0.5) / RATE;

test("a video shows the frame of the time asked for, whatever came before", async () => {
  const { frames, drawn } = reader(120);
  for (const k of [0, 1, 50, 49, 119, 0, 73, 74, 75, 119]) {
    frames.show(at(k));
    await frames.ready();
    assert.equal(drawn.at(-1), k);
  }
});

test("a video played on decodes each frame once, holds a few, and lets go of all when closed", async () => {
  const { frames, drawn, starts, open } = reader(120);
  for (let k = 0; k < 120; k++) {
    frames.show(at(k));
    await frames.ready();
    assert.ok(open.size <= 7, `${open.size} frames held`);
  }
  assert.deepEqual(drawn, Array.from({ length: 120 }, (_, k) => k));
  assert.equal(starts.length, 1);
  frames.close();
  assert.equal(open.size, 0);
});

test("a loop is back at its start at once, and decodes on from where the kept frames end", async () => {
  const { frames, drawn, starts, open } = reader(120, 10);
  frames.show(at(119));
  await frames.ready();
  frames.show(at(0));
  assert.equal(drawn.at(-1), 0, "without a wait");
  await new Promise((done) => setTimeout(done));
  frames.show(at(10));
  assert.equal(drawn.at(-1), 10, "nor for the first after them");
  assert.ok(Math.abs(starts.at(-1)! - 10 / RATE) < 1e-9);
  frames.close();
  assert.equal(open.size, 0);
});

test("a video no longer than its kept frames", async () => {
  const { frames, drawn } = reader(3, 3);
  for (const k of [0, 2, 1, 0]) {
    frames.show(at(k));
    await frames.ready();
    assert.equal(drawn.at(-1), k);
  }
});

test("pictures beside other assets are not items of their own", () => {
  const among = (folder: boolean, ...files: string[]) => assetsAmong(files, (f) => f, () => folder);
  assert.deepEqual(among(true, "a.png", "b.jpg", "notes.txt"), ["a.png", "b.jpg"]);
  assert.deepEqual(among(true, "a.obj", "a.mtl", "wood.png", "turn.mp4"), ["a.obj"]);
  assert.deepEqual(among(false, "head.npz", "clip.mp4", "still.png"), ["head.npz", "clip.mp4"]);
});

test("a picture turned to the camera keeps its item's place and scale", () => {
  const item = new THREE.Group(), mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 1).rotateX(Math.PI));
  item.add(mesh);
  item.position.set(1, 2, 3);
  item.rotation.set(0.2, 0.7, -0.4);
  item.scale.set(3, 2, 1);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.up.set(0, -1, 0);
  camera.position.set(-4, -3, -6);
  camera.lookAt(1, 2, 3);
  camera.updateMatrixWorld();
  const axis = (n: number) => new THREE.Vector3().setFromMatrixColumn(mesh.matrixWorld, n);
  const near = (a: THREE.Vector3, b: THREE.Vector3) => assert.ok(a.distanceTo(b) < 1e-5, `${a.toArray()} is not ${b.toArray()}`);
  const toCamera = camera.position.clone().sub(item.position).normalize();
  for (const facing of ["camera", "vertical"] as const) {
    turnToCamera(mesh, item, facing, camera);
    item.updateMatrixWorld();
    near(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld), item.position);
    assert.ok(Math.abs(axis(0).length() - 3) < 1e-5 && Math.abs(axis(1).length() - 2) < 1e-5);
    assert.ok(mesh.matrixWorld.determinant() > 0, "not mirrored");
    if (facing === "camera") near(axis(2).normalize().negate(), toCamera);
    else {
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(item.quaternion);
      near(axis(1).normalize(), up);
      near(axis(2).normalize().negate(), toCamera.clone().addScaledVector(up, -toCamera.dot(up)).normalize());
    }
  }
  assert.deepEqual(pictureBounds(2, "vertical"), { min: [-1, -0.5, -1], max: [1, 0.5, 1] });
});

test("a cut-out made see-through keeps its shape", () => {
  const material = new THREE.MeshBasicMaterial({ alphaTest: 0.5 }), had = { opacity: 1, transparent: false, depthWrite: true, alphaTest: 0.5 };
  fade(material, 0.4, had);
  assert.equal(material.alphaTest, 0.2);
  fade(material, 1, had);
  assert.equal(material.alphaTest, 0.5);
});
