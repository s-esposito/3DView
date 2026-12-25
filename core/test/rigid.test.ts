// R2: rigid assets and static bodies — an asset's content mounted on one body with its collision
// shape (rigidObject.ts + voxelize.ts), moved by a PhysicsRun like a chunked object's chunks.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

import { loadBox3d } from "../src/webview/physics/box3d";
import { DEFAULTS, Sim, World, type PhysicsScene } from "../src/webview/physics/sim";
import { PhysicsRun, PhysicsRuntime } from "../src/webview/physics/run";
import { cellShape, collisionShape, voxelizeTriangles, type Shape } from "../src/webview/physics/voxelize";
import { voxelGeometry, type VoxelGrid } from "../src/webview/voxels";
import { geometryShape, mountRigid, toWorldFrame } from "../src/webview/physics/rigidObject";
import { presetScene } from "../src/webview/physics/voxelScene";

let b3: Box3dModule;
before(async () => {
  b3 = await loadBox3d();
});

/** A box mesh's collision shape, ``w`` x ``h`` x ``w`` metres, its geometry as ``mesh`` places it
 *  in the data frame (y down), taken into the World's frame. */
function shapeOf(mesh: THREE.Mesh, size = 1): Shape {
  mesh.updateMatrix();
  const g = mesh.geometry.clone().applyMatrix4(mesh.matrix);
  const positions = toWorldFrame(g.getAttribute("position").array as Float32Array);
  return collisionShape(size, (v) => voxelizeTriangles(positions, g.index!.array, v), { across: 16 });
}
const boxMesh = (w: number, h: number, at: [number, number, number]) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, w));
  m.position.set(...at);
  return m;
};
const worldPos = (o: THREE.Object3D) => { o.updateWorldMatrix(true, false); return new THREE.Vector3().setFromMatrixPosition(o.matrixWorld); };

test("whatever goes in the holder is drawn where it was", () => {
  const parent = new THREE.Group();
  const mesh = boxMesh(0.4, 0.4, [0.3, -1, 0.2]);
  parent.add(mesh);
  const before = worldPos(mesh);
  mountRigid(parent, shapeOf(mesh)).holder.add(mesh);
  assert.ok(worldPos(mesh).distanceTo(before) < 1e-6, `${worldPos(mesh).toArray()} vs ${before.toArray()}`);
});

test("a rigid cube, 1 m up, falls and rests on the ground, no calibration", async () => {
  const parent = new THREE.Group();
  const mesh = boxMesh(0.4, 0.4, [0, -1, 0]); // data frame: y down, so 1 m up
  parent.add(mesh);
  const { scene, node, holder } = mountRigid(parent, shapeOf(mesh));
  holder.add(mesh);
  const runtime = new PhysicsRuntime();
  const run = new PhysicsRun(scene, [node]);
  runtime.add(run);
  await runtime.play();
  assert.ok(!run.calibrating);
  let now = 0;
  for (let f = 0; f < 60 * 10 && runtime.tick((now += 1000 / 60)); f++);
  // Its centre rests at half its height above the ground (World frame, y up), drawn there too.
  assert.ok(Math.abs(node.position.y - 0.2) < 0.04, `centre at ${node.position.y}`);
  assert.ok(Math.abs(worldPos(mesh).y + 0.2) < 0.04, "and drawn there (data frame: -y)");
  runtime.dispose();
});

test("a static box stops a falling blob, which would otherwise reach the ground", () => {
  const blobScene = presetScene({ shape: "blob", radius: 10, chunks: 100, height: 1 });
  const probe = new Sim(b3, blobScene);
  probe.calibrate();
  const fall = (withTable: boolean): number => {
    const world = new World(b3);
    if (withTable) {
      const table = mountRigid(new THREE.Group(), shapeOf(boxMesh(3, 0.5, [0, -0.25, 0]))).scene;
      new Sim(b3, table, { body: "static" }, world);
    }
    const blob = new Sim(b3, blobScene, {}, world);
    blob.base = probe.base;
    blob.setStrength(DEFAULTS.strength);
    blob.reset({ lift: 1 });
    for (let i = 0; i < 180; i++) world.step();
    const x = blob.transforms();
    let low = Infinity;
    for (let k = 1; k < x.length; k += 7) low = Math.min(low, x[k]);
    world.dispose();
    return low;
  };
  const onTable = fall(true), onGround = fall(false);
  assert.ok(onTable > onGround + 0.4, `lowest chunk ${onTable.toFixed(2)} m on the table, ${onGround.toFixed(2)} m without`);
  probe.dispose();
});

test("a shot moves a rigid body and nothing breaks; a static one does not move", () => {
  const scene: PhysicsScene = mountRigid(new THREE.Group(), shapeOf(boxMesh(0.4, 0.4, [0, -0.2, 0]))).scene;
  for (const body of ["dynamic", "static"] as const) {
    const world = new World(b3);
    const sim = new Sim(b3, scene, { body }, world);
    const x0 = sim.transforms()[0];
    assert.equal(world.shoot([-3, 0.2, 0], [1, 0, 0], { speed: 3 })?.sim, sim, "hit");
    for (let i = 0; i < 30; i++) world.step();
    const moved = sim.transforms()[0] - x0;
    if (body === "dynamic") assert.ok(moved > 0.3, `pushed ${moved}`);
    else assert.equal(moved, 0);
    assert.equal(sim.pieceSizes().length, 1);
    world.dispose();
  }
});

test("a scaled item's body is its scaled shape, moves in metres and is drawn where it is", async () => {
  // A 0.4 m cube scaled 2x (0.8 m), its item 1 m up: it falls and rests with its centre at 0.4 m.
  const item = new THREE.Group();
  item.scale.setScalar(2);
  item.position.y = -1; // data frame: y down, so 1 m up
  const mesh = boxMesh(0.4, 0.4, [0, 0, 0]);
  item.add(mesh);
  item.updateMatrix();
  mesh.updateMatrix();
  const g = mesh.geometry.clone().applyMatrix4(mesh.matrix);
  const shape = geometryShape({ positions: g.getAttribute("position").array as Float32Array, index: g.index!.array }, "dynamic", item.scale);
  const { scene, node, holder } = mountRigid(item, shape);
  holder.add(mesh);
  const runtime = new PhysicsRuntime();
  const run = new PhysicsRun(scene, [node]);
  runtime.add(run);
  await runtime.play();
  let now = 0;
  for (let f = 0; f < 60 * 10 && runtime.tick((now += 1000 / 60)); f++);
  const centre = worldPos(mesh); // the item's frame is the world here: y down
  assert.ok(Math.abs(centre.y + 0.4) < 0.05, `drawn centre at ${centre.y} (expected -0.4)`);
  mesh.geometry.computeBoundingBox();
  const size = mesh.geometry.boundingBox!.getSize(new THREE.Vector3()).multiply(new THREE.Vector3().setFromMatrixScale(mesh.matrixWorld));
  assert.ok(Math.abs(size.x - 0.8) < 1e-6, `drawn 0.8 m wide, ${size.x}`);
  runtime.dispose();
});

test("a shot at a scaled item goes where the ray points (at the default unit, 1 m)", async () => {
  // A 0.4 m cube scaled 2x, 2 m to the side, resting on the ground: a shot level with its centre
  // (0.4 m up) hits it; one at 0.9 m up, above it (it is 0.8 m tall), misses.
  const item = new THREE.Group();
  item.scale.setScalar(2);
  item.position.set(2, -0.4, 0); // data frame: y down
  const mesh = boxMesh(0.4, 0.4, [0, 0, 0]);
  item.add(mesh);
  item.updateMatrixWorld(true);
  const g = mesh.geometry.clone();
  const shape = geometryShape({ positions: g.getAttribute("position").array as Float32Array, index: g.index!.array }, "dynamic", item.scale);
  const { scene, node, holder } = mountRigid(item, shape);
  holder.add(mesh);
  const runtime = new PhysicsRuntime();
  const run = new PhysicsRun(scene, [node]);
  runtime.add(run);
  await runtime.prepared();
  item.updateMatrixWorld(true);
  const from = (y: number) => new THREE.Ray(new THREE.Vector3(-3, -y, 0), new THREE.Vector3(1, 0, 0)); // y down
  assert.equal(await run.shoot(from(0.9)), false, "above it: a miss");
  assert.equal(await run.shoot(from(0.4)), true, "level with its centre: a hit");
  runtime.dispose();
});

/** A rigid box body of ``w`` scene units at World y ``y`` (its centre), in ``world``. */
function boxBody(world: World, w: number, y: number): Sim {
  const s = shapeOf(boxMesh(w, w, [0, -y, 0]), w / 0.4); // data frame: y down
  return new Sim(b3, mountRigid(new THREE.Group(), s).scene, {}, world);
}
const centreY = (sim: Sim) => sim.transforms()[1];

test("the floor: a box rests on it where it is; with none, it falls past and is lost under it", () => {
  const onFloor = new World(b3, { floor: -2 });
  const a = boxBody(onFloor, 0.4, 1);
  for (let i = 0; i < 240; i++) onFloor.step();
  assert.ok(Math.abs(centreY(a) - (-2 + 0.2)) < 0.03, `rests at ${centreY(a)} (expected -1.8)`);
  onFloor.setFloor(null);
  for (let i = 0; i < 240; i++) onFloor.step();
  assert.ok(a.lost.has(0) && centreY(a) < -12 + 0.5, `lost below the old floor: ${centreY(a)}, lost ${a.lost.has(0)}`);
  // The floor back: a lost body stays asleep where it went (woken, it would fall forever).
  onFloor.setFloor(-2);
  assert.equal(onFloor.awake, 0, "a lost body was woken");
  onFloor.dispose();
});

test("a floor that stays where it is wakes nothing; a moved one wakes what rests", () => {
  const world = new World(b3, { floor: -2 });
  const a = boxBody(world, 0.4, 1);
  for (let i = 0; i < 600 && world.awake > 0; i++) world.step();
  assert.equal(world.awake, 0, "came to rest");
  world.setFloor(-2); // what every change of the scene's bounds does
  assert.equal(world.awake, 0, "the same floor woke it");
  world.setFloor(-3);
  assert.equal(a.awake, 1, "a moved floor must wake what rested on it");
  world.dispose();
});

test("a scene in centimetres falls at the same rate in metres as one in metres", () => {
  // 0.3 s of free fall: 0.5 g t^2 = 0.44 m, whatever the unit.
  for (const unit of [1, 0.01]) {
    const world = new World(b3, { unit, floor: null });
    const box = boxBody(world, 0.4 / unit, 0);
    for (let i = 0; i < 18; i++) world.step();
    const fallen = -centreY(box) * unit;
    assert.ok(Math.abs(fallen - 0.44) < 0.05, `unit ${unit}: fell ${fallen.toFixed(3)} m`);
    world.dispose();
  }
});

test("a new scene unit rebuilds the World: a breakable object joins again, whole, at rest", async () => {
  const runtime = new PhysicsRuntime();
  const blob = presetScene({ shape: "blob", radius: 6, chunks: 12, height: 1 });
  const nodes = blob.chunks.map((c) => { const n = new THREE.Group(); n.position.set(...c.position); return n; });
  const turn = new THREE.Group();
  turn.add(...nodes);
  new THREE.Group().add(turn);
  const run = new PhysicsRun(blob, nodes);
  runtime.add(run);
  await runtime.prepared();
  runtime.setUnit(0.5);
  await runtime.prepared();
  assert.ok(!run.calibrating && /^whole/.test(run.status), run.status);
  runtime.dispose();
});

test("a new scene unit mid-calibration: the object joins the new World, not the destroyed one", async () => {
  const runtime = new PhysicsRuntime();
  const blob = presetScene({ shape: "blob", radius: 6, chunks: 12, height: 1 });
  const nodes = blob.chunks.map((c) => { const n = new THREE.Group(); n.position.set(...c.position); return n; });
  const turn = new THREE.Group();
  turn.add(...nodes);
  new THREE.Group().add(turn);
  const run = new PhysicsRun(blob, nodes);
  runtime.add(run);
  const first = runtime.prepared(); // what Play awaits
  while (!run.calibrating) await new Promise((r) => setTimeout(r, 1));
  runtime.setUnit(0.5); // while it calibrates in the first World
  await assert.doesNotReject(first, "the calibration went on into the destroyed World");
  const world = await runtime.prepared();
  const sim = (run as unknown as { sims: Sim[] }).sims[0];
  assert.ok(sim && sim.world === world && !world.disposed, "joined a destroyed World");
  assert.ok(!run.calibrating && /^whole/.test(run.status), run.status);
  runtime.dispose();
});

test("a voxel grid collides as its own cells, where they are drawn", () => {
  // A slab two cells high with one cell on it, off the origin, its cells no cubes.
  const cells: number[] = [];
  for (let x = 0; x < 100; x++) for (let y = 0; y < 90; y++) for (let z = 0; z < 2; z++) cells.push(x - 5, y, z);
  cells.push(10, 10, 2);
  const grid: VoxelGrid = { cells: Int32Array.from(cells), size: [0.25, 0.5, 0.1], origin: [3, -2, 1] };
  const drawn = voxelGeometry(grid);
  const scale = new THREE.Vector3(2, 1, 3);
  for (const body of ["static", "dynamic"] as const) {
    const { boxes } = geometryShape({ grid }, body, scale);
    assert.equal(boxes.length, 2);
    drawn.computeBoundingBox();
    const { min, max } = drawn.boundingBox!; // the World's frame: y and z turned
    const lo = [min.x * 2, -max.y, -max.z * 3], hi = [max.x * 2, -min.y, -min.z * 3];
    for (let a = 0; a < 3; a++) {
      assert.ok(Math.abs(Math.min(...boxes.map((b) => b[a] - b[a + 3])) - lo[a]) < 1e-4);
      assert.ok(Math.abs(Math.max(...boxes.map((b) => b[a] + b[a + 3])) - hi[a]) < 1e-4);
    }
  }
});

test("a hollow voxel grid is filled as a dynamic body, and one too large or fine falls back", () => {
  const shell: number[] = [];
  for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) for (let z = 0; z < 5; z++) {
    if ([x, y, z].some((v) => v === 0 || v === 4)) shell.push(x, y, z);
  }
  const shape = (fill: boolean, maxBoxes = 100) => cellShape(shell, [0, 0, 0], [1, 1, 1], { fill, maxBoxes });
  assert.deepEqual(shape(true)!.boxes, [[2.5, 2.5, 2.5, 2.5, 2.5, 2.5]]);
  assert.ok(shape(false)!.boxes.length > 1);
  assert.equal(shape(false, 2), undefined);
  const sparse: VoxelGrid = { cells: Int32Array.from([0, 0, 0, 900, 900, 900]), size: [1, 1, 1], origin: [0, 0, 0] };
  assert.equal(geometryShape({ grid: sparse }, "static").boxes.length, 2, "by the coarser shape");
  assert.equal(cellShape([0, 0, 0, 90000, 90000, 90000], [0, 0, 0], [1, 1, 1], { fill: false, maxBoxes: 100 }), undefined);
});
