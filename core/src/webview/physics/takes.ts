// The simulation while the scene's timeline has it: a take (take.ts) of what each pane shows, made as far as it is asked
// for, and the bodies where it has them at a time.
import * as THREE from "three";
import type { PhysicsRun } from "./run";
import { Take, type Event } from "./take";
import { World } from "./sim";

/** What the timeline has the simulation do. */
export interface Script {
  /** All that it comes from: another one is another take. */
  key: string;
  parts: Part[];
  /** The World's settings (sim.ts World). */
  world: { gravity: number; unit: number; floor: number | null };
  /** Which of `parts` take part, for each pane. */
  panes: number[][];
}

/** One object in it. */
export interface Part {
  run: PhysicsRun;
  /** Its item's place in the scene at a time, by hand and by keys. */
  place(t: number): THREE.Matrix4;
  /** Whether that changes. */
  moves: boolean;
  /** What happens to it when, in order. */
  events: readonly Event[];
}

export class Takes {
  script: Script | null = null;
  /** By pane; those that show the same share one. */
  private takes: Take[] = [];

  constructor(private readonly engine: () => Promise<Box3dModule>) {}

  private b3?: Box3dModule;

  /** Another script, if it says something else; whether it does. */
  follow(script: Script | null): boolean {
    if (script?.key === this.script?.key) return false;
    this.dispose();
    this.script = script;
    return true;
  }

  /** Whether some pane shows other objects than the first. */
  get apart(): boolean {
    return new Set(this.takes).size > 1;
  }

  /** Go on to `time`, for some `ms`; whether it is there. The objects are calibrated. */
  runTo(time: number, ms: number): boolean {
    const { script } = this;
    if (!script) return true;
    if (!this.b3) {
      void this.engine().then((b3) => (this.b3 = b3));
      return false;
    }
    if (this.takes.length === 0) {
      const { b3 } = this, made = new Map<string, Take>();
      this.takes = script.panes.map((shown) => {
        const key = shown.join(), had = made.get(key);
        if (had) return had;
        const world = new World(b3, script.world);
        const take = new Take(b3, world, shown.map((i) => script.parts[i].run.actor(script.parts[i])));
        made.set(key, take);
        return take;
      });
    }
    const until = performance.now() + ms;
    for (const take of new Set(this.takes)) {
      while (!take.has(time)) {
        take.step();
        if (performance.now() > until) return this.has(time);
      }
    }
    return true;
  }

  has(time: number): boolean {
    return this.takes.length > 0 && this.takes.every((take) => take.has(time));
  }

  /** How far all of them go, in seconds. */
  get end(): number {
    return Math.min(...this.takes.map((take) => take.end));
  }

  /** Every object where a pane has it at `time`, its item's place being laid over the scene (null: at rest). */
  show(time: number | null, pane: number): void {
    const take = this.takes[pane] ?? this.takes[0], shown = this.script?.panes[pane] ?? [];
    this.script?.parts.forEach(({ run }, i) => {
      const at = shown.indexOf(i);
      run.show(time === null || !take || at < 0 ? null : take.at(at, time));
    });
  }

  dispose(): void {
    this.show(null, 0);
    for (const take of new Set(this.takes)) take.dispose();
    this.takes = [];
  }
}
