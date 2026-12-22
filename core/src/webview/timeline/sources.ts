// What gives a track its value at a time: keys (with an ease from each to the next) and patterns.
// Functions of the time alone, so a seek, a loop and a video frame agree. Pure, node-tested.
import type { TimelineEase, TimelinePattern } from "../../shared/messages";

/** How far along (0 to 1, beyond with an overshooting curve) an ease is at `x` of the way. */
export function eased(ease: TimelineEase, x: number): number {
  if (Array.isArray(ease)) return bezier(ease, x);
  switch (ease) {
    case "linear": return x;
    case "smooth": return x * x * (3 - 2 * x);
    case "in": return x * x;
    case "out": return x * (2 - x);
    case "hold": return 0;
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
 *  own time on, so what it jumps to (`hold`, or a second key at the same time) is there at exactly that time. */
export function keyed<V>(keys: readonly Key<V>[], t: number, mix: (a: V, b: V, f: number) => V): V {
  let i = -1;
  while (i + 1 < keys.length && keys[i + 1].t <= t) i++;
  if (i < 0) return keys[0].value;
  const from = keys[i], to = keys[i + 1];
  if (!to || from.ease === "hold" || t === from.t) return from.value;
  return mix(from.value, to.value, eased(from.ease, (t - from.t) / (to.t - from.t)));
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
