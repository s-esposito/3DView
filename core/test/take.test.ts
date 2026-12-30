// A take of the simulation (physics/take.ts): what is held, moved and let go when, and that it is the same each time.
import { test, before } from "node:test";
import assert from "node:assert/strict";

import { loadBox3d } from "../src/webview/physics/box3d";
import { Sim, World, type PhysicsScene, type Pose } from "../src/webview/physics/sim";
import { Take, type Actor, type Event } from "../src/webview/physics/take";
import { presetScene } from "../src/webview/physics/voxelScene";

let b3: Box3dModule, tower: PhysicsScene, base: Float32Array;
before(async () => {
  b3 = await loadBox3d();
  tower = presetScene({ shape: "tower", radius: 6, chunks: 40, height: 1 });
  const probe = new Sim(b3, tower);
  probe.calibrate();
  base = probe.base!;
  probe.dispose();
});

const box: PhysicsScene = {
  voxelSize: 0.1, chunks: [{ position: [0, 0.2, 0], voxels: [], boxes: [[0, 0, 0, 0.2, 0.2, 0.2]], color: [1, 1, 1] }], welds: [],
};
const at = (x: number, y = 0): Pose => ({ position: [x, y, 0], rotation: [0, 0, 0, 1] });
const actor = (part: Partial<Actor>): Actor => ({ scene: box, base: null, options: { body: "dynamic" }, pose: () => at(0), moves: false, events: [], held: false, ...part });
const from = (t: number, what: Event["what"] = "release") => ({ events: [{ t, what }], held: what === "release" });
const take = (seconds: number, ...actors: Actor[]) => {
  const t = new Take(b3, new World(b3), actors);
  while (!t.has(seconds)) t.step();
  return t;
};
const x = (t: Take, i: number, time: number) => t.at(i, time)[0], y = (t: Take, i: number, time: number) => t.at(i, time)[1];

test("held until it is let go, then it falls; any time of it can be read, between two steps too", () => {
  const t = take(1.5, actor({ pose: () => at(0, 1), ...from(0.5) }));
  assert.ok(Math.abs(y(t, 0, 0.5) - 1.2) < 1e-5, "it hangs");
  assert.ok(Math.abs(y(t, 0, 0.8) - (1.2 - 0.5 * 9.81 * 0.3 ** 2)) < 0.03, `falls for 0.3 s: ${y(t, 0, 0.8)}`);
  assert.ok(Math.abs(y(t, 0, 1.5) - 0.2) < 0.01, "and lies on the ground");
  const [a, m, b] = [36, 36.5, 37].map((k) => y(t, 0, k / 60));
  assert.ok(a > m && m > b && Math.abs(m - (a + b) / 2) < 1e-6);
  t.dispose();
});

test("one that is moved pushes what it meets, keeps its speed when let go, and a moved static one carries", () => {
  const ram = actor({ pose: (s) => at(-2 + 3 * s), moves: true, ...from(0.6) });
  const lift = actor({ options: { body: "static" }, pose: (s) => at(5, s), moves: true, held: true });
  const t = take(1, ram, actor({ pose: () => at(0) }), lift, actor({ pose: () => at(5, 0.4) }));
  assert.ok(Math.abs(x(t, 0, 0.5) + 0.5) < 1e-3, "where its keys have it");
  assert.ok(x(t, 1, 1) > 0.5, `pushed: ${x(t, 1, 1)}`);
  assert.ok(Math.abs(y(t, 3, 1) - 1.6) < 0.05, `carried up: ${y(t, 3, 1)}`);
  t.dispose();
  const alone = take(0.7, { ...ram, pose: (s) => at(-2 + 3 * s, 2) });
  assert.ok(Math.abs(x(alone, 0, 0.7) - 0.1) < 0.02, `goes on: ${x(alone, 0, 0.7)}`);
  alone.dispose();
});

test("a breakable one hangs and lands whole, or breaks in the fall, the same way in every take", () => {
  const its = (height: number, shatterSpeed = Infinity) => actor({ scene: tower, base, options: { shatterSpeed }, pose: () => at(0, height), ...from(0.2) });
  const set = take(0.6, its(0.001));
  assert.equal(set.pieces(0).length, 1, "being let go breaks nothing");
  set.dispose();
  const [a, b] = [0, 1].map(() => take(1.2, its(2, 3)));
  assert.ok(a.pieces(0).length > 5, `${a.pieces(0).length} pieces`);
  for (const time of [0.9, 1.2]) assert.deepEqual(a.at(0, time), b.at(0, time));
  a.dispose();
  b.dispose();
});

test("it crumbles and explodes when it is told to, from where it is by then", () => {
  const its = (what: Event["what"]) => actor({ scene: tower, base, pose: () => at(0), ...from(0.3, what) });
  const spread = (t: Take, time: number) => Math.max(...t.at(0, time).filter((_, k) => k % 7 === 0));
  const [crumbled, blown] = [take(0.8, its("crumble")), take(0.8, its("explode"))];
  assert.equal(crumbled.pieces(0).length, tower.chunks.length);
  assert.ok(blown.pieces(0).length > 5);
  assert.ok(Math.abs(spread(blown, 0.3) - spread(crumbled, 0.3)) < 0.01, "it stands until then");
  assert.ok(spread(blown, 0.8) > spread(blown, 0.3) + 0.3, `flung apart: ${spread(blown, 0.8)}`);
  crumbled.dispose();
  blown.dispose();
});
