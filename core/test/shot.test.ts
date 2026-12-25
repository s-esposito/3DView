import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSceneManifest } from "../src/shared/manifest";
import type { ViewerSnapshot } from "../src/shared/messages";
import { focalLength, fovOf, frameIn, heightAt, mergeShot, sizeOf, type ShotSettings } from "../src/webview/shotLayer";

const BASE: ShotSettings = { projection: "perspective", fov: 60, orthoHeight: 2, size: [1920, 1080], focus: 5, blur: 0, lookAt: null, autofocus: false };
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);

test("a camera's parameters: what can be used of them", () => {
  assert.deepEqual(mergeShot(BASE, {}), BASE);
  assert.deepEqual(mergeShot(BASE, { fov: NaN, focus: -1, orthoHeight: 0, size: [0, 1e9] }), { ...BASE, size: [1920, 16384] });
  assert.deepEqual(mergeShot(BASE, { size: [800] as unknown as [number, number], projection: "fisheye" as "perspective" }), BASE);
  assert.equal(mergeShot(BASE, { fov: 500 }).fov, 150);
  assert.deepEqual([0.02, 9, -1, NaN, 0].map((blur) => mergeShot({ ...BASE, blur: 0.01 }, { blur }).blur), [0.02, 0.2, 0.01, 0.01, 0]);
  assert.deepEqual(mergeShot(BASE, { size: [800.4, 599.6] }).size, [800, 600]);
});

test("turned orthographic, it sees as much at its focus, unless told how much", () => {
  near(mergeShot(BASE, { projection: "orthographic" }).orthoHeight, heightAt(5, 60));
  assert.equal(mergeShot(BASE, { projection: "orthographic", orthoHeight: 3 }).orthoHeight, 3);
  const flat = mergeShot(BASE, { projection: "orthographic", orthoHeight: 3 });
  assert.equal(mergeShot(flat, { projection: "orthographic" }).orthoHeight, 3, "it was already");
});

test("a focal length, along the picture's longer side, and back", () => {
  near(focalLength(fovOf(50, [1920, 1080]), [1920, 1080]), 50);
  near(focalLength(fovOf(50, [1080, 1920]), [1080, 1920]), 50);
  near(focalLength(90, [100, 100]), 18);
  near(fovOf(18, [1000, 2000]), 90); // upright: the longer side is the vertical one
});

test("one side of a size alone keeps its proportions", () => {
  assert.deepEqual(sizeOf([600, 400]), [600, 400]);
  assert.deepEqual(sizeOf([600, 400], 300), [300, 200]);
  assert.deepEqual(sizeOf([600, 400], undefined, 100), [150, 100]);
  assert.deepEqual(sizeOf([600, 400], 50, 50), [50, 50]);
});

test("its picture is shown whole, in its proportions, with room around", () => {
  for (const [width, height] of [[1200, 700], [400, 900], [60, 40]]) {
    const frame = frameIn([1920, 1080], { width, height });
    near(frame.width / frame.height, 1920 / 1080);
    assert.ok(frame.width < width && frame.height < height && (frame.width > 0.8 * width || frame.height > 0.7 * height));
  }
});

test("a scene manifest brings a camera back as it was", () => {
  const camera = { ...BASE, fov: 33.3 }, matrix = [1, 0, 0, 1.5, 0, 1, 0, -2, 0, 0, 1, 0, 0, 0, 0, 1];
  const item = {
    id: "a", label: "Front", type: "camera", visible: false, matrix, bounds: null,
    frameCount: 0, frame: 0, playing: false, physics: null, panes: [2], camera,
  };
  const { sources } = buildSceneManifest({
    version: "", apiVersion: 17, items: [item], selected: null, camera: { position: [0, 0, 1], target: [0, 0, 0], fov: 60 }, config: {}, physics: null,
  } as unknown as ViewerSnapshot, new Map());
  assert.deepEqual(sources.filter((m) => "id" in m && m.id === "a"), [
    { type: "addCamera", id: "a", label: "Front", ...camera },
    { type: "setTransform", id: "a", matrix },
    { type: "setItemVisible", id: "a", visible: false },
    { type: "setItemPanes", id: "a", panes: [2] },
  ]);
});
