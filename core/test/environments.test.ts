// Unit tests for procedural environment presets, HDR/EXR magic-byte sniffing, and manifest resolution.
import { test } from "node:test";
import assert from "node:assert/strict";

import { ENVIRONMENT_PRESETS, isEnvironmentPreset } from "../src/shared/messages";
import { EnvironmentLayer, environmentName, mergeEnvironment } from "../src/webview/environmentLayer";
import { buildPresetScene, sniffEnvironmentFormat } from "../src/webview/environments";
import { parseManifest } from "../src/embed/items";
import { resolveDroppedManifest } from "../src/shared/manifest";

test("isEnvironmentPreset recognizes built-in presets and rejects URLs", () => {
  for (const p of ENVIRONMENT_PRESETS) {
    assert.equal(isEnvironmentPreset(p), true);
  }
  assert.equal(isEnvironmentPreset("https://example.org/sky.hdr"), false);
  assert.equal(isEnvironmentPreset("studio.exr"), false);
});

test("sniffEnvironmentFormat detects EXR and Radiance HDR magic bytes", () => {
  assert.equal(sniffEnvironmentFormat(new Uint8Array([0x76, 0x2f, 0x31, 0x01, 0x02, 0x00])), "exr");
  assert.equal(sniffEnvironmentFormat(new TextEncoder().encode("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n")), "hdr");
  assert.equal(sniffEnvironmentFormat(new TextEncoder().encode("#?RGBE\n")), "hdr");
  assert.equal(sniffEnvironmentFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null);
});

test("buildPresetScene produces a populated Three.js scene for every preset", () => {
  for (const p of ENVIRONMENT_PRESETS) {
    const scene = buildPresetScene(p);
    assert.ok(scene.children.length > 0, `preset "${p}" has scene geometry`);
  }
});

test("parseManifest and resolveDroppedManifest resolve HDR/EXR URLs while keeping presets intact", () => {
  const manifest = {
    version: 2,
    sources: [
      { type: "configure", environment: "hdri/sunset.hdr", envRotation: 90, show: { skybox: true } },
      { type: "configure", environment: "studio" },
      { type: "addEnvironment", id: "a", source: "hdri/sunset.hdr" },
      { type: "addEnvironment", id: "b", source: "outdoor" },
    ],
  };
  const parsed = parseManifest(manifest, "https://example.org/scenes/demo/scene.json");
  assert.equal(parsed[0].type, "configure");
  assert.equal(parsed[0].environment, "https://example.org/scenes/demo/hdri/sunset.hdr");
  assert.equal(parsed[1].type, "configure");
  assert.equal(parsed[1].environment, "studio");
  assert.equal(parsed[2].type === "addEnvironment" && parsed[2].source, "https://example.org/scenes/demo/hdri/sunset.hdr");
  assert.equal(parsed[3].type === "addEnvironment" && parsed[3].source, "outdoor");

  const dropped = resolveDroppedManifest(
    manifest,
    "scene.json",
    (rel, name) => (rel === "hdri/sunset.hdr" || name === "sunset.hdr" ? "blob:hdri-1" : undefined)
  );
  assert.equal(dropped[0].type, "configure");
  assert.equal(dropped[0].environment, "blob:hdri-1");
  assert.equal(dropped[1].type, "configure");
  assert.equal(dropped[1].environment, "studio");
  assert.deepEqual(dropped[2], { type: "addEnvironment", id: "a", source: "blob:hdri-1", name: "sunset.hdr" });
});

test("an environment's settings merge, and a new source drops the old file's name", () => {
  const file = { source: "blob:1", name: "sky.hdr", rotation: 30 };
  assert.deepEqual(mergeEnvironment(file, { rotation: -90 }), { source: "blob:1", name: "sky.hdr", rotation: 270 });
  assert.deepEqual(mergeEnvironment(file, { source: "sunset" }), { source: "sunset", rotation: 30 });
  assert.deepEqual(mergeEnvironment(file, { rotation: NaN }), file);
});

test("an environment is named after its source until a person names it", () => {
  assert.equal(environmentName({ source: "https://x.org/a/old%20hall.hdr?v=2", rotation: 0 }), "old hall.hdr");
  assert.equal(environmentName({ source: "blob:1", rotation: 0 }), "Custom HDRI");
  const layer = new EnvironmentLayer("e", undefined, { source: "outdoor", rotation: 0 });
  assert.equal(layer.label, "Day");
  layer.set({ source: "blob:1", name: "sky.hdr", rotation: 0 });
  assert.equal(layer.label, "sky.hdr");
  layer.label = "Mine";
  layer.set({ source: "room", rotation: 0 });
  assert.equal(layer.label, "Mine");
});
