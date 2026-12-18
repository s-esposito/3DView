import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_PANES, gridOf, layout, paneAt, paneNumbers, paneSet, slices, splitLines, withoutPane } from "../src/webview/split";

test("one pane is the whole view", () => {
  assert.deepEqual(layout(1, 1280, 720, 2), [{ x: 0, y: 0, width: 1280, height: 720 }]);
});

test("2 and 3 panes are columns, or rows where the view is taller than wide; 4 are 2 x 2", () => {
  const starts = (n: number, w: number, h: number) => layout(n, w, h).map((p) => [p.x, p.y]);
  assert.deepEqual(starts(2, 800, 600), [[0, 0], [400, 0]]);
  assert.deepEqual(starts(3, 900, 600), [[0, 0], [300, 0], [600, 0]]);
  assert.deepEqual(starts(2, 600, 800), [[0, 0], [0, 400]]);
  assert.deepEqual(starts(4, 800, 600), [[0, 0], [400, 0], [0, 300], [400, 300]]);
  assert.deepEqual(starts(4, 600, 800), [[0, 0], [300, 0], [0, 400], [300, 400]]);
});

test("panes are whole, of one size, at least the gap apart, and reach every edge", () => {
  for (const count of [2, 3, 4]) {
    for (const [w, h] of [[1281, 719], [719, 1281], [1000, 1000]]) {
      const panes = layout(count, w, h, 2);
      assert.equal(new Set(panes.map((p) => `${p.width}x${p.height}`)).size, 1);
      assert.ok(panes.every((p) => Object.values(p).every(Number.isInteger)));
      assert.equal(Math.max(...panes.map((p) => p.x + p.width)), w);
      assert.equal(Math.max(...panes.map((p) => p.y + p.height)), h);
      panes.forEach((a, i) => panes.slice(i + 1).forEach((b) => {
        assert.ok(b.x - (a.x + a.width) >= 2 || a.x - (b.x + b.width) >= 2 || b.y - (a.y + a.height) >= 2);
      }));
    }
  }
});

test("a point is in the pane under it, or in none", () => {
  const panes = layout(4, 802, 602, 2);
  assert.deepEqual([[0, 0], [402, 0], [0, 302], [801, 601]].map(([x, y]) => paneAt(panes, x, y)), [0, 1, 2, 3]);
  assert.deepEqual([[400, 10], [-1, 0], [802, 0]].map(([x, y]) => paneAt(panes, x, y)), [-1, -1, -1]);
});

test("closing a pane moves those after it up, and keeps what is everywhere everywhere", () => {
  const closed = (panes: number[], pane: number) => paneNumbers(withoutPane(paneSet(panes), pane - 1));
  assert.deepEqual(closed([1, 2, 3, 4], 2), [1, 2, 3, 4]);
  assert.deepEqual(closed([1], 1), []);
  assert.deepEqual(closed([2], 1), [1]);
  assert.deepEqual(closed([1, 3], 2), [1, 2]);
  assert.deepEqual(closed([4], 4), [4]); // drawn no more, kept for a pane added later
});

test("pane sets read and write as numbers from 1", () => {
  assert.deepEqual(paneNumbers(paneSet([3, 1])), [1, 3]);
  assert.deepEqual(paneNumbers(ALL_PANES), [1, 2, 3, 4]);
  assert.equal(paneSet([0, 5, 1.5, NaN]), 0);
});

test("a video's panes keep the window's layout, whatever its own shape", () => {
  assert.deepEqual([gridOf(1, true), gridOf(3, true), gridOf(2, false), gridOf(4, false)], [[1, 1], [3, 1], [1, 2], [2, 2]]);
  // two portrait views side by side: taller than wide, and still columns
  assert.deepEqual(layout(2, 302 * 2 + 2, 1000, 2, true).map((p) => [p.x, p.width, p.height]), [[0, 302, 1000], [304, 302, 1000]]);
});

test("lines between slices: even unless given, held apart, in order and off the edges", () => {
  assert.deepEqual([1, 2, 3, 4].map((n) => splitLines(n)), [[], [0.5], [1 / 3, 2 / 3], [0.5, 0.5]]);
  assert.deepEqual(splitLines(2, [0.3]), [0.3]);
  assert.deepEqual(splitLines(2, [0.3, 0.4]), [0.5], "as many as there are lines, or none");
  assert.deepEqual(splitLines(2, [NaN]), [0.5]);
  assert.deepEqual(splitLines(2, [-3]), [0.05]);
  const [a, b] = splitLines(3, [0.8, 0.2]);
  assert.ok(a === 0.8 && b > a && b < 1);
  assert.deepEqual(splitLines(4, [0.9, 0.1]), [0.9, 0.1], "one upright, one level: they may cross");
});

test("slices are cut at the lines, a gap apart, and fill the view", () => {
  assert.deepEqual(slices(2, [0.25], 802, 600, 2), [{ x: 0, y: 0, width: 200, height: 600 }, { x: 202, y: 0, width: 600, height: 600 }]);
  assert.deepEqual(slices(2, [0.25], 600, 802, 2).map((p) => [p.y, p.height]), [[0, 200], [202, 600]]);
  assert.deepEqual(slices(4, [0.25, 0.5], 800, 600).map((p) => [p.x, p.y, p.width, p.height]),
    [[0, 0, 200, 300], [200, 0, 600, 300], [0, 300, 200, 300], [200, 300, 600, 300]]);
  for (const r of [slices(3, [0.21, 0.67], 1281, 719, 2), slices(4, [0.31, 0.77], 1281, 719, 2)]) {
    assert.equal(Math.max(...r.map((p) => p.x + p.width)), 1281);
    assert.equal(Math.max(...r.map((p) => p.y + p.height)), 719);
  }
});
