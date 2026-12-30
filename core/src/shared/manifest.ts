// Pure serializer turning a ViewerSnapshot (+ per-item source hints) into a
// replayable `scene.json` manifest (parseManifest-compatible, embed.html?manifest=...).
import type {
  AddItem, ColmapModelRef, HostToWebview, ItemState, LoadColmapMsg, SceneManifest, ViewerSnapshot,
} from "./messages";
import { asTree } from "./sceneTree";
import { APPEARANCE_DEFAULTS, CONFIG_DEFAULTS, PHYSICS_DEFAULTS } from "./configDefaults";
import { isEnvironmentPreset, MAX_PANES } from "./messages";

const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? "";
/** `text` with its %20s read, if that is what they are. */
const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** The message with every file it names passed through `map`, by its URL and its name (an environment preset is no
 *  file). What is known by its URL's file name keeps that name. */
export function mapManifestUris(m: HostToWebview, map: (uri: string, name: string) => string): HostToWebview {
  const nameOf = (uri: string) => decoded(basename(uri.split("?")[0])), one = (uri: string, name = nameOf(uri)) => map(uri, name);
  const mapAll = (uris: Record<string, string>, names?: Record<string, string>) =>
    Object.fromEntries(Object.entries(uris).map(([k, uri]) => [k, one(uri, names?.[k])]));
  switch (m.type) {
    case "addAsset":
      return { ...m, asset: { ...m.asset, uri: one(m.asset.uri, m.asset.name) } };
    case "loadColmap":
      return {
        ...m,
        urls: { cameras: one(m.urls.cameras), images: one(m.urls.images), points3d: one(m.urls.points3d) },
        ...(m.imageBaseUrl && { imageBaseUrl: one(m.imageBaseUrl) }),
        ...(m.imageUrls && { imageUrls: mapAll(m.imageUrls) }),
      };
    case "addGroup":
      return { ...m, members: m.members.map((member) => mapManifestUris(member, map) as AddItem) };
    case "configure":
      return m.environment && !isEnvironmentPreset(m.environment) ? { ...m, environment: one(m.environment) } : m;
    case "addEnvironment":
    case "setEnvironment":
      return m.source && !isEnvironmentPreset(m.source) ? { ...m, source: one(m.source, m.name), name: m.name ?? nameOf(m.source) } : m;
    case "setValues":
      return m.uri === null ? m : { ...m, uri: one(m.uri, m.name), name: m.name ?? nameOf(m.uri) };
    case "setHead":
    case "setBody":
      return {
        ...m,
        ...(m.animation && { animation: one(m.animation, m.animationName), animationName: m.animationName ?? nameOf(m.animation) }),
        ...(m.textures && {
          textures: mapAll(m.textures, m.textureNames),
          textureNames: Object.fromEntries(Object.entries(m.textures).map(([tile, uri]) => [tile, m.textureNames?.[tile] ?? nameOf(uri)])),
        }),
      };
    default:
      return m;
  }
}

export interface ManifestItemSource {
  id: string;
  /** Original URI or filename (an https:// URL is preserved; a blob: or local path becomes a relative filename). */
  source?: string;
  /** The URL its file was read from, also one that means nothing later (blob:). */
  uri?: string;
  /** What that file is called, which its URL may not say. */
  name?: string;
  /** How a COLMAP model was asked for. */
  model?: ColmapModelRef;
  /** For temporal sequences: each frame's label and source URI/filename. */
  frames?: Array<{ id: string; label: string; source?: string; uri?: string; name?: string; model?: ColmapModelRef }>;
}

/** The message that fetches a model again from where it came. */
function modelMessage({ format, urls, imageBaseUrl, imageUrls }: ColmapModelRef, id: string, label: string): LoadColmapMsg {
  return {
    type: "loadColmap", id, label, format, urls,
    ...(imageBaseUrl ? { imageBaseUrl } : {}),
    ...(imageUrls ? { imageUrls } : {}),
  };
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const round = (n: number) => Math.round(n * 1e5) / 1e5;
/** Every number among `fields` rounded, the rest as they are. */
const roundAll = <T extends object>(fields: T): T =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === "number" ? round(v) : v])) as T;
const roundVec3 = (v: [number, number, number]): [number, number, number] => [round(v[0]), round(v[1]), round(v[2])];
/** Every number in `v` rounded, however deep. */
function roundDeep<T>(v: T): T {
  if (typeof v === "number") return round(v) as T;
  if (Array.isArray(v)) return v.map(roundDeep) as T;
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, roundDeep(x)])) as T : v;
}

function isIdentity(m: readonly number[]): boolean {
  for (let i = 0; i < 16; i++) {
    if (Math.abs((m[i] ?? 0) - IDENTITY[i]) > 1e-5) return false;
  }
  return true;
}

/** Turn a runtime source URI into a portable manifest URI: preserve http(s) URLs,
 *  replace ephemeral blob:/vscode-webview:/local paths with a clean relative filename. */
function portableUri(source: string | undefined, fallbackName: string): { uri: string; name: string } {
  if (source && /^https?:\/\//i.test(source)) {
    const clean = source.split("?")[0];
    return { uri: source, name: basename(clean) || fallbackName };
  }
  const name = source && !/^(blob|data):/.test(source) ? basename(source) || fallbackName : fallbackName;
  return { uri: name, name };
}

/** The fields of ``value`` that are not as in ``standard``, group by group: the rest is left out. */
function changed<T extends object>(value: T, standard: object): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [key, base] of Object.entries(standard)) {
    const v = (value as Record<string, unknown>)[key];
    if (v === undefined) continue;
    if (base !== null && typeof base === "object") {
      const group = changed(v as object, base);
      if (Object.keys(group).length > 0) out[key] = group;
    } else if (v !== base) {
      out[key] = typeof v === "number" ? round(v) : v;
    }
  }
  return out as Partial<T>;
}

/** Whether a model can be asked for again later. */
const lasting = (model: ColmapModelRef) => Object.values(model.urls).every((url) => /^https?:/i.test(url));

/** Build a clean, human-readable `scene.json` manifest reproducing the current scene. `asRead`: its files are named by the
 *  URLs they were read from, whatever these are, for one who reads them now (sceneFiles.ts). */
export function buildSceneManifest(
  snapshot: ViewerSnapshot,
  sourcesById: ReadonlyMap<string, ManifestItemSource> = new Map(),
  asRead = false
): SceneManifest {
  const fileUri = (of: Pick<ManifestItemSource, "source" | "uri" | "name"> | undefined, fallback: string) => {
    const file = portableUri(of?.source, of?.name ?? fallback), uri = of?.uri ?? of?.source;
    if (of?.name) file.name = of.name;
    return asRead && uri ? { ...file, uri } : file;
  };
  const modelOf = (meta?: { model?: ColmapModelRef }) => (meta?.model && (asRead || lasting(meta.model)) ? meta.model : undefined);
  const out: HostToWebview[] = [];
  const cfg = snapshot.config;
  const hasSequence = snapshot.items.some((i) => i.frameCount > 0);
  /** Whether the scene's timeline says where the item is in its animation. */
  const driven = (item: ItemState) =>
    snapshot.timeline?.tracks.some((t) => t.property === "progress" && t.items?.includes(item.id)) ?? false;
  // Linked, the longest sequence has the frame of them all: a shorter one may be held at its last.
  const clock = cfg.linkTimelines
    ? snapshot.items.filter((i) => !driven(i)).sort((a, b) => b.frameCount - a.frameCount)[0] : undefined;
  /** Where an item's timeline is, after the message that gives it frames. */
  const timeline = (item: ItemState) => {
    if (item.frame > 0 && (!clock || item === clock)) {
      out.push({ type: "setFrame", id: item.id, frame: item.frame });
    }
    if (item.playing) {
      out.push({ type: "setPlaying", id: item.id, playing: true });
    }
  };

  out.push({
    type: "configure",
    theme: cfg.theme,
    ...(cfg.background !== null ? { background: cfg.background } : {}),
    show: { ...cfg.show },
    ambient: round(cfg.ambient ?? 0.6),
    toneMapping: cfg.toneMapping,
    upright: cfg.upright,
    splatMode: cfg.splatMode,
    ...(hasSequence && cfg.playbackFps !== undefined ? { playbackFps: cfg.playbackFps } : {}),
    ...(hasSequence && cfg.playbackMode && cfg.playbackMode !== "loop" ? { playbackMode: cfg.playbackMode } : {}),
    ...changed(cfg, CONFIG_DEFAULTS),
    ...(cfg.splitMode === "slices" && cfg.splitAt?.length && { splitAt: cfg.splitAt.map(round) }),
  });

  out.push({
    type: "setView",
    position: roundVec3(snapshot.camera.position),
    target: roundVec3(snapshot.camera.target),
  });

  /** What places the items in the panes of a split, once all are added. */
  const after: HostToWebview[] = [];
  const placed = (item: ItemState) => item.panes !== undefined && item.panes.length < MAX_PANES;
  // As the Scene list has them: what others are attached to comes before them.
  const parents = new Map(snapshot.items.map((i) => [i.id, i.parent ?? null]));
  const items = asTree(snapshot.items, (id) => parents.get(id) ?? null).map(({ item }) => item);
  /** After an item's place, which is in the frame of what it is attached to. */
  const attach = (item: ItemState) => {
    if (item.parent !== undefined) out.push({ type: "setParent", id: item.id, parent: item.parent, keepPlace: false });
  };
  for (const item of items) {
    if (item.type !== "environment" && placed(item)) {
      after.push({ type: "setItemPanes", id: item.id, panes: item.panes! });
    }
    const meta = sourcesById.get(item.id);
    if (item.type === "light" && item.light) {
      const { kind, color, intensity, castShadow, ...rest } = item.light;
      // A sun's and a spot's rotation aims them: their whole matrix.
      const aimed = kind === "directional" || kind === "spot";
      out.push({
        type: "addLight",
        id: item.id,
        label: item.label,
        ...(kind && kind !== "point" ? { kind } : {}),
        position: roundVec3([item.matrix[3], item.matrix[7], item.matrix[11]]),
        color,
        intensity: round(intensity),
        ...(castShadow ? { castShadow: true } : {}),
        ...roundAll(rest),
      });
      if (aimed && !isIdentity(item.matrix)) {
        out.push({ type: "setTransform", id: item.id, matrix: item.matrix.map(round) });
      }
      attach(item);
      if (!item.visible) {
        out.push({ type: "setItemVisible", id: item.id, visible: false });
      }
      continue;
    }

    if (item.text) {
      out.push({
        type: "addText", id: item.id, ...roundAll(item.text),
        position: roundVec3([item.matrix[3], item.matrix[7], item.matrix[11]]),
      });
      if (!item.visible) out.push({ type: "setItemVisible", id: item.id, visible: false });
      continue;
    }

    if (item.camera) {
      out.push({ type: "addCamera", id: item.id, label: item.label, ...roundAll(item.camera) });
      out.push({ type: "setTransform", id: item.id, matrix: item.matrix.map(round) });
      attach(item);
      if (!item.visible) out.push({ type: "setItemVisible", id: item.id, visible: false });
      continue;
    }

    if (item.section) {
      const { shape, hide, items } = item.section;
      out.push({ type: "addSection", id: item.id, label: item.label, shape, hide, ...(items && { items }) });
      out.push({ type: "setTransform", id: item.id, matrix: item.matrix.map(round) });
      attach(item);
      if (!item.visible) out.push({ type: "setItemVisible", id: item.id, visible: false });
      continue;
    }

    if (item.type === "environment" && item.environment) {
      const { source, name, rotation } = item.environment;
      out.push({
        type: "addEnvironment",
        id: item.id,
        label: item.label,
        source: isEnvironmentPreset(source) ? source : fileUri({ source }, name ?? "environment.hdr").uri,
        ...(asRead && name ? { name } : {}),
        ...(rotation ? { rotation: round(rotation) } : {}),
      });
      continue;
    }

    if (item.type === "group") {
      out.push({ type: "groupItems", id: item.id, label: item.label });
    } else if (item.type === "reconstruction" && modelOf(meta)) {
      out.push(modelMessage(modelOf(meta)!, item.id, item.label));
    } else if (item.type === "reconstruction") {
      const base = meta?.source && /^https?:\/\//i.test(meta.source)
        ? (meta.source.endsWith("/") ? meta.source : `${meta.source}/`)
        : "sparse/0/";
      out.push({
        type: "loadColmap",
        id: item.id,
        label: item.label,
        format: "bin",
        urls: {
          cameras: `${base}cameras.bin`,
          images: `${base}images.bin`,
          points3d: `${base}points3D.bin`,
        },
        imageBaseUrl: "images/",
        ...(asRead && meta?.source && { source: meta.source }),
      });
    } else if (item.primitive) {
      out.push({ type: "addPrimitive", id: item.id, label: item.label, shape: item.primitive.shape, ...roundAll(item.material ?? {}) });
    } else if (item.lightString) {
      const { points, ...rest } = item.lightString;
      const path = points?.map((p) => p.map(round) as [number, number, number]);
      out.push({ type: "addLightString", id: item.id, label: item.label, ...(path && { points: path }), ...roundAll(rest) });
    } else if (item.type === "sequence") {
      const frames = meta?.frames ?? [];
      out.push({
        type: "addGroup",
        id: item.id,
        label: item.label,
        grouping: "temporal",
        members: frames.map((f, idx): AddItem => {
          const model = modelOf(f);
          if (model) return modelMessage(model, f.id, f.label);
          const { uri, name } = fileUri(f, f.label || `frame_${idx}.ply`);
          return { type: "addAsset", id: f.id, label: f.label, asset: { uri, name } };
        }),
      });
      timeline(item);
    } else {
      const { uri, name } = fileUri(meta, item.label);
      out.push({
        type: "addAsset",
        id: item.id,
        label: item.label,
        asset: { uri, name },
      });
    }

    // Always of what is placed where it is added without one: a primitive, a string of lights, a head, a body.
    if (!isIdentity(item.matrix) || item.primitive || item.lightString || item.head || item.body) {
      out.push({ type: "setTransform", id: item.id, matrix: item.matrix.map(round) });
    }
    attach(item);
    if (!item.visible) {
      out.push({ type: "setItemVisible", id: item.id, visible: false });
    }
    // A primitive's went with it, above.
    const { wrap = 0, relight, ...surface } = item.primitive ? {} : (item.material ?? {});
    if (wrap > 0 || relight || Object.keys(surface).length > 0) {
      out.push({
        type: "setMaterial",
        id: item.id,
        ...roundAll(surface),
        ...(relight ? { relight: true } : {}),
        ...(wrap > 0 ? { wrap: round(wrap) } : {}),
      });
    }
    const figure = item.head ?? item.body;
    if (figure && Object.keys(figure).length > 0) {
      const { animation, animationName, textures, textureNames, ...shape } = figure;
      out.push({
        type: item.head ? "setHead" : "setBody", id: item.id, ...roundDeep(shape),
        ...(animation && { animation: fileUri({ source: animation }, animationName ?? "animation.npz").uri, ...(asRead && { animationName }) }),
        ...(textures && { textures: Object.fromEntries(Object.entries(textures).map(([tile, uri]) =>
          [tile, fileUri({ source: uri }, textureNames?.[tile] ?? `${tile}.png`).uri])), ...(asRead && { textureNames }) }),
      });
      timeline(item); // its animation's
    }
    if (item.clips) {
      if (item.clip) out.push({ type: "setClip", id: item.id, clip: item.clip });
      timeline(item); // a glTF's animation
    }
    if (item.type === "video") timeline(item);
    if (item.facing && item.facing !== "fixed") out.push({ type: "setFacing", id: item.id, facing: item.facing });
    if (item.valuesFile) {
      const { uri, name } = item.valuesFile;
      out.push({ type: "setValues", id: item.id, uri: fileUri({ source: uri }, name).uri, name });
    }
    const appearance = changed(item.appearance ?? {}, APPEARANCE_DEFAULTS);
    if (Object.keys(appearance).length > 0) {
      out.push({ type: "setAppearance", id: item.id, ...appearance });
    }
    if (item.physics) {
      const defaultMode = item.type === "physics" ? "dynamic" : "off";
      if (item.physics.mode !== defaultMode) {
        out.push({ type: "setPhysicsMode", id: item.id, mode: item.physics.mode });
      }
      const { strength, shatterSpeed, shape } = item.physics;
      const params = {
        ...(strength !== undefined && strength !== PHYSICS_DEFAULTS.strength ? { strength: round(strength) } : {}),
        ...(shatterSpeed != null ? { shatterSpeed: round(shatterSpeed) } : {}),
        ...(shape ? { shape } : {}),
      };
      if (Object.keys(params).length > 0) out.push({ type: "setPhysics", id: item.id, ...params });
    }
  }

  // Each environment added was put in use, everywhere, in its turn: say which ones are, and where.
  const environments = snapshot.items.filter((i) => i.type === "environment");
  const last = environments[environments.length - 1];
  if (environments.some((i) => placed(i) || i.visible !== (i === last))) {
    const inPanes = (i: ItemState) => after.push({ type: "setItemPanes", id: i.id, panes: i.panes ?? [1, 2, 3, 4] });
    // The last one first: in use, it would lose the panes the others take.
    for (const item of environments.filter((i) => !i.visible && (placed(i) || i === last)).reverse()) {
      if (placed(item)) inPanes(item);
      after.push({ type: "setItemVisible", id: item.id, visible: false });
    }
    environments.filter((i) => i.visible).forEach(inPanes); // last: each takes its panes back
  }
  out.push(...after);

  if (snapshot.physics?.running) {
    out.push({ type: "physics", action: "play" });
  }

  if (snapshot.timeline) {
    const { time, playing, view: _view, ...timeline } = snapshot.timeline;
    out.push({ type: "setTimeline", timeline });
    if (playing) out.push({ type: "timeline", action: "play" });
    else if (time > 0) out.push({ type: "timeline", time: round(time) });
  }

  return { version: 2, sources: out };
}
