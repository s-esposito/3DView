// Colours by data: the numbers beside a file's shape, their range and their colours (webview/values.ts, dataColors.ts).
import { test } from "node:test";
import assert from "node:assert/strict";

import { mapColor } from "../src/webview/dataColors";
import { MISSING, areClasses, classesIn, plyValues, rangeOf, rangeOfValues } from "../src/webview/values";

test("the range leaves strays out, and a map ends where it says", () => {
  assert.equal(rangeOf([], 0.1), null);
  assert.deepEqual(rangeOf([3, 1, 2], 0.1), [1, 3]);
  assert.deepEqual(rangeOf([...Array(100).keys(), 1e6], 0.1), [2, 98]);
  assert.deepEqual(rangeOf([4, 4], 0.5), [3.75, 4.25]); // what is flat has one colour
  assert.deepEqual(rangeOfValues([Float32Array.of(MISSING, 1), Float32Array.of(3)]), [1, 3]); // of two frames
  assert.equal(rangeOfValues([Float32Array.of(MISSING)]), null);
  assert.deepEqual([mapColor("gray", -1), mapColor("gray", 0.5), mapColor("gray", 2)], [[0, 0, 0], [0.5, 0.5, 0.5], [1, 1, 1]]);
});

test("a PLY's own numbers of its vertices, in each of its forms", () => {
  const head = (format: string) => `ply\r\nformat ${format} 1.0\r\ncomment a face\r\nelement camera 2\r\nproperty uchar id\r\nelement vertex 2\r\nproperty float x\r\nproperty double error\r\nproperty short label\r\nelement face 1\r\nproperty list uchar int vertex_indices\r\nend_header\r\n`;
  const text = new TextEncoder(), want = [["error", [0.5, MISSING]], ["label", [-2, 7]]];
  const read = (bytes: Uint8Array) => [...plyValues(bytes)].map(([name, values]) => [name, [...values]]);
  for (const little of [true, false]) {
    const start = text.encode(head(`binary_${little ? "little" : "big"}_endian`)), bytes = new Uint8Array(start.length + 2 + 2 * 14);
    bytes.set(start);
    const view = new DataView(bytes.buffer, start.length + 2);
    [[1, 0.5, -2], [2, NaN, 7]].forEach(([x, error, label], i) => {
      view.setFloat32(i * 14, x, little);
      view.setFloat64(i * 14 + 4, error, little);
      view.setInt16(i * 14 + 12, label, little);
    });
    assert.deepEqual(read(bytes), want);
    assert.deepEqual(read(bytes.subarray(0, -1)), [], "cut short");
  }
  assert.deepEqual(read(text.encode(`${head("ascii")}8\r\n9\r\n1 0.5 -2\r\n2 nan 7\r\n3 0 1 1\r\n`)), want);
});

test("classes: by name and whole, the most frequent ones named", () => {
  const labels = Float32Array.of(3, 3, 1, 1, 1, 9, MISSING);
  assert.deepEqual([areClasses("semantic_label", labels), areClasses("error", labels), areClasses("label", Float32Array.of(0.5))], [true, false, false]);
  assert.deepEqual(classesIn(labels, 2), { named: [1, 3], more: 1 });
  assert.equal(new Set([-2, -1, 0, 1, 2].map((label) => mapColor("classes", label).join())).size, 5);
});
