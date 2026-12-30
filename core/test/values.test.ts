// Colours by data: the numbers beside a file's shape, their range and their colours (webview/values.ts, dataColors.ts).
import { test } from "node:test";
import assert from "node:assert/strict";

import { mapColor } from "../src/webview/dataColors";
import { ItemValues, MISSING, areClasses, classesIn, givenValues, plyValues, rangeOf, rangeOfValues } from "../src/webview/values";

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

test("values beside a file: one for each, or for each of a sequence's frames; anything else is said", () => {
  const f4 = (shape: number[], ...data: number[]) => ({ dtype: "f4", shape, data: Float32Array.from(data) });
  const read = (arrays: Record<string, ReturnType<typeof f4>>, counts: number[]) => givenValues(new Map(Object.entries(arrays)), counts).map((v) => Object.fromEntries([...v].map(([k, x]) => [k, [...x]])));
  assert.deepEqual(read({ error: f4([2, 1], 1, NaN), points: f4([2, 3], 1, 2, 3, 4, 5, 6) }, [2]), [{ error: [1, MISSING] }]);
  assert.deepEqual(read({ error: f4([2, 3], 1, 2, 3, 4, 5, 6) }, [3, 3]), [{ error: [1, 2, 3] }, { error: [4, 5, 6] }]);
  assert.deepEqual(read({ error: f4([2], 1, 2) }, [2, 2]), [{ error: [1, 2] }, { error: [1, 2] }]); // the same in every frame
  assert.throws(() => read({ error: f4([4], 1, 2, 3, 4) }, [2]), /its 2 vertices.*error \(4\)/);
  const item = new ItemValues([new Map([["error", Float32Array.of(9)], ["label", Float32Array.of(1)]])]);
  item.give(givenValues(new Map([["error", f4([1], 5)]]), [1]));
  assert.deepEqual([...item.at(0)].map(([k, v]) => [k, v[0]]), [["error", 5], ["label", 1]]);
  item.give(null);
  assert.equal(item.of("error")[0][0], 9);
});

test("classes: by name and whole, the most frequent ones named", () => {
  const labels = Float32Array.of(3, 3, 1, 1, 1, 9, MISSING);
  assert.deepEqual([areClasses("semantic_label", labels), areClasses("error", labels), areClasses("label", Float32Array.of(0.5))], [true, false, false]);
  assert.deepEqual(classesIn(labels, 2), { named: [1, 3], more: 1 });
  assert.equal(new Set([-2, -1, 0, 1, 2].map((label) => mapColor("classes", label).join())).size, 5);
});
