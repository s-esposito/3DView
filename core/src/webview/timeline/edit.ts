// Editing a timeline: each edit gives a new one and leaves the old as it was (undo keeps it). Works on what
// `setTimeline` takes, so what the editor makes is what a page could have sent. Pure, node-tested.
import * as THREE from "three";
import type { SceneTimeline, TimelineKey, TimelineProperty, TimelineTrack } from "../../shared/messages";
import { hexColor } from "../config";
import { compileTrack, DEFAULT_PATTERN } from "./player";
import { entryOf, type Value } from "./properties";
import { valueOfKeys } from "./sources";

export type KeyValue = TimelineKey["value"];
/** A key by its place: its track's, and its own among the track's keys (in order of time: `sorted`). */
export interface KeyRef {
  track: number;
  key: number;
}

/** Two times closer than this (seconds) are one: the least the editor sets. */
export const TICK = 0.01;
const round = (x: number, digits = 4) => Number(x.toFixed(digits));
const near = (a: number, b: number) => Math.abs(a - b) < TICK / 2;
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
  if (typeof value === "number") return round(value);
  if (typeof value === "boolean") return value;
  if (value instanceof THREE.Color) return hexColor(value.getHex());
  if (value instanceof THREE.Vector3) return [round(value.x), round(value.y), round(value.z)];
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
  const on = timeline.tracks[track], keys = on.keys ?? [];
  const there = keyAt(on, t);
  if (there >= 0) {
    const ref = { track, key: there };
    return { timeline: value === undefined ? timeline : changeKey(timeline, ref, { value }), ref };
  }
  const has = value ?? keyValue(valueAt(timeline, track, t)!);
  const key = keys.filter((k) => k.t < t).length;
  const ease = (keys[key - 1] ?? keys[0])?.ease;
  const added: TimelineKey = { t: tick(t, timeline), value: has, ...(ease !== undefined && { ease }) };
  return { timeline: withTrack(timeline, track, { ...on, keys: splice(keys, key, 0, added) }), ref: { track, key } };
}

/** Another value or ease for a key; its time: moveKey. */
export function changeKey(timeline: SceneTimeline, { track, key }: KeyRef, change: Partial<Pick<TimelineKey, "value" | "ease">>): SceneTimeline {
  const on = timeline.tracks[track];
  return withTrack(timeline, track, { ...on, keys: on.keys!.map((k, i) => (i === key ? { ...k, ...change } : k)) });
}

/** A key at another time, within the timeline; past others, it changes places with them. Put on another's
 *  time it stays on the side it came from: a jump. */
export function moveKey(timeline: SceneTimeline, { track, key }: KeyRef, t: number): { timeline: SceneTimeline; ref: KeyRef } {
  const on = timeline.tracks[track], from = on.keys![key];
  const moved = { ...from, t: tick(t, timeline) };
  const rest = splice(on.keys!, key, 1);
  const to = rest.filter((k, i) => k.t < moved.t || (k.t === moved.t && i < key)).length;
  return { timeline: withTrack(timeline, track, { ...on, keys: splice(rest, to, 0, moved) }), ref: { track, key: to } };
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

/** The keys at `t` of what is animated already take these values; the rest is left out. */
export function setValues(
  timeline: SceneTimeline, id: string | null, t: number, values: Partial<Record<TimelineProperty, KeyValue>>
): SceneTimeline {
  return Object.entries(values).reduce((to, [property, value]) => {
    const track = trackOf(to, property as TimelineProperty, id);
    return track >= 0 && to.tracks[track].keys?.length ? addKey(to, track, t, value).timeline : to;
  }, sorted(timeline));
}

/** A key at `t` for `property` of the item `id` (null: the scene), on its track or a new one. */
export function animate(
  timeline: SceneTimeline, property: TimelineProperty, id: string | null, t: number, value: KeyValue
): { timeline: SceneTimeline; ref: KeyRef } {
  const track = trackOf(timeline, property, id);
  if (track >= 0) return addKey(timeline, track, t, timeline.tracks[track].keys?.length ? undefined : value);
  const added: TimelineTrack = { property, ...(entryOf(property).of === "item" && { items: [id!] }), keys: [] };
  return addKey({ ...timeline, tracks: [...timeline.tracks, added] }, timeline.tracks.length, t, value);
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
