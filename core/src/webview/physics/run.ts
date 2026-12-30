// The scene's physics in the viewer. One PhysicsRuntime (the Viewer's) owns the World — one box3d
// world, one ground at the scene's y = 0, one clock — and every physics object's PhysicsRun joins
// it, so the objects collide. In a split view each pane has a World of its own, with a Sim of every
// object and only those it shows taking part: what happens in one pane changes nothing in another.
// They share the clock, the settings and the nodes, which are placed for a pane before it is drawn
// (PhysicsRuntime.place). A breakable object calibrates its welds once, alone in a world of
// its own, before it joins; then its Sim moves its nodes (a chunked object's chunk SplatObjects,
// a rigid asset's one pivot — rigidObject.ts). The nodes live under a group (the turn into the
// scene's data frame — chunkedObject.ts — under the item's own
// transform); the World's frame is that turn alone, so an object rests where its item is placed.
// Rays and points from the viewer arrive in world space and are taken into the World's frame here.
import * as THREE from "three";
import { placeInScene, scaleInScene } from "../mount";
import type { Bounds } from "../../shared/messages";
import { loadBox3d } from "./box3d";
import { DEFAULTS, EARTH_GRAVITY, Sim, World, type PhysicsScene, type Pose, type V3 } from "./sim";
import type { Actor } from "./take";
import { Takes, type Part, type Script } from "./takes";

export type PhysicsPreset = "shatter" | "explode" | "volley" | "crumble";

/** Most steps one frame catches up: past that the simulation slows down rather than the page. */
const MAX_STEPS_PER_FRAME = 3;
/** Calibration runs in slices of this many ms, so the page keeps drawing and shows progress. */
const SLICE_MS = 30;
/** The tilt a drop starts with (rad about z), so the object lands on an edge, not flat. */
const DROP_TILT = 0.3;
/** Shatter on impact (m/s): the shatter preset's, and the volley's — above a knocked-out chunk's
 *  slower kick-offs, so its shots punch through without a chain reaction (the prototype's tuning). */
const SHATTER_SPEED = 3;
const VOLLEY_SHATTER_SPEED = 6;
/** A click's blast: how far it reaches (m) and how fast it throws (m/s). Enough to burst an object of
 *  about a metre, where a shot only punches a hole. */
const BLAST = { radius: 0.6, speed: 5 };
/** A click's shot: every piece this close (m) to its line goes with it, a hole one can see. */
const PIERCE = 0.13;
/** Seconds (of the simulation) a bullet takes to what it is fired at, whatever the scene's size, and
 *  how far it flies on when nothing stops it, in times that way. */
const FLIGHT = 0.25;
const FLIGHT_END = 4;
const UP = new THREE.Vector3(0, 1, 0);

/** A bullet in flight in a pane, in world space: at ``from`` + ``flown`` x the way to ``to``, which is
 *  where it lands (``land``: whether it flies on). */
export interface Shot {
  pane: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  flown: number;
  land(pane: number): boolean;
}
/** Box3D can keep a welded piece creeping for ever (mm/s, measured after the sloth's blast), so a
 *  second of sim time in which no chunk moved this far or turned this much puts it all to sleep. */
const CREEP_WINDOW = 1;
const CREEP_DISTANCE = 0.01;
const CREEP_ANGLE = (2 * Math.PI) / 180;
/** A box's 12 edges, as pairs of its corners (corner k: bit 0 = +x, bit 1 = +y, bit 2 = +z). */
const BOX_EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];

/** The scene's simulation: the World every physics object joins, its clock and its settings. */
export class PhysicsRuntime {
  running = false;
  /** Sim seconds per real second (slow motion below 1); the steps stay the same. */
  speed = 1;
  /** m/s². */
  gravity = EARTH_GRAVITY;
  /** Metres per scene unit (World.unit); 1 = the scene is in metres. */
  unit = 1;
  /** The floor's top (World y, scene units), or null for none (the Viewer keeps it at the scene's
   *  bottom). */
  floor: number | null = 0;
  readonly runs: PhysicsRun[] = [];
  /** Called when the clock starts or stops, or a run's state, settings or progress move. */
  onChange: () => void = () => {};

  /** Whether a run takes part in a pane's World (its item is shown there); the Viewer's to say. */
  shows: (run: PhysicsRun, pane: number) => boolean = () => true;
  /** What `read` gives with the items where they are drawn, which the timeline may have moved; the Viewer's. */
  asDrawn: <T>(read: () => T) => T = (read) => read();
  /** Whether some object is not in every pane's World as it is in the first's: the nodes then need
   *  placing for each pane. */
  get apart(): boolean {
    return this.timed ? this.takes.apart : this.differ;
  }
  private differ = false;

  /** The timeline has the simulation (`follow`): the Worlds stand still, at rest, and what is shown is a take. */
  readonly takes = new Takes(loadBox3d);
  get timed(): boolean {
    return this.takes.script !== null;
  }
  /** Have the timeline say what happens, or (null) the clock again; whether that is another take. */
  follow(script: Script | null): boolean {
    if (script && !this.timed) this.resetAll();
    const other = this.takes.follow(script);
    if (other && !script) this.place(0);
    return other;
  }

  /** Have the take go to `time`, for some `ms` (its objects are calibrated first); whether it is there. */
  runTo(time: number, ms: number): boolean {
    const { script } = this.takes;
    if (script && !script.parts.every(({ run }) => run.ready)) {
      if (!this.calibration) {
        const done = () => (this.calibration = undefined);
        this.calibration = this.prepared().then(done, done);
      }
      return false;
    }
    return this.takes.runTo(time, ms);
  }
  private calibration?: Promise<void>;

  /** A World per pane, once anything was prepared. */
  private worlds: World[] = [];
  private panes = 1;
  private preparing?: Promise<World>;
  /** The bullets in flight. */
  shots: Shot[] = [];
  /** Counts Play / Pause / Reset all: a Play still preparing gives way to what came after it. */
  private wish = 0;
  private carry = 0;
  private lastTick = 0;
  /** Sim time since the clock started, and the time of the last creep check. */
  private simTime = 0;
  private markTime = 0;

  add(run: PhysicsRun): void {
    run.runtime = this;
    this.runs.push(run);
  }

  remove(run: PhysicsRun): void {
    run.dispose();
    const i = this.runs.indexOf(run);
    if (i >= 0) this.runs.splice(i, 1);
    this.shots = []; // its own need it
  }

  /** The Worlds with every run in them: each not yet in calibrates first (in turn, with progress),
   *  so nothing falls through an object that was never touched. Calls queue behind each other;
   *  one that failed does not stop the next from trying again. The first pane's. */
  prepared(): Promise<World> {
    const prepare = async (): Promise<World> => {
      const b3 = await loadBox3d();
      while (this.worlds.length < this.panes) {
        this.worlds.push(new World(b3, { gravity: this.gravity, unit: this.unit, floor: this.floor }));
      }
      // setUnit may replace them meanwhile, and the prepare it queues joins the runs anew.
      for (const run of [...this.runs]) await run.join(b3, this.worlds); // a run may go meanwhile
      this.refresh();
      return this.worlds[0];
    };
    this.preparing = (this.preparing?.catch(() => undefined) ?? Promise.resolve()).then(prepare);
    return this.preparing;
  }

  /** Split into ``count`` panes. A new one goes on from what the first shows now. */
  setPanes(count: number): void {
    this.panes = count;
    while (this.worlds.length > count) this.closePane(this.worlds.length - 1);
    if (this.worlds.length > 0 && this.worlds.length < count) void this.prepared();
    this.refresh();
  }

  /** The pane's World goes; those after it move up. */
  closePane(pane: number): void {
    if (this.worlds.length <= pane) return;
    for (const run of this.runs) run.leave(pane);
    this.shots = this.shots.filter((s) => s.pane !== pane);
    for (const shot of this.shots) if (shot.pane > pane) shot.pane--;
    this.worlds.splice(pane, 1)[0].dispose();
  }

  /** Every run in the Worlds of the panes that show it, and out of the others. */
  refresh(): void {
    for (const run of this.runs) run.takePart();
    this.compare();
  }

  /** Put every object's nodes where they are in a pane. */
  place(pane: number): void {
    for (const run of this.runs) run.place(pane);
  }

  private compare(): void {
    this.differ = this.worlds.length > 1 && this.runs.some((run) => run.apart());
  }

  async play(): Promise<void> {
    if (this.timed) return;
    const wish = ++this.wish;
    await this.prepared();
    if (wish === this.wish) this.start();
  }

  pause(): void {
    this.wish++;
    this.setRunning(false);
  }

  /** Every object back to rest, whole; the clock stops. */
  resetAll(): void {
    this.wish++;
    for (const run of this.runs) run.reset();
    this.shots = [];
    this.setRunning(false);
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.onChange();
  }

  /** Move the floor (World y, scene units) or take it away (null). */
  setFloor(y: number | null): void {
    this.floor = y;
    for (const world of this.worlds) world.setFloor(y);
    this.onChange();
  }

  /** Metres per scene unit. The Worlds are built again in the new units and every object joins them
   *  anew, back at rest — a breakable one calibrated again, as its welds' loads are in units. */
  setUnit(metres: number): void {
    this.unit = metres;
    if (this.worlds.length > 0) {
      for (const run of this.runs) run.dispose();
      for (const world of this.worlds.splice(0)) world.dispose();
      this.shots = [];
      this.setRunning(false);
      void this.prepared();
    }
    this.onChange();
  }

  setGravity(g: number): void {
    this.gravity = g;
    for (const world of this.worlds) world.setGravity(g);
    this.onChange();
  }

  /** (Re)start the clock: after an action, so the creep check starts over. */
  start(): void {
    if (!this.timed) this.setRunning(true);
  }

  /**
   * Advance by the time since the last tick, times the speed, in fixed steps (the viewer calls
   * this every frame). Returns whether anything still moves: the frame needs drawing, and a frame
   * too short for a step does not mean it came to rest.
   */
  tick(now: number): boolean {
    const worlds = this.worlds;
    if (worlds.length === 0 || !this.running) {
      this.lastTick = 0;
      return false;
    }
    const { dt } = worlds[0];
    const elapsed = this.speed * (this.lastTick ? (now - this.lastTick) / 1000 : dt);
    this.lastTick = now;
    this.carry = Math.min(this.carry + elapsed, MAX_STEPS_PER_FRAME * dt);
    let stepped = false;
    while (this.carry >= dt) {
      this.fly(dt);
      for (const world of worlds) if (world.awake > 0) world.step();
      this.carry -= dt;
      this.simTime += dt;
      stepped = true;
    }
    if (stepped) {
      for (const run of this.runs) run.read();
      this.compare();
      this.place(0);
      if (this.simTime - this.markTime >= CREEP_WINDOW) {
        worlds.forEach((world, pane) => {
          // Every run compares and re-marks, so map before every().
          const still = this.runs.map((run) => run.still(pane)).every(Boolean);
          if (still && this.markTime > 0) world.sleep();
        });
        this.markTime = this.simTime;
      }
    }
    return this.awake;
  }

  /** Each bullet on by one step; those that arrive hit. */
  private fly(dt: number): void {
    this.shots = this.shots.filter((shot) => {
      const arrives = shot.flown < 1 && shot.flown + dt / FLIGHT >= 1;
      shot.flown += dt / FLIGHT;
      return arrives ? shot.land(shot.pane) : shot.flown < FLIGHT_END;
    });
  }

  private get awake(): boolean {
    return this.shots.length > 0 || this.worlds.some((world) => world.awake > 0);
  }

  /** The playback bar's line. */
  get status(): string {
    const n = this.runs.length;
    const objects = `${n} object${n === 1 ? "" : "s"}`;
    if (this.timed) return `${objects}, on the timeline`;
    if (!this.running) return `${objects}, paused`;
    return `${objects}, ${this.awake ? "moving" : "at rest"}`;
  }

  dispose(): void {
    this.takes.dispose();
    for (const run of this.runs) run.dispose();
    for (const world of this.worlds.splice(0)) world.dispose();
  }

  private setRunning(running: boolean): void {
    this.running = running;
    this.lastTick = 0;
    this.carry = 0;
    this.simTime = this.markTime = 0;
    this.onChange();
  }
}

/** One object's physics: its Sim in each of the runtime's Worlds, and its nodes (one per body) on
 *  screen. */
export class PhysicsRun {
  private static made = 0;
  /** Another one for each: a new shape is a new run. */
  readonly id = PhysicsRun.made++;
  /** Set by PhysicsRuntime.add. */
  runtime?: PhysicsRuntime;
  /** Calibrating (alone, before it joins the World). */
  calibrating = false;
  /** Calibration progress, 0..1. */
  progress = 0;
  /** In the Worlds (its item shown) or out of them (hidden): nothing collides with a hidden one. */
  enabled = true;
  /** Glue: each weld breaks at this x the load it carries at rest (Sim.setStrength). */
  strength = DEFAULTS.strength;
  /** Shatter on impact: a chunk hit faster than this (m/s) comes loose; Infinity = off. */
  shatterSpeed = Number.POSITIVE_INFINITY;

  /** By pane. */
  private readonly sims: Sim[] = [];
  /** Each Sim's transforms, as last read, and at the last creep check. */
  private xf: Float32Array[] = [];
  private marks: Float32Array[] = [];

  /** A chunked object (welds to break) rather than a rigid one. */
  get breakable(): boolean {
    return this.scene.welds.length > 0;
  }

  /** A dynamic body (it moves) rather than a static one (it only stops others). */
  get dynamic(): boolean {
    return this.body === "dynamic";
  }
  /** Its pose in the World (the item's placement, taken at each reset) and that turn's inverse. */
  private readonly at = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly unturn = new THREE.Quaternion();
  /** Each chunk's reach from its body's origin (its farthest box corner), for the extent. */
  private readonly reach: number[];
  /** The median chunk at rest (the group's frame). */
  private readonly restMiddle: V3;

  /** ``scene``: its bodies (a breakable object's chunks and welds, or a rigid asset's one chunk);
   *  ``nodes``: what each body moves, at its rest pose, under one group in the World's frame;
   *  ``body``: dynamic, or static (an environment: it only stops others). */
  constructor(private readonly scene: PhysicsScene, private readonly nodes: THREE.Object3D[],
    private readonly body: "dynamic" | "static" = "dynamic") {
    this.reach = scene.chunks.map((c) => Math.max(...c.boxes.map(([x, y, z, hx, hy, hz]) =>
      Math.hypot(Math.abs(x) + hx, Math.abs(y) + hy, Math.abs(z) + hz))));
    this.restMiddle = this.median(); // the nodes are built at rest
  }

  /** Calibrate alone (in slices, with progress; only welds need it, once), then join each of
   *  ``worlds`` it is not in: the first where its item is placed, the others as it is in the first.
   *  Not once removed from its runtime (it may be, between two slices). */
  async join(b3: Box3dModule, worlds: readonly World[]): Promise<void> {
    if (!this.runtime?.runs.includes(this)) return;
    const unit = worlds[0]?.unit;
    if (unit === undefined || this.sims.length >= worlds.length) return;
    if (this.breakable && this.loads?.unit !== unit) {
      const base = await this.calibrate(b3, unit);
      this.loads = base ? { unit, base } : undefined;
    }
    const base = this.loads?.base;
    if (this.breakable && !base) return; // removed, or the Worlds built anew, meanwhile
    for (let pane = this.sims.length; pane < worlds.length; pane++) {
      const sim = new Sim(b3, this.scene, { body: this.body, shatterSpeed: this.shatterSpeed }, worlds[pane]);
      if (base) {
        sim.base = base;
        sim.setStrength(this.strength);
      }
      this.sims.push(sim);
      if (pane > 0) {
        sim.follow(this.sims[0]);
      } else {
        this.repose();
        sim.reset();
      }
    }
    this.read();
    this.place();
    this.changed();
  }

  /** Its welds' calibrated base loads, in this unit. */
  private loads?: { unit: number; base: Float32Array };

  /** Whether it is in the Worlds, calibrated. */
  get ready(): boolean {
    return this.sims.length > 0;
  }

  /** It in a take. */
  actor({ place, moves, events }: Part): Actor {
    return {
      scene: this.scene, base: this.loads?.base ?? null, moves, events,
      held: moves || events.some(({ what }) => what === "release"),
      options: { body: this.body, shatterSpeed: this.shatterSpeed, strength: this.strength },
      pose: (t) => this.poseOf(place(t)),
    };
  }

  /** Its bodies where a take has them (Take.at), from where its item is drawn now; null: at rest there. */
  show(transforms: Float32Array | null): void {
    if (!this.group?.parent) return; // its item is gone
    if (!transforms) {
      const turn = this.scene.rotation ?? [0, 0, 0, 1];
      this.put(Float32Array.from(this.scene.chunks.flatMap(({ position }) => [...position, ...turn])), new THREE.Vector3(), new THREE.Quaternion());
      return;
    }
    const { position, rotation } = this.poseOf(placeInScene(this.group.parent!));
    this.put(transforms, new THREE.Vector3(...position), new THREE.Quaternion(...rotation).invert());
  }

  /** The base loads of its welds, in a World of its own in the scene's ``unit``. */
  private async calibrate(b3: Box3dModule, unit: number): Promise<Float32Array | null> {
    this.calibrating = true;
    this.changed();
    const world = new World(b3, { unit });
    const probe = new Sim(b3, this.scene, {}, world);
    try {
      const run = probe.calibrating();
      for (let done = false; !done;) {
        const until = performance.now() + SLICE_MS;
        while (performance.now() < until) {
          const r = run.next();
          if (r.done) { done = true; break; }
          this.progress = r.value;
        }
        this.changed();
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!this.runtime?.runs.includes(this) || this.runtime.unit !== unit) return null;
      }
      return probe.base;
    } finally {
      world.dispose();
      this.calibrating = false;
    }
  }

  /** Whether its collision shape is drawn (setShapeVisible). */
  shapeShown = false;
  private shapes?: THREE.LineSegments[];

  /** Draw each body's boxes as a wireframe on its node, so they move with it: a check that the
   *  collision shape follows the object. */
  setShapeVisible(on: boolean): void {
    this.shapeShown = on;
    this.shapes ??= this.nodes.map((node, i) => {
      const xyz: number[] = [];
      for (const [x, y, z, hx, hy, hz] of this.scene.chunks[i].boxes) {
        const c = (k: number) => [x + (k & 1 ? hx : -hx), y + (k & 2 ? hy : -hy), z + (k & 4 ? hz : -hz)];
        for (const [a, b] of BOX_EDGES) xyz.push(...c(a), ...c(b));
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(xyz, 3));
      const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xff8a1f }));
      lines.userData.overlay = true; // about the item, not of it
      node.add(lines);
      return lines;
    });
    for (const lines of this.shapes) lines.visible = on;
  }

  /** In or out of the Worlds (its item shown or hidden). */
  setEnabled(on: boolean): void {
    this.enabled = on;
    this.takePart();
  }

  /** In the World of each pane that shows it, out of the others'. */
  takePart(): void {
    this.sims.forEach((sim, pane) => sim.setEnabled(this.enabled && (this.runtime?.shows(this, pane) ?? true)));
  }

  /** A pane closed: its Sim goes. */
  leave(pane: number): void {
    this.sims.splice(pane, 1)[0]?.dispose();
    this.xf.splice(pane, 1);
    this.marks.splice(pane, 1);
  }

  /** The Sims of the panes that show it. */
  private get live(): Sim[] {
    return this.sims.filter((sim) => sim.enabled);
  }

  /** Lift the object ``height`` metres, tilted, and let it fall. */
  async drop(height: number): Promise<void> {
    await this.prepared();
    this.repose();
    for (const sim of this.sims) sim.reset({ lift: height, tilt: DROP_TILT });
    this.start();
  }

  /** Back to rest, whole, where its item is placed (the clock runs on for the others). */
  reset(): void {
    if (this.sims.length === 0) return;
    this.repose();
    for (const sim of this.sims) sim.reset();
    this.read();
    this.place();
    this.changed();
  }

  setStrength(k: number): void {
    this.strength = k;
    for (const sim of this.sims) sim.setStrength(k);
    this.changed();
  }

  setShatterSpeed(speed: number): void {
    this.shatterSpeed = speed;
    for (const sim of this.sims) sim.o.shatterSpeed = speed;
    this.changed();
  }

  /** Fire along a world-space ray in a pane: the bullet flies to what it meets there first (of any
   *  object), and knocks it out on its arrival (``onHit``: where, in world space, and the
   *  pane's place by then). Whether there is an
   *  object in its way now; without, it flies past. ``through``: it pierces a breakable object
   *  (World.shoot). */
  async shoot(ray: THREE.Ray, pane = 0, { speed = 8, through = true, onHit }: {
    speed?: number; through?: boolean; onHit?: (point: THREE.Vector3, pane: number) => void;
  } = {}): Promise<boolean> {
    await this.prepared();
    const world = this.sims[pane]?.world;
    if (!world) return false;
    const seen = world.look(...this.toWorldFrame(ray));
    const to = seen ? this.fromWorldFrame(seen.point) : ray.at(ray.origin.distanceTo(this.middleWorld()), new THREE.Vector3());
    // From below and beside the eye: along its own line of sight a bullet would be a dot standing still.
    const far = ray.origin.distanceTo(to);
    const side = ray.direction.clone().cross(UP);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    const from = ray.at(0.15 * far, new THREE.Vector3()).addScaledVector(side, 0.12 * far)
      .addScaledVector(side.cross(ray.direction), -0.1 * far);
    this.runtime!.shots.push({
      pane, from, to, flown: 0,
      land: (at) => {
        // Aimed anew: what it was aimed at may have moved on.
        const hit = world.shoot(...this.toWorldFrame(ray), { speed, through, radius: through ? PIERCE : undefined });
        if (hit) onHit?.(this.fromWorldFrame(hit.point), at);
        return hit ? through && hit.sim.scene.welds.length > 0 : !seen || !!seen.chunk;
      },
    });
    this.start();
    return !!seen?.chunk;
  }

  /** A blast where a world-space ray first meets a chunk in a pane (of any object). Where, in
   *  world space, and how far it reaches there; null: nothing. */
  async blast(ray: THREE.Ray, pane = 0): Promise<{ point: THREE.Vector3; radius: number } | null> {
    await this.prepared();
    const hit = this.sims[pane]?.world.cast(...this.toWorldFrame(ray));
    if (!hit) return null;
    hit.sim.explode(hit.point, BLAST);
    this.start();
    return { point: this.fromWorldFrame(hit.point), radius: BLAST.radius / hit.sim.world.unit };
  }

  /**
   * A preset, from the default glue and a reset, so it repeats: shatter = a brittle 3 m drop;
   * explode = a blast at the middle (the welds near it break, the chunks around fly out); volley
   * = a row of brittle shots (``aim`` gives their world-space rays at the object's middle — the
   * viewer aims from its camera); crumble = the glue vanishes (Sim.unglue: a hollow object
   * collapses, a solid one stands).
   */
  async preset(name: PhysicsPreset, aim: (middle: THREE.Vector3) => THREE.Ray[] = () => []): Promise<void> {
    this.setStrength(DEFAULTS.strength); // before the first await: the panel shows them at once
    this.setShatterSpeed(name === "shatter" ? SHATTER_SPEED
      : name === "volley" ? VOLLEY_SHATTER_SPEED : Number.POSITIVE_INFINITY);
    if (name === "shatter") return this.drop(3);
    await this.prepared();
    this.reset(); // the blast's middle and the volley's aim are the rest pose's
    const middle = this.worldPoint(this.middle());
    const rays = name === "volley" ? aim(this.middleWorld()) : [];
    this.sims.forEach((sim, pane) => {
      if (!sim.enabled) return;
      if (name === "explode") sim.explode(middle, { radius: 0.5 });
      else if (name === "crumble") sim.unglue();
      for (const ray of rays) void this.shoot(ray, pane, { speed: 10, through: false });
    });
    this.start();
  }

  /** Its panel line: the pieces once anything broke (in each pane, where they differ), and whether it
   *  still moves. */
  get status(): string {
    if (this.calibrating) return `calibrating ${Math.round(100 * this.progress)}%`;
    if (this.runtime?.timed) return "on the timeline";
    if (this.sims.length === 0) return "whole, at rest";
    const shown = this.sims.flatMap((sim, pane) => (sim.enabled ? [{ pane, state: this.stateIn(sim) }] : []));
    if (shown.length === 0) return "in no pane";
    const states = shown.every((s) => s.state === shown[0].state) ? shown[0].state
      : shown.map((s) => `${s.pane + 1}: ${s.state}`).join("; ");
    const motion = !this.runtime?.running ? "paused" : this.live.some((sim) => sim.awake > 0) ? "moving" : "at rest";
    return this.live.every((sim) => sim.lost.size === this.nodes.length) ? states : `${states}, ${motion}`;
  }

  private stateIn(sim: Sim): string {
    if (sim.lost.size === this.nodes.length) return "fell out of the scene (Restore brings it back)";
    const sizes = sim.pieceSizes();
    return sizes.length === 1 ? "whole" : `${sizes.length} pieces, largest ${Math.round((100 * sizes[0]) / this.nodes.length)}%`;
  }

  /** Where the chunks are now, in the scene's data frame (the chunked object's parent's): the
   *  union of each chunk's reach around its body. */
  extent(): Bounds {
    const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
    this.nodes.forEach((chunk, i) => {
      if (!chunk.visible) return; // fell off the ground
      // The group's turn (180° about x) takes the physics frame's (x, y, z) to (x, -y, -z).
      const p = [chunk.position.x, -chunk.position.y, -chunk.position.z];
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], p[a] - this.reach[i]);
        max[a] = Math.max(max[a], p[a] + this.reach[i]);
      }
    });
    return { min, max };
  }

  /** The median chunk in world space, now or at rest: what a camera following the object looks
   *  at (a few pieces thrown far must not drag it away). */
  middleWorld(atRest = false): THREE.Vector3 {
    const middle = new THREE.Vector3(...(atRest ? this.restMiddle : this.median())).applyMatrix4(this.unscale());
    return this.toWorld(middle);
  }

  /** Read the bodies' transforms, in every pane's World. */
  read(): void {
    this.xf = this.sims.map((sim, pane) => sim.transforms(this.xf[pane]));
  }

  /** Whether the panes that show it have it in different places. */
  apart(): boolean {
    const shown = this.sims.flatMap((sim, pane) => (sim.enabled ? [pane] : []));
    return shown.some((pane) => pane > 0 && (pane !== shown[0] || shown[0] > 0) && this.differs(0, pane));
  }

  private differs(a: number, b: number): boolean {
    const x = this.xf[a], y = this.xf[b];
    return !!x && !!y && (x.some((v, i) => v !== y[i]) || this.sims[a].lost.size !== this.sims[b].lost.size);
  }

  /** Copy the bodies' transforms in a pane, as last read, onto the chunks, out of the World's frame
   *  into the group's; a chunk that fell off the ground is hidden. */
  place(pane = 0): void {
    if (this.runtime?.timed) return; // `show` does
    const at = this.sims[pane] ? pane : 0; // a pane just added: as in the first until it is ready
    const sim = this.sims[at], x = this.xf[at];
    if (sim && x) this.put(x, this.at, this.unturn, sim.lost);
  }

  /** The nodes where `x` has their bodies in the World, the item's pose in it being `at` and the inverse of `unturn`. */
  private put(x: Float32Array, at: THREE.Vector3, unturn: THREE.Quaternion, lost?: ReadonlySet<number>): void {
    const p = new THREE.Vector3(), q = new THREE.Quaternion();
    // The item's scale sits above the group: undo it on each node, so a body moves in metres
    // whatever the item's scale (exact per axis: the group's turn is diagonal, as a scale is).
    const unscale = this.unscale();
    this.nodes.forEach((node, i) => {
      const k = 7 * i;
      node.visible = !lost?.has(i) && !Number.isNaN(x[k]);
      if (!node.visible) return;
      node.position.copy(p.set(x[k], x[k + 1], x[k + 2]).sub(at).applyQuaternion(unturn));
      node.quaternion.copy(unturn).multiply(q.set(x[k + 3], x[k + 4], x[k + 5], x[k + 6]));
      node.updateMatrix();
      node.matrix.premultiply(unscale);
      node.matrixAutoUpdate = false;
    });
  }

  /** The inverse of the item's scale (its layer's object, above the group). */
  private unscale(): THREE.Matrix4 {
    const s = scaleInScene(this.group.parent!);
    return new THREE.Matrix4().makeScale(1 / s.x, 1 / s.y, 1 / s.z);
  }

  /** Whether no chunk moved visibly in a pane since the last call (CREEP_*); re-marks. */
  still(pane: number): boolean {
    const sim = this.sims[pane], b = this.xf[pane];
    if (!sim?.enabled) return true;
    const a = (this.marks[pane] ??= new Float32Array(b.length));
    let still = true;
    for (let k = 0; still && k < b.length; k += 7) {
      const turn = 2 * Math.acos(Math.min(1, Math.abs(
        a[k + 3] * b[k + 3] + a[k + 4] * b[k + 4] + a[k + 5] * b[k + 5] + a[k + 6] * b[k + 6])));
      still = Math.hypot(b[k] - a[k], b[k + 1] - a[k + 1], b[k + 2] - a[k + 2]) < CREEP_DISTANCE / sim.world.unit
        && turn < CREEP_ANGLE;
    }
    a.set(b);
    return still;
  }

  dispose(): void {
    for (const sim of this.sims.splice(0)) sim.dispose();
    this.xf = [];
    this.marks = [];
    for (const lines of this.shapes ?? []) {
      lines.removeFromParent();
      lines.geometry.dispose();
      (lines.material as THREE.Material).dispose();
    }
    this.shapes = undefined;
    this.shapeShown = false;
  }

  /** The group the chunks live in: the World's frame, under the item's placement. */
  private get group(): THREE.Object3D {
    return this.nodes[0].parent!;
  }

  private prepared(): Promise<World> {
    if (!this.runtime) throw new Error("PhysicsRun: not added to a PhysicsRuntime");
    return this.runtime.prepared();
  }

  private start(): void {
    this.read();
    this.place();
    this.runtime?.start();
  }

  private changed(): void {
    this.runtime?.onChange();
  }

  /** Take the item's placement as the pose in the World. */
  private repose(): void {
    const pose = this.poseOf(placeInScene(this.group.parent!));
    this.at.fromArray(pose.position);
    this.turn.fromArray(pose.rotation);
    this.unturn.copy(this.turn).invert();
    for (const sim of this.sims) sim.pose = pose;
  }

  /** The pose in the World of an item placed so in the scene: the group's turn T conjugating its matrix M
   *  (T⁻¹ M T). Its scale is not simulated. */
  private poseOf(place: THREE.Matrix4): Pose {
    const { group } = this, at = new THREE.Vector3(), turn = new THREE.Quaternion();
    group.updateMatrix();
    group.matrix.clone().invert().multiply(place).multiply(group.matrix).decompose(at, turn, new THREE.Vector3());
    return { position: at.toArray(), rotation: turn.toArray() };
  }

  /** The median chunk position, per axis, in the group's frame. */
  private median(): V3 {
    const at = (a: "x" | "y" | "z") => {
      const v = this.nodes.map((c) => c.position[a]).sort((p, q) => p - q);
      return v[v.length >> 1];
    };
    return [at("x"), at("y"), at("z")];
  }

  /** The chunks' centroid in the group's frame (a blast's centre). */
  private middle(): V3 {
    const c: V3 = [0, 0, 0];
    for (const chunk of this.nodes) {
      c[0] += chunk.position.x / this.nodes.length;
      c[1] += chunk.position.y / this.nodes.length;
      c[2] += chunk.position.z / this.nodes.length;
    }
    return c;
  }

  /** A point of the group's frame in the World's. */
  private worldPoint(p: V3): V3 {
    return new THREE.Vector3(...p).applyQuaternion(this.turn).add(this.at).toArray();
  }

  /** A point of the World's frame in world space. */
  private fromWorldFrame(p: V3): THREE.Vector3 {
    const inGroup = new THREE.Vector3(...p).sub(this.at).applyQuaternion(this.unturn);
    return this.toWorld(inGroup.applyMatrix4(this.unscale()));
  }

  /** The group's place in world space, as it is drawn. */
  private drawnMatrix(): THREE.Matrix4 {
    const read = () => {
      this.group.updateWorldMatrix(true, false);
      return this.group.matrixWorld.clone();
    };
    return this.runtime ? this.runtime.asDrawn(read) : read();
  }

  private toWorld(p: THREE.Vector3): THREE.Vector3 {
    return p.applyMatrix4(this.drawnMatrix());
  }

  /** A world-space ray as an origin and a unit direction in the World's frame (the group's
   *  frame, then the pose). */
  private toWorldFrame(ray: THREE.Ray): [V3, V3] {
    // The group's frame carries the item's scale S; the World's is in metres: S · group⁻¹.
    const inverse = this.drawnMatrix().invert();
    const scale = scaleInScene(this.group.parent!);
    const origin = ray.origin.clone().applyMatrix4(inverse).multiply(scale).applyQuaternion(this.turn).add(this.at);
    const dir = ray.direction.clone().transformDirection(inverse).multiply(scale).normalize().applyQuaternion(this.turn);
    return [origin.toArray(), dir.toArray()];
  }
}
