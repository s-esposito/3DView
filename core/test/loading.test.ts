// Unified loading progress tracker & byte formatting (webview/loadingTracker.ts).
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import assert from "node:assert/strict";

import { downloadProgress, fetchBytesWithProgress, formatBytes, LoadingTracker, readStreamBytes } from "../src/webview/loadingTracker";
import { loadColmapFromUrls } from "../src/webview/colmapLoader";

test("formatBytes formats bytes, KB, and MB cleanly with or without a known total", () => {
  assert.equal(formatBytes(512, 0), "512 B");
  assert.equal(formatBytes(25_000, 0), "25 KB");
  assert.equal(formatBytes(12_400_000, 0), "12.4 MB");
  assert.equal(formatBytes(24_300_000, 78_000_000), "24.3 / 78.0 MB");
  assert.equal(formatBytes(120_000, 500_000), "120 / 500 KB");
});

test("downloadProgress produces determinate fraction when total > 0, indeterminate otherwise", () => {
  const known = downloadProgress(39_000_000, 78_000_000);
  assert.equal(known.phase, "Downloading");
  assert.equal(known.fraction, 0.5);
  assert.equal(known.detail, "39.0 / 78.0 MB");

  const unknown = downloadProgress(5_000_000, 0);
  assert.equal(unknown.fraction, null);
  assert.equal(unknown.detail, "5.0 MB");
});

test("LoadingTracker tracks concurrent tasks and stays active until all finish", () => {
  const tracker = new LoadingTracker();
  assert.equal(tracker.active, false);
  assert.equal(tracker.summary(), null);

  tracker.start("a", "marble.ply", "Downloading", 0);
  assert.equal(tracker.active, true);
  assert.deepEqual(tracker.summary(), {
    text: "marble.ply — Downloading 0%",
    fraction: 0,
    count: 1,
  });

  tracker.update("a", { phase: "Downloading", fraction: 0.4, detail: "31.2 / 78.0 MB" });
  assert.deepEqual(tracker.summary(), {
    text: "marble.ply — Downloading 40% (31.2 / 78.0 MB)",
    fraction: 0.4,
    count: 1,
  });

  // Second concurrent load averages fractions when both are determinate.
  tracker.start("b", "mug.glb", "Downloading", 0.8);
  const both = tracker.summary()!;
  assert.equal(both.count, 2);
  assert.ok(Math.abs(both.fraction! - 0.6) < 1e-9);
  assert.match(both.text, /\(\+1 more\)$/);

  // Switching one task to indeterminate ("Decoding") makes combined bar indeterminate.
  tracker.update("b", { phase: "Decoding", fraction: null });
  assert.equal(tracker.summary()!.fraction, null);

  // Finishing task b keeps task a active!
  tracker.done("b");
  assert.equal(tracker.active, true);
  assert.equal(tracker.summary()!.count, 1);
  assert.equal(tracker.summary()!.fraction, 0.4);

  // Late updates for a finished task are ignored.
  tracker.update("b", { phase: "Downloading", fraction: 1 });
  assert.equal(tracker.count, 1);

  tracker.done("a");
  assert.equal(tracker.active, false);
  assert.equal(tracker.summary(), null);
});

function streamOf(parts: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const p of parts) controller.enqueue(p);
      controller.close();
    },
  });
}

test("readStreamBytes handles exact, overestimated, underestimated, and missing Content-Length", async () => {
  const a = new Uint8Array([1, 2, 3]);
  const b = new Uint8Array([4, 5, 6, 7]);
  const expected = [1, 2, 3, 4, 5, 6, 7];

  // Exact total (fast pre-allocated single-buffer path).
  const exactSeen: number[] = [];
  const exact = await readStreamBytes(streamOf([a, b]), 7, (n) => exactSeen.push(n));
  assert.deepEqual([...exact], expected);
  assert.deepEqual(exactSeen, [3, 7]);

  // Overestimated total (trimmed cleanly to actual byte length).
  const over = await readStreamBytes(streamOf([a, b]), 20);
  assert.deepEqual([...over], expected);
  assert.equal(over.byteLength, 7);

  // Underestimated total (e.g. compressed transfer: spills cleanly into chunk list).
  const under = await readStreamBytes(streamOf([a, b]), 4);
  assert.deepEqual([...under], expected);

  // Unknown total (0).
  const unknown = await readStreamBytes(streamOf([a, b]), 0);
  assert.deepEqual([...unknown], expected);
});

test("fetchBytesWithProgress: its signal stops the download, not only the wait for it", async () => {
  let closed!: () => void;
  const dropped = new Promise<void>((done) => (closed = done));
  const server = createServer((_, res) => {
    res.writeHead(200, { "Content-Length": 1000 });
    res.write(new Uint8Array(10)); // and never the rest
    res.on("close", closed);
  });
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
  const stop = new AbortController();
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const load = fetchBytesWithProgress(url, ({ fraction }) => fraction && stop.abort(), stop.signal);
  await assert.rejects(load, { name: "AbortError" });
  await dropped; // the server saw it go
  server.close();
});

test("loadColmapFromUrls: a file that fails stops the others, and nothing more is reported", async () => {
  let closed!: () => void;
  const dropped = new Promise<void>((done) => (closed = done));
  let failNow!: () => void;
  const server = createServer((req, res) => {
    if (req.url === "/cameras") {
      failNow = () => res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Length": 1000 });
    res.write(new Uint8Array(10)); // and never the rest
    if (req.url === "/points3d") res.on("close", closed);
  });
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
  const url = (name: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`;
  let reports = 0;
  const load = loadColmapFromUrls({ cameras: url("cameras"), images: url("images"), points3d: url("points3d") }, "bin", undefined, undefined,
    () => ++reports === 1 && setTimeout(() => failNow(), 50));
  await assert.rejects(load, /404/);
  const then = reports;
  await dropped;
  assert.equal(reports, then);
  server.close();
});
