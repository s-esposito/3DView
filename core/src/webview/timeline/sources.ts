// What gives a track its value at a time: keys (with an ease from each to the next) and patterns.
// Functions of the time alone, so a seek, a loop and a video frame agree. Pure, node-tested.
import * as THREE from "three";
import type { TimelineEase, TimelinePattern } from "../../shared/messages";
import { mixValues, type Value } from "./properties";

/** How far along (0 to 1, beyond with an overshooting curve) an ease is at `x` of the way. */
export function eased(ease: TimelineEase, x: number): number {
  if (Array.isArray(ease)) return bezier(ease, x);
  switch (ease) {
    case "linear": return x;
    case "smooth": case "through": return x * x * (3 - 2 * x);
    case "in": return x * x;
    case "out": return x * (2 - x);
    case "hold": return 0;
  }
}

/** The curve that is the same as a named ease, to begin an own one from. */
export function curveOf(ease: TimelineEase): [number, number, number, number] {
  if (Array.isArray(ease)) return ease;
  switch (ease) {
    case "linear": return [0.33, 0.33, 0.67, 0.67];
    case "in": return [0.33, 0, 0.67, 0.33];
    case "out": return [0.33, 0.67, 0.67, 1];
    default: return [0.33, 0, 0.67, 1];
  }
}

/** CSS's cubic-bezier(x1, y1, x2, y2) at `x`. x1 and x2 are in 0 to 1, so its x only grows: bisect it. */
function bezier([x1, y1, x2, y2]: [number, number, number, number], x: number): number {
  if (x <= 0 || x >= 1) return x <= 0 ? 0 : 1;
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < x) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}

/** A key with its value as the property has it (properties.ts). */
export interface Key<V> {
  t: number;
  value: V;
  ease: TimelineEase;
}

/** The keys' value at `t`: the first one's before it, the last one's after it. A key's value stands from its
 *  own time on, so what it jumps to (`hold`, or a second key at the same time) is there at exactly that time.
 *  `through`: the value at `t`, after key `i`, of a stretch with that ease (without: as "smooth"). */
export function keyed<V>(
  keys: readonly Key<V>[], t: number, mix: (a: V, b: V, f: number) => V, through?: (i: number) => V
): V {
  let i = -1;
  while (i + 1 < keys.length && keys[i + 1].t <= t) i++;
  if (i < 0) return keys[0].value;
  const from = keys[i], to = keys[i + 1];
  if (!to || from.ease === "hold" || t === from.t) return from.value;
  if (from.ease === "through" && through) return through(i);
  return mix(from.value, to.value, eased(from.ease, (t - from.t) / (to.t - from.t)));
}

/** `keyed` for what a track animates. `closed`: its path ends where it begins, in a loop (compileTrack). */
export function valueOfKeys(keys: readonly Key<Value>[], t: number, closed: boolean): Value {
  const curve = keys[0].value instanceof THREE.Vector3 ? (i: number) => through(keys as Key<THREE.Vector3>[], i, t, closed) : undefined;
  return keyed(keys, t, mixValues, curve);
}

/** The point at `t`, between key `i` and the next, on the curve through the keys with that ease: a cubic, at
 *  each key at the speed from the key before it to the one after, at rest where the curve begins and ends (one
 *  that is `closed` does neither). */
function through(keys: readonly Key<THREE.Vector3>[], i: number, t: number, closed: boolean): THREE.Vector3 {
  const last = keys.length - 1;
  const speed = (k: number) => {
    const ends = k === 0 || k === last;
    if (ends && !closed) return new THREE.Vector3();
    const before = ends ? last - 1 : k - 1, after = ends ? 1 : k + 1;
    const since = keys[ends ? last : k].t - keys[before].t, until = keys[after].t - keys[ends ? 0 : k].t;
    if (keys[before].ease !== "through" || keys[ends ? 0 : k].ease !== "through" || since <= 0 || until <= 0) return new THREE.Vector3();
    return keys[after].value.clone().sub(keys[before].value).divideScalar(since + until);
  };
  const a = keys[i], b = keys[i + 1], length = b.t - a.t, x = (t - a.t) / length;
  return a.value.clone().multiplyScalar((1 + 2 * x) * (1 - x) ** 2)
    .addScaledVector(speed(i), length * x * (1 - x) ** 2)
    .addScaledVector(b.value, x * x * (3 - 2 * x))
    .addScaledVector(speed(i + 1), length * x * x * (x - 1));
}

export type Pattern = Required<TimelinePattern>;

/** The share of its value a pattern leaves at `t` (a pulse and a blink start with all of it). `index` of `count`: which of
 *  those it runs over, `spread` cycles behind the first over all of them. `duration`: of a timeline that loops, over which
 *  a whole number of cycles is fitted, so it has no seam. */
export function patterned(p: Pattern, t: number, index = 0, count = 1, duration?: number): number {
  const cycles = duration === undefined ? undefined : Math.max(1, Math.round(duration / p.period));
  const turns = t / (cycles === undefined ? p.period : duration! / cycles) - (p.spread * index) / count;
  switch (p.kind) {
    case "pulse": return 1 - (p.depth * (1 - Math.cos(2 * Math.PI * turns))) / 2;
    case "blink": return turns - Math.floor(turns) < p.duty ? 1 : 1 - p.depth;
    case "flicker":
      return 1 - p.depth * (0.7 * noise(turns, index, cycles) + 0.3 * noise(3 * turns, index + 0.5, cycles && 3 * cycles));
  }
}

/** Smooth noise from 0 to 1, a new value every 1 of `x`, coming round after `cycles`; `seed`: another one. */
function noise(x: number, seed: number, cycles?: number): number {
  const at = (i: number) => {
    const k = cycles ? ((i % cycles) + cycles) % cycles : i;
    const v = Math.sin(k * 127.1 + seed * 311.7 + 74.7) * 43758.5453;
    return v - Math.floor(v);
  };
  const i = Math.floor(x), f = x - i;
  return at(i) + (at(i + 1) - at(i)) * f * f * (3 - 2 * f);
}
