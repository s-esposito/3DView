// A scene to and from the disk: a scene.json, with the files that only the viewer had beside it; a .zip with every file; and
// such a .zip as a folder. Scenes are in the form of scene.ts. No `vscode` here, so it is unit-tested.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mapManifestUris, packScene, sceneIn, unzip, zipParts, type Files, type HostToWebview, type ReadFile } from "@3dview/core";
import { relativize } from "./scene";

/** Whether only the viewer has it: a file dropped there, or one that came with such a file. */
const isDropped = (url: string, beside?: string) => url.startsWith("blob:") || beside !== undefined;
const bytesOf = async (data: Uint8Array | Blob) => (data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer()));

/** The text of a `scene.json` in `dir`. */
export const sceneText = (scene: readonly HostToWebview[], dir: string) => JSON.stringify({ version: 2, sources: relativize(scene, dir) }, null, 2) + "\n";

/** Save `scene` as `file`, its files as links to where they are; those `read` has to get from the viewer are written to
 *  `files/` beside it. Gives the scene with these where they are now, their number, and the names of those that could not be had.
 *  `check` throws when it is not to be saved after all. */
export async function writeScene(scene: HostToWebview[], file: string, read: ReadFile, check = () => {}): Promise<{ scene: HostToWebview[]; written: number; missing: string[] }> {
  const dir = path.dirname(file), missing: string[] = [];
  const there = await fs.promises.readdir(path.join(dir, "files")).catch(() => []);
  const dropped: ReadFile = async (url, beside) => {
    if (!isDropped(url, beside)) throw new Error(`${url} stays where it is`);
    return read(url, beside).catch((err) => {
      missing.push(url);
      throw err;
    });
  };
  let written = 0, sources = scene;
  if (scene.some((m) => namesDropped(m))) {
    for await (const { name, data } of packScene({ version: 2, sources: scene }, dropped, undefined, there).files) {
      const bytes = await bytesOf(data);
      if (name === "scene.json") {
        const { sources: linked } = JSON.parse(Buffer.from(bytes).toString("utf8")) as { sources: HostToWebview[] };
        sources = linked.map((m) => mapManifestUris(m, (url) => new URL(url, pathToFileURL(file)).href));
        continue;
      }
      await write(path.join(dir, name), bytes);
      written++;
    }
  }
  check();
  await replace(file, async (out) => out.writeFile(sceneText(sources, dir)));
  return { scene: sources, written, missing };
}

const namesDropped = (m: HostToWebview) => {
  let dropped = false;
  mapManifestUris(m, (url) => ((dropped ||= isDropped(url)), url));
  return dropped;
};

async function write(file: string, bytes: Uint8Array): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, bytes);
}

/** Write `file` by `work`; it takes the place of what is there once it is whole. */
async function replace(file: string, work: (out: fs.promises.FileHandle) => Promise<void>): Promise<void> {
  const at = await fs.promises.realpath(file).catch(() => file), part = `${at}.part`; // a link stays one
  const mode = (await fs.promises.stat(at).catch(() => undefined))?.mode;
  const out = await fs.promises.open(part, "w", mode);
  try {
    await work(out);
    await out.close();
    await fs.promises.rename(part, at);
  } catch (err) {
    await out.close().catch(() => undefined);
    await fs.promises.rm(part, { force: true });
    throw err;
  }
}

/** Save `scene` with every file it needs as the .zip `file`; gives what could not be read. */
export async function writeArchive(scene: HostToWebview[], file: string, read: ReadFile, onFile: (name: string) => void, check = () => {}): Promise<string[]> {
  const from: ReadFile = async (url, beside) => (isDropped(url, beside) ? read(url, beside) : new Blob([await fs.promises.readFile(fileURLToPath(url))]));
  const { files, left } = packScene({ version: 2, sources: scene }, from, onFile);
  await replace(file, async (out) => {
    for await (const data of zipParts(files)) await out.writeFile(await bytesOf(data));
    check();
  });
  return left;
}

/** The files in the .zip `file`, and which of them is its scene, if it has one. */
export async function readArchive(file: string): Promise<{ files: Files; scene: string | undefined }> {
  // Node 20's, which leaves it on disk until it is read.
  const { openAsBlob } = fs as { openAsBlob?: (file: string) => Promise<Blob> };
  const files = await unzip(openAsBlob ? await openAsBlob(file) : new Blob([await fs.promises.readFile(file)]));
  return { files, scene: sceneIn(files) };
}

/** Write `files` to the folder `dir`. One that would land outside of it is refused, before any is written. */
export async function extract(files: Files, dir: string, onFile: (name: string) => void): Promise<void> {
  const targets = [...files].map(([name, open]) => {
    const target = path.resolve(dir, name), inside = path.relative(dir, target);
    if (!inside || path.isAbsolute(inside) || inside.split(path.sep)[0] === "..") throw new Error(`it has a file outside of its own folder: ${name}`);
    return { name, target, open };
  });
  for (const { name, target, open } of targets) {
    onFile(name);
    await write(target, await bytesOf(await open()));
  }
}
