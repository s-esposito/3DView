// What an embedding page asks to show, as the viewer's own add messages: one conversion shared by
// embed.html's URL parameters (frame.ts) and the embed.js SDK (sdk.ts). Pure, so node tests run it.
import type { AddAssetMsg, AddGroupMsg, HostToWebview, LoadColmapMsg, ViewerConfig } from "../shared/messages";
import { isEnvironmentPreset } from "../shared/messages";

/**
 * One item to show. URLs may be relative to `base` (the embedding page, for the SDK); the files
 * must be served with CORS when they are on another origin than the viewer.
 * - `{ url }`: one file: a mesh (.glb/.gltf/.obj/.ply), a point cloud (.ply), 3D Gaussian splats
 *   (.ply/.splat/.spz/.ksplat), point tracks or a breakable physics object (.npz/.npy); a .ply is
 *   told apart by what it holds (messages.ts ASSET_KIND_EXTS).
 * - `{ colmap }`: a COLMAP sparse model folder (cameras / images / points3D, `.bin` or `.txt`);
 *   `images`, the folder of its photos, shows them in the camera frustums.
 * - `{ sequence }`: several files as ONE item with a timeline (a capture's timesteps).
 * `id` names it in later messages and events (default: one is made up); `label` is what the Scene
 * list shows (default: the file or folder name); `panes`, the panes of a split view it is in
 * (default: all).
 */
export type EmbedItem = (
  | { url: string }
  | { colmap: string; format?: "bin" | "txt"; images?: string }
  | { sequence: string[] }
) & { id?: string; label?: string; panes?: number[] };

/** The last path segment of ``url``, decoded ("model.glb"); a numbered folder keeps its parent
 *  ("sparse/0"), which alone would say nothing. */
export function nameOf(url: string): string {
  const parts = new URL(url).pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const last = parts.at(-1) ?? url;
  return /^\d+$/.test(last) && parts.length > 1 ? `${parts.at(-2)}/${last}` : last;
}

function asset(url: string, id: string, label?: string): AddAssetMsg {
  const name = nameOf(url);
  return { type: "addAsset", id, label: label ?? name, asset: { uri: url, name } };
}

/** The message that adds ``item`` as ``id`` (its own id wins), its URLs resolved against ``base``. */
export function itemMessage(item: EmbedItem, id: string, base: string): AddAssetMsg | LoadColmapMsg | AddGroupMsg {
  const msg = addMessage(item, id, base);
  return item.panes ? { ...msg, panes: item.panes } : msg;
}

function addMessage(item: EmbedItem, id: string, base: string): AddAssetMsg | LoadColmapMsg | AddGroupMsg {
  id = item.id ?? id;
  const abs = (u: string) => new URL(u, base).href;
  const folder = (u: string) => abs(u.endsWith("/") ? u : `${u}/`);
  if ("url" in item) {
    return asset(abs(item.url), id, item.label);
  }
  if ("colmap" in item) {
    const dir = folder(item.colmap);
    const ext = item.format ?? "bin";
    const msg: LoadColmapMsg = {
      type: "loadColmap",
      id,
      label: item.label ?? nameOf(dir),
      format: ext,
      urls: { cameras: `${dir}cameras.${ext}`, images: `${dir}images.${ext}`, points3d: `${dir}points3D.${ext}` },
      source: dir,
    };
    if (item.images) msg.imageBaseUrl = folder(item.images);
    return msg;
  }
  const urls = item.sequence.map(abs);
  if (urls.length === 1) {
    return asset(urls[0], id, item.label);
  }
  return {
    type: "addGroup",
    id,
    label: item.label ?? nameOf(new URL(".", urls[0]).href),
    grouping: "temporal",
    members: urls.map((u, k) => asset(u, `${id}/${k}`)),
  };
}

/** URL parameters that set one configuration field each, over `config`. */
export const CONFIG_SHORTHANDS = ["preset", "theme", "background"] as const;

/** Message types a scene manifest is allowed to contain. */
export const MANIFEST_MESSAGE_TYPES = new Set([
  "configure",
  "setView",
  "addAsset",
  "loadColmap",
  "addGroup",
  "addLight",
  "setLight",
  "addPrimitive",
  "addLightString",
  "setLightString",
  "addText",
  "setText",
  "addCamera",
  "setCamera",
  "addSection",
  "setSection",
  "lookThrough",
  "addEnvironment",
  "setEnvironment",
  "setMaterial",
  "setHead",
  "setBody",
  "setClip",
  "setFacing",
  "setAppearance",
  "setValues",
  "setTransform",
  "groupItems",
  "setParent",
  "setItemVisible",
  "setItemPanes",
  "setItemLabel",
  "selectItem",
  "setFrame",
  "setPlaying",
  "setTimeline",
  "timeline",
  "setPhysicsMode",
  "physics",
  "setPhysics",
  "setStandardView",
  "resetView",
  "frameItems",
]);

/** Resolve relative URIs inside one manifest message against `manifestUrl`. */
function resolveManifestMessage(raw: unknown, manifestUrl: string, index: number): HostToWebview {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`manifest sources[${index}] must be an object`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.type !== "string" || !MANIFEST_MESSAGE_TYPES.has(obj.type)) {
    throw new Error(`manifest sources[${index}] has unsupported message type "${String(obj.type)}"`);
  }
  const abs = (u: string) => new URL(u, manifestUrl).href;
  const folder = (u: string) => abs(u.endsWith("/") ? u : `${u}/`);

  if (obj.type === "addAsset") {
    const a = obj.asset as Record<string, unknown> | undefined;
    if (!a || typeof a.uri !== "string" || typeof a.name !== "string") {
      throw new Error(`manifest sources[${index}] (addAsset) requires asset.uri and asset.name`);
    }
    return { ...obj, asset: { ...a, uri: abs(a.uri) } } as HostToWebview;
  }
  if (obj.type === "loadColmap") {
    const urls = obj.urls as Record<string, unknown> | undefined;
    if (!urls || typeof urls.cameras !== "string" || typeof urls.images !== "string" || typeof urls.points3d !== "string") {
      throw new Error(`manifest sources[${index}] (loadColmap) requires urls.{cameras,images,points3d}`);
    }
    const resolved: Record<string, unknown> = {
      ...obj,
      urls: { cameras: abs(urls.cameras), images: abs(urls.images), points3d: abs(urls.points3d) },
    };
    if (typeof obj.imageBaseUrl === "string") resolved.imageBaseUrl = folder(obj.imageBaseUrl);
    if (obj.imageUrls && typeof obj.imageUrls === "object" && !Array.isArray(obj.imageUrls)) {
      resolved.imageUrls = Object.fromEntries(
        Object.entries(obj.imageUrls as Record<string, unknown>).map(([k, v]) => {
          if (typeof v !== "string") throw new Error(`manifest sources[${index}].imageUrls["${k}"] must be a string`);
          return [k, abs(v)];
        })
      );
    }
    return resolved as unknown as HostToWebview;
  }
  if (obj.type === "addGroup") {
    if (!Array.isArray(obj.members)) {
      throw new Error(`manifest sources[${index}] (addGroup) requires a members array`);
    }
    const members = obj.members.map((m, k) => {
      const resolved = resolveManifestMessage(m, manifestUrl, k);
      if (resolved.type !== "addAsset" && resolved.type !== "loadColmap") {
        throw new Error(`manifest sources[${index}].members[${k}] must be addAsset or loadColmap`);
      }
      return resolved;
    });
    return { ...obj, members } as unknown as HostToWebview;
  }
  if (obj.type === "configure" && typeof obj.environment === "string" && !isEnvironmentPreset(obj.environment)) {
    return { ...obj, environment: abs(obj.environment) } as HostToWebview;
  }
  if ((obj.type === "addEnvironment" || obj.type === "setEnvironment") &&
      typeof obj.source === "string" && !isEnvironmentPreset(obj.source)) {
    return { ...obj, source: abs(obj.source) } as unknown as HostToWebview;
  }
  if (obj.type === "setValues" && typeof obj.uri === "string") return { ...obj, uri: abs(obj.uri) } as unknown as HostToWebview;
  if (obj.type === "setHead" || obj.type === "setBody") {
    const textures = obj.textures && typeof obj.textures === "object" ? obj.textures as Record<string, unknown> : undefined;
    return {
      ...obj,
      ...(typeof obj.animation === "string" && { animation: abs(obj.animation) }),
      ...(textures && { textures: Object.fromEntries(Object.entries(textures).map(([tile, uri]) =>
        [tile, typeof uri === "string" ? abs(uri) : uri])) }),
    } as unknown as HostToWebview;
  }
  return obj as unknown as HostToWebview;
}

/**
 * Validate a parsed scene manifest JSON and resolve all relative URIs against `manifestUrl`
 * (the manifest's own URL, so a scene and its files side by side stay portable). Throws on any
 * malformed or disallowed entry before anything is emitted.
 */
export function parseManifest(json: unknown, manifestUrl: string): HostToWebview[] {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error("manifest must be a JSON object");
  }
  const { sources } = json as { sources?: unknown };
  if (!Array.isArray(sources)) {
    throw new Error('manifest must have a "sources" array');
  }
  return sources.map((entry, i) => resolveManifestMessage(entry, manifestUrl, i));
}

/** What embed.html's URL parameters ask for: the configuration, read before anything is drawn,
 *  an optional scene manifest URL to fetch, and the messages to send once the viewer is ready.
 *  Throws on a malformed parameter. */
export interface EmbedSetup {
  config?: ViewerConfig;
  manifest?: string;
  messages: HostToWebview[];
}

/**
 * embed.html's query string as an EmbedSetup. Items keep the order of their parameters:
 * `manifest=<url>` (a scene manifest JSON whose relative URIs resolve against its own URL),
 * `asset=<url>`, `colmap=<folder url>`, `sequence=<url>,<url>,...` (each repeatable) and
 * `items=<JSON EmbedItem[]>`; `view=px,py,pz,tx,ty,tz` (the camera position and the point it
 * looks at); `config=<JSON ViewerConfig>`, and the shorthands `preset`, `theme`, `background`
 * laid over it.
 */
export function parseEmbedParams(search: string, base: string): EmbedSetup {
  const params = new URLSearchParams(search);
  const json = <T>(key: string, text: string): T => {
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`"${key}" is not valid JSON`);
    }
  };
  const messages: HostToWebview[] = [];
  const add = (item: EmbedItem) => messages.push(itemMessage(item, `item-${messages.length + 1}`, base));
  let config: ViewerConfig | undefined;
  let manifest: string | undefined;
  for (const [key, value] of params) {
    if (key === "manifest") {
      try {
        manifest = new URL(value, base).href;
      } catch {
        throw new Error(`"manifest" is not a valid URL`);
      }
    }
    else if (key === "asset") add({ url: value });
    else if (key === "colmap") add({ colmap: value });
    else if (key === "sequence") add({ sequence: value.split(",").filter(Boolean) });
    else if (key === "items") json<EmbedItem[]>(key, value).forEach(add);
    else if (key === "config") config = { ...config, ...json<ViewerConfig>(key, value) };
  }
  const view = params.get("view")?.split(",").map(Number);
  if (view) {
    if (view.length !== 6 || view.some((v) => !Number.isFinite(v))) {
      throw new Error(`"view" takes six numbers: px,py,pz,tx,ty,tz`);
    }
    messages.unshift({ type: "setView", position: [view[0], view[1], view[2]], target: [view[3], view[4], view[5]] });
  }
  for (const key of CONFIG_SHORTHANDS) {
    const value = params.get(key);
    if (value !== null) config = { ...config, [key]: value };
  }
  return { config, ...(manifest !== undefined && { manifest }), messages };
}
