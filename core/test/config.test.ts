// The embedding configuration's presets and merging (webview/config.ts).
import { test } from "node:test";
import assert from "node:assert/strict";

import { APPEARANCE_DEFAULTS, CONFIG_DEFAULTS, PHYSICS_DEFAULTS } from "../src/shared/configDefaults";
import { DEFAULT_FOV } from "../src/webview/blenderCamera";
import { mapColor, rangeOf } from "../src/webview/dataColors";
import { ALL_PANELS, expand, inRange, PRESETS, readAppearance, writeAppearance } from "../src/webview/config";
import { DEFAULTS, EARTH_GRAVITY } from "../src/webview/physics/sim";
import { DEFAULT_APPEARANCE } from "../src/webview/sceneLayer";

test("no preset: the fields as given", () => {
  assert.deepEqual(expand({ theme: "light", show: { grid: false } }),
    { theme: "light", show: { grid: false }, ui: {}, interaction: {} });
});

test("a preset first, then the fields given, group by group", () => {
  const c = expand({ preset: "presentation", show: { box: true }, ui: { footer: true }, interaction: { select: true } });
  assert.deepEqual(c.show, { grid: false, axes: false, box: true }, "box turned back on, grid and axes kept off");
  assert.deepEqual(c.ui, { panels: ["scene"], open: "scene", footer: true, timeline: false });
  assert.deepEqual(c.interaction, { select: true, edit: false, physics: false });
});

test("the full preset is every panel and every control", () => {
  assert.deepEqual(PRESETS.full.ui?.panels, [...ALL_PANELS]);
  assert.ok(Object.values(PRESETS.full.interaction!).every(Boolean));
});

test("a number is held to its range; what is no number is ignored", () => {
  assert.equal(inRange("camera.fov", 500), 150);
  assert.equal(inRange("trackOpacity", -1), 0);
  assert.equal(inRange("pointSize", 4), 4);
  for (const bad of [undefined, null, NaN, "4", {}]) assert.equal(inRange("pointSize", bad), undefined);
});

test("an appearance: what can be used of it, and the same given back", () => {
  const asked = { pointSize: 400, frustumScale: null, frustumColor: "red", trackTrail: null, trackDensity: NaN, nonsense: 1, colorBy: "smell" as never, colorMap: "gray" as const, colorRange: [2, 2] as [number, number] };
  const read = readAppearance(asked);
  assert.deepEqual(read, { pointSize: 50, frustumScale: null, frustumColor: 0xff0000, trackTrail: Infinity, colorMap: "gray" });
  assert.deepEqual(readAppearance({ colorBy: "height", colorRange: [3, 1] }), { colorBy: "height", colorRange: [3, 1] });
  assert.deepEqual(writeAppearance({ ...DEFAULT_APPEARANCE, ...read }, ["frustumColor", "trackTrail"]), { frustumColor: "#ff0000", trackTrail: null });
});

test("the shared defaults are the ones the modules start from", () => {
  const fields = Object.keys(DEFAULT_APPEARANCE) as (keyof typeof DEFAULT_APPEARANCE)[];
  assert.deepEqual(writeAppearance(DEFAULT_APPEARANCE, fields), APPEARANCE_DEFAULTS);
  assert.equal(CONFIG_DEFAULTS.camera.fov, DEFAULT_FOV);
  assert.equal(CONFIG_DEFAULTS.physics.gravity, EARTH_GRAVITY);
  assert.equal(PHYSICS_DEFAULTS.strength, DEFAULTS.strength);
});

test("colours by data: the range leaves strays out, and a map ends where it says", () => {
  assert.equal(rangeOf([], 0.1), null);
  assert.deepEqual(rangeOf([3, 1, 2], 0.1), [1, 3]);
  assert.deepEqual(rangeOf([...Array(100).keys(), 1e6], 0.1), [2, 98]);
  assert.deepEqual(rangeOf([4, 4], 0.5), [3.75, 4.25]); // what is flat has one colour
  assert.deepEqual([mapColor("gray", -1), mapColor("gray", 0.5), mapColor("gray", 2)], [[0, 0, 0], [0.5, 0.5, 0.5], [1, 1, 1]]);
});
