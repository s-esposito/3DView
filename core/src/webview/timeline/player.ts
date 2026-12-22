// The scene's timeline: its tracks, and the clock they follow. While the scene is drawn, `show` lays their
// values over it and gives what takes them back: nothing else (undo, saving, getState, the gizmo) sees them.
import * as THREE from "three";
import type { SceneTimeline, TimelineProperty } from "../../shared/messages";
import { AssetLayer } from "../assetLayer";
import { LightLayer } from "../lightLayer";
import type { SceneLayer } from "../sceneLayer";
import { mixValues, parseValue, PROPERTIES, PROPERTY_NAMES, type Stage, type ValueType } from "./properties";
import { keyed, patterned, type Key, type Pattern } from "./sources";

interface Track {
  property: TimelineProperty;
  items: string[];
  keys: Key<ReturnType<typeof parseValue>>[];
  pattern?: Pattern;
  center?: THREE.Vector3;
}

const EASES = ["linear", "smooth", "in", "out", "hold"];
const PATTERNS = ["pulse", "blink", "flicker"];
const DEFAULT_PATTERN = { period: 2, depth: 1, spread: 0, duty: 0.5 };

/** The tracks of `timeline` ready to play, in the order they apply; throws on one that says something wrong. */
export function compileTimeline({ duration, tracks }: SceneTimeline): Track[] {
  if (!(Number.isFinite(duration) && duration > 0)) throw new Error("timeline: duration must be a number of seconds above 0");
  if (!Array.isArray(tracks)) throw new Error("timeline: tracks must be a list");
  return tracks.map((track, n): Track => {
    const fail = (what: string): never => {
      throw new Error(`timeline: track ${n + 1} (${track?.property}): ${what}`);
    };
    const { property, items = [], keys = [], pattern, center } = track ?? {};
    if (!Object.hasOwn(PROPERTIES, property)) fail(`no such property; there are ${PROPERTY_NAMES.join(", ")}`);
    const { type, of } = PROPERTIES[property];
    if (of === "item" && !(Array.isArray(items) && items.length > 0)) fail("needs `items`, the ids of those it animates");
    if (!Array.isArray(keys) || (keys.length === 0 && !pattern)) fail("needs `keys` or a `pattern`");
    if (pattern && type !== "number") fail("only a number can have a pattern");
    if (pattern && !PATTERNS.includes(pattern.kind)) fail(`no such pattern; there are ${PATTERNS.join(", ")}`);
    return {
      property, items,
      keys: keys.map(({ t, value, ease = "smooth" }, k) => {
        if (!Number.isFinite(t)) fail(`key ${k + 1} needs a time \`t\` in seconds`);
        const curve = Array.isArray(ease) && ease.length === 4 && ease.every(Number.isFinite) && [ease[0], ease[2]].every((x) => x >= 0 && x <= 1);
        if (!curve && !EASES.includes(ease as string)) fail(`key ${k + 1}: ease is one of ${EASES.join(", ")}, or [x1, y1, x2, y2] with x1 and x2 from 0 to 1`);
        try {
          return { t, value: parseValue(type as ValueType, value), ease };
        } catch (err) {
          return fail(`key ${k + 1}: value must be ${(err as Error).message}`);
        }
      }).sort((a, b) => a.t - b.t), // stable: of two at one time, the later one is where it jumps to
      ...(pattern && { pattern: {
        ...DEFAULT_PATTERN, ...pattern,
        period: Math.max(0.4, pattern.period ?? DEFAULT_PATTERN.period), // under three flashes a second, for those they harm
        depth: THREE.MathUtils.clamp(pattern.depth ?? DEFAULT_PATTERN.depth, 0, 1),
      } }),
      ...(center && { center: parseValue("vector", center) as THREE.Vector3 }),
    };
  }).sort((a, b) => PROPERTY_NAMES.indexOf(a.property) - PROPERTY_NAMES.indexOf(b.property));
}

export class TimelinePlayer {
  playing = false;
  /** Where it is, in seconds. */
  time = 0;
  private spec: SceneTimeline | null = null;
  private tracks: Track[] = [];
  private shown = false;

  get timeline(): SceneTimeline | null {
    return this.spec;
  }

  /** Another timeline (null: none), at its start; throws, and keeps the one it has, on a wrong one. */
  set(timeline: SceneTimeline | null): void {
    this.tracks = timeline ? compileTimeline(timeline) : [];
    this.spec = timeline;
    this.time = 0;
    this.playing = false;
  }

  /** Whether it says where this item is in its own animation, which then does not play by itself. */
  drives(id: string): boolean {
    return this.tracks.some((t) => t.property === "progress" && t.items.includes(id));
  }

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

  /** Lay the tracks' values over the scene; call what it returns once it is drawn. `camera`: whether those of
   *  the camera count too. Within another `show`, nothing. */
  show(find: (id: string) => SceneLayer | undefined, stage: Stage, camera: boolean): () => void {
    if (this.tracks.length === 0 || this.shown) return () => {};
    this.shown = true;
    const undo = new Map<unknown, () => void>();
    const saved = (on: SceneLayer | Stage) => {
      if (!undo.has(on)) undo.set(on, "kind" in on ? keepItem(on) : keepCamera(on));
    };
    const duration = this.loops ? this.spec!.duration : undefined;
    for (const { property, items, keys, pattern, center } of this.tracks) {
      const entry = PROPERTIES[property] as {
        of: "item" | "scene"; has?: (l: SceneLayer, stage: Stage) => boolean;
        parts?(on: unknown): number; applyToParts?(on: unknown, factors: Float32Array): void;
        read(on: unknown, stage: Stage): ReturnType<typeof parseValue>;
        apply(on: unknown, value: ReturnType<typeof parseValue>, stage: Stage, center?: THREE.Vector3): void;
      };
      const put = (on: SceneLayer | Stage, index: number, count: number) => {
        saved(on);
        let value = keys.length > 0 ? keyed(keys, this.time, mixValues) : entry.read(on, stage);
        const parts = pattern ? (entry.parts?.(on) ?? 0) : 0;
        if (parts > 0) {
          entry.applyToParts!(on, Float32Array.from({ length: parts }, (_, i) => patterned(pattern!, this.time, index * parts + i, parts, duration)));
        } else if (pattern) value = (value as number) * patterned(pattern, this.time, index, count, duration);
        entry.apply(on, value, stage, center);
      };
      if (entry.of === "item") {
        items.forEach((id, i) => {
          const layer = find(id); // not there (yet): nothing to animate
          if (layer && entry.has!(layer, stage)) put(layer, i, items.length);
        });
      } else if (camera || property === "ambient") put(stage, 0, 1);
    }
    return () => {
      undo.forEach((back) => back());
      this.shown = false;
    };
  }
}

/** What puts an item back as it is now. */
function keepItem(layer: SceneLayer): () => void {
  const { object, visible } = layer;
  const shown = object.visible;
  const position = object.position.clone(), quaternion = object.quaternion.clone(), scale = object.scale.clone();
  const settings = layer instanceof LightLayer ? layer.settings : undefined;
  const string = layer instanceof AssetLayer ? layer.lightString : undefined, bulbs = string?.settings;
  if (layer instanceof LightLayer) {
    object.updateWorldMatrix(true, false);
    layer.home = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
  }
  return () => {
    object.position.copy(position);
    object.quaternion.copy(quaternion);
    object.scale.copy(scale);
    object.updateMatrix(); // the scene's bounds read it; the world one stays as drawn, for the pointer
    layer.visible = visible;
    object.visible = shown;
    if (string) {
      string.settings = bulbs!;
      string.factors = null;
    }
    if (layer instanceof LightLayer) {
      layer.settings = settings!;
      layer.home = undefined;
    }
  };
}

function keepCamera({ camera }: Stage): () => void {
  const position = camera.position.clone(), quaternion = camera.quaternion.clone();
  return () => {
    camera.position.copy(position);
    camera.quaternion.copy(quaternion);
  };
}
