// A scene.json that something else wrote again, while it is open: what differs in it, as messages for the viewer that has the
// scene as it was, so that all the rest stays. Scenes are in the form of scene.ts. No `vscode` here, so it is unit-tested.
import { SCENE_DEFAULTS } from "@3dview/core";
import type { HostToWebview, ViewerConfig } from "@3dview/core";
import { urlsIn } from "./scene";

type Fields = Record<string, unknown>;
type Message = Fields & { type: string; id?: string };

/** What changed, by what it is about: an item's id, or `:` and the setting of the whole scene. */
export type SceneChanges = Map<string, HostToWebview[]>;

const ADDS = /^(add[A-Z]|loadColmap$|groupItems$)/;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isFields = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

/** A scene's messages by what they are about; several of a kind are one, as they merge. */
function parts(scene: readonly HostToWebview[]): { items: Map<string, { add: Message; set: Map<string, Message> }>; config: Fields; rest: Map<string, Message[]> } {
  const messages = scene as readonly unknown[] as readonly Message[];
  const items = new Map(messages.filter((m) => ADDS.test(m.type)).map((m) => [m.id!, { add: m, set: new Map<string, Message>() }]));
  let config: Fields = merged({}, SCENE_DEFAULTS as ViewerConfig as Fields);
  const rest = new Map<string, Message[]>();
  for (const m of messages) {
    if (ADDS.test(m.type)) continue;
    if (m.type === "configure") {
      const { type: _type, id: _id, ...fields } = m;
      config = merged(config, fields);
      continue;
    }
    const item = m.id === undefined ? undefined : items.get(m.id);
    if (item) item.set.set(m.type + String(m.node ?? ""), { ...item.set.get(m.type + String(m.node ?? "")), ...m });
    else rest.set(m.type, [...(rest.get(m.type) ?? []), m]);
  }
  return { items, config, rest };
}

/** `over` laid over `base`, the groups of fields in them too (`show`, `camera`…). */
function merged(base: Fields, over: Fields): Fields {
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) out[key] = isFields(value) && isFields(out[key]) ? { ...out[key], ...value } : value;
  return out;
}

/** The settings of the whole scene that a scene without them has at nothing. */
const NOTHING: Record<string, HostToWebview> = {
  setTimeline: { type: "setTimeline", timeline: null },
  lookThrough: { type: "lookThrough", camera: null },
};

export function sceneChanges(from: readonly HostToWebview[], to: readonly HostToWebview[]): SceneChanges {
  const [was, is] = [parts(from), parts(to)], changes = new Map<string, unknown[]>();
  for (const id of was.items.keys()) if (!is.items.has(id)) changes.set(id, [{ type: "removeItem", id }]);
  for (const [id, { add, set }] of is.items) {
    const before = was.items.get(id);
    const messages = before ? changed(before, { add, set }) : [add, ...set.values()];
    if (messages.length > 0) changes.set(id, messages);
  }
  for (const [key, value] of Object.entries(is.config)) {
    const had = was.config[key];
    if (isFields(value)) for (const [k, v] of Object.entries(value)) {
      if (!same(v, (had as Fields | undefined)?.[k])) changes.set(`:configure.${key}.${k}`, [{ type: "configure", [key]: { [k]: v } }]);
    } else if (!same(value, had)) changes.set(`:configure.${key}`, [{ type: "configure", [key]: value }]);
  }
  for (const type of new Set([...was.rest.keys(), ...is.rest.keys()])) {
    const now = is.rest.get(type), nothing = NOTHING[type];
    if (!same(now, was.rest.get(type)) && (now ?? nothing)) changes.set(`:${type}`, now ?? [nothing]);
  }
  // A camera that is to fit items does so again when any of them changed.
  const framing = is.rest.get("frameItems")?.filter((m) => m.camera !== undefined) ?? [];
  if (framing.length > 0 && !changes.has(":frameItems") && [...is.items.keys()].some((id) => changes.has(id))) changes.set(":frameItems", framing);
  return changes as SceneChanges;
}

/** What makes an item what it is to be: its new settings, or itself anew, where one is gone. */
function changed(was: { add: Message; set: Map<string, Message> }, is: { add: Message; set: Map<string, Message> }): unknown[] {
  const id = is.add.id!, settings = [...is.set.values()];
  const parentGone = was.set.has("setParent") && !is.set.has("setParent") ? [{ type: "setParent", id, parent: null }] : [];
  const dropped = [...was.set].some(([key, m]) => key !== "setParent" && Object.keys(m).some((field) => !(field in (is.set.get(key) ?? {}))));
  if (same(was.add, is.add) && !dropped) return [...parentGone, ...settings.filter((m) => !same(m, was.set.get(m.type + String(m.node ?? ""))))];
  if (is.add.type === "groupItems") return [...parentGone, ...outOf(was.add, is.add), is.add, ...settings];
  if (is.add.type === "addEnvironment" && was.add.type === "addEnvironment" && !dropped) return [{ ...is.add, type: "setEnvironment" }, ...settings];
  // One read from files takes the place of another by itself, once it is there.
  const read = urlsIn(is.add as unknown as HostToWebview).length > 0 && is.add.type !== "addEnvironment";
  return [...parentGone, ...(read ? [] : [{ type: "removeItem", id, replaced: true }]), is.add, ...settings];
}

/** What a group's message no longer names leaves it. */
const outOf = (was: Message, is: Message) =>
  ((was.items ?? []) as string[]).filter((id) => !((is.items ?? []) as string[]).includes(id)).map((id) => ({ type: "setParent", id, parent: null }));

/** Of what is about several things, what comes after all else: they are to be there. */
const LAST = ["setParent", "lookThrough", "setTimeline", "timeline", "frameItems"];

/** The messages of these changes, in the order to send them. */
export function inOrder(changes: Iterable<HostToWebview[]>): HostToWebview[] {
  const at = (m: HostToWebview) => LAST.indexOf(m.type);
  return [...changes].flat().sort((a, b) => at(a) - at(b));
}

/** `scene` with these things in it as `now` has them. */
export function taking(scene: readonly HostToWebview[], now: readonly HostToWebview[], keys: ReadonlySet<string>): HostToWebview[] {
  const about = (m: HostToWebview) => keys.has((m as Message).id ?? "") || (m.type !== "configure" && keys.has(`:${m.type}`));
  const settings = [...sceneChanges(scene, now)].filter(([key]) => key.startsWith(":configure") && keys.has(key)).flatMap(([, messages]) => messages);
  return [...scene.filter((m) => !about(m)), ...now.filter(about), ...settings];
}
