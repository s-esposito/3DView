// A scene as this host keeps it: the messages of a scene manifest (`scene.json`) with every file named by
// its own URL (`file:///…`, or another scheme VS Code reads, as `git:`). One form for all there is to do
// with a scene: opening it, saving it, bringing it back after a reload, reloading an item whose file
// changed. No `vscode` here, so it is unit-tested.
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mapManifestUris, parseManifest, sharedFolderName } from "@3dview/core";
import type { AddEnvironmentMsg, AddGroupMsg, AddItem, HostToWebview } from "@3dview/core";
import { detectFormat } from "./colmapLoad";

/** What the user asked to open. Also what Recents persists (recents.ts), so plain JSON. */
export type OpenTarget =
  | { kind: "colmap"; modelDir: string; imagesDir?: string }
  | { kind: "asset"; file: string }
  /** Files opened together: the viewer asks whether they are one capture's timesteps. */
  | { kind: "sequence"; files: string[] }
  | { kind: "environment"; file: string }
  | { kind: "scene"; file: string };

/** The path that stands for a target: a model's folder, a file, a sequence's folder. */
export function pathOf(t: OpenTarget): string {
  return t.kind === "colmap" ? t.modelDir : t.kind === "sequence" ? path.dirname(t.files[0]) : t.file;
}

/** Readable label for a model dir, disambiguating numeric dirs like sparse/0. */
export function labelFor(modelDir: string): string {
  const base = path.basename(modelDir);
  return /^\d+$/.test(base) ? `${path.basename(path.dirname(modelDir))}/${base}` : base;
}

export function labelOf(t: OpenTarget): string {
  switch (t.kind) {
    case "colmap": return labelFor(t.modelDir);
    case "sequence": return `${sharedFolderName(t.files) ?? path.basename(pathOf(t))} (${t.files.length} files)`;
    default: return path.basename(t.file);
  }
}

export const isSceneFile = (name: string) => /(^|[./\\])scene\.json$/i.test(name);
export const isEnvironmentFile = (name: string) => /\.(hdr|exr)$/i.test(name);

/** The messages that put something in the scene from a file. */
export type AddMessage = Exclude<AddItem, { type: "addReconstruction" }> | AddGroupMsg | AddEnvironmentMsg;

const folderUrl = (dir: string) => `${pathToFileURL(dir).href}/`;

export function assetMessage(uri: string, id: string): AddMessage {
  const name = decodeURIComponent(new URL(uri).pathname.split("/").pop()!);
  return { type: "addAsset", id, label: name, asset: { uri, name } };
}

/** The message that adds `target` (a scene is not added: it is opened, see parseScene). */
export function addMessage(target: Exclude<OpenTarget, { kind: "scene" }>, id: string): AddMessage {
  switch (target.kind) {
    case "asset":
      return assetMessage(pathToFileURL(target.file).href, id);
    case "environment":
      return { type: "addEnvironment", id, label: path.basename(target.file), source: pathToFileURL(target.file).href };
    case "sequence":
      return group(target.files.map((file) => ({ kind: "asset", file })), id);
    case "colmap": {
      const format = detectFormat(target.modelDir) ?? "bin";
      const url = (stem: string) => `${folderUrl(target.modelDir)}${stem}.${format}`;
      return {
        type: "loadColmap", id, label: labelFor(target.modelDir), format, source: target.modelDir,
        urls: { cameras: url("cameras"), images: url("images"), points3d: url("points3D") },
        ...(target.imagesDir && { imageBaseUrl: folderUrl(target.imagesDir) }),
      };
    }
  }
}

/** Several items opened in one action, as one message: the viewer asks what they are to each other. */
export function group(targets: Extract<OpenTarget, { kind: "asset" | "colmap" }>[], id: string): AddGroupMsg {
  return {
    type: "addGroup", id, label: sharedFolderName(targets.map(pathOf)) ?? `${targets.length} items`,
    members: targets.map((t, k) => addMessage(t, `${id}/${k}`) as AddItem),
  };
}

const isAdd = (m: HostToWebview): m is AddMessage =>
  m.type === "addAsset" || m.type === "loadColmap" || m.type === "addGroup" || m.type === "addEnvironment";
export const addsIn = (messages: readonly HostToWebview[]) => messages.filter(isAdd);

/** Every file URL `m` names. */
export function urlsIn(m: HostToWebview): string[] {
  const urls: string[] = [];
  mapManifestUris(m, (uri) => (urls.push(uri), uri));
  return urls;
}

/** The files on disk `m` is read from (not a model's folder of photos). */
export function filesIn(m: HostToWebview): string[] {
  return urlsIn(m).filter((u) => u.startsWith("file:") && !u.endsWith("/")).map((u) => fileURLToPath(u));
}

/** A folder's model and photos, from its message. */
export function colmapDirs(m: Extract<HostToWebview, { type: "loadColmap" }>): { modelDir: string; imagesDir?: string } {
  return {
    modelDir: path.dirname(fileURLToPath(m.urls.cameras)),
    ...(m.imageBaseUrl?.startsWith("file:") && { imagesDir: fileURLToPath(m.imageBaseUrl) }),
  };
}

/** What an item is itself read from. */
export const sourceOf = (m: HostToWebview) => (m.type === "addAsset" ? m.asset.uri : m.type === "loadColmap" ? m.urls.cameras : undefined);

/** The viewer's manifest with its files named by their own URLs: an item by the message that added it
 *  (`added`, by id, a group's members included; undone, it may be read from another file again: that one's), one that was dropped into the viewer, whatever its id, by the message it was
 *  saved as (`saved`, by its `blob:` URL), anything else through `toFile`. */
export function localize(
  sources: readonly HostToWebview[], added: ReadonlyMap<string, AddMessage>, toFile: (uri: string) => string | undefined,
  saved: ReadonlyMap<string, HostToWebview> = new Map()
): HostToWebview[] {
  const addedAs = (m: AddMessage) => {
    const dir = m.type === "loadColmap" ? m.source : undefined, folder = (x?: AddMessage) => (x?.type === "loadColmap" ? colmapDirs(x).modelDir : undefined);
    const from = dir !== undefined && folder(added.get(m.id)) !== dir ? added.get(dir) ?? added.get(m.id) : added.get(m.id), file = m.type === "addAsset" ? toFile(m.asset.uri) : undefined;
    return from?.type === "addAsset" && file !== undefined && !samePath(file, from.asset.uri) ? undefined : from;
  };
  const local = (m: HostToWebview): HostToWebview => {
    if (m.type === "addGroup") return { ...m, members: m.members.map((x) => local(x) as AddItem) };
    const source = sourceOf(m);
    const from = source === undefined ? undefined : source.startsWith("blob:") ? saved.get(source) : addedAs(m as AddMessage);
    return from ? { ...from, id: (m as AddMessage).id, label: (m as AddMessage).label } as HostToWebview : mapManifestUris(m, (uri) => toFile(uri) ?? uri);
  };
  return sources.map(local);
}

const samePath = (a: string, b: string) => a === b || (a.startsWith("file:") && b.startsWith("file:") && fileURLToPath(a) === fileURLToPath(b));

/** What of a localized scene can be read again: a file dropped into the viewer from outside VS Code never
 *  said where it is, so its item is left out, with all that is about it. */
export function restorable(messages: readonly HostToWebview[]): HostToWebview[] {
  const lost = (m: HostToWebview) => urlsIn(m).some((u) => u.startsWith("blob:") || !/^[a-z][a-z0-9+.-]+:/i.test(u));
  const gone = new Set(addsIn(messages).filter(lost).map((m) => m.id));
  return messages.flatMap((m): HostToWebview[] => {
    if ("id" in m && m.id && gone.has(m.id)) return [];
    if (!lost(m)) return [m];
    if (m.type === "configure") return [{ ...m, environment: undefined }];
    if (m.type === "setHead" || m.type === "setBody") return [{ ...m, animation: undefined, textures: undefined }];
    return [];
  });
}

/** A localized scene for a `scene.json` in `dir`: its files by their paths from there, so that the folder
 *  can be moved or served as it is. A file on another drive keeps its URL. */
export function relativize(messages: readonly HostToWebview[], dir: string): HostToWebview[] {
  return messages.map((m) => {
    const out = mapManifestUris(m, (uri) => {
      if (!uri.startsWith("file:")) return uri;
      const rel = path.relative(dir, fileURLToPath(uri));
      if (path.isAbsolute(rel)) return uri;
      return encodeURI(rel.split(path.sep).join("/")).replace(/[?#]/g, encodeURIComponent) + (uri.endsWith("/") ? "/" : "");
    });
    return stripSource(out);
  });
}

/** Without `source`, a model's folder on this machine: for the viewer's popups, not for a file to share. */
function stripSource(m: HostToWebview): HostToWebview {
  if (m.type === "addGroup") return { ...m, members: m.members.map((x) => stripSource(x) as AddItem) };
  if (m.type !== "loadColmap") return m;
  const { source: _source, ...rest } = m;
  return rest;
}

/** A `scene.json`'s messages, its files resolved against `url`, its own. Throws on one that is not a scene,
 *  or that needs the web, which the viewer cannot reach from inside VS Code. */
export function parseScene(text: string, url: string): HostToWebview[] {
  const messages = parseManifest(JSON.parse(text), url);
  const remote = messages.flatMap(urlsIn).find((u) => /^https?:/i.test(u));
  if (remote) {
    throw new Error(`this scene loads files from the web (${new URL(remote).host}), which 3DView does not do inside VS Code. Download them next to the scene, or open it in the web viewer.`);
  }
  return messages;
}
