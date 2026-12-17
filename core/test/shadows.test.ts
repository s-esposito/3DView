import { test } from "node:test";
import assert from "node:assert/strict";
import { Splats } from "@sparkjsdev/radix/core";
import { splatExtent } from "../src/webview/splats";

/** Splats at `centers`, in Radix's material layout. */
function cloud(centers: [number, number, number][], opacity = 1) {
  const data = Splats.make(centers.length);
  const { bundle } = Splats.get(data);
  centers.forEach(([x, y, z], i) => {
    const s = Splats.makeExtSplat();
    Object.assign(s.center, { x, y, z });
    s.scales = { x: 0.01, y: 0.01, z: 0.01 };
    s.quaternion = { x: 0, y: 0, z: 0, w: 1 };
    s.opacity = opacity;
    Splats.store(bundle, i, s);
  });
  return data;
}

const grid = Array.from({ length: 1000 }, (_, i): [number, number, number] => [(i % 10) / 9, (Math.floor(i / 10) % 10) / 9, Math.floor(i / 100) / 9]);

test("a compact object's shadow extent holds all of it, and little more", () => {
  const box = splatExtent(cloud(grid));
  assert.ok(Math.max(...box.min.toArray()) <= 0 && Math.min(...box.max.toArray()) >= 1);
  assert.ok(Math.min(...box.min.toArray()) >= -0.1 && Math.max(...box.max.toArray()) <= 1.1);
});

test("a few far splats do not stretch a capture's shadow extent", () => {
  const far = grid.map((c, i): [number, number, number] => (i % 100 === 0 ? [80, -80, 80] : c));
  const box = splatExtent(cloud(far));
  assert.ok(Math.max(...box.max.toArray()) <= 2 && Math.min(...box.min.toArray()) >= -1);
});

test("invisible splats (a sequence frame's padding) have no shadow extent", () => {
  const box = splatExtent(cloud(grid, 0));
  assert.ok(box.isEmpty());
});
