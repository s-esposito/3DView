// Unit tests for procedural environment presets, HDR/EXR magic-byte sniffing, and manifest resolution.
import { test } from "node:test";
import assert from "node:assert/strict";

import { buildPresetScene, ENVIRONMENT_PRESETS, isEnvironmentPreset, sniffEnvironmentFormat } from "../src/webview/environments";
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
    ],
  };
  const parsed = parseManifest(manifest, "https://example.org/scenes/demo/scene.json");
  assert.equal(parsed[0].type, "configure");
  assert.equal(parsed[0].environment, "https://example.org/scenes/demo/hdri/sunset.hdr");
  assert.equal(parsed[1].type, "configure");
  assert.equal(parsed[1].environment, "studio");

  const dropped = resolveDroppedManifest(
    manifest,
    "scene.json",
    (rel, name) => (rel === "hdri/sunset.hdr" || name === "sunset.hdr" ? "blob:hdri-1" : undefined)
  );
  assert.equal(dropped[0].type, "configure");
  assert.equal(dropped[0].environment, "blob:hdri-1");
  assert.equal(dropped[1].type, "configure");
  assert.equal(dropped[1].environment, "studio");
});
