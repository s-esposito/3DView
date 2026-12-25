import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, fileNames, zip } from "../src/webview/zip";

test("crc32: the value every zip tool gives", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

test("a .zip that unzip opens, names in any language", (t) => {
  try {
    execFileSync("unzip", ["-v"], { stdio: "ignore" });
  } catch {
    return t.skip("no unzip here");
  }
  const dir = mkdtempSync(join(tmpdir(), "zip-"));
  try {
    const files = [["front.png", Uint8Array.from({ length: 5000 }, (_, i) => i * 7)], ["città 東京.png", new Uint8Array([1, 2, 3])], ["empty.png", new Uint8Array()]] as const;
    writeFileSync(join(dir, "a.zip"), Buffer.concat(zip(files.map(([name, data]) => ({ name, data })), new Date(2026, 11, 25, 13, 45, 10))));
    execFileSync("unzip", ["-t", join(dir, "a.zip")]);
    assert.match(execFileSync("unzip", ["-lv", join(dir, "a.zip")]).toString(), /2026-12-25 13:45|12-25-2026 13:45/);
    execFileSync("unzip", ["-q", join(dir, "a.zip"), "-d", join(dir, "out")], { env: { ...process.env, LC_ALL: "C.UTF-8" } });
    assert.deepEqual(readdirSync(join(dir, "out")).sort(), files.map(([name]) => name).sort());
    for (const [name, data] of files) assert.deepEqual(new Uint8Array(readFileSync(join(dir, "out", name))), data);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("file names: safe on every system, and unique", () => {
  assert.deepEqual(fileNames(["Front", "front", "a/b\\c:d*?", "DSC07956.JPG", "..", "", "nul", "COM1.x", " x. ", "東京", "Front (2)"]),
    ["Front", "front (2)", "a-b-c-d-", "DSC07956", "camera", "camera (2)", "camera nul", "camera COM1.x", "x", "東京", "Front (2) (2)"]);
  assert.equal(fileNames(["x".repeat(300)])[0].length, 80);
});
