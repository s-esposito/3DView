import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { crc32, fileNames, safeName, unzip, zip } from "../src/shared/zip";

test("crc32: the value every zip tool gives", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

test("a .zip read back, whoever wrote it", async () => {
  const text = "the same again, ".repeat(500), files = { "scene.json": "{}", "files/città/a b.txt": text, "empty.bin": "" };
  const ours = await zip(Object.entries(files).map(([name, data]) => ({ name, data: new Blob([data]) })));
  const packed = deflateRawSync(text), named = Buffer.from("files\\note.txt");
  // As another tool has it: compressed, with a hidden file, a folder, and a comment at its end.
  const [head, line] = [Buffer.alloc(30), Buffer.alloc(46)];
  head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(named.length, 26);
  line.writeUInt32LE(0x02014b50, 0); line.writeUInt16LE(8, 10); line.writeUInt32LE(packed.length, 20); line.writeUInt32LE(text.length, 24); line.writeUInt16LE(named.length, 28);
  const hidden = Buffer.from(line), folder = Buffer.from(line);
  hidden.writeUInt16LE(9, 28); folder.writeUInt16LE(6, 28);
  const directory = Buffer.concat([line, named, hidden, Buffer.from(".DS_Store"), folder, Buffer.from("files/")]), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(3, 10); end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(30 + named.length + packed.length, 16); end.writeUInt16LE(3, 20);
  const theirs = new Blob([head, named, packed, directory, end, "hey"]);
  const read = async (file: Blob) => Object.fromEntries(await Promise.all([...await unzip(file)].map(async ([name, open]) => [name, await (await open()).text()])));
  assert.deepEqual(await read(ours), files);
  assert.deepEqual(await read(theirs), { "files/note.txt": text });
  await assert.rejects(unzip(new Blob(["no zip"])), /Not a \.zip/);
  await assert.rejects(unzip(theirs.slice(0, 40)), /not all of it/);
});

test("a .zip that unzip opens, names in any language", async (t) => {
  try {
    execFileSync("unzip", ["-v"], { stdio: "ignore" });
  } catch {
    return t.skip("no unzip here");
  }
  const dir = mkdtempSync(join(tmpdir(), "zip-"));
  try {
    const files = [["front.png", Uint8Array.from({ length: 5000 }, (_, i) => i * 7)], ["città 東京.png", new Uint8Array([1, 2, 3])], ["empty.png", new Uint8Array()]] as const;
    writeFileSync(join(dir, "a.zip"), Buffer.from(await (await zip(files.map(([name, data]) => ({ name, data })), new Date(2026, 11, 25, 13, 45, 10))).arrayBuffer()));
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
  assert.deepEqual(["x".repeat(300) + ".compressed.ply", "a?.png", ".mtl", "con"].map((n) => safeName(n, "file")).map((n) => n.slice(-12)), ["xxxxxxxx.ply", "a-.png", "mtl", "file con"]);
});
