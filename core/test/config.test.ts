// The embedding configuration's presets and merging (webview/config.ts).
import { test } from "node:test";
import assert from "node:assert/strict";

import { CONFIG_DEFAULTS, PHYSICS_DEFAULTS } from "../src/shared/configDefaults";
import { DEFAULT_POINT_SIZE, FRUSTUM_COLOR } from "../src/webview/builders";
import { DEFAULT_FOV } from "../src/webview/cameraInteraction";
import { ALL_PANELS, expand, inRange, PRESETS } from "../src/webview/config";
import { DEFAULTS, EARTH_GRAVITY } from "../src/webview/physics/sim";
import { DEFAULT_ASSET_OPTIONS } from "../src/webview/sceneLayer";

test("no preset: the fields as given", () => {
  assert.deepEqual(expand({ theme: "light", show: { grid: false } }),
    { theme: "light", show: { grid: false }, ui: {}, interaction: {} });
});

test("a preset first, then the fields given, group by group", () => {
  const c = expand({ preset: "presentation", show: { box: true }, ui: { footer: true }, interaction: { select: true } });
  assert.deepEqual(c.show, { grid: false, axes: false, box: true }, "box turned back on, grid and axes kept off");
  assert.deepEqual(c.ui, { panels: ["scene"], open: "scene", footer: true });
  assert.deepEqual(c.interaction, { select: true, edit: false, physics: false });
});

test("the full preset is every panel and every control", () => {
  assert.deepEqual(PRESETS.full.ui?.panels, [...ALL_PANELS]);
  assert.ok(Object.values(PRESETS.full.interaction!).every(Boolean));
});

test("a number is held to its range; what is no number is ignored", () => {
  assert.equal(inRange("camera.fov", 500), 150);
  assert.equal(inRange("tracks.opacity", -1), 0);
  assert.equal(inRange("pointSize", 4), 4);
  for (const bad of [undefined, null, NaN, "4", {}]) assert.equal(inRange("pointSize", bad), undefined);
});

test("the shared defaults are the ones the modules start from", () => {
  const o = DEFAULT_ASSET_OPTIONS;
  assert.equal(CONFIG_DEFAULTS.pointSize, DEFAULT_POINT_SIZE);
  assert.equal(CONFIG_DEFAULTS.frustumColor, `#${FRUSTUM_COLOR.toString(16)}`);
  assert.deepEqual(CONFIG_DEFAULTS.tracks, {
    trail: Number.isFinite(o.trackTrail) ? o.trackTrail : null,
    opacity: o.trackOpacity, density: o.trackDensity, lineWidth: o.trackLineWidth, smoothing: o.trackSmoothing,
  });
  assert.equal(CONFIG_DEFAULTS.camera.fov, DEFAULT_FOV);
  assert.equal(CONFIG_DEFAULTS.physics.gravity, EARTH_GRAVITY);
  assert.equal(PHYSICS_DEFAULTS.strength, DEFAULTS.strength);
});
