// A light item's parameters (lightLayer.ts): what a message's fields do to them.
import { test } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_LIGHT, LightLayer, mergeLight } from "../src/webview/lightLayer";

test("a light's parameters merge field by field, a CSS colour becoming 0xRRGGBB", () => {
  assert.deepEqual(mergeLight(DEFAULT_LIGHT, {}), DEFAULT_LIGHT);
  const warm = mergeLight(DEFAULT_LIGHT, { color: "#ffc98b", wrap: 0.42 });
  assert.deepEqual(warm, { ...DEFAULT_LIGHT, color: 0xffc98b, wrap: 0.42 });
  // A field sent as undefined (an SDK call's optional argument) keeps the value.
  assert.equal(mergeLight(warm, { intensity: undefined }).intensity, DEFAULT_LIGHT.intensity);
});

test("a light item is picked by its ball and leaves the scene's content alone", () => {
  const light = new LightLayer("key", "Key", DEFAULT_LIGHT, 0.5);
  assert.equal(light.kind, "light");
  assert.deepEqual(light.bounds(), { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] });
  light.set({ intensity: 2 });
  assert.equal(light.settings.intensity, 2);
  light.setVisible(false);
  assert.equal(light.object.visible, false);
  light.dispose();
});
