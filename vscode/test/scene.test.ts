import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { HostToWebview } from "@3dview/core";
import { addMessage, addsIn, colmapDirs, filesIn, group, isSceneFile, localize, parseScene, relativize, restorable, type AddMessage } from "../src/host/scene";
import { clashes, inOrder, sceneChanges, taking } from "../src/host/sceneChanges";
import { extract, readArchive, writeArchive, writeScene } from "../src/host/saving";

const byId = (...adds: AddMessage[]) => new Map(adds.flatMap((m) =>
  [m, ...(m.type === "addGroup" ? (m.members as AddMessage[]) : [])].map((x) => [x.id, x] as const)));

test("a scene saved from the viewer opens again from its folder, wherever that is moved", () => {
  const model = addMessage({ kind: "colmap", modelDir: "/data/garden/sparse/0", imagesDir: "/data/garden/images" }, "colmap-1");
  const mesh = addMessage({ kind: "asset", file: "/data/a b#1/mug.glb" }, "asset-1");
  const frames = group([{ kind: "asset", file: "/data/seq/0.ply" }, { kind: "asset", file: "/data/seq/1.ply" }], "group-1");
  // As the viewer writes them: its own addresses, and a model's folder it never had a URL for.
  const viewer: HostToWebview[] = [
    { type: "loadColmap", id: "colmap-1", label: "Garden", format: "bin", urls: { cameras: "sparse/0/cameras.bin", images: "sparse/0/images.bin", points3d: "sparse/0/points3D.bin" }, imageBaseUrl: "images/" },
    { type: "addAsset", id: "asset-1", label: "mug.glb", asset: { uri: "https://file+.vscode-resource.vscode-cdn.net/data/a%20b%231/mug.glb?v=3", name: "mug.glb" } },
    { type: "addGroup", id: "group-1", label: "seq", grouping: "temporal", members: [
      { type: "addAsset", id: "group-1/0", label: "0.ply", asset: { uri: "x", name: "0.ply" } },
      { type: "addAsset", id: "group-1/1", label: "1.ply", asset: { uri: "y", name: "1.ply" } },
    ] },
    { type: "setItemVisible", id: "asset-1", visible: false },
  ];
  const local = localize(viewer, byId(model, mesh, frames), () => undefined);
  assert.deepEqual(restorable(local), local);
  // One dropped into the viewer is not another of its id, and once saved it is read from there.
  const dropped: HostToWebview = { type: "addAsset", id: "asset-1", label: "new", asset: { uri: "blob:1", name: "d.glb" } }, there = { ...dropped, asset: { uri: "file:///data/files/d.glb", name: "d.glb" } };
  assert.deepEqual(localize([dropped], byId(mesh), () => undefined), [dropped]);
  assert.deepEqual(localize([dropped], byId(mesh), () => undefined, new Map([["blob:1", there]])), [there]);
  // Undone, an item is read from another file again than the last message of it said.
  const old: HostToWebview = { type: "addAsset", id: "asset-1", label: "mug.glb", asset: { uri: "file:///data/old.glb", name: "old.glb" } };
  assert.deepEqual(localize([old], byId(mesh), (url) => url), [old]);
  // Two models of one folder, with other photos.
  const masks = addMessage({ kind: "colmap", modelDir: "/data/garden/sparse/0", imagesDir: "/data/garden/masks" }, "colmap-2"), dir = "/data/garden/sparse/0";
  const both = [model, masks].map((m) => ({ ...m, source: dir }) as HostToWebview);
  assert.deepEqual(localize(both, new Map([...byId(model, masks), [dir, masks]]), () => undefined).map((m) => m.type === "loadColmap" && m.imageBaseUrl), [model, masks].map((m) => m.type === "loadColmap" && m.imageBaseUrl));
  const saved = relativize(local, "/data/scenes");
  const text = JSON.stringify({ version: 2, sources: saved });
  assert.ok(!text.includes("vscode") && !text.includes("/data/"), text);

  const moved = parseScene(text, "file:///home/me/scenes/scene.json");
  const [colmap, asset, sequence] = addsIn(moved);
  assert.deepEqual(colmapDirs(colmap as Extract<HostToWebview, { type: "loadColmap" }>), {
    modelDir: "/home/me/garden/sparse/0", imagesDir: `/home/me/garden/images${path.sep}`,
  });
  assert.equal(colmap.label, "Garden");
  assert.deepEqual(filesIn(asset), ["/home/me/a b#1/mug.glb"]);
  assert.deepEqual(filesIn(sequence), ["/home/me/seq/0.ply", "/home/me/seq/1.ply"]);
  assert.deepEqual(moved.at(-1), { type: "setItemVisible", id: "asset-1", visible: false });
});

test("what was dropped from outside VS Code is not restored, nor what is about it", () => {
  const scene: HostToWebview[] = [
    { type: "configure", upright: true },
    { type: "addAsset", id: "dnd-1", label: "m.glb", asset: { uri: "m.glb", name: "m.glb" } },
    { type: "setMaterial", id: "dnd-1", roughness: 1 },
    { type: "addAsset", id: "asset-1", label: "h", asset: { uri: "file:///h.npz", name: "h.npz" } },
    { type: "setHead", id: "asset-1", head: [0, 20, 0], animation: "clip.npz" },
    { type: "addEnvironment", id: "env", source: "sunset" },
    { type: "addEnvironment", id: "env-2", source: "sky.hdr" },
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(restorable(scene))), [scene[0], scene[3], { type: "setHead", id: "asset-1", head: [0, 20, 0] }, scene[5]]);
});

test("a scene that needs the web, or is no scene, says so", () => {
  const web = { sources: [{ type: "addAsset", id: "a", label: "a", asset: { uri: "https://example.org/a.glb", name: "a.glb" } }] };
  assert.throws(() => parseScene(JSON.stringify(web), "file:///s/scene.json"), /example\.org/);
  assert.throws(() => parseScene("{}", "file:///s/scene.json"), /sources/);
});

test("scene files are known by their name", () => {
  assert.deepEqual(["/a/scene.json", "scene.json", "mug.scene.json", "/a/obscene.json", "package.json"].map(isSceneFile), [true, true, true, false, false]);
});

test("a scene is saved with what was dropped into the viewer beside it, or whole as a .zip that unpacks to the same", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3dview-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.mkdirSync(path.join(dir, "files"));
  fs.writeFileSync(path.join(dir, "files", "mug.obj"), "another");
  fs.writeFileSync(path.join(dir, "disk.glb"), "disk");
  const asset = (id: string, uri: string, name: string): HostToWebview => ({ type: "addAsset", id, label: name, asset: { uri, name } });
  const scene: HostToWebview[] = [
    asset("a", pathToFileURL(path.join(dir, "disk.glb")).href, "disk.glb"), asset("b", "blob:1", "mug.obj"), asset("c", "blob:gone", "gone.ply"),
    { type: "setMaterial", id: "b", roughness: 1 },
  ];
  const viewer: Record<string, string> = { "blob:1": "mtllib mug.mtl\n", "mug.mtl": "newmtl a\n" };
  const read = async (url: string, beside?: string) => {
    const text = beside === undefined || beside === "blob:1" ? viewer[url] : undefined;
    if (text === undefined) throw new Error("gone");
    return new Blob([text]);
  };
  const file = path.join(dir, "scene.json");
  const saved = await writeScene(scene, file, read);
  assert.deepEqual([saved.written, saved.missing], [2, ["blob:gone"]]);
  const reopened = parseScene(fs.readFileSync(file, "utf8"), pathToFileURL(file).href);
  const [disk, mug] = reopened.flatMap(filesIn);
  assert.deepEqual([disk, fs.readFileSync(mug, "utf8"), fs.readFileSync(path.join(path.dirname(mug), "mug.mtl"), "utf8")], [path.join(dir, "disk.glb"), "mtllib mug.mtl\n", "newmtl a\n"]);
  assert.equal(fs.readFileSync(path.join(dir, "files", "mug.obj"), "utf8"), "another");
  assert.equal((await writeScene(saved.scene.filter((m) => !("id" in m) || m.id !== "c"), file, read)).written, 0);

  // Another scene in its place meanwhile: what is in the file stays.
  const before = fs.readFileSync(file, "utf8"), other = () => { throw new Error("another scene"); };
  await assert.rejects(writeScene([], file, read, other), /another scene/);
  assert.equal(fs.readFileSync(file, "utf8"), before);

  const zip = path.join(dir, "street.zip"), names: string[] = [];
  assert.deepEqual(await writeArchive(saved.scene.slice(0, 2), zip, read, (name) => names.push(name)), []);
  assert.ok(names.includes("mug.mtl") && !fs.existsSync(`${zip}.part`));
  const archive = await readArchive(zip);
  await extract(archive.files, path.join(dir, "street"), () => undefined);
  const inside = path.join(dir, "street", archive.scene!);
  const [d, m] = parseScene(fs.readFileSync(inside, "utf8"), pathToFileURL(inside).href).flatMap(filesIn);
  assert.deepEqual([d, m].map((f) => [f.startsWith(path.join(dir, "street")), fs.readFileSync(f, "utf8")]), [[true, "disk"], [true, "mtllib mug.mtl\n"]]);
  await assert.rejects(extract(new Map([["../out.txt", async () => new Blob(["x"])]]), path.join(dir, "street"), () => undefined), /outside/);
  assert.ok(!fs.existsSync(path.join(dir, "out.txt")));
});

test("of a scene written again while it is open, only what differs is sent", () => {
  const box = { type: "addPrimitive", id: "box", shape: "box", color: "#ff0000" }, mug = { type: "addAsset", id: "mug", label: "Mug", asset: { uri: "file:///mug.glb", name: "mug.glb" } };
  const at = (id: string, x: number) => ({ type: "setTransform", id, matrix: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] });
  const fit = { type: "frameItems", camera: "cam", items: ["mug"] }, cam = { type: "addCamera", id: "cam", fov: 40 };
  const base = [{ type: "configure", show: { grid: true }, ambient: 1 }, box, at("box", 1), mug, at("mug", 2), { type: "setMaterial", id: "mug", roughness: 1 }, cam, fit];
  const diff = (from: object[], to: object[]) => sceneChanges(from as HostToWebview[], to as HostToWebview[]);
  const sent = (to: object[]) => inOrder(diff(base, to).values()) as object[];
  const having = (...changed: [number, ...object[]][]) => base.flatMap((m, i) => changed.find(([k]) => k === i)?.slice(1) as object[] ?? [m]);

  assert.deepEqual(sent(structuredClone(base)), []);
  assert.deepEqual(sent(having([4, at("mug", 3)])), [at("mug", 3), fit]); // and the camera fits it again
  assert.deepEqual(sent(having([1, { ...box, color: "#00ff00" }])), [{ type: "removeItem", id: "box", replaced: true }, { ...box, color: "#00ff00" }, at("box", 1), fit]);
  assert.deepEqual(sent(having([5])), [mug, at("mug", 2), fit]); // its material is the file's again: read anew, in its place
  assert.deepEqual(sent(having([1], [2])), [{ type: "removeItem", id: "box" }]);
  assert.deepEqual(sent(having([0, { type: "configure", show: { grid: true, axes: false } }])).length, 2); // axes, and ambient as by default
  // Attached to what comes after it: that is there first.
  const lamp = { type: "addLight", id: "lamp" }, hung = { type: "setParent", id: "box", parent: "lamp" };
  assert.deepEqual(sent([...having([2, at("box", 1), hung]), lamp]), [{ type: "setParent", id: "box", parent: null }, at("box", 1), lamp, hung, fit]);
  assert.deepEqual(inOrder(diff([...base, lamp, hung], [...base, lamp]).values()), [{ type: "setParent", id: "box", parent: null }, at("box", 1), fit]);
  assert.deepEqual(inOrder(diff([...base, lamp, hung], [...base, lamp, at("lamp", 3), hung]).values()), [at("lamp", 3), { type: "setParent", id: "box", parent: null }, at("box", 1), hung, fit]); // where it was
  // What it looked at is there again: a camera takes it up.
  const eye = { type: "addCamera", id: "eye", lookAt: { item: "lamp" }, autofocus: true, focus: 2 }, { id, lookAt, autofocus, focus } = eye;
  assert.deepEqual(inOrder(diff([...base, eye], [...base, lamp, eye]).values()).slice(0, 2), [lamp, { type: "setCamera", id, focus, lookAt, autofocus }]);

  // A text too; it went with that.
  const text = { type: "addText", id: "note", text: "Fragile", item: "lamp" };
  assert.deepEqual(inOrder(diff([...base, text], [...base, lamp, text]).values()).slice(0, 2), [lamp, text]);
  // What is left out is back at nothing: a group shown again, an environment turned back.
  const group = { type: "groupItems", id: "g", label: "Pallet" }, sky = { type: "addEnvironment", id: "sky", label: "Sky", source: "sunset" };
  assert.deepEqual(inOrder(diff([group, { type: "setItemVisible", id: "g", visible: false }], [group]).values()), [{ type: "removeItem", id: "g", replaced: true }, group]);
  assert.deepEqual(inOrder(diff([{ ...sky, rotation: 90 }], [{ ...sky, label: "Dusk" }]).values()), [{ ...sky, rotation: 0, label: "Dusk", type: "setEnvironment" }, { type: "setItemLabel", id: "sky", label: "Dusk" }]);
  // What a person has, not saved yet, and what the file changes under it: its item gone, their camera placed anew.
  const clash = (mine: object[], next: object[]) => clashes(diff(base, next), diff(base, mine), mine as HostToWebview[], next as HostToWebview[]);
  assert.deepEqual(clash([...base, { ...text, item: "box" }], having([1], [2])), ["box"]);
  assert.deepEqual(clash([...base, { ...text, item: "box" }], having([2, at("box", 5)])), []);
  assert.deepEqual(clash([...base, at("cam", 3)], having([4, at("mug", 3)])), [":frameItems"]);

  const now = having([2, at("box", 9)], [4, at("mug", 9)]) as HostToWebview[];
  assert.deepEqual([...diff(taking(base as HostToWebview[], now, new Set(["box"])), now).keys()], ["mug", ":frameItems"]);
});
