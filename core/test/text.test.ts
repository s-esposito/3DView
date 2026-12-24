import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { buildSceneManifest } from "../src/shared/manifest";
import type { ViewerSnapshot } from "../src/shared/messages";
import { DEFAULT_TEXT, above, mergeText, outlineOf, pixelAt, textFields } from "../src/webview/textLayer";

test("a text's parameters: what can be used of them, and the same given back", () => {
  assert.deepEqual(textFields(DEFAULT_TEXT), {});
  const t = mergeText(DEFAULT_TEXT, { size: 9999, color: "#ff0000", item: "mug", occluded: true });
  assert.deepEqual(textFields(t), { size: 400, color: "#ff0000", item: "mug", occluded: true });
  assert.equal(mergeText(t, { size: NaN }).size, 400);
  assert.equal(mergeText(t, {}).item, "mug", "kept");
  assert.equal(mergeText(t, { item: null }).item, null, "back in the scene");
});

test("its outline is dark around a light text, light around a dark one", () => {
  assert.equal(outlineOf(0xffffff), "#101010");
  assert.equal(outlineOf(0xffd200), "#101010");
  assert.equal(outlineOf(0x222222), "#ffffff");
  assert.equal(outlineOf(0x0000ff), "#ffffff");
});

test("above a box: past its face that way, over its middle", () => {
  const box = { min: [0, 0, 0], max: [2, 4, 6] } as { min: [number, number, number]; max: [number, number, number] };
  assert.deepEqual(above(box, new THREE.Vector3(0, -1, 0)).toArray().map((v) => +v.toFixed(6)), [1, -0.2, 3]);
});

test("a pixel's size at a depth, in both projections", () => {
  const view = new THREE.PerspectiveCamera(90, 1, 0.1, 100), flat = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
  for (const c of [view, flat]) {
    c.position.set(0, 0, 5);
    c.updateMatrixWorld();
  }
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);
  near(pixelAt(new THREE.Vector3(), view, 100), 0.1); // 10 high at that depth
  near(pixelAt(new THREE.Vector3(0, 0, 3), flat, 100), 0.04);
  assert.equal(pixelAt(new THREE.Vector3(0, 0, 6), view, 100), 0, "behind");
});

test("a scene manifest brings a text back as it was", () => {
  const item = {
    id: "a", label: "A\nB", type: "text", visible: false, matrix: [1, 0, 0, 1.5, 0, 1, 0, -2, 0, 0, 1, 0, 0, 0, 0, 1], bounds: null,
    frameCount: 0, frame: 0, playing: false, physics: null, panes: [2], text: { text: "A\nB", item: "mug", size: 32 },
  };
  const { sources } = buildSceneManifest({
    version: "", apiVersion: 14, items: [item], selected: null, camera: { position: [0, 0, 1], target: [0, 0, 0], fov: 60 }, config: {}, physics: null,
  } as unknown as ViewerSnapshot, new Map());
  assert.deepEqual(sources.filter((m) => "id" in m && m.id === "a"), [
    { type: "addText", id: "a", text: "A\nB", item: "mug", size: 32, position: [1.5, -2, 0] },
    { type: "setItemVisible", id: "a", visible: false },
    { type: "setItemPanes", id: "a", panes: [2] },
  ]);
});
