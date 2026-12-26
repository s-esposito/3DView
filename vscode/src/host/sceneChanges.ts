// A scene.json that something else wrote again, while it is open: what differs in it, as messages for the viewer that has the
// scene as it was, so that all the rest stays. Scenes are in the form of scene.ts. No `vscode` here, so it is unit-tested.
import { SCENE_DEFAULTS } from "@3dview/core";
import type { HostToWebview, ViewerConfig } from "@3dview/core";
import { urlsIn } from "./scene";

type Fields = Record<string, unknown>;
type Message = Fields & { type: string; id?: string };

/** The message that adds an item, and those that set something of it. */
interface Item {
  add: Message;
  set: Map<string, Message>;
}

/** What changed, by what it is about: an item's id, or `:` and the setting of the whole scene. */
export type SceneChanges = Map<string, HostToWebview[]>;

const ADDS = /^(add[A-Z]|loadColmap$|groupItems$)/;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isFields = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

/** A scene's messages by what they are about; several of a kind are one, as they merge. */
function parts(scene: readonly HostToWebview[]): { items: Map<string, Item>; config: Fields; rest: Map<string, Message[]> } {
  const messages = scene as readonly unknown[] as readonly Message[];
  const items = new Map<string, Item>(messages.filter((m) => ADDS.test(m.type)).map((m) => [m.id!, { add: m, set: new Map() }]));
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
    const key = m.type + String(m.node ?? "");
    if (item) item.set.set(key, { ...item.set.get(key), ...m });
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
  // One attached where it is stays there when the other is somewhere else, as when the scene is opened.
  for (const [id, item] of is.items) {
    const at = item.set.get("setParent");
    if (at && at.keepPlace !== false && changes.has(at.parent as string) && !changes.has(id)) changes.set(id, placing(item));
  }
  // A text went with what it is attached to, and comes back with that.
  for (const [id, { add, set }] of is.items) {
    if (add.type === "addText" && typeof add.item === "string" && is.items.has(add.item) && !was.items.has(add.item)) changes.set(id, [add, ...set.values()]);
  }
  // A camera let go of what it looked at when that went: it takes it up again.
  for (const [id, { add, set }] of is.items) {
    const at = (add.lookAt as { item?: string } | null | undefined)?.item;
    if (at === undefined || !is.items.has(at) || was.items.has(at) || changes.has(id)) continue;
    const { lookAt, autofocus, focus } = add, place = set.get("setTransform");
    changes.set(id, [...(place && !set.has("setParent") ? [place] : []), { type: "setCamera", id, focus, lookAt, autofocus }]);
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

/** Of `changes` to `next`, those that would undo what a person has `mine` in `scene`: of the same things, of an item that something
 *  of theirs is attached to or looks at and that goes, of a camera of theirs that is placed anew. */
export function clashes(changes: SceneChanges, mine: SceneChanges, scene: readonly HostToWebview[], next: readonly HostToWebview[]): string[] {
  const there = new Set(parts(next).items.keys()), theirs = parts(scene.filter((m) => mine.has((m as Message).id ?? ""))).items;
  const named = new Set([...theirs.values()].flatMap(({ add, set }) => [add.item, set.get("setParent")?.parent, (add.lookAt as { item?: string } | null | undefined)?.item]));
  const placed = (parts(next).rest.get("frameItems") ?? []).some((m) => mine.has(m.camera as string));
  return [...changes.keys()].filter((key) => (key === ":frameItems" ? placed : mine.has(key) || (named.has(key) && !there.has(key))));
}

/** What makes an item what it is to be: its new settings, or itself anew, where one is gone. */
function changed(was: Item, is: Item): unknown[] {
  const id = is.add.id!, attached = was.set.has("setParent") || is.set.has("setParent");
  const others = [...is.set].filter(([key]) => !attached || !PLACING.has(key)), settings = [...others.map(([, m]) => m), ...(attached ? placing(is) : [])];
  const dropped = [...was.set].some(([key, m]) => key !== "setParent" && Object.keys(m).some((field) => !(field in (is.set.get(key) ?? {}))));
  if (same(was.add, is.add) && !dropped) {
    const moved = attached && [...PLACING].some((key) => !same(was.set.get(key), is.set.get(key)));
    return [...others.filter(([key, m]) => !same(m, was.set.get(key))).map(([, m]) => m), ...(moved ? placing(is) : [])];
  }
  if (is.add.type === "addEnvironment" && was.add.type === "addEnvironment" && !dropped) {
    const { label } = is.add, renamed = label !== undefined && label !== was.add.label;
    return [{ rotation: 0, ...is.add, type: "setEnvironment" }, ...(renamed ? [{ type: "setItemLabel", id, label }] : []), ...settings];
  }
  // One read from files takes the place of another by itself, once it is there.
  const read = urlsIn(is.add as unknown as HostToWebview).length > 0 && is.add.type !== "addEnvironment";
  const left = is.add.type === "groupItems" && was.add.type === "groupItems" ? outOf(was.add, is.add) : [];
  return [...left, ...(read ? [] : [{ type: "removeItem", id, replaced: true }]), is.add, ...settings];
}

const PLACING = new Set(["setTransform", "setParent"]);

/** Where an attached item is: its numbers count in the scene's frame or in the other's, depending on which message is first. */
const placing = ({ add: { id }, set }: Item): Message[] => [{ type: "setParent", id, parent: null }, ...[...set].filter(([key]) => PLACING.has(key)).map(([, m]) => m)];

/** What a group's message no longer names leaves it. */
const outOf = (was: Message, is: Message) =>
  ((was.items ?? []) as string[]).filter((id) => !((is.items ?? []) as string[]).includes(id)).map((id) => ({ type: "setParent", id, parent: null }));

/** Of what is about several things, what comes after all else and after an item's attaching: they are to be there. */
const LAST = ["lookThrough", "setTimeline", "timeline", "frameItems"];

/** The messages of these changes, in the order to send them. */
export function inOrder(changes: Iterable<HostToWebview[]>): HostToWebview[] {
  const phases: HostToWebview[][] = [[], [], ...LAST.map(() => [])];
  for (const messages of changes) {
    let attaching = false; // from there on the place it has is in the other's frame
    for (const m of messages) {
      attaching ||= m.type === "setParent" && m.parent !== null;
      phases[attaching && PLACING.has(m.type) ? 1 : LAST.includes(m.type) ? 2 + LAST.indexOf(m.type) : 0].push(m);
    }
  }
  return phases.flat();
}

/** `scene` with these things in it as `now` has them. */
export function taking(scene: readonly HostToWebview[], now: readonly HostToWebview[], keys: ReadonlySet<string>): HostToWebview[] {
  const about = (m: HostToWebview) => keys.has((m as Message).id ?? "") || (m.type !== "configure" && keys.has(`:${m.type}`));
  const settings = [...sceneChanges(scene, now)].filter(([key]) => key.startsWith(":configure") && keys.has(key)).flatMap(([, messages]) => messages);
  return [...scene.filter((m) => !about(m)), ...now.filter(about), ...settings];
}
