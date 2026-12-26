// render.mjs as it is used: the command, on scenes that render and on ones that cannot. Needs the build and a Chrome.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const grid = path.join(here, "../core/test/fixtures/voxels/dense.npy");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3dview-render-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));

const file = (name) => path.join(dir, name);
fs.copyFileSync(grid, file("grid 1.npy"));
const asset = (uri) => ({ type: "addAsset", id: "grid", asset: { uri, name: "grid.npy" } });
const scene = (name, sources) => {
  fs.writeFileSync(file(name), JSON.stringify({ version: 2, sources }));
  return file(name);
};
const render = (...args) =>
  new Promise((resolve) =>
    execFile(process.execPath, [path.join(here, "render.mjs"), "--size", "160x90", ...args], (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr })));
/** A PNG's width and height. */
const sizeOf = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];

describe("render.mjs", { concurrency: 3 }, () => { // each a browser or three
test("a scene gives the same picture each time, at its size", async () => {
  const splat = Buffer.alloc(32); // one Gaussian: where, how large, its colour, how turned
  [2, 0, 0, 1, 1, 1].forEach((v, i) => splat.writeFloatLE(v, 4 * i));
  splat.set([255, 0, 0, 255, 255, 128, 128, 128], 24);
  fs.writeFileSync(file("one.splat"), splat);
  const from = scene("scene.json", [asset("grid%201.npy"), { type: "addAsset", id: "splat", asset: { uri: "one.splat", name: "one.splat" } }]);
  const runs = await Promise.all(["a.png", "b.png"].map((out) => render(from, "-o", file(out), "--scale", "2")));
  for (const { code, stderr } of runs) assert.equal(code, 0, stderr);
  const [a, b] = ["a.png", "b.png"].map((out) => fs.readFileSync(file(out)));
  assert.deepEqual(sizeOf(a), [320, 180]);
  assert.ok(a.equals(b));
  assert.ok(a.length > 1000, "something is in it");
});

test("a picture is of the timeline's time asked for, and a video of all of it", async () => {
  const from = scene("moving.json", [
    asset("grid%201.npy"),
    { type: "setTimeline", timeline: { duration: 0.5, tracks: [{ property: "cameraOrbit", keys: [{ t: 0, value: 0 }, { t: 0.5, value: 90 }] }] } },
    { type: "timeline", action: "play" },
  ]);
  const outs = await Promise.all([
    render(from, "-o", file("0.png")), render(from, "-o", file("1.png"), "--time", "0.25"), render(from, "-o", file("v.mp4"), "--fps", "10"),
  ]);
  for (const { code, stderr } of outs) assert.equal(code, 0, stderr);
  assert.ok(!fs.readFileSync(file("0.png")).equals(fs.readFileSync(file("1.png"))));
  assert.ok(fs.statSync(outs[2].stdout.trim()).size > 500);
});

test("a camera of the scene: at its own size, or another", async () => {
  const from = scene("shot.json", [asset("grid%201.npy"), { type: "addCamera", id: "side", position: [9, -3, -9], size: [300, 200] }]);
  const args = [path.join(here, "render.mjs"), from, "--camera", "side"];
  const take = (out, ...more) => new Promise((resolve) => execFile(process.execPath, [...args, "-o", file(out), ...more], (err, _, stderr) => resolve(stderr)));
  const [own, twice, other] = await Promise.all([take("own.png"), take("twice.png", "--scale", "2"), take("other.png", "--camera", "front")]);
  assert.equal(own + twice, "");
  assert.deepEqual(["own.png", "twice.png"].map((out) => sizeOf(fs.readFileSync(file(out)))), [[300, 200], [600, 400]]);
  assert.match(other, /no camera "front" \(side\)/);
});

test("--view, though the timeline has a camera: with the view's own lens", async () => {
  const film = { type: "addCamera", id: "film", position: [9, -3, -9], target: [0, 0, 0], fov: 20 };
  const timeline = (camera) => ({ type: "setTimeline", timeline: { duration: 1, tracks: [], ...camera } });
  const scenes = [{ camera: "film" }, {}].map((camera, i) => scene(`view${i}.json`, [asset("grid%201.npy"), film, timeline(camera)]));
  const outs = await Promise.all([...scenes, scenes[0]].map((from, i) => render(from, "-o", file(`view${i}.png`), ...(i < 2 ? ["--view", "0,-3,-12,0,0,0"] : []))));
  for (const { code, stderr } of outs) assert.equal(code, 0, stderr);
  const [viewed, plain, filmed] = [0, 1, 2].map((i) => fs.readFileSync(file(`view${i}.png`)));
  assert.ok(viewed.equals(plain));
  assert.ok(!viewed.equals(filmed));
});

test("the camera of a reconstruction's photo", async () => {
  for (const [name, text] of [["cameras", "1 PINHOLE 200 100 150 150 100 50"], ["images", "1 1 0 0 0 0 0 4 1 left/a.jpg\n"], ["points3D", "1 0 0 0 255 0 0 0"]]) fs.writeFileSync(file(`${name}.txt`), text);
  const from = scene("model.json", [{ type: "loadColmap", id: "m", label: "m", format: "txt", urls: { cameras: "cameras.txt", images: "images.txt", points3d: "points3D.txt" } }]);
  const run = (camera) => new Promise((resolve) => execFile(process.execPath, [path.join(here, "render.mjs"), from, "--camera", camera, "-o", file("photo.png")], (err, _, stderr) => resolve(stderr)));
  assert.equal(await run("m/left/a.jpg"), "");
  assert.deepEqual(sizeOf(fs.readFileSync(file("photo.png"))), [200, 100]);
  assert.match(await run("m/b.jpg"), /No photo "b\.jpg" in "m"/);
  // As a folder: the same reconstruction, called as that.
  fs.mkdirSync(file("garden/sparse/0"), { recursive: true });
  for (const name of ["cameras", "images", "points3D"]) fs.copyFileSync(file(`${name}.txt`), file(`garden/sparse/0/${name}.txt`));
  const [folder, none] = await Promise.all([render(file("garden"), "--report"), render(path.join(here, "../docs"), "--report")]);
  assert.match(folder.stdout, /^garden: reconstruction, 1 points, 1 photos/m);
  assert.match(none.stderr, /No COLMAP reconstruction in/);
});

test("each camera of the scene, into a folder", async () => {
  const cameras = [["side", [300, 200]], ["from above", [90, 120]]];
  const from = scene("shots.json", [asset("grid%201.npy"), ...cameras.map(([id, size], i) => ({ type: "addCamera", id, position: [9, -3 - 9 * i, -9], size }))]);
  const run = (out) => new Promise((resolve) => execFile(process.execPath, [path.join(here, "render.mjs"), from, "--camera", "all", "-o", file(out)], (err, _, stderr) => resolve(stderr)));
  assert.equal(await run("figures"), "");
  assert.deepEqual(["side.png", "from-above.png"].map((out) => sizeOf(fs.readFileSync(file(`figures/${out}`)))), [[300, 200], [90, 120]]);
});

test("a report: what is in the items, and what is wrong with them; a picture warns of it", async () => {
  const ply = (rows) => `ply\nformat ascii 1.0\nelement vertex ${rows.length}\nproperty float x\nproperty float y\nproperty float z\nend_header\n${rows.join("\n")}\n`;
  fs.writeFileSync(file("points.ply"), ply(["0 0 0", "1 2 3", "nan 0 0"]));
  fs.writeFileSync(file("none.ply"), ply([]));
  const from = scene("report.json", ["points.ply", "none.ply", "nope.ply"].map((name) => ({ type: "addAsset", id: name.slice(0, -4), asset: { uri: name, name } })));
  const good = [file("points.ply"), file("none.ply")];
  const [text, json, picture] = await Promise.all([render(from, "--report"), render(from, "--report", "-o", file("report.out.json")), render(...good, "-o", file("warned.png"))]);
  assert.match(text.stdout, /points "points\.ply": points, 3 points, from \(0, 0, 0\) to \(1, 2, 3\)[^!]*! notFinite: 1 of its 3[^!]*none[^!]*! empty[^!]*nope\s+! not loaded: .*404/);
  assert.equal(json.code, 0, json.stderr);
  const { items, failed } = JSON.parse(fs.readFileSync(file("report.out.json"), "utf8"));
  assert.deepEqual([items.map((i) => [i.id, i.bounds, i.problems.length]), failed.map((f) => f.id)],
    [[["points", { min: [0, 0, 0], max: [1, 2, 3] }, 1], ["none", null, 1]], ["nope"]]);
  assert.match(picture.stderr, /points\.ply\): 1 of its 3 .*NaN[^]*none\.ply\): There is nothing in it/);
});

test("placed by what is to be in the picture, for a turn too; and what does not go together", async () => {
  const from = file("grid 1.npy");
  const [near, turn, unknown, both] = await Promise.all([
    render(from, "--y-up", "--frame", "all", "--from", "0,0,-1", "-o", file("near.png")), render(from, "--turntable", "0.3", "--fps", "10", "-o", file("turn.mp4")),
    render(from, "--frame", "gird", "-o", file("x.png")), render(from, "--view", "0,0,0,1,1,1", "--frame", "all", "-o", file("x.png")),
  ]);
  for (const { code, stderr } of [near, turn]) assert.equal(code, 0, stderr);
  assert.ok(fs.statSync(turn.stdout.trim()).size > 500);
  assert.match(unknown.stderr, /no item "gird" \(grid 1\)/);
  assert.match(both.stderr, /--view or --frame, not both/);
});

test("what cannot be loaded is said, with exit code 1 and no output", async () => {
  const cases = [
    [scene("missing.json", [asset("nope.npy")]), /nope\.npy.*404[\s\S]*--root/],
    [scene("unknown.json", [{ type: "dance" }]), /unsupported message type "dance"$/m],
    [file("nowhere.json"), /No such file/],
  ];
  const out = file("never.png");
  for (const [from, says] of cases) {
    const { code, stderr } = await render(from, "-o", out);
    assert.equal(code, 1);
    assert.match(stderr, says);
  }
  assert.ok(!fs.existsSync(out));
});
});
