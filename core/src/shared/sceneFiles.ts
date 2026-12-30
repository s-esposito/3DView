// The files of a scene: which ones its manifest names, those that they name in turn (an .obj's materials, a glTF's
// buffers, a model's photos), and all of them with a scene.json as one .zip. How a file is read is the caller's: by the
// webview from its URL, by VS Code from the disk. And the way back: a scene.json with files that come with it. Pure.
import { basename, isImagePath, parseImagesBin, parseImagesText, photoUrl } from "../colmap";
import { parseManifest } from "../embed/items";
import { mapManifestUris } from "./manifest";
import type { AddAssetMsg, AddItem, HostToWebview, LoadColmapMsg, SceneManifest } from "./messages";
import { freeName, safeName, type ZipFile } from "./zip";

/** The bytes at `url`; `beside`: it is the name of a file that came with the one at that URL, which is in no folder (blob:). */
export type ReadFile = (url: string, beside?: string) => Promise<Blob>;

/** The .zip's own name for its manifest: unzipped, it is an ordinary scene. */
export const SCENE_FILE = "scene.json";

/** The texture an .mtl's `map_…` line names, as three's MTLLoader takes it. */
const TEXTURE = /^\s*(?:map_\w+|bump|norm|disp|decal|refl)\s+(.+?)\s*$/gim;
const OPTIONS = /(^|\s)(-bm\s+\S+|-(s|o)(\s+\S+){3})(?=\s|$)/g;

/** Where files that are in no folder are said to be, to find one from another. */
const HERE = "https://files.local/";
/** For one that was dropped: it may name others some folders up. */
const DEEP = `${HERE}_/_/_/_/_/_/`;

const JSON_CHUNK = 0x4e4f534a;

/** The files that a file names, by their paths from it: not those inside it (data:), nor on another site. */
export async function filesBeside(name: string, file: Blob): Promise<string[]> {
  const ext = name.split(".").pop()!.toLowerCase();
  let names: unknown[] = [];
  if (ext === "obj") names = [/^\s*mtllib\s+(.+?)\s*$/m.exec(await file.text())?.[1]];
  else if (ext === "mtl") names = [...(await file.text()).matchAll(TEXTURE)].map(([, rest]) => rest.replace(OPTIONS, " ").trim());
  else if (ext === "gltf" || ext === "glb") {
    let json = file;
    if (ext === "glb") {
      const head = new DataView(await file.slice(0, 20).arrayBuffer());
      if (head.byteLength < 20 || head.getUint32(16, true) !== JSON_CHUNK) return [];
      json = file.slice(20, 20 + head.getUint32(12, true));
    }
    const { buffers = [], images = [] } = JSON.parse(await json.text()) as Record<string, { uri?: string }[] | undefined>;
    names = [...buffers, ...images].map((x) => x.uri && decodeURIComponent(x.uri));
  }
  const near = names.filter((n): n is string => typeof n === "string" && n !== "" && !/^([a-z][a-z0-9+.-]+:|[\\/])/i.test(n));
  return [...new Set(near.map((n) => n.replace(/\\/g, "/")))];
}

/** A path as a manifest names it. */
export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** A manifest that names its files by the URLs they are read from (Viewer.manifest(true)), as the files of a .zip: each
 *  of them, read when it is asked for, then the scene.json. `left`, complete with the last one: what could not be read. That
 *  keeps its link. `onFile` hears of each before it is read; `there`: what is in its files folder already, not to be replaced.
 *  `paths`: where the file of each URL is, once it was given (not a model's). */
export function packScene(
  manifest: SceneManifest, read: ReadFile, onFile?: (name: string) => void, there: readonly string[] = []
): { files: AsyncGenerator<ZipFile>; left: string[]; paths: ReadonlyMap<string, string> } {
  const left: string[] = [], taken = new Set(there.map((name) => name.toLowerCase()));
  const paths = new Map<string, string>();
  const free = (name: string) => `files/${freeName(safeName(name, "file"), taken)}`;
  const get = (url: string, name: string, beside?: string) => {
    onFile?.(name);
    return read(url, beside).catch(() => null);
  };

  async function* add(url: string, name: string): AsyncGenerator<ZipFile> {
    if (paths.has(url)) return;
    const data = await get(url, name);
    if (!data) return void left.push(name);
    const beside = await filesBeside(name, data).catch(() => []);
    const dropped = url.startsWith("blob:"), base = dropped ? `${DEEP}${encodeURIComponent(name)}` : url;
    // Each where it is from the others, whatever folders up and down: below the one that they are all in.
    const all: { folder: string[]; name: string; data: Blob }[] = [];
    const at = (href: string) => decodeURIComponent(new URL(href).pathname).split("/").slice(1);
    const seen = new Set<string>(), visit = async (names: string[], from: string) => {
      for (const file of names) {
        const href = new URL(encodePath(file), from).href;
        if (seen.has(href)) continue;
        seen.add(href);
        const bytes = await (dropped ? get(file, file, url) : get(href, file));
        if (!bytes) {
          left.push(file);
          continue;
        }
        const folder = at(href), its = folder.pop()!;
        all.push({ folder, name: its, data: bytes });
        if (/\.mtl$/i.test(its)) await visit(await filesBeside(its, bytes), href);
      }
    };
    await visit(beside, base);
    if (all.length === 0) {
      paths.set(url, free(name));
      yield { name: paths.get(url)!, data };
      return;
    }
    const own = at(base).slice(0, -1), root = free(name.replace(/\.\w+$/, ""));
    let shared = 0;
    while (shared < own.length && all.every(({ folder }) => folder[shared] === own[shared])) shared++;
    const place = (folder: string[], file: string) => [root, ...folder.slice(shared), file].join("/");
    paths.set(url, place(own, safeName(name, "file")));
    yield { name: paths.get(url)!, data };
    for (const file of all) yield { name: place(file.folder, file.name), data: file.data };
  }

  /** A model in a folder of its own, with its photos. */
  async function* model(m: LoadColmapMsg): AsyncGenerator<ZipFile, LoadColmapMsg> {
    const root = free(m.label), of = (stem: string) => `${root}/sparse/${stem}.${m.format}`;
    const [cameras, images, points3d] = [of("cameras"), of("images"), of("points3D")];
    const [c, i, p] = await Promise.all([get(m.urls.cameras, basename(cameras)), get(m.urls.images, basename(images)), get(m.urls.points3d, basename(points3d))]);
    if (!c || !i || !p) {
      left.push(m.label);
      return m;
    }
    yield { name: cameras, data: c };
    yield { name: images, data: i };
    yield { name: points3d, data: p };
    const list = m.format === "bin" ? parseImagesBin(new Uint8Array(await i.arrayBuffer())) : parseImagesText(await i.text());
    const wanted = [...new Set(list.map((x) => x.name))].flatMap((name) => {
      const url = photoUrl(name, m.imageUrls, m.imageBaseUrl);
      return url && !name.split(/[\\/]/).includes("..") ? [{ name, url }] : [];
    });
    let found = 0;
    for await (const { name, data } of ahead(wanted, 8, async ({ name, url }) => ({ name, data: await get(url, name) }))) {
      if (!data) continue;
      found++;
      yield { name: `${root}/images/${name}`, data };
    }
    if (found < wanted.length) left.push(`${wanted.length - found} photos of ${m.label}`);
    const { imageUrls: _urls, imageBaseUrl, source: _source, ...rest } = m;
    const folder = found > 0 ? encodePath(`${root}/images/`) : imageBaseUrl;
    return { ...rest, urls: { cameras: encodePath(cameras), images: encodePath(images), points3d: encodePath(points3d) }, ...(folder && { imageBaseUrl: folder }) };
  }

  async function* message(m: HostToWebview): AsyncGenerator<ZipFile, HostToWebview> {
    if (m.type === "loadColmap") return yield* model(m);
    if (m.type === "addGroup") {
      const members: AddItem[] = [];
      for (const member of m.members) members.push((yield* message(member)) as AddItem);
      return { ...m, members };
    }
    const named = new Map<string, string>();
    mapManifestUris(m, (url, name) => (named.set(url, name), url));
    for (const [url, name] of named) yield* add(url, name);
    const out = mapManifestUris(m, (url, name) => (paths.has(url) ? encodePath(paths.get(url)!) : url.startsWith("blob:") ? encodePath(name) : url));
    return out.type === "addAsset" ? { ...out, asset: { ...out.asset, name: (m as AddAssetMsg).asset.name } } : out;
  }

  async function* files(): AsyncGenerator<ZipFile> {
    const sources: HostToWebview[] = [];
    for (const m of manifest.sources) sources.push(yield* message(m));
    yield { name: SCENE_FILE, data: new Blob([JSON.stringify({ ...manifest, sources }, null, 2) + "\n"]) };
  }
  return { files: files(), left, paths };
}

/** What looking at a scene changes, and what plays by itself: saved with it, but no change to save. */
const PASSING = new Set<HostToWebview["type"]>(["setView", "lookThrough", "setFrame", "setPlaying", "timeline", "physics"]);

/** What a scene is, for telling whether it changed: without what only looking at it does, the theme, which is the person's, and
 *  how often a host had a file read again (`?v=`). */
export function contentKey(sources: readonly HostToWebview[]): string {
  return JSON.stringify(sources.filter((m) => !PASSING.has(m.type)).map((m) => (m.type === "configure" ? { ...m, theme: undefined } : m)))
    .replace(/\?v=\d+(?=")/g, "");
}

/** What of a scene stays its own when it is added to another. */
const OF_THE_SCENE = new Set<HostToWebview["type"]>(["configure", "setView", "lookThrough", "timeline", "physics", "selectItem"]);
/** Where a message says which item, whatever is in between. */
const ITEM_FIELDS = new Set(["id", "parent", "item", "items", "camera"]);

/** A scene's messages to add its items to another, of which `taken` are the items: those of the same id get another. Its
 *  timeline comes along if that has none, its environments are put to use only then (`has`). */
export function joining(messages: readonly HostToWebview[], taken: ReadonlySet<string>, has: { timeline: boolean; environment: boolean }): HostToWebview[] {
  const skies = new Set(has.environment ? messages.flatMap((m) => (m.type === "addEnvironment" ? [m.id] : [])) : []);
  const kept = messages.flatMap((m): HostToWebview[] => {
    if (OF_THE_SCENE.has(m.type) || (m.type === "setTimeline" && has.timeline)) return [];
    if (m.type === "addEnvironment" && has.environment) return [{ ...m, panes: [] }];
    return (m.type === "setItemVisible" || m.type === "setItemPanes") && skies.has(m.id) ? [] : [m];
  });
  return renameItems(kept, freeIds(kept, taken));
}

/** Ids not `taken` for the items (and a sequence's frames) that `messages` are about, where theirs are. */
export function freeIds(messages: readonly HostToWebview[], taken: ReadonlySet<string>): Map<string, string> {
  const own = new Set(messages.flatMap((m) => ["id" in m && m.id ? m.id : [], m.type === "addGroup" ? m.members.map((x) => x.id) : []].flat()));
  const free = new Map<string, string>();
  for (const id of own) {
    if (!taken.has(id)) continue;
    const base = id.replace(/-\d+$/, "");
    let n = 2;
    while (taken.has(`${base}-${n}`) || own.has(`${base}-${n}`)) n++;
    free.set(id, `${base}-${n}`);
    own.add(`${base}-${n}`);
  }
  return free;
}

/** `what` (messages, a timeline's tracks) about items of other ids. */
export function renameItems<T>(what: T, ids: ReadonlyMap<string, string>): T {
  const rename = (v: unknown, item = false): unknown => {
    if (typeof v === "string") return item ? ids.get(v) ?? v : v;
    if (Array.isArray(v)) return v.map((x) => rename(x, item));
    const cuts = !!v && typeof v === "object" && (v as { property?: unknown }).property === "camera"; // whose keys name cameras
    if (cuts) return { ...v, keys: (v as { keys?: { value: string }[] }).keys?.map((k) => ({ ...k, value: rename(k.value, true) })) };
    // Not in a parsed model: its photos are no items.
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "data" ? x : rename(x, ITEM_FIELDS.has(k))])) : v;
  };
  return (ids.size === 0 ? what : rename(what)) as T;
}

/** What a copy of something called `label` is called: "Crate 2" of "Crate", where none of `names` is that. */
export function nextName(label: string, names: ReadonlySet<string>): string {
  const base = label.replace(/ \d+$/, "");
  let n = 2;
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** What `get` gives for each of `list`, in its order, with at most `n` asked for at a time. */
async function* ahead<T, R>(list: readonly T[], n: number, get: (x: T) => Promise<R>): AsyncGenerator<R> {
  const asked: Promise<R>[] = [];
  for (const x of list) {
    asked.push(get(x));
    if (asked.length === n) yield asked.shift()!;
  }
  yield* asked;
}

/** Files that came together (dropped, or in a .zip), each by its path among them, and read when asked for. */
export type Files = ReadonlyMap<string, () => Promise<Blob>>;

/** The path of the scene among `files`: its scene.json, the nearest to the top, or a .json on its own. */
export function sceneIn(files: Files): string | undefined {
  const depth = (path: string) => path.split("/").length;
  const scenes = [...files.keys()].filter((path) => basename(path).toLowerCase() === SCENE_FILE).sort((a, b) => depth(a) - depth(b));
  const [only] = files.size === 1 ? files.keys() : [];
  return scenes[0] ?? (only && /\.json$/i.test(only) ? only : undefined);
}

/** The messages of the scene at `path` among `files`, naming those by the URLs `toUrl` gives them; a file is looked for where
 *  the scene says it is, then anywhere by its name. `beside` is told what an asset needs, by its paths from there. `missing`: what
 *  is not among them, which the scene is without. */
export async function openScene(
  path: string, files: Files, toUrl: (file: Blob) => string, beside: (asset: string, files: Map<string, string>) => void
): Promise<{ messages: HostToWebview[]; missing: string[] }> {
  let json: unknown;
  try {
    json = JSON.parse(await (await files.get(path)!()).text());
  } catch {
    throw new Error(`${basename(path)} is not valid JSON.`);
  }
  const sources = parseManifest(json, HERE + encodePath(path)), missing: string[] = [];
  const byName = new Map([...files.keys()].map((p) => [basename(p), p])), urls = new Map<string, Promise<string>>();
  const pathOf = (url: string) => decodeURIComponent(new URL(url).pathname.slice(1));
  const find = (at: string) => (files.has(at) ? at : byName.get(basename(at)));
  const urlOf = (found: string) => {
    if (!urls.has(found)) urls.set(found, files.get(found)!().then(toUrl));
    return urls.get(found)!;
  };

  const resolve = async (m: HostToWebview): Promise<HostToWebview | null> => {
    if (m.type === "addGroup") {
      const members = (await Promise.all(m.members.map(resolve))).filter((x) => x !== null) as AddItem[];
      return members.length > 0 ? { ...m, members } : null;
    }
    let folder: string | undefined;
    if (m.type === "loadColmap" && m.imageBaseUrl?.startsWith(HERE)) {
      const { imageBaseUrl, ...rest } = m;
      folder = pathOf(imageBaseUrl);
      m = rest;
    }
    const its = new Map<string, string>(), lost: string[] = [];
    mapManifestUris(m, (url) => (url.startsWith(HERE) && its.set(url, ""), url));
    for (const url of its.keys()) {
      const at = pathOf(url), found = find(at);
      if (!found) {
        lost.push(at);
        continue;
      }
      its.set(url, await urlOf(found));
      if (m.type === "addAsset") await nearby(found, its.get(url)!);
    }
    missing.push(...lost);
    const out = mapManifestUris(m, (url) => its.get(url) ?? url);
    if (out.type === "loadColmap" && folder !== undefined && lost.length === 0) return { ...out, ...(await photosIn(folder)) };
    if (lost.length === 0) return out;
    if (out.type !== "setHead" && out.type !== "setBody") return null;
    const { animation: _a, animationName: _n, textures: _t, textureNames: _s, ...shape } = out;
    return shape;
  };

  /** The files that the asset at `path` names, and those that they do. */
  const nearby = async (path: string, url: string) => {
    const sides = new Map<string, string>(), folder = HERE + encodePath(path);
    const visit = async (from: string, at: string) => {
      for (const ref of await filesBeside(from, await files.get(from)!()).catch(() => [])) {
        const href = new URL(encodePath(ref), at).href, found = find(pathOf(href));
        if (!found || sides.has(ref)) continue;
        sides.set(ref, await urlOf(found));
        if (/\.mtl$/i.test(found)) await visit(found, href);
      }
    };
    await visit(path, folder);
    beside(url, sides);
  };

  /** The photos under a folder, by their names there; those anywhere by their own when it has none. */
  const photosIn = async (folder: string) => {
    const photos = [...files.keys()].filter(isImagePath), inIt = photos.filter((p) => p.startsWith(folder));
    const named = inIt.length > 0 ? inIt.map((p) => [p.slice(folder.length), p]) : photos.map((p) => [basename(p), p]);
    const imageUrls = Object.fromEntries(await Promise.all(named.map(async ([name, p]) => [name, await urlOf(p)])));
    return named.length > 0 ? { imageUrls } : {};
  };

  const messages: HostToWebview[] = [];
  for (const m of sources) {
    const resolved = await resolve(m);
    if (resolved) messages.push(resolved);
  }
  return { messages, missing };
}
