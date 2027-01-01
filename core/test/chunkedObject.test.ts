// Physics P2-P4b: a chunked object (export_chunks.py's .npz) decoded and built at rest — one
// SplatObject, a part of it per chunk where its body starts — and its physics run moving those chunks, alone or
// with another object in one World (PhysicsRuntime).
// The archive is made in memory from the synthetic blob, with SPV splats per voxel at its centre.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

import type { NpyArray } from "../src/webview/npz";
import { SplatObject } from "../src/webview/splats";
import {
  SPLAT_FLOATS,
  buildChunkedObject,
  decodeChunkedObject,
  isChunkedObject,
} from "../src/webview/physics/chunkedObject";
import { PhysicsRun, PhysicsRuntime } from "../src/webview/physics/run";
import { presetScene } from "../src/webview/physics/voxelScene";

const SPV = 2;

/** The blob as export_chunks.py would write it, turned by ``rotation`` (the grid's rest pose). */
function archive(rotation?: [number, number, number, number]): Map<string, NpyArray> {
  const scene = presetScene({ shape: "blob", radius: 6, chunks: 12, height: 1 });
  scene.rotation = rotation;
  const rows: number[] = [];
  scene.chunks.forEach((c) => {
    c.splats = [rows.length / SPLAT_FLOATS, SPV * c.voxels.length];
    for (const v of c.voxels)
      for (let k = 0; k < SPV; k++) rows.push(...v, 0.01, 0.01, 0.01, 0, 0, 0, 1, 0.9, 0.5, 0.4, 0.3);
  });
  const json = new TextEncoder().encode(JSON.stringify(scene));
  return new Map<string, NpyArray>([
    ["physics_scene", { dtype: "u1", shape: [json.length], data: json }],
    ["physics_splats", { dtype: "f4", shape: [rows.length / SPLAT_FLOATS, SPLAT_FLOATS], data: new Float32Array(rows) }],
  ]);
}

test("a chunked object is told apart from point tracks by its keys", () => {
  assert.ok(isChunkedObject(archive()));
  const tracks = new Map<string, NpyArray>([["tracks", { dtype: "f4", shape: [2, 1, 3], data: new Float32Array(6) }]]);
  assert.ok(!isChunkedObject(tracks));
});

test("decoding keeps the scene and each chunk's splat rows", () => {
  const { scene, ranges, splats } = decodeChunkedObject(archive());
  assert.equal(ranges.length, scene.chunks.length);
  const total = ranges.reduce((n, [, count]) => n + count, 0);
  assert.equal(total, splats.length / SPLAT_FLOATS);
});

test("a splat range outside the rows is refused", () => {
  const arrays = archive();
  const scene = JSON.parse(new TextDecoder().decode(arrays.get("physics_scene")!.data as Uint8Array));
  scene.chunks[0].splats = [0, 10 ** 9];
  const json = new TextEncoder().encode(JSON.stringify(scene));
  arrays.set("physics_scene", { dtype: "u1", shape: [json.length], data: json });
  assert.throws(() => decodeChunkedObject(arrays), /outside/);
});

test("at rest: one SplatObject, a part per chunk at its body's rest pose, under the y-up -> data-frame turn", () => {
  const rotation: [number, number, number, number] = [0, Math.sin(0.3), 0, Math.cos(0.3)];
  const decoded = decodeChunkedObject(archive(rotation));
  const { object, chunks, bounds } = buildChunkedObject(decoded);
  assert.equal(object.rotation.x, Math.PI);
  assert.equal(chunks.length, decoded.scene.chunks.length);
  assert.ok(object instanceof SplatObject);
  const { nodes, starts, numbers } = object.parts!;
  assert.deepEqual([nodes, starts.at(-1)], [chunks, object.data.count]);
  chunks.forEach((chunk, i) => {
    assert.equal(chunk.parent, object);
    assert.equal(starts[i + 1] - starts[i], decoded.ranges[i][1]);
    assert.deepEqual(chunk.position.toArray(), decoded.scene.chunks[i].position);
    assert.ok(chunk.quaternion.equals(new THREE.Quaternion(...rotation)));
  });
  // What the shaders place a part by: its matrix, and its even scale (0 where an item's own is uneven), whether it shows, its start.
  chunks[1].visible = false;
  chunks[2].scale.set(1, 2, 1);
  object.updateMatrixWorld();
  const placed = object.parts!.placement().elements as ArrayLike<number>;
  const row = (i: number) => Array.from(numbers.subarray(20 * i, 20 * i + 20));
  assert.deepEqual([0, 1, 2].map((i) => row(i).slice(16, 19).map((v) => Math.round(v * 1e4) / 1e4)), [[1, 1, 0], [1, 0, starts[1]], [0, 1, starts[2]]]);
  const [x, y, z] = decoded.scene.chunks[3].position; // in the world, of which the turn is a part
  [x, -y, -z].forEach((v, k) => assert.ok(Math.abs(row(3)[4 * k + 3] - v) < 1e-6));
  assert.equal(placed.length, 16 + numbers.length); // Radix sorts again when any of them changes
  // The splats sit at the voxel centres, so the bounds are the voxels' centres in the data frame:
  // the blob stands on y = 0 and is 1 m tall, so after the turn y runs from about -1 to 0.
  assert.ok(bounds.max[1] <= 0 && bounds.min[1] > -1.01, JSON.stringify(bounds));
});

/** A chunked blob built in its item group (as AssetLayer holds it), placed at ``x`` metres along
 *  the data frame's x, with its run added to ``runtime``. */
function blobAt(runtime: PhysicsRuntime, x = 0): { run: PhysicsRun; chunks: THREE.Object3D[] } {
  const decoded = decodeChunkedObject(archive());
  const { object, chunks } = buildChunkedObject(decoded);
  const item = new THREE.Group();
  item.add(object);
  item.position.x = x;
  const run = new PhysicsRun(decoded.scene, chunks);
  runtime.add(run);
  return { run, chunks };
}
/** Run the clock at 60 fps until nothing moves (or ``seconds`` pass); whether it came to rest. */
function settle(runtime: PhysicsRuntime, seconds = 30): boolean {
  let now = 0;
  for (let frame = 0; frame < 60 * seconds; frame++) if (!runtime.tick((now += 1000 / 60))) return true;
  return false;
}
const meanY = (chunks: THREE.Object3D[]): number => chunks.reduce((s, c) => s + c.position.y, 0) / chunks.length;

test("its physics: a drop calibrates first, then the chunks fall and the run says when it rests", async (t) => {
  const runtime = new PhysicsRuntime();
  const { run, chunks } = blobAt(runtime);
  const seen: boolean[] = [];
  runtime.onChange = () => seen.push(run.calibrating);
  const before = chunks.map((c) => c.position.y);
  await run.drop(1);
  assert.ok(seen.includes(true) && !run.calibrating && runtime.running && run.progress === 1, seen.join(","));
  assert.ok(chunks.every((c, i) => c.position.y > before[i] + 0.9), "lifted by the drop height");
  assert.ok(settle(runtime), "comes to rest");
  t.diagnostic(run.status);
  assert.match(run.status, /at rest$/);
  // It fell back down: the centroid, lifted 1 m, is near its resting height (it may lie on its side).
  assert.ok(meanY(chunks) < before.reduce((a, b) => a + b, 0) / before.length + 0.3, "it fell");
  runtime.resetAll();
  assert.ok(chunks.every((c, i) => Math.abs(c.position.y - before[i]) < 1e-6), "reset puts it back");
  assert.ok(!runtime.running);
  runtime.dispose();
});

test("two objects share one world: one dropped onto the other is stopped by it", async (t) => {
  /** Seconds the upper blob, dropped 1.5 m, takes to fall 1.2 m: with the other blob below it or not. */
  const fall = async (withBelow: boolean, gravity?: number): Promise<number> => {
    const runtime = new PhysicsRuntime();
    if (gravity !== undefined) runtime.setGravity(gravity);
    if (withBelow) blobAt(runtime);
    const above = blobAt(runtime);
    await above.run.drop(1.5);
    const start = meanY(above.chunks);
    let now = 0, frame = 0;
    for (; frame < 600 && meanY(above.chunks) > start - 1.2; frame++) runtime.tick((now += 1000 / 60));
    runtime.dispose();
    return frame / 60;
  };
  const free = await fall(false), blocked = await fall(true);
  t.diagnostic(`falls 1.2 m in ${free.toFixed(2)} s alone, ${blocked.toFixed(2)} s onto the other`);
  assert.ok(free < 0.6, "alone it falls freely");
  assert.ok(blocked > free + 0.2, "the other one is in the way");
  // At the Moon's gravity (1.62, against 9.81) a free fall takes sqrt(9.81 / 1.62) ~ 2.5x as long.
  const moon = await fall(false, 1.62);
  t.diagnostic(`at the Moon's gravity: ${moon.toFixed(2)} s`);
  assert.ok(Math.abs(moon / free - 2.46) < 0.25);
});

test("an object rests where its item is placed; a reset leaves the others alone", async () => {
  const runtime = new PhysicsRuntime();
  const a = blobAt(runtime, 0), b = blobAt(runtime, 3);
  const restB = b.chunks.map((c) => c.position.clone());
  await a.run.drop(1);
  settle(runtime);
  // Three metres apart they never touch, so b, placed by its item, stays where it was built.
  assert.ok(b.chunks.every((c, i) => c.position.distanceTo(restB[i]) < 0.01), "b stays put");
  const fallenA = a.chunks.map((c) => c.position.clone());
  b.run.reset();
  assert.ok(a.chunks.every((c, i) => c.position.equals(fallenA[i])), "resetting b leaves a as it lies");
  runtime.dispose();
});

test("a shot goes to the object whose chunk it meets first", async () => {
  const runtime = new PhysicsRuntime();
  const near = blobAt(runtime, 0), far = blobAt(runtime, 3);
  await runtime.prepared();
  // Along the data frame's +x from the left, at the blobs' mid-height (data y is down): `near` first.
  const group = near.chunks[0].parent!;
  group.updateWorldMatrix(true, false);
  const ray = new THREE.Ray(new THREE.Vector3(-5, -0.5, 0), new THREE.Vector3(1, 0, 0));
  assert.ok(await near.run.shoot(ray), "it hits");
  settle(runtime);
  assert.match(near.run.status, /pieces/);
  assert.match(far.run.status, /^whole/);
  runtime.dispose();
});

test("a bullet flies on the simulation's clock: it hits on arrival, and waits while paused", async () => {
  const runtime = new PhysicsRuntime();
  const { run, chunks } = blobAt(runtime, 0);
  await runtime.prepared();
  chunks[0].parent!.updateWorldMatrix(true, false);
  const from = (y: number) => new THREE.Ray(new THREE.Vector3(-5, y, 0), new THREE.Vector3(1, 0, 0));
  const hits: THREE.Vector3[] = [];
  assert.equal(await run.shoot(from(-0.5), 0, { onHit: (point) => { hits.push(point); } }), true);
  let now = 1000;
  const frames = (n: number) => { for (let i = 0; i < n; i++) runtime.tick(now += 1000 / 60); };
  frames(8);
  assert.equal(runtime.shots.length, 1);
  assert.match(run.status, /^whole/, "still on its way");
  runtime.pause();
  frames(60);
  assert.ok(runtime.shots[0].flown < 1, "paused, it hangs there");
  await runtime.play();
  frames(20);
  assert.equal(hits.length, 1);
  assert.ok(Math.abs(hits[0].y + 0.5) < 0.01, "it hits where it was aimed");
  assert.match(run.status, /pieces/);
  frames(60);
  assert.equal(runtime.shots.length, 0, "out of the other side and gone");
  assert.equal(await run.shoot(from(-9)), false, "past everything");
  assert.equal(runtime.shots.length, 1, "it flies all the same");
  runtime.resetAll();
  assert.equal(runtime.shots.length, 0);
  runtime.dispose();
});

test("a bullet in flight stays with its pane when another closes, and goes with its own", async () => {
  const runtime = new PhysicsRuntime();
  const { run, chunks } = blobAt(runtime, 0);
  runtime.setPanes(3);
  await runtime.prepared();
  chunks[0].parent!.updateWorldMatrix(true, false);
  const ray = new THREE.Ray(new THREE.Vector3(-5, -0.5, 0), new THREE.Vector3(1, 0, 0));
  const hits: string[] = [];
  for (const pane of [1, 2]) await run.shoot(ray, pane, { onHit: (_, at) => { hits.push(`${pane} now ${at}`); } });
  runtime.closePane(1);
  runtime.setPanes(2);
  settle(runtime);
  assert.deepEqual(hits, ["2 now 1"]);
  assert.match(run.status, /1: whole; 2: \d+ pieces/);
  runtime.dispose();
});

test("an object removed while it calibrates never joins the World; the next one still does", async () => {
  const runtime = new PhysicsRuntime();
  const a = blobAt(runtime), b = blobAt(runtime);
  const ready = runtime.prepared();
  // Calibration yields between 30 ms slices: catch a in one of them, whatever the machine's speed.
  for (let i = 0; i < 1000 && !a.run.calibrating; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(a.run.calibrating, "a is calibrating");
  runtime.remove(a.run);
  const world = await ready;
  assert.equal(world.objects.length, 1, "only b's bodies are in the World");
  assert.ok(!b.run.calibrating && /^whole/.test(b.run.status), b.run.status);
  runtime.dispose();
});

test("each pane has its own World: what happens in one changes nothing in another", async () => {
  const runtime = new PhysicsRuntime();
  const near = blobAt(runtime, 0), far = blobAt(runtime, 3);
  runtime.setPanes(2);
  await runtime.prepared();
  const at = (o: typeof near, pane: number) => {
    runtime.place(pane);
    return o.chunks.map((c) => c.position.toArray());
  };
  assert.ok(!runtime.apart, "alike at first");
  const rest = at(near, 1);
  near.chunks[0].parent!.updateWorldMatrix(true, false);
  const ray = new THREE.Ray(new THREE.Vector3(-5, -0.5, 0), new THREE.Vector3(1, 0, 0));
  assert.ok(await near.run.shoot(ray, 0));
  settle(runtime);
  assert.ok(runtime.apart);
  assert.match(near.run.status, /1: \d+ pieces.*; 2: whole/);
  const broken = at(near, 0);
  assert.notDeepEqual(broken, rest);
  // It may settle by a hair as it stands on the ground.
  at(near, 1).forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - rest[i][k]) < 0.01, "the other pane's stands")));

  // A pane added goes on from the first; one closed takes its World along.
  runtime.setPanes(3);
  await runtime.prepared();
  at(near, 2).forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - broken[i][k]) < 1e-5, "as in the first")));
  const before = near.run.status.match(/1: (\d+) pieces/)![1];
  assert.match(near.run.status, new RegExp(`3: ${before} pieces`));
  runtime.closePane(0);
  runtime.setPanes(2);
  assert.match(near.run.status, /1: whole; 2: \d+ pieces/);

  // Shown in one pane only, it is in no one's way in the other: the shot goes on to the far one.
  runtime.shows = (run, pane) => run !== near.run || pane === 1;
  runtime.refresh();
  assert.ok(await far.run.shoot(ray, 0));
  settle(runtime);
  assert.match(far.run.status, /1: \d+ pieces.*; 2: whole/);
  runtime.setPanes(1);
  assert.ok(!runtime.apart);
  runtime.dispose();
});
