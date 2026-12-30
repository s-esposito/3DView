// A take: the simulation run once from the timeline's start, each step kept, so that any time of it can be shown again and
// again. A take has a World of its own: only a new one gives the same every time. Pure: node-tested.
import type { PhysicsEvent } from "../../shared/messages";
import { World, Sim, type PhysicsScene, type Pose, type SimOptions, type V3 } from "./sim";

/** One object in a take. */
export interface Actor {
  scene: PhysicsScene;
  /** Its welds' calibrated loads (Sim.base). */
  base: Float32Array | null;
  options: Partial<SimOptions>;
  /** Where it is put at a time, in the World's frame. */
  pose(t: number): Pose;
  /** Whether that changes. */
  moves: boolean;
  /** What happens to it when, in order. The first one lets it go, if it was held. */
  events: readonly Event[];
  /** Whether it is held at its pose until then. */
  held: boolean;
}

export interface Event {
  /** Seconds. */
  t: number;
  what: PhysicsEvent;
}

/** What `explode` is (m, m/s), as the panel's. */
const BLAST = { radius: 0.5, speed: 4 };

/** A time that is a step's own, but for rounding, is that step. */
const EPSILON = 1e-6;

export class Take {
  private readonly sims: Sim[];
  /** By step, each object's transforms (Sim.transforms); a chunk that is lost has no number for a place. */
  private readonly steps: Float32Array[][] = [];

  constructor(b3: Box3dModule, private readonly world: World, private readonly actors: readonly Actor[]) {
    this.sims = actors.map(({ scene, base, options, pose, held }) => {
      const sim = new Sim(b3, scene, options, world);
      if (base) {
        sim.base = base;
        sim.setStrength(sim.o.strength);
      }
      sim.pose = pose(0);
      sim.reset();
      if (held) sim.hold();
      return sim;
    });
    this.keep(true);
  }

  /** How far it goes, in seconds. */
  get end(): number {
    return (this.steps.length - 1) * this.world.dt;
  }

  has(time: number): boolean {
    return this.end >= time - EPSILON;
  }

  /** On by one step. */
  step(): void {
    const { world, sims, actors, end } = this, next = end + world.dt;
    const now = (t: number) => t <= end + EPSILON && (end === 0 || t > end - world.dt + EPSILON);
    actors.forEach(({ events, moves, pose }, i) => {
      const sim = sims[i];
      for (const { what } of events.filter(({ t }) => now(t))) {
        sim.letGo();
        if (what === "crumble") sim.unglue();
        else if (what === "explode") sim.explode(middleOf(sim), BLAST);
      }
      if (sim.held && moves) sim.moveTo(pose(next));
    });
    const awake = world.awake > 0;
    if (awake) world.step();
    this.keep(awake);
  }

  /** Object `i` at a time, between two steps too; past the end, as it is there. */
  at(i: number, time: number): Float32Array {
    const last = this.steps.length - 1, x = Math.min(Math.max(time / this.world.dt, 0), last), k = Math.floor(x + EPSILON), f = x - k;
    const a = this.steps[k][i], b = this.steps[Math.min(k + 1, last)][i];
    return f <= EPSILON || a === b ? a : mix(a, b, f);
  }

  /** The pieces that object `i` is in by the end so far (Sim.pieceSizes). */
  pieces(i: number): number[] {
    return this.sims[i].pieceSizes();
  }

  dispose(): void {
    this.world.dispose();
  }

  private keep(moved: boolean): void {
    this.steps.push(moved ? this.sims.map((sim) => {
      const now = sim.transforms();
      for (const chunk of sim.lost) now[7 * chunk] = Number.NaN;
      return now;
    }) : this.steps[this.steps.length - 1]);
  }
}

/** The middle of an object's pieces, where they are now. */
function middleOf(sim: Sim): V3 {
  const at = sim.transforms(), sum: V3 = [0, 0, 0];
  for (let k = 0; k < at.length; k++) if (k % 7 < 3) sum[k % 7] += at[k];
  return sum.map((v) => (7 * v) / at.length) as V3;
}

/** Transforms between two steps: places straight, turns the short way. */
function mix(a: Float32Array, b: Float32Array, f: number): Float32Array {
  const out = new Float32Array(a.length);
  for (let k = 0; k < a.length; k += 7) {
    const same = a[k + 3] * b[k + 3] + a[k + 4] * b[k + 4] + a[k + 5] * b[k + 5] + a[k + 6] * b[k + 6] < 0 ? -1 : 1;
    for (let j = 0; j < 7; j++) out[k + j] = a[k + j] + ((j < 3 ? 1 : same) * b[k + j] - a[k + j]) * f;
    const length = Math.hypot(out[k + 3], out[k + 4], out[k + 5], out[k + 6]);
    for (let j = 3; j < 7; j++) out[k + j] /= length;
  }
  return out;
}
