import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import type { HostToWebview } from "@3dview/core";
import { addMessage, addsIn, colmapDirs, filesIn, group, isSceneFile, localize, parseScene, relativize, restorable, type AddMessage } from "../src/host/scene";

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
