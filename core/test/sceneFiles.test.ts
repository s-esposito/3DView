import { test } from "node:test";
import assert from "node:assert/strict";
import type { HostToWebview, SceneManifest } from "../src/shared/messages";
import { contentKey, filesBeside, joining, nextName, renameItems, openScene, packScene, sceneIn, type ReadFile } from "../src/shared/sceneFiles";
import { unzip, zip } from "../src/shared/zip";
import { setSideFiles, sideFileUrl } from "../src/webview/sideFiles";

const asset = (id: string, uri: string, name: string): HostToWebview => ({ type: "addAsset", id, label: id, asset: { uri, name } });
const IMAGES = "# two photos\n1 1 0 0 0 0 0 0 1 left/a b.jpg\n\n2 1 0 0 0 0 0 0 1 gone.jpg\n\n";
const FILES: Record<string, string> = {
  "blob:1": "mtllib ../up/robot.mtl\nv 0 0 0", // dropped, with what is beside it
  "blob:1 ../up/robot.mtl": "newmtl a\nmap_Kd -s 1 1 1 tex\\skin one.png\nbump -bm 0.5 gone.png",
  "blob:1 tex/skin one.png": "skin",
  "https://x.org/a/car/car.gltf": JSON.stringify({ buffers: [{ uri: "../shared/car%201.bin" }, { uri: "data:,x" }], images: [{ uri: "paint.png" }] }),
  "https://x.org/a/shared/car%201.bin": "bin", "https://x.org/a/car/paint.png": "paint",
  "blob:2": "splats", "blob:3": "more splats", "blob:4": "sky", "blob:5": "talk",
  "https://x.org/m/cameras.txt": "", "https://x.org/m/images.txt": IMAGES, "https://x.org/m/points3D.txt": "",
  "https://x.org/photos/left/a%20b.jpg": "photo",
};
const read: ReadFile = async (url, beside) => {
  const text = FILES[beside ? `${beside} ${url}` : url];
  if (text === undefined) throw new Error("404");
  return new Blob([text]);
};
const SCENE: SceneManifest = { version: 2, sources: [
  { type: "configure", environment: "room" },
  asset("robot", "blob:1", "robot.obj"), asset("car", "https://x.org/a/car/car.gltf", "car.gltf"),
  asset("one", "blob:2", "cloud.ply"), asset("same", "blob:2", "cloud.ply"), asset("dead", "https://x.org/dead.glb", "dead.glb"),
  { type: "addGroup", id: "seq", label: "run/1", grouping: "temporal", members: [asset("f0", "blob:2", "f.ply"), asset("f1", "blob:3", "cloud.ply")] as never },
  { type: "loadColmap", id: "m", label: "sparse/0", format: "txt", source: "/home/me/m", imageBaseUrl: "https://x.org/photos/",
    urls: { cameras: "https://x.org/m/cameras.txt", images: "https://x.org/m/images.txt", points3d: "https://x.org/m/points3D.txt" } },
  { type: "addEnvironment", id: "env", source: "blob:4", name: "sky.hdr" },
  { type: "setHead", id: "h", animation: "blob:5", animationName: "talk.npz", eyes: [5, 0] },
] };

test("a scene with its files as one .zip, and back: files beside files, one used twice, photos, what could not be read", async () => {
  const { files, left } = packScene(SCENE, read), packed = await unzip(await zip(files));
  assert.deepEqual([...packed.keys()].sort(), [
    "files/car/car/car.gltf", "files/car/car/paint.png", "files/car/shared/car 1.bin", "files/cloud (2).ply", "files/cloud.ply",
    "files/robot/up/robot.mtl", "files/robot/_/robot.obj", "files/robot/up/tex/skin one.png", "files/sky.hdr",
    "files/sparse-0/images/left/a b.jpg", "files/sparse-0/sparse/cameras.txt", "files/sparse-0/sparse/images.txt", "files/sparse-0/sparse/points3D.txt",
    "files/talk.npz", "scene.json",
  ].sort());
  assert.deepEqual(left, ["gone.png", "dead.glb", "1 photos of sparse/0"]);
  const saved = JSON.parse(await (await packed.get("scene.json")!()).text()) as SceneManifest;
  assert.ok(!JSON.stringify(saved).match(/blob:|\/home\/me/), "nothing of this computer");

  // As one unpacks it, in a folder.
  const there = new Map([...packed].map(([path, open]) => [`street/${path}`, open]));
  const contents = new Map<string, Blob>(), text = (url: string) => contents.get(url)!.text();
  const toUrl = (file: Blob) => (contents.set(`blob:${contents.size + 10}`, file), `blob:${contents.size + 9}`);
  const { messages, missing } = await openScene(sceneIn(there)!, there, toUrl, setSideFiles);
  assert.deepEqual(missing, []);
  const by = (id: string) => messages.find((m) => "id" in m && m.id === id) as never as { asset: { uri: string; name: string }; members: { asset: { uri: string } }[] };
  assert.equal(by("dead").asset.uri, "https://x.org/dead.glb"); // a link stays one
  assert.equal(by("one").asset.uri, by("same").asset.uri);
  assert.deepEqual(await Promise.all(by("seq").members.map((m) => text(m.asset.uri))), ["splats", "more splats"]);
  const robot = by("robot").asset, car = by("car").asset.uri;
  assert.equal(robot.name, "robot.obj");
  assert.equal(await text(sideFileUrl(robot.uri, "blob:https://y.org/../up/tex/skin one.png")), "skin");
  assert.equal(await text(sideFileUrl(car, "blob:https://y.org/../shared/car%201.bin")), "bin");
  const model = messages.find((m) => m.type === "loadColmap") as Extract<HostToWebview, { type: "loadColmap" }>;
  assert.equal(await text(model.imageUrls!["left/a b.jpg"]), "photo");
  assert.equal(await text(model.urls.images), IMAGES);
  const env = messages.find((m) => m.type === "addEnvironment") as { source: string; name: string };
  assert.deepEqual([env.name, await text(env.source)], ["sky.hdr", "sky"]);
  const head = messages.find((m) => m.type === "setHead") as { animation: string; animationName: string };
  assert.deepEqual([head.animationName, await text(head.animation)], ["talk.npz", "talk"]);
});

test("a dropped scene.json: its files by path or else by name; without those that did not come", async () => {
  const sources = [asset("a", "sub/a.ply", "a.ply"), asset("b", "b.ply", "b.ply"), { type: "setHead", id: "h", animation: "c.npz", eyes: [1, 2] }, { type: "addText", id: "t", text: "hi" }];
  const files = (paths: string[]) => new Map(paths.map((p) => [p, async () => new Blob([p.endsWith(".json") ? JSON.stringify({ version: 2, sources }) : p])]));
  const dropped = files(["d/deep/scene.json", "d/scene.json", "a.ply"]);
  assert.equal(sceneIn(dropped), "d/scene.json");
  const { messages, missing } = await openScene("d/scene.json", dropped, () => "blob:a", () => {});
  assert.deepEqual(messages, [asset("a", "blob:a", "a.ply"), { type: "setHead", id: "h", eyes: [1, 2] }, sources[3]]);
  assert.deepEqual(missing, ["d/b.ply", "d/c.npz"]);
  assert.equal(sceneIn(files(["my.json"])), "my.json");
  assert.equal(sceneIn(files(["my.json", "a.ply"])), undefined);
});

test("the files a .glb names outside itself", async () => {
  const json = new TextEncoder().encode(JSON.stringify({ images: [{ uri: "t.png" }, { bufferView: 0 }, { uri: "https://x.org/u.png" }] }));
  const head = new Uint32Array([0x46546c67, 2, 20 + json.length, json.length, 0x4e4f534a]);
  assert.deepEqual(await filesBeside("a.GLB", new Blob([head, json])), ["t.png"]);
  assert.deepEqual(await filesBeside("a.glb", new Blob(["no"])), []);
});

test("what is a change to save: not a look around, nor a file read again", () => {
  const key = (uri: string, ...more: HostToWebview[]) => contentKey([asset("a", uri, "a.ply"), ...more]);
  assert.equal(key("https://x.org/a.ply?v=2", { type: "setFrame", id: "a", frame: 3 }, { type: "configure", theme: "light" }), key("https://x.org/a.ply", { type: "configure" }));
  assert.notEqual(key("a.ply", { type: "setItemVisible", id: "a", visible: false }), key("a.ply"));
});

test("a scene added to another: its items alone, under ids that are free, still about each other", () => {
  const scene: HostToWebview[] = [
    { type: "configure", ambient: 0 }, { type: "setView", position: [0, 0, 0], target: [1, 1, 1] },
    { type: "groupItems", id: "g", label: "car" }, asset("car", "car", "car.glb"), { type: "setParent", id: "car", parent: "g" },
    { type: "addCamera", id: "car-2", lookAt: { item: "car" } }, { type: "addText", id: "t", text: "car", item: "car" },
    { type: "setTimeline", timeline: { duration: 1, camera: "car-2", tracks: [{ property: "orbit", items: ["car"], keys: [] }] } },
    { type: "physics", action: "play" }, { type: "addEnvironment", id: "sky", source: "studio" }, { type: "setItemPanes", id: "sky", panes: [1] },
  ];
  const added = joining(scene, new Set(["car"]), { timeline: false, environment: true });
  assert.deepEqual(added, [
    scene[2], { ...scene[3], id: "car-3" }, { type: "setParent", id: "car-3", parent: "g" },
    { type: "addCamera", id: "car-2", lookAt: { item: "car-3" } }, { type: "addText", id: "t", text: "car", item: "car-3" },
    { type: "setTimeline", timeline: { duration: 1, camera: "car-2", tracks: [{ property: "orbit", items: ["car-3"], keys: [] }] } },
    { ...scene[9], panes: [] },
  ]);
  assert.deepEqual(joining(scene, new Set(), { timeline: true, environment: false }), [...scene.slice(2, 7), ...scene.slice(9)]);
  const cuts = (value: string) => ({ property: "camera" as const, keys: [{ t: 0, value }] });
  assert.deepEqual(renameItems([cuts("car"), { property: "color", items: ["car"], keys: [{ t: 0, value: "car" }] }], new Map([["car", "car-2"]])),
    [cuts("car-2"), { property: "color", items: ["car-2"], keys: [{ t: 0, value: "car" }] }], "the cameras that it cuts to");
  // A copy's: a model given parsed is as it was, and a name counts on.
  const data = { positions: new Float32Array(3), images: [{ id: "car" }] };
  assert.equal(renameItems({ id: "car", data }, new Map([["car", "car-2"]])).data, data);
  assert.deepEqual(["Crate", "Crate 2"].map((label) => nextName(label, new Set(["Crate", "Crate 2"]))), ["Crate 3", "Crate 3"]);
});
