// Unit tests for buildSceneManifest (shared/manifest.ts) + round-trip through parseManifest.
import { test } from "node:test";
import assert from "node:assert/strict";

import { buildSceneManifest, mapManifestUris, resolveDroppedManifest } from "../src/shared/manifest";
import { CONFIG_DEFAULTS } from "../src/shared/configDefaults";
import { parseManifest } from "../src/embed/items";
import type { ViewerSnapshot } from "../src/shared/messages";

function baseSnapshot(overrides: Partial<ViewerSnapshot> = {}): ViewerSnapshot {
  return {
    version: "2.2.0",
    apiVersion: 2,
    items: [],
    selected: null,
    camera: { position: [1.234567, -2, 3], target: [0, 0, 0], fov: 60 },
    config: {
      theme: "dark",
      background: null,
      show: {
        grid: false, axes: false, box: false, points: true, frustums: true,
        images: true, shaded: true, wireframe: false, studio: false, lightMarkers: true, skybox: false,
      },
      ambient: 0.25,
      toneMapping: "aces",
      environment: "sunset",
      envRotation: 120,
      upright: true,
      splatMode: "splatting",
      playbackFps: 24,
      ui: { panels: ["scene", "display"], footer: true, fps: true, themeSwitcher: true, help: true, keyboard: true, paneLabels: true, timeline: true, simulation: true },
      interaction: { select: true, edit: true, physics: true },
    },
    physics: null,
    ...overrides,
  };
}

test("the scene's timeline comes last, playing or at its time, and is read back", () => {
  const timeline = { duration: 4, loop: false, tracks: [{ property: "ambient" as const, pattern: { kind: "pulse" as const } }] };
  const saved = (time: number, playing: boolean) => {
    const manifest = buildSceneManifest(baseSnapshot({ timeline: { ...timeline, time, playing } }));
    const messages = parseManifest(JSON.parse(JSON.stringify(manifest)), "https://x.org/scene.json");
    return messages.slice(messages.findIndex((m) => m.type === "setTimeline"));
  };
  const set = { type: "setTimeline", timeline };
  assert.deepEqual(saved(0, false), [set]);
  assert.deepEqual(saved(1.5, false), [set, { type: "timeline", time: 1.5 }]);
  assert.deepEqual(saved(1.5, true), [set, { type: "timeline", action: "play" }]);
});

test("buildSceneManifest emits valid scene.json that round-trips through parseManifest", () => {
  const snap = baseSnapshot({
    items: [
      {
        id: "bust",
        label: "bust.ply",
        type: "splats",
        visible: true,
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        bounds: null,
        frameCount: 0,
        frame: 0,
        playing: false,
        physics: { mode: "off", modes: ["off", "static", "dynamic"] },
        material: { wrap: 0.3 },
      },
      {
        id: "splat-relit",
        label: "plain.ply",
        type: "splats",
        visible: true,
        matrix: [1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        bounds: null,
        frameCount: 0,
        frame: 0,
        playing: false,
        physics: null,
        material: { wrap: 0, relight: true, roughness: 0.4, metalness: 1 },
      },
      {
        id: "key",
        label: "Warm Key",
        type: "light",
        visible: true,
        matrix: [1, 0, 0, 1, 0, 1, 0, -2, 0, 0, 1, 3, 0, 0, 0, 1],
        bounds: null,
        frameCount: 0,
        frame: 0,
        playing: false,
        physics: null,
        light: { color: "#ffd8a8", intensity: 2.2 },
      },
      {
        id: "sun",
        label: "Sun 1",
        type: "light",
        visible: true,
        matrix: [1, 0, 0, 0, 0, 0, -1, 2, 0, 1, 0, 0, 0, 0, 0, 1],
        bounds: null,
        frameCount: 0,
        frame: 0,
        playing: false,
        physics: null,
        light: { kind: "directional", color: "#fff2d6", intensity: 1.8, castShadow: true },
      },
      {
        id: "spot",
        label: "Spot 1",
        type: "light",
        visible: true,
        matrix: [1, 0, 0, 0.5, 0, 0, -1, -1, 0, 1, 0, 0, 0, 0, 0, 1],
        bounds: null,
        frameCount: 0,
        frame: 0,
        playing: false,
        physics: null,
        light: { kind: "spot", color: "#ffffff", intensity: 2, castShadow: true, angle: 22.123456, shadowSoftness: 0.4 },
      },
      {
        id: "bb",
        label: "Basketball",
        type: "sequence",
        visible: true,
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        bounds: null,
        frameCount: 2,
        frame: 0,
        playing: true,
        physics: null,
      },
    ],
  });
  const sources = new Map([
    ["bust", { id: "bust", source: "blob:https://example.com/uuid-1" }],
    ["splat-relit", { id: "splat-relit", source: "https://cdn.example.com/plain.ply" }],
    ["bb", {
      id: "bb",
      frames: [
        { id: "bb/0", label: "001.compressed.ply", source: "blob:https://example.com/f1" },
        { id: "bb/1", label: "002.compressed.ply", source: "blob:https://example.com/f2" },
      ],
    }],
  ]);

  const manifest = buildSceneManifest(snap, sources);
  assert.equal(manifest.version, 2);

  // Round-trip through parseManifest to prove every emitted message is allowlisted and valid.
  const parsed = parseManifest(manifest, "https://example.org/demo/scene.json");
  assert.ok(parsed.some((m) => m.type === "configure" && m.toneMapping === "aces" && m.playbackFps === 24));
  assert.ok(parsed.some((m) => m.type === "setView" && m.position[0] === 1.23457));
  assert.ok(parsed.some((m) => m.type === "addAsset" && m.id === "bust" && m.asset.uri === "https://example.org/demo/bust.ply"));
  assert.ok(parsed.some((m) => m.type === "addAsset" && m.id === "splat-relit" && m.asset.uri === "https://cdn.example.com/plain.ply"));
  assert.ok(parsed.some((m) => m.type === "setTransform" && m.id === "splat-relit" && m.matrix[3] === 2));
  assert.ok(parsed.some((m) => m.type === "setMaterial" && m.id === "bust" && m.wrap === 0.3));
  assert.ok(parsed.some((m) => m.type === "setMaterial" && m.id === "splat-relit" && m.relight === true && m.roughness === 0.4 && m.metalness === 1));
  assert.ok(parsed.some((m) => m.type === "addLight" && m.id === "key" && m.position?.[1] === -2));
  assert.ok(parsed.some((m) => m.type === "addLight" && m.id === "sun" && m.kind === "directional" && m.castShadow === true));
  assert.ok(parsed.some((m) => m.type === "setTransform" && m.id === "sun" && m.matrix[6] === -1));
  assert.ok(parsed.some((m) =>
    m.type === "addLight" && m.id === "spot" && m.kind === "spot" && m.angle === 22.12346 && m.shadowSoftness === 0.4 &&
    m.penumbra === undefined && m.position?.[0] === 0.5));
  assert.ok(parsed.some((m) => m.type === "setTransform" && m.id === "spot" && m.matrix[6] === -1));
  assert.ok(parsed.some((m) => m.type === "addGroup" && m.id === "bb" && m.members.length === 2));
  assert.ok(parsed.some((m) => m.type === "setPlaying" && m.id === "bb" && m.playing === true));
});

test("environments are saved as items, the one in use last or said so", () => {
  const env = (id: string, source: string, visible: boolean): ViewerSnapshot["items"][number] => ({
    id, label: id, type: "environment", visible, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    bounds: null, frameCount: 0, frame: 0, playing: false, physics: null, environment: { source, rotation: 120 },
  });
  const saved = (...items: ViewerSnapshot["items"]) =>
    buildSceneManifest(baseSnapshot({ items })).sources.filter((m) => m.type !== "configure" && m.type !== "setView");
  const a = { type: "addEnvironment", id: "a", label: "a", source: "sunset", rotation: 120 };
  const b = { type: "addEnvironment", id: "b", label: "b", source: "https://x.org/b.hdr", rotation: 120 };
  assert.deepEqual(saved(env("a", "sunset", false), env("b", "https://x.org/b.hdr", true)), [a, b]);
  assert.deepEqual(saved(env("a", "sunset", true), env("b", "https://x.org/b.hdr", false)),
    [a, b, { type: "setItemVisible", id: "b", visible: false }, { type: "setItemPanes", id: "a", panes: [1, 2, 3, 4] }]);
  assert.deepEqual(saved(env("a", "sunset", false)), [a, { type: "setItemVisible", id: "a", visible: false }]);
});

test("the panes of a split are saved, and the environment of each", () => {
  const item = (id: string, over: Partial<ViewerSnapshot["items"][number]>): ViewerSnapshot["items"][number] => ({
    id, label: id, type: "environment", visible: true, panes: [1, 2, 3, 4], matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    bounds: null, frameCount: 0, frame: 0, playing: false, physics: null, environment: { source: "sunset", rotation: 0 }, ...over,
  });
  const saved = (...items: ViewerSnapshot["items"]) => {
    const { sources } = buildSceneManifest(baseSnapshot({ config: { ...baseSnapshot().config, split: 2 }, items }));
    assert.deepEqual(sources.find((m) => m.type === "configure" && m.split === 2) === undefined, false);
    parseManifest({ version: 2, sources }, "https://example.org/scene.json"); // allowed
    return sources.filter((m) => m.type === "setItemPanes" || m.type === "setItemVisible");
  };
  const panes = (id: string, list: number[]) => ({ type: "setItemPanes", id, panes: list });
  const shown = (id: string, visible: boolean) => ({ type: "setItemVisible", id, visible });
  assert.deepEqual(saved(item("mug", { type: "mesh", environment: undefined, panes: [2] })), [panes("mug", [2])]);
  assert.deepEqual(saved(item("a", { panes: [1] }), item("b", { panes: [2, 3, 4] })), [panes("a", [1]), panes("b", [2, 3, 4])]);
  // The last one added is in use until something says otherwise: pane 2 has the Room.
  assert.deepEqual(saved(item("a", { panes: [1] }), item("b", { visible: false })), [shown("b", false), panes("a", [1])]);
  assert.deepEqual(saved(item("a", {}), item("b", { visible: false, panes: [2] })), [panes("b", [2]), shown("b", false), panes("a", [1, 2, 3, 4])]);
  assert.deepEqual(saved(item("a", { visible: false, panes: [2] }), item("b", {})), [panes("a", [2]), shown("a", false), panes("b", [1, 2, 3, 4])]);
  // Both out of use: the last one first, or "a" would take its pane 2.
  assert.deepEqual(saved(item("a", { visible: false, panes: [2] }), item("b", { visible: false })), [shown("b", false), panes("a", [2]), shown("a", false)]);
});

test("a COLMAP model fetched from URLs is asked for again as it was", () => {
  const urls = { cameras: "https://x.org/c.txt", images: "https://x.org/i.txt", points3d: "https://x.org/p.txt" };
  const model = { id: "m", label: "desk", format: "txt" as const, urls, imageBaseUrl: "https://x.org/photos/" };
  const { sources } = buildSceneManifest(
    baseSnapshot({ items: [{ id: "m", label: "Renamed", type: "reconstruction", visible: true,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], bounds: null, frameCount: 0, frame: 0, playing: false, physics: null }] }),
    new Map([["m", { id: "m", model }]])
  );
  assert.deepEqual(sources.find((m) => m.type === "loadColmap"),
    { type: "loadColmap", id: "m", label: "Renamed", format: "txt", urls, imageBaseUrl: "https://x.org/photos/" });
});

test("settings and physics parameters are saved when they are not at their default", () => {
  const box = (physics: ViewerSnapshot["items"][number]["physics"]): ViewerSnapshot["items"][number] => ({
    id: "box", label: "box.npz", type: "physics", visible: true,
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    bounds: null, frameCount: 0, frame: 0, playing: false, physics,
  });
  const at = (config: ViewerSnapshot["config"], physics: ViewerSnapshot["items"][number]["physics"]) =>
    buildSceneManifest(baseSnapshot({ config: { ...baseSnapshot().config, ...config }, items: [box(physics)] }), new Map()).sources;

  const untouched = at(CONFIG_DEFAULTS, { mode: "dynamic", modes: ["off", "dynamic"], strength: 10, shatterSpeed: null, shape: false });
  assert.ok(!untouched.some((m) => m.type === "setPhysics"));
  const base = untouched.find((m) => m.type === "configure")!;
  assert.deepEqual(Object.keys(CONFIG_DEFAULTS).filter((k) => k in base), []);

  const changed = at(
    { ...CONFIG_DEFAULTS, adaptivePointSize: false, physics: { ...CONFIG_DEFAULTS.physics, floor: false } },
    { mode: "dynamic", modes: ["off", "dynamic"], strength: 3, shatterSpeed: 2, shape: true }
  );
  const cfg = changed.find((m) => m.type === "configure")!;
  assert.ok(cfg.type === "configure" && cfg.adaptivePointSize === false);
  assert.deepEqual(cfg.physics, { floor: false });
  assert.deepEqual(changed.find((m) => m.type === "setPhysics"), { type: "setPhysics", id: "box", strength: 3, shatterSpeed: 2, shape: true });
  parseManifest({ version: 2, sources: changed }, "https://example.org/scene.json"); // all of it allowed
});

test("linked sequences are saved with the frame of the longest one", () => {
  const item = (id: string, frameCount: number, frame: number): ViewerSnapshot["items"][number] => ({
    id, label: id, type: "sequence", visible: true, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    bounds: null, frameCount, frame, playing: false, physics: null,
  });
  const frames = (linkTimelines: boolean, timeline?: ViewerSnapshot["timeline"]) => buildSceneManifest(baseSnapshot({
    timeline, config: { ...baseSnapshot().config, linkTimelines }, items: [item("short", 3, 2), item("long", 9, 7)],
  })).sources.flatMap((m) => (m.type === "setFrame" ? [[m.id, m.frame]] : []));
  assert.deepEqual(frames(true), [["long", 7]]); // "short", held at its end, would take the others there
  assert.deepEqual(frames(false), [["short", 2], ["long", 7]]);
  // One the scene's timeline drives has no say.
  const timeline = { duration: 1, tracks: [{ property: "progress" as const, items: ["long"], keys: [] }], time: 0, playing: false };
  assert.deepEqual(frames(true, timeline), [["short", 2]]);
});

test("an item's appearance is saved, the fields not at their default", () => {
  const tracks = (appearance: ViewerSnapshot["items"][number]["appearance"]) => buildSceneManifest(baseSnapshot({ items: [{
    id: "t", label: "t.npz", type: "tracks", visible: true,
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    bounds: null, frameCount: 0, frame: 0, playing: false, physics: null, appearance,
  }] }), new Map()).sources.filter((s) => s.type === "setAppearance");
  assert.deepEqual(tracks({ trackTrail: null, trackOpacity: 1 }), []);
  const saved = tracks({ trackTrail: 12, trackOpacity: 1, trackDensity: 0.25 });
  assert.deepEqual(saved, [{ type: "setAppearance", id: "t", trackTrail: 12, trackDensity: 0.25 }]);
  parseManifest({ version: 2, sources: saved }, "https://example.org/scene.json"); // allowed
});

test("resolveDroppedManifest maps relative files to dropped blobs while keeping remote URLs", () => {
  const manifest = {
    version: 2,
    sources: [
      { type: "addAsset", id: "local", label: "Local", asset: { uri: "bust.ply", name: "bust.ply" } },
      { type: "addAsset", id: "remote", label: "Remote", asset: { uri: "https://cdn.example.org/a.glb", name: "a.glb" } },
      { type: "physics", action: "play", clickMode: "shoot" },
    ],
  };
  const msgs = resolveDroppedManifest(manifest, "folder/scene.json", (rel, name) =>
    rel === "folder/bust.ply" || name === "bust.ply" ? "blob:bust-1" : undefined
  );
  assert.equal(msgs.length, 3);
  assert.equal(msgs[0].type === "addAsset" && msgs[0].asset.uri, "blob:bust-1");
  assert.equal(msgs[1].type === "addAsset" && msgs[1].asset.uri, "https://cdn.example.org/a.glb");
  assert.equal(msgs[2].type === "physics" && msgs[2].clickMode, "shoot");

  assert.throws(
    () => resolveDroppedManifest(manifest, "folder/scene.json", () => undefined),
    /not included in the drop/
  );
});

test("a primitive is saved as addPrimitive, its material, and always its placement", () => {
  const item = (id: string, shape: "plane" | "box", matrix: number[], material: object, visible = true): ViewerSnapshot["items"][number] => ({
    id, label: id, type: "mesh", visible, matrix, bounds: null, frameCount: 0, frame: 0, playing: false,
    physics: { mode: "off", modes: ["off", "static", "dynamic"] }, primitive: { shape }, material,
  });
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const floor = [4, 0, 0, 0, 0, 1, 0, 1.25, 0, 0, 4, 0, 0, 0, 0, 1];
  const manifest = buildSceneManifest(baseSnapshot({ items: [
    item("floor", "plane", floor, { color: "#cccccc", shadowOnly: true, shadowStrength: 0.333333 }),
    item("box", "box", identity, { color: "#ff0000", roughness: 0.2 }, false),
  ] }));
  const saved = manifest.sources.filter((m) => m.type !== "configure" && m.type !== "setView");
  assert.deepEqual(saved, [
    { type: "addPrimitive", id: "floor", label: "floor", shape: "plane", color: "#cccccc", shadowOnly: true, shadowStrength: 0.33333 },
    { type: "setTransform", id: "floor", matrix: floor },
    { type: "addPrimitive", id: "box", label: "box", shape: "box", color: "#ff0000", roughness: 0.2 },
    { type: "setTransform", id: "box", matrix: identity }, // else placed anew on replay
    { type: "setItemVisible", id: "box", visible: false },
  ]);
  assert.deepEqual(parseManifest(manifest, "https://x.org/scene.json"), manifest.sources);
});

test("a mesh's changed material is saved as setMaterial, rounded; an unchanged one is not", () => {
  const item = (id: string, material?: object): ViewerSnapshot["items"][number] => ({
    id, label: id, type: "mesh", visible: true, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], bounds: null,
    frameCount: 0, frame: 0, playing: false, physics: { mode: "off", modes: ["off", "static", "dynamic"] }, material,
  });
  const manifest = buildSceneManifest(baseSnapshot({ items: [item("mug", { color: "#d4a73a", metalness: 0.333333, textures: false }), item("cup")] }));
  assert.deepEqual(manifest.sources.filter((m) => m.type === "setMaterial"),
    [{ type: "setMaterial", id: "mug", color: "#d4a73a", metalness: 0.33333, textures: false }]);
});

test("a GNM head's shape and pose are saved as setHead, rounded", () => {
  const head = (fields: ViewerSnapshot["items"][number]["head"]) => buildSceneManifest(baseSnapshot({ items: [{
    id: "h", label: "gnm_head.npz", type: "head", visible: true,
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    bounds: null, frameCount: 0, frame: 0, playing: false, physics: null, head: fields,
  }] }), new Map()).sources.filter((s) => s.type === "setHead");
  assert.deepEqual(head({}), []);
  const saved = head({ expressions: { happy: 0.1234567 }, identity: [0.1234567, 2], head: [10, 0, 0] });
  assert.deepEqual(saved, [{ type: "setHead", id: "h", expressions: { happy: 0.12346 }, identity: [0.12346, 2], head: [10, 0, 0] }]);
  parseManifest({ version: 2, sources: saved }, "https://example.org/scene.json"); // allowed
});

test("a head's animation is saved by file name, with its frame, and resolved on replay", () => {
  const sources = buildSceneManifest(baseSnapshot({ items: [{
    id: "h", label: "gnm_head.npz", type: "head", visible: true,
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    bounds: null, frameCount: 30, frame: 7, playing: true, physics: null,
    head: { animation: "blob:https://example.org/1234", animationName: "talk.npz", eyes: [5, 0] },
  }] }), new Map()).sources.filter((s) => "id" in s && s.id === "h" && s.type !== "addAsset");
  assert.deepEqual(sources, [
    { type: "setHead", id: "h", eyes: [5, 0], animation: "talk.npz" },
    { type: "setFrame", id: "h", frame: 7 },
    { type: "setPlaying", id: "h", playing: true },
  ]);
  const replayed = parseManifest({ version: 2, sources }, "https://example.org/scenes/scene.json");
  assert.equal((replayed[0] as { animation: string }).animation, "https://example.org/scenes/talk.npz");
  const dropped = resolveDroppedManifest({ version: 2, sources }, "scene.json", (_rel, name) => (name === "talk.npz" ? "blob:dropped" : undefined));
  assert.deepEqual(dropped[0], { ...sources[0], animation: "blob:dropped", animationName: "talk.npz" });
});

test("a head's texture tiles are saved by file name and resolved on replay", () => {
  const sources = buildSceneManifest(baseSnapshot({ items: [{
    id: "h", label: "gnm_head.npz", type: "head", visible: true,
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    bounds: null, frameCount: 0, frame: 0, playing: false, physics: null,
    head: {
      textures: { 1001: "blob:https://example.org/1", 1006: "https://cdn.example.org/teeth.png" },
      textureNames: { 1001: "skin_1001.png", 1006: "teeth.png" },
    },
  }] }), new Map()).sources.filter((s) => s.type === "setHead");
  assert.deepEqual(sources, [
    { type: "setHead", id: "h", textures: { 1001: "skin_1001.png", 1006: "https://cdn.example.org/teeth.png" } },
  ]);
  const replayed = parseManifest({ version: 2, sources }, "https://example.org/scenes/scene.json");
  assert.deepEqual((replayed[0] as { textures: object }).textures,
    { 1001: "https://example.org/scenes/skin_1001.png", 1006: "https://cdn.example.org/teeth.png" });
  const dropped = resolveDroppedManifest({ version: 2, sources }, "scene.json",
    (_rel, name) => (name === "skin_1001.png" ? "blob:dropped" : undefined));
  assert.deepEqual((dropped[0] as { textures: object; textureNames: object }).textures,
    { 1001: "blob:dropped", 1006: "https://cdn.example.org/teeth.png" });
  assert.deepEqual((dropped[0] as { textureNames: object }).textureNames, { 1001: "skin_1001.png", 1006: "teeth.png" });
});

test("mapManifestUris passes every file a message names through the map, and nothing else", () => {
  const map = (uri: string) => `mapped:${uri}`;
  assert.deepEqual(mapManifestUris({
    type: "addGroup", id: "g", label: "g", members: [
      { type: "addAsset", id: "a", label: "a", asset: { uri: "a.ply", name: "a.ply" } },
      { type: "loadColmap", id: "c", label: "c", format: "bin", urls: { cameras: "1", images: "2", points3d: "3" }, imageBaseUrl: "i/" },
    ],
  }, map), {
    type: "addGroup", id: "g", label: "g", members: [
      { type: "addAsset", id: "a", label: "a", asset: { uri: "mapped:a.ply", name: "a.ply" } },
      { type: "loadColmap", id: "c", label: "c", format: "bin", urls: { cameras: "mapped:1", images: "mapped:2", points3d: "mapped:3" }, imageBaseUrl: "mapped:i/" },
    ],
  });
  assert.deepEqual(mapManifestUris({ type: "addEnvironment", id: "e", source: "x/sky.hdr" }, map), { type: "addEnvironment", id: "e", source: "mapped:x/sky.hdr", name: "sky.hdr" });
  const room = { type: "addEnvironment", id: "e", source: "room" } as const;
  assert.deepEqual(mapManifestUris(room, map), room);
  assert.deepEqual(mapManifestUris({ type: "setBody", id: "b", animation: "m.npz", textures: { 1001: "s.png" } }, map), {
    type: "setBody", id: "b", animation: "mapped:m.npz", animationName: "m.npz", textures: { 1001: "mapped:s.png" }, textureNames: { 1001: "s.png" },
  });
  const hidden = { type: "setItemVisible", id: "a", visible: false } as const;
  assert.equal(mapManifestUris(hidden, map), hidden);
});
