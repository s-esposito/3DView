// Editing a timeline: each edit gives a new one and leaves the old as it was (undo keeps it). Works on what
// `setTimeline` takes, so what the editor makes is what a page could have sent. Pure, node-tested.
import * as THREE from "three";
import type { SceneTimeline, TimelineKey, TimelineProperty, TimelineTrack } from "../../shared/messages";
import { hexColor } from "../config";
import { compileTrack, DEFAULT_PATTERN } from "./player";
import { entryOf, parseValue, type Value } from "./properties";
import { valueOfKeys } from "./sources";

export type KeyValue = TimelineKey["value"];
/** A key by its place: its track's, and its own among the track's keys (in order of time: `sorted`). */
export interface KeyRef {
  track: number;
  key: number;
}
export const sameKey = (a: KeyRef, b: KeyRef) => a.track === b.track && a.key === b.key;

/** Two times closer than this (seconds) are one: the least the editor sets. */
export const TICK = 0.01;
const round = (x: number, digits = 4) => Number(x.toFixed(digits));
/** Four digits, of a small number too (a scene can be tiny); what is left of a zero is zero. */
const digits = (x: number) => (Math.abs(x) < 1e-9 ? 0 : Math.abs(x) < 1 ? Number(x.toPrecision(4)) : round(x));
/** One tick, floating point aside: a key at 0.125 is that of 0.13. */
const near = (a: number, b: number) => Math.abs(a - b) < TICK / 2 + 1e-9;
/** A time to set a key at: a whole tick within the timeline, or its very end, which a closed path must reach. */
export const tick = (t: number, { duration }: SceneTimeline) => (t > duration - TICK / 2 ? duration : Math.max(0, round(t, 2)));
/** `list` with `added` in place of the `n` at `at`. */
const splice = <T>(list: readonly T[], at: number, n: number, ...added: T[]) => [...list.slice(0, at), ...added, ...list.slice(at + n)];
const lastWhere = <T>(list: readonly T[], is: (x: T) => boolean) => list.map(is).lastIndexOf(true);

/** `timeline` with every track's keys in order of time, which a KeyRef counts on. */
export function sorted(timeline: SceneTimeline): SceneTimeline {
  return { ...timeline, tracks: timeline.tracks.map((t) => (t.keys ? { ...t, keys: [...t.keys].sort((a, b) => a.t - b.t) } : t)) };
}

/** The place of the key at `t` among a track's, or -1; of two (a jump), the later one's. */
export const keyAt = ({ keys = [] }: TimelineTrack, t: number): number => lastWhere(keys, (k) => near(k.t, t));

/** A property's value as a key has it: what parseValue reads back. */
export function keyValue(value: Value): KeyValue {
  if (typeof value === "number") return digits(value);
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (value instanceof THREE.Color) return hexColor(value.getHex());
  if (value instanceof THREE.Vector3) return [digits(value.x), digits(value.y), digits(value.z)];
  const { x, y, z } = new THREE.Euler().setFromQuaternion(value);
  return [x, y, z].map((a) => round(THREE.MathUtils.radToDeg(a), 2)) as [number, number, number];
}

/** What a track's keys give at `t` (its pattern aside); undefined without keys. */
export function valueAt(timeline: SceneTimeline, track: number, t: number): Value | undefined {
  const { keys, closed } = compileTrack(timeline.tracks[track], timeline);
  return keys.length > 0 ? valueOfKeys(keys, t, closed) : undefined;
}

function withTrack(timeline: SceneTimeline, at: number, track: TimelineTrack): SceneTimeline {
  return { ...timeline, tracks: timeline.tracks.map((t, i) => (i === at ? track : t)) };
}

/** A key at `t` with `value`, or with what the track has there; one that is there takes the value. It leaves
 *  its value as the key before it did, so the stretch it splits goes on alike. */
export function addKey(timeline: SceneTimeline, track: number, t: number, value?: KeyValue): { timeline: SceneTimeline; ref: KeyRef } {
  t = tick(t, timeline);
  const on = timeline.tracks[track], keys = on.keys ?? [];
  const there = keyAt(on, t);
  if (there >= 0) {
    const ref = { track, key: there };
    return { timeline: value === undefined ? timeline : changeKey(timeline, ref, { value }), ref };
  }
  const has = value ?? keyValue(valueAt(timeline, track, t)!);
  const key = keys.filter((k) => k.t < t).length;
  const ease = (keys[key - 1] ?? keys[0])?.ease;
  const added: TimelineKey = { t, value: has, ...(ease !== undefined && { ease }) };
  return { timeline: withTrack(timeline, track, { ...on, keys: splice(keys, key, 0, added) }), ref: { track, key } };
}

/** Another value or ease for a key; its time: moveKey. */
export function changeKey(timeline: SceneTimeline, { track, key }: KeyRef, change: Partial<Pick<TimelineKey, "value" | "ease">>): SceneTimeline {
  const on = timeline.tracks[track];
  return withTrack(timeline, track, { ...on, keys: on.keys!.map((k, i) => (i === key ? { ...k, ...change } : k)) });
}

/** Keys at other times (`to`, of the one they have), within the timeline; past others, they change places with them.
 *  Put on another's time a key stays on the side it came from: a jump. `refs`: where each is now. */
export function retime(timeline: SceneTimeline, refs: readonly KeyRef[], to: (t: number) => number): { timeline: SceneTimeline; refs: KeyRef[] } {
  const tracks = [...timeline.tracks], places = new Map<number, number[]>();
  for (const track of new Set(refs.map((r) => r.track))) {
    const moving = new Set(refs.filter((r) => r.track === track).map((r) => r.key));
    const order = tracks[track].keys!.map((k, was) => ({ was, k: moving.has(was) ? { ...k, t: tick(to(k.t), timeline) } : k }))
      .sort((a, b) => a.k.t - b.k.t); // stable
    places.set(track, order.map(({ was }) => was));
    tracks[track] = { ...tracks[track], keys: order.map(({ k }) => k) };
  }
  return { timeline: { ...timeline, tracks }, refs: refs.map(({ track, key }) => ({ track, key: places.get(track)!.indexOf(key) })) };
}

export function moveKey(timeline: SceneTimeline, ref: KeyRef, t: number): { timeline: SceneTimeline; ref: KeyRef } {
  const moved = retime(timeline, [ref], () => t);
  return { timeline: moved.timeline, ref: moved.refs[0] };
}

export const timeOf = (timeline: SceneTimeline, { track, key }: KeyRef): number => timeline.tracks[track].keys![key].t;

/** Keys `by` seconds later, all alike: the first or last of them stops at the timeline's end. */
export function moveKeys(timeline: SceneTimeline, refs: readonly KeyRef[], by: number): ReturnType<typeof retime> {
  const times = refs.map((r) => timeOf(timeline, r));
  const held = Math.max(Math.min(0, -Math.min(...times)), Math.min(Math.max(0, timeline.duration - Math.max(...times)), by));
  return retime(timeline, refs, (t) => t + held);
}

export function deleteKeys(timeline: SceneTimeline, refs: readonly KeyRef[]): SceneTimeline {
  // From the back, or those after would be others by then.
  return [...refs].sort((a, b) => b.track - a.track || b.key - a.key).reduce(deleteKey, timeline);
}

/** Keys to paste: their tracks with those alone, timed from the first of them. */
export function copyKeys(timeline: SceneTimeline, refs: readonly KeyRef[]): TimelineTrack[] {
  const first = Math.min(...refs.map((r) => timeOf(timeline, r)));
  return timeline.tracks.flatMap(({ pattern: _, ...on }, track) => {
    const keys = (on.keys ?? []).filter((_, key) => refs.some((r) => sameKey(r, { track, key })));
    return keys.length > 0 ? [{ ...on, keys: keys.map((k) => ({ ...k, t: k.t - first })) }] : [];
  });
}

/** Whether two tracks say the same of the same things: two orbits round different places do not. */
export const sameTrack = (a: TimelineTrack, b: TimelineTrack): boolean =>
  a.property === b.property && String(a.items) === String(b.items) && String(a.center) === String(b.center);

/** The track copied keys are of: its items may be others by now. */
function trackLike(tracks: readonly TimelineTrack[], of: TimelineTrack): number {
  const same = tracks.findIndex((t) => sameTrack(t, of));
  return same >= 0 ? same
    : lastWhere(tracks, (t) => sameTrack({ ...t, items: of.items }, of) && !!t.items?.some((id) => of.items?.includes(id)));
}

/** Copied keys, the first at `t`, on the tracks they are of (again, if one is gone), in place of those there at
 *  the same times. What would be after the end is left out. */
export function pasteKeys(timeline: SceneTimeline, copied: readonly TimelineTrack[], t: number): { timeline: SceneTimeline; refs: KeyRef[] } {
  const tracks = [...timeline.tracks], refs: KeyRef[] = [];
  for (const { keys, ...on } of copied) {
    const added = keys!.filter((k) => t + k.t < timeline.duration + TICK / 2).map((k) => ({ ...k, t: tick(t + k.t, timeline) }));
    if (added.length === 0) continue;
    const there = trackLike(tracks, on);
    const track = there < 0 ? tracks.length : there, to = tracks[track] ?? on;
    const all = [...(to.keys ?? []).filter((k) => !added.some((a) => near(a.t, k.t))), ...added].sort((a, b) => a.t - b.t);
    tracks[track] = { ...to, keys: all };
    refs.push(...added.map((k) => ({ track, key: all.indexOf(k) })));
  }
  return { timeline: { ...timeline, tracks }, refs };
}

/** Without a key; a track without keys or a pattern goes too. */
export function deleteKey(timeline: SceneTimeline, { track, key }: KeyRef): SceneTimeline {
  const { keys: had, ...on } = timeline.tracks[track], keys = splice(had!, key, 1);
  if (keys.length > 0) return withTrack(timeline, track, { ...on, keys });
  return on.pattern ? withTrack(timeline, track, on) : removeTrack(timeline, track);
}

export function removeTrack(timeline: SceneTimeline, track: number): SceneTimeline {
  return { ...timeline, tracks: splice(timeline.tracks, track, 1) };
}

/** The track that says what `property` of the item `id` (null: the scene) is: of several, the last with keys. */
export function trackOf(timeline: SceneTimeline, property: TimelineProperty, id: string | null): number {
  const its = (t: TimelineTrack) => t.property === property && (id === null || !!t.items?.includes(id));
  const keyed = lastWhere(timeline.tracks, (t) => its(t) && !!t.keys?.length);
  return keyed >= 0 ? keyed : lastWhere(timeline.tracks, its);
}

/** How the timeline has a property of the item `id` (null: the scene) at `t`: its value, if it has keys, and whether
 *  one is there. Undefined when nothing animates it. */
export function stateAt(
  timeline: SceneTimeline, property: TimelineProperty, id: string | null, t: number
): { value?: KeyValue; here: boolean } | undefined {
  const at = trackOf(timeline, property, id);
  if (at < 0) return undefined;
  const track = timeline.tracks[at], key = keyAt(track, t);
  if (!track.keys?.length) return { here: false };
  // On a key, what it says: angles come back another way from the rotation they make.
  const said = key >= 0 && entryOf(property).type !== "color";
  return { value: said ? track.keys[key].value : keyValue(valueAt(timeline, at, t)!), here: key >= 0 };
}

/** A key at `t` with `value` for `property` of the item `id` (null: the scene), on its track or a new one. */
export function setKey(
  timeline: SceneTimeline, property: TimelineProperty, id: string | null, t: number, value: KeyValue
): { timeline: SceneTimeline; ref: KeyRef } {
  const track = trackOf(timeline, property, id);
  if (track >= 0) return addKey(timeline, track, t, value);
  const added: TimelineTrack = { property, ...(entryOf(property).of === "item" && { items: [id!] }), keys: [] };
  return addKey({ ...timeline, tracks: [...timeline.tracks, added] }, timeline.tracks.length, t, value);
}

/** The same, but where the track has keys, with what they give there; `value`: what the property is without them. */
export function animate(
  timeline: SceneTimeline, property: TimelineProperty, id: string | null, t: number, value: KeyValue
): { timeline: SceneTimeline; ref: KeyRef } {
  return setKey(timeline, property, id, t, (stateAt(timeline, property, id, t)?.value ?? value));
}

/** Other keys, items, or another pattern (undefined: none) for a track; one left with nothing to say, or of no item, goes. */
export function changeTrack(timeline: SceneTimeline, track: number, change: Partial<Pick<TimelineTrack, "keys" | "pattern" | "items" | "center">>): SceneTimeline {
  const { pattern, ...on } = { ...timeline.tracks[track], ...change };
  if ((!on.keys?.length && !pattern) || on.items?.length === 0) return removeTrack(timeline, track);
  return withTrack(timeline, track, { ...on, ...(pattern && { pattern }) });
}

/** `timeline` with the view going with the camera item `id` from `t` on. The camera it had has the shot before; without
 *  one, the first camera has the view from the start. */
export function cutTo(timeline: SceneTimeline, id: string, t: number): SceneTimeline {
  const { camera, ...on } = timeline;
  if (trackOf(on, "camera", null) >= 0) return setKey(on, "camera", null, t, id).timeline;
  const first = setKey(on, "camera", null, 0, camera ?? id).timeline;
  return camera === undefined ? first : setKey(first, "camera", null, t, id).timeline;
}

/** `timeline` with the camera item `id` having the view throughout. */
export function withCamera(timeline: SceneTimeline, id: string): SceneTimeline {
  return { ...timeline, camera: id, tracks: timeline.tracks.filter((t) => t.property !== "camera") };
}

/** The camera items that a timeline has the view go with, each once. */
export function camerasOf(timeline: SceneTimeline | null): string[] {
  if (!timeline) return [];
  const cuts = timeline.tracks[trackOf(timeline, "camera", null)]?.keys?.map((k) => k.value as string);
  return cuts ? [...new Set(cuts)] : timeline.camera !== undefined ? [timeline.camera] : [];
}

/** An animation played over and over, evenly: what a `progress` track mostly says. */
export interface Block {
  /** Seconds; `length`: once through. */
  start: number;
  length: number;
  times: number;
  /** Where in it (0 to 1) it goes from, and to. */
  from: number;
  to: number;
}

/** A track as a block; null when it is none, or its keys say something else. */
export function blockOf({ property, keys = [], pattern }: TimelineTrack): Block | null {
  if (property !== "progress" || pattern || keys.length < 2 || keys.length % 2) return null;
  const times = keys.length / 2, start = keys[0].t, length = (keys[keys.length - 1].t - start) / times;
  const from = keys[0].value as number, to = keys[1].value as number;
  const even = keys.every(({ t, value, ease }, i) => {
    const pass = i >> 1, end = i % 2;
    return near(t, start + (pass + end) * length) && value === (end ? to : from) && (end === 1 || ease === "linear");
  });
  return even && length > TICK / 2 && from !== to ? { start, length, times, from, to } : null;
}

/** What a block is as a track's keys. */
export function blockKeys({ start, length, times, from, to }: Block): TimelineKey[] {
  return Array.from({ length: times }, (_, i): TimelineKey[] => [
    { t: round(start + i * length), value: from, ease: "linear" }, { t: round(start + (i + 1) * length), value: to },
  ]).flat();
}

/** `timeline` with what its camera tracks have the view do given to the camera item `id`, for the same film; null when
 *  that cannot be: one that orbits round a target that moves, as an item's orbit has one centre. `target`: what the
 *  view looks at where no key says it. */
export function asCameraItem(timeline: SceneTimeline, id: string, target: [number, number, number]): SceneTimeline | null {
  const targets = timeline.tracks.filter((t) => t.property === "cameraTarget").flatMap((t) => t.keys ?? []).map((k) => k.value as typeof target);
  const center = targets[0] ?? target, orbits = timeline.tracks.some((t) => t.property === "cameraOrbit");
  if (orbits && targets.some((v) => String(v) !== String(center))) return null;
  const items = [id];
  const tracks = timeline.tracks.map((t): TimelineTrack =>
    t.property === "cameraPosition" ? { ...t, property: "position", items }
      : t.property === "cameraTarget" ? { ...t, property: "lookAt", items }
        : t.property === "cameraOrbit" ? { ...t, property: "orbit", items, center } : t);
  return withCamera({ ...timeline, tracks }, id);
}

/** Another length. The keys keep their times, those past the end too (a longer one has them again), or
 *  `stretch` with it, the patterns' periods too. */
export function setDuration(timeline: SceneTimeline, duration: number, stretch: boolean): SceneTimeline {
  const f = duration / timeline.duration;
  if (!stretch) return { ...timeline, duration };
  return {
    ...timeline, duration,
    tracks: timeline.tracks.map((t) => ({
      ...t,
      ...(t.keys && { keys: t.keys.map((k) => ({ ...k, t: round(k.t * f) })) }),
      ...(t.pattern && { pattern: { ...t.pattern, period: round((t.pattern.period ?? DEFAULT_PATTERN.period) * f) } }),
    })),
  };
}

/** `timeline` with the place of the item `id` in another frame, `to` of the one it was in: its keys, and the point an
 *  orbit goes round (`center`, where the track has none). An orbit is about the vertical of its frame, so about another
 *  if that is turned. A track it shares with others is split. The same object when nothing is about its place. */
export function reframe(timeline: SceneTimeline, id: string, to: THREE.Matrix4, center: [number, number, number]): SceneTimeline {
  const position = new THREE.Vector3(), turn = new THREE.Quaternion(), scale = new THREE.Vector3();
  to.decompose(position, turn, scale);
  const point = (v: KeyValue | undefined) => keyValue(new THREE.Vector3(...(v as [number, number, number])).applyMatrix4(to));
  const values: Partial<Record<TimelineProperty, (v: KeyValue) => KeyValue>> = {
    position: point,
    rotation: (v) => keyValue(turn.clone().multiply(parseValue("rotation", v) as THREE.Quaternion)),
    scale: (v) => keyValue(new THREE.Vector3(...(v as [number, number, number])).multiply(scale)),
  };
  let changed = false;
  const tracks = timeline.tracks.flatMap((t): TimelineTrack[] => {
    const value = values[t.property];
    if (!t.items?.includes(id) || (!value && t.property !== "orbit")) return [t];
    changed = true;
    const others = t.items.filter((i) => i !== id);
    const own: TimelineTrack = {
      ...t, items: [id],
      ...(value && t.keys ? { keys: t.keys.map((k) => ({ ...k, value: value(k.value) })) } : {}),
      ...(t.property === "orbit" && { center: point(t.center ?? center) as [number, number, number] }),
    };
    return others.length > 0 ? [{ ...t, items: others }, own] : [own];
  });
  return changed ? { ...timeline, tracks } : timeline;
}
