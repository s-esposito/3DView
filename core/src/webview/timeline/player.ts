// The scene's timeline: its tracks, and the clock they follow. While the scene is drawn, `show` lays their
// values over it and gives what takes them back: nothing else (undo, saving, getState, the gizmo) sees them.
import * as THREE from "three";
import {
  TIMELINE_EASES, TIMELINE_PATTERNS, type PhysicsEvent, type SceneTimeline, type TimelineEase, type TimelinePattern, type TimelineProperty, type TimelineTrack,
} from "../../shared/messages";
import type { SceneLayer } from "../sceneLayer";
import { entryOf, parseValue, PROPERTIES, PROPERTY_NAMES, type Stage, type Value, type ValueType } from "./properties";
import { patterned, valueOfKeys, type Key, type Pattern } from "./sources";

interface Track {
  property: TimelineProperty;
  items: string[];
  keys: Key<Value>[];
  pattern?: Pattern;
  center?: THREE.Vector3;
  /** Its keys end where they begin, in a loop: a curve through them goes on without a stop. */
  closed: boolean;
}

export const DEFAULT_PATTERN = { period: 2, depth: 1, spread: 0, duty: 0.5 };

function parseEase(ease: unknown, type: ValueType): TimelineEase {
  if (type === "camera" && ease !== "hold") throw new Error("the view cuts from camera to camera: ease can only be `hold`");
  if (type === "event" && ease !== "hold") throw new Error("it happens at its time: ease can only be `hold`");
  if (ease === "through" && type !== "vector") throw new Error("only a place or a size, [x, y, z], can go `through` its keys");
  if (TIMELINE_EASES.includes(ease as "smooth")) return ease as TimelineEase;
  const curve = Array.isArray(ease) && ease.length === 4 && ease.every(Number.isFinite);
  if (curve && [ease[0], ease[2]].every((x) => x >= 0 && x <= 1)) return ease as TimelineEase;
  throw new Error(`ease is one of ${TIMELINE_EASES.join(", ")}, or [x1, y1, x2, y2] with x1 and x2 from 0 to 1`);
}

function parsePattern(pattern: TimelinePattern): Pattern {
  if (!TIMELINE_PATTERNS.includes(pattern.kind)) throw new Error(`no such pattern; there are ${TIMELINE_PATTERNS.join(", ")}`);
  const number = (name: keyof typeof DEFAULT_PATTERN) => {
    const value = pattern[name] ?? DEFAULT_PATTERN[name];
    if (!Number.isFinite(value)) throw new Error(`the pattern's ${name} must be a number`);
    return value;
  };
  return {
    kind: pattern.kind,
    period: Math.max(0.4, number("period")), // under three flashes a second, for those they harm
    depth: THREE.MathUtils.clamp(number("depth"), 0, 1),
    spread: number("spread"), duty: number("duty"),
  };
}

/** Whether a property is where an item is (what the gizmo changes), however it says so. */
const isPlace = (property: TimelineProperty) => entryOf(property).keep === entryOf("position").keep;

const same = (a: Value, b: Value) => a instanceof THREE.Vector3 && a.distanceTo(b as THREE.Vector3) < 1e-6;

/** A track of a timeline ready to play; throws if it says something wrong. */
export function compileTrack(track: TimelineTrack, { duration, loop }: SceneTimeline): Track {
  const { property, items = [], keys = [], pattern, center } = track ?? {};
  if (!Object.hasOwn(PROPERTIES, property)) throw new Error(`no such property; there are ${PROPERTY_NAMES.join(", ")}`);
  const { type, of } = entryOf(property);
  if (of === "item" && !(Array.isArray(items) && items.length > 0)) {
    throw new Error("needs `items`, the ids of those it animates");
  }
  if (!Array.isArray(keys) || (keys.length === 0 && !pattern)) throw new Error("needs `keys` or a `pattern`");
  if (pattern && type !== "number") throw new Error("only a number can have a pattern");
  const parsed = keys.map((key, k): Key<Value> => {
    const inKey = (what: string) => new Error(`key ${k + 1}${what}`);
    if (!Number.isFinite(key?.t)) throw inKey(" needs a time `t` in seconds");
    try {
      return { t: key.t, value: parseValue(type, key.value), ease: parseEase(key.ease ?? (["camera", "event"].includes(type) ? "hold" : "smooth"), type) };
    } catch (err) {
      throw inKey(`: ${(err as Error).message}`);
    }
  });
  parsed.sort((a, b) => a.t - b.t); // stable: of two at one time, the later one is where it jumps to
  const first = parsed[0], last = parsed[parsed.length - 1];
  return {
    property, items: [...new Set(items)], keys: parsed,
    closed: loop !== false && first !== undefined && first.t <= 0 && last.t >= duration && same(first.value, last.value),
    ...(pattern && { pattern: parsePattern(pattern) }),
    ...(center && { center: parseValue("vector", center) as THREE.Vector3 }),
  };
}

/** The tracks of `timeline` ready to play, in the order they apply; throws on one that says something wrong. */
export function compileTimeline(timeline: SceneTimeline): Track[] {
  const { duration, tracks, camera } = timeline;
  if (!(Number.isFinite(duration) && duration > 0)) throw new Error("timeline: duration must be a number of seconds above 0");
  if (!Array.isArray(tracks)) throw new Error("timeline: tracks must be a list");
  if (camera !== undefined && typeof camera !== "string") throw new Error("timeline: camera must be the id of a camera item");
  return tracks.map((track, n): Track => {
    try {
      return compileTrack(track, timeline);
    } catch (err) {
      throw new Error(`timeline: track ${n + 1} (${track?.property}): ${(err as Error).message}`);
    }
  }).sort((a, b) => PROPERTY_NAMES.indexOf(a.property) - PROPERTY_NAMES.indexOf(b.property));
}

type Find = (id: string) => SceneLayer | undefined;

export class TimelinePlayer {
  playing = false;
  /** Where it is, in seconds. */
  time = 0;
  private spec: SceneTimeline | null = null;
  private tracks: Track[] = [];
  private shown = false;
  /** Items being moved by hand: they are where the hand has them. */
  held: readonly string[] = [];
  /** The time an edit cut short: a longer timeline has it again ("1" is typed on the way to "15"), if it has not moved. */
  private cut: { from: number; to: number } | null = null;

  /** An edited timeline in place of the one it has: where it is, and playing if it did. */
  replace(timeline: SceneTimeline): void {
    this.tracks = compileTimeline(timeline);
    this.spec = timeline;
    const time = this.cut?.to === this.time ? this.cut.from : this.time;
    this.time = Math.min(time, timeline.duration);
    this.cut = time > this.time ? { from: time, to: this.time } : null;
  }

  get timeline(): SceneTimeline | null {
    return this.spec;
  }

  /** Another timeline (null: none), at its start; throws, and keeps the one it has, on a wrong one. */
  set(timeline: SceneTimeline | null): void {
    this.tracks = timeline ? compileTimeline(timeline) : [];
    this.spec = timeline ?? null;
    this.time = 0;
    this.cut = null;
    this.playing = false;
  }

  /** Whether it says where this item is in its own animation, which then does not play by itself. */
  drives(id: string): boolean {
    return this.tracks.some((t) => t.property === "progress" && t.items.includes(id));
  }

  /** Whether it has a say in where this item is. */
  places(id: string): boolean {
    return this.tracks.some((t) => t.items.includes(id) && isPlace(t.property));
  }

  /** Whether it has the simulation: something happens in the physics at a time. */
  get physics(): boolean {
    return this.tracks.some((t) => t.property === "physics");
  }

  /** What happens to this item in it, and when. */
  events(id: string): { t: number; what: PhysicsEvent }[] {
    return this.tracks.filter((t) => t.property === "physics" && t.items.includes(id))
      .flatMap((t) => t.keys.map((k) => ({ t: k.t, what: k.value as PhysicsEvent }))).sort((a, b) => a.t - b.t);
  }

  /** What of it the physics comes from. */
  get physicsKey(): string {
    if (this.keyOf?.spec !== this.spec) {
      const { duration, loop, tracks } = this.spec ?? {};
      this.keyOf = { spec: this.spec, key: JSON.stringify([duration, loop, tracks?.filter((t) => t.property === "physics" || isPlace(t.property))]) };
    }
    return this.keyOf!.key;
  }
  private keyOf?: { spec: SceneTimeline | null; key: string };

  private get loops(): boolean {
    return this.spec?.loop !== false;
  }

  seek(time: number): void {
    const end = this.spec?.duration ?? 0;
    if (!Number.isFinite(time)) return;
    const within = time >= 0 && time <= end; // as it is: a remainder would round it
    this.time = within ? time : this.loops && end > 0 ? ((time % end) + end) % end : THREE.MathUtils.clamp(time, 0, end);
  }

  /** Let `seconds` pass; whether anything did. One that does not loop stops at its end. */
  tick(seconds: number): boolean {
    if (!this.playing || !this.spec) return false;
    const next = this.time + seconds;
    if (next < this.spec.duration) this.time = next;
    else if (this.loops) this.time = next % this.spec.duration;
    else {
      this.time = this.spec.duration;
      this.playing = false;
    }
    return true;
  }

  play(on: boolean): void {
    if (!this.spec) return;
    this.playing = on;
    if (on && !this.loops && this.time >= this.spec.duration) this.time = 0; // again
  }

  /** Whether its tracks move the view's own camera. */
  get camera(): boolean {
    return this.tracks.some((t) => entryOf(t.property).camera);
  }

  /** The camera item that the view goes with at `time`, of those that are `there`: the one cut to last or, before the first
   *  cut, first. For one that is not there it stays with the one before. Of several tracks the last counts, as in `trackOf`. */
  star(there: (id: string) => boolean, time = this.time): string | undefined {
    const keys = this.tracks.filter((t) => t.property === "camera").at(-1)?.keys;
    if (!keys) return this.spec?.camera !== undefined && there(this.spec.camera) ? this.spec.camera : undefined;
    const ids = keys.map((k) => k.value as string), next = keys.findIndex((k) => k.t > time);
    const at = next < 0 ? ids.length : Math.max(next, 1);
    return ids.slice(0, at).filter(there).at(-1) ?? ids.slice(at).find(there);
  }

  /** How far the camera's orbit has it turned now, in degrees. */
  get cameraTurn(): number {
    const duration = this.loops ? this.spec?.duration : undefined;
    return this.tracks.filter((t) => t.property === "cameraOrbit" && t.keys.length > 0).reduce((sum, { keys, closed, pattern }) =>
      sum + (valueOfKeys(keys, this.time, closed) as number) * (pattern ? patterned(pattern, this.time, 0, 1, duration) : 1), 0);
  }

  /** Lay the tracks' values over the scene; call what it returns once it is drawn. `camera`: whether those of
   *  the camera count too. Within another `show`, nothing. */
  show(find: Find, stage: Stage, camera: boolean): () => void {
    return this.lay(this.tracks, this.time, find, stage, camera);
  }

  /** What `read` gives at each of `times` with the places of the items `ids` (null: `stage`'s camera) as they are then. */
  trace<T>(ids: readonly string[] | null, times: readonly number[], find: Find, stage: Stage, read: () => T): T[] {
    const its = this.tracks.filter((t) => (ids === null ? entryOf(t.property).camera : isPlace(t.property) && t.items.some((id) => ids.includes(id))));
    return times.map((time) => {
      const back = this.lay(its, time, find, stage, ids === null);
      try {
        return read();
      } finally {
        back();
      }
    });
  }

  private lay(tracks: readonly Track[], time: number, find: Find, stage: Stage, camera: boolean): () => void {
    if (tracks.length === 0 || this.shown) return () => {};
    this.shown = true;
    const kept = new Map<unknown, Set<unknown>>(), undo: (() => void)[] = [];
    const back = () => {
      while (undo.length > 0) undo.pop()!(); // the last first: two may keep the same thing
      this.shown = false;
    };
    const duration = this.loops ? this.spec!.duration : undefined;
    try {
      for (const { property, items, keys, pattern, center, closed } of tracks) {
        const entry = entryOf(property);
        const put = (on: SceneLayer | Stage, index: number, count: number) => {
          if (entry.keep && !kept.get(on)?.has(entry.keep)) {
            kept.set(on, (kept.get(on) ?? new Set()).add(entry.keep));
            undo.push(entry.keep(on));
          }
          let value = keys.length > 0 ? valueOfKeys(keys, time, closed) : entry.full ?? entry.read(on, stage);
          const parts = pattern ? (entry.parts?.(on) ?? 0) : 0;
          if (parts > 0) {
            entry.applyToParts!(on, Float32Array.from({ length: parts }, (_, i) =>
              patterned(pattern!, time, index * parts + i, parts, duration)));
          } else if (pattern) value = (value as number) * patterned(pattern, time, index, count, duration);
          entry.apply(on, value, stage, center);
        };
        if (entry.of === "item") {
          items.forEach((id, i) => {
            const layer = find(id); // not there (yet): nothing to animate
            if (layer && entry.has!(layer, stage) && !(this.held.includes(id) && isPlace(property))) put(layer, i, items.length);
          });
        } else if (camera || !entry.camera) put(stage, 0, 1);
      }
    } catch (err) {
      back();
      throw err;
    }
    return back;
  }
}
