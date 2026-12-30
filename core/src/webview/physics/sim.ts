// The physics of chunked voxel objects (box3d-wasm): one rigid body per chunk made of its boxes,
// a weld per pair of touching chunks, welds broken when their load per area passes the glue.
// Objects (Sim) live in a World — one box3d world with the ground — so several collide with each
// other. No DOM, so `node --test` runs it as the viewer does. Ported from GenerativeReconstruction's
// prototype (scripts/visualization/physics_demo/app/sim.js), whose ROADMAP.md records why each
// choice was made.

export type V3 = [number, number, number];
/** A box [cx, cy, cz, hx, hy, hz]: centre and half extents, metres, in its body's frame. */
export type Box = [number, number, number, number, number, number];

/** A chunked object: what export_chunks.py writes, and what voxelScene.ts generates. */
export interface PhysicsScene {
  /** Voxel side, metres. */
  voxelSize: number;
  /** Every body's rest orientation (the voxel grid's in the world), [x, y, z, w]; absent = identity. */
  rotation?: [number, number, number, number];
  chunks: {
    /** Rest position of the body (its centre of mass), world. */
    position: V3;
    /** Voxel centres in the body's frame (drawn). */
    voxels: V3[];
    /** The voxels merged into boxes (collided). */
    boxes: Box[];
    /** Chunk colour, 0..1. */
    color: V3;
    /** An exported object's [start, count] rows of its splats (chunkedObject.ts). */
    splats?: [number, number];
  }[];
  /** One per pair of chunks sharing faces: anchor at their faces' centre (world), area in m². */
  welds: { a: number; b: number; anchor: V3; area: number }[];
}

export const DEFAULTS = {
  /** Pa: a weld breaks when its force / area, or torque / area^1.5, passes it, until calibrate()
   *  replaces it with per-weld strengths from the object's own loads. */
  glue: 100e3,
  /** calibrate(): each weld breaks at this x its base load. */
  strength: 10,
  /** m/s: a chunk hit faster than this loses all its welds (brittle); Infinity = off. */
  shatterSpeed: Number.POSITIVE_INFINITY,
  /** Brittle: a loosened chunk is kicked away from the hit at this x the excess speed. */
  burst: 1,
  /** kg/m³. */
  density: 500,
  friction: 0.6,
  restitution: 0.05,
  /** Each box shrunk by this fraction of a voxel on every side pair, so neighbours never rest in contact. */
  gap: 0.02,
  /** A dynamic body moves; a static one stays where reset() puts it (an environment: a table,
   *  a room) and only stops others. */
  body: "dynamic" as "dynamic" | "static",
  /** The World's (a Sim's own World is made with these). */
  substeps: 4,
  dt: 1 / 60,
};
/** m/s², down -y. */
export const EARTH_GRAVITY = 9.81;
export type SimOptions = typeof DEFAULTS;

const ROT0: Box3dQuat = { x: 0, y: 0, z: 0, w: 1 };
// Shape and body tags: each Sim's chunks get a range of tags from its World (Sim.tag0 + chunk);
// the ground is tagged too, since box3d-wasm gives an untagged shape or body a tag from a global
// counter, which can land on a chunk's.
const GROUND_TAG = 2 ** 30;
/** m below the floor (or where it was, with none): a body this low went over the ground's edge
 *  (it is 100 m across) or has nothing under it; nothing would ever stop its fall, which would keep
 *  the world awake, so it is put to sleep there (Sim.lost). */
const FALL_DEPTH = 10;
/** m: the ground's half width, and its thickness's half. */
const GROUND_HALF_WIDTH = 50;
const GROUND_HALF_THICKNESS = 0.5;
const v3 = ([x, y, z]: readonly number[]): Box3dVec3 => ({ x, y, z });
const norm = (v: Box3dVec3): number => Math.hypot(v.x, v.y, v.z);
/** Quaternion product a * b. */
const qmul = (a: Box3dQuat, b: Box3dQuat): Box3dQuat => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
});
const conj = (q: Box3dQuat): Box3dQuat => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });
/** ``v`` rotated by ``q``. */
const rotate = (q: Box3dQuat, [x, y, z]: V3): V3 => {
  const p = qmul(qmul(q, { x, y, z, w: 0 }), conj(q));
  return [p.x, p.y, p.z];
};

/** Where an object rests in its World: its rest pose (the scene's chunk positions and rotation)
 *  turned by ``rotation`` [x, y, z, w] about the origin, then moved by ``position``. */
export interface Pose { position: V3; rotation: [number, number, number, number] }

/** What a ray met first: a chunk of one of the World's objects, and where. */
export interface ChunkHit { sim: Sim; chunk: number; point: V3 }

interface Weld { joint: Box3dJoint; area: number; alive: boolean }

/**
 * One box3d world with the ground (100 m across, its top at y = 0), stepped as one, holding any
 * number of chunked objects (Sim), which collide with each other. Tags route the engine's hits,
 * rays and blasts back to the object and chunk they met.
 */
export class World {
  readonly box3d: Box3dWorld;
  readonly objects: Sim[] = [];
  /** m/s². */
  gravity: number;
  /** Seconds per step, and box3d substeps per step. */
  readonly dt: number;
  readonly substeps: number;
  /** Metres per World unit (the scene's unit): the World runs in the scene's units, and what this
   *  file takes in metres or m/s (gravity, lifts, speeds, radii) is converted here; 1 = metres.
   *  box3d's own tolerances stay in units (fine down to cm and mm scenes; coarse in km ones). */
  readonly unit: number;
  /** A body below this World y is lost (Sim.lost): FALL_DEPTH under the floor, or under where it
   *  last was. */
  fallLimit: number;
  private nextTag = 1;
  private ground?: Box3dBody;
  /** The floor's top (setFloor), null: none; undefined until the first setFloor. */
  private floorY?: number | null;
  private readonly friction: number;

  /** ``floor``: the floor's top (World y, units), or null for none. */
  constructor(b3: Box3dModule, { gravity = EARTH_GRAVITY, friction = DEFAULTS.friction,
    dt = DEFAULTS.dt, substeps = DEFAULTS.substeps, unit = 1, floor = 0 as number | null } = {}) {
    this.gravity = gravity;
    this.dt = dt;
    this.substeps = substeps;
    this.unit = unit;
    this.friction = friction;
    this.fallLimit = -FALL_DEPTH / unit;
    this.box3d = new b3.World({ gravity: { x: 0, y: -gravity / unit, z: 0 } });
    this.setFloor(floor);
  }

  /** The floor: a static slab whose top is at World y ``y`` (units), or none (null). Bodies wake,
   *  as what they rested on moved. Called on every change of the scene's bounds, so a floor that
   *  stays where it is is kept. */
  setFloor(y: number | null): void {
    if (y === this.floorY) return;
    this.floorY = y;
    this.ground?.destroy();
    this.ground = undefined;
    if (y !== null) {
      const half = GROUND_HALF_THICKNESS / this.unit, wide = GROUND_HALF_WIDTH / this.unit;
      this.ground = this.box3d.createBody({ type: "static", position: { x: 0, y: y - half, z: 0 } });
      this.ground.createBox({ halfExtents: { x: wide, y: half, z: wide }, friction: this.friction, userData: GROUND_TAG });
      this.ground.setUserData(GROUND_TAG);
      this.fallLimit = y - FALL_DEPTH / this.unit;
    }
    this.wake();
  }

  /** Wake every body but the lost ones, which would fall forever (and keep the World awake). */
  private wake(): void {
    for (const sim of this.objects) sim.bodies.forEach((body, i) => sim.lost.has(i) || body.setAwake(true));
  }

  /** ``n`` tags for a new object's chunks: the first. */
  claim(n: number): number {
    const tag = this.nextTag;
    this.nextTag += n;
    return tag;
  }

  /** Advance one fixed step; then each object breaks its overloaded welds and takes its hits. */
  step(): void {
    this.box3d.step(this.dt, this.substeps);
    const hits = this.box3d.getContactEvents().hit;
    for (const sim of this.objects) sim.afterStep(hits);
  }

  /** m/s², down -y. */
  setGravity(g: number): void {
    this.gravity = g;
    this.box3d.setGravity({ x: 0, y: -g / this.unit, z: 0 });
    this.wake();
  }

  /** The object and chunk a tag belongs to, if any. */
  private owner(tag: number): { sim: Sim; chunk: number } | null {
    for (const sim of this.objects) {
      const chunk = tag - sim.tag0;
      if (chunk >= 0 && chunk < sim.bodies.length) return { sim, chunk };
    }
    return null;
  }

  /** What ``dir`` (unit) first meets from ``origin``, within ``range`` m: where, and the chunk (none:
   *  the floor). */
  look(origin: V3, dir: V3, range = 100): { point: V3; chunk: ChunkHit | null } | null {
    const hit = this.box3d.castRayClosest(v3(origin), v3(dir.map((d) => (d * range) / this.unit)));
    if (!hit.hit) return null;
    const point: V3 = [hit.point.x, hit.point.y, hit.point.z];
    const owner = this.owner(hit.bodyUserData);
    return { point, chunk: owner && { ...owner, point } };
  }

  /** The first chunk along ``dir`` (unit) from ``origin``, within ``range`` m. */
  cast(origin: V3, dir: V3, range = 100): ChunkHit | null {
    return this.look(origin, dir, range)?.chunk ?? null;
  }

  /** A shot along ``dir`` (unit) from ``origin``: the chunk it meets first, of whichever object,
   *  is knocked out and kicked (Sim.knockOut) to ``speed`` m/s, the welds within ``radius`` m
   *  broken. With ``through`` a breakable object is pierced: so is every chunk of it that close to
   *  the line (one alone jams against those behind it). What it hit. */
  shoot(origin: V3, dir: V3, { speed = 6, radius = 0.1, range = 100, through = false } = {}): ChunkHit | null {
    const hit = this.cast(origin, dir, range);
    if (!hit) return null;
    const v = speed / this.unit, r = radius / this.unit;
    if (through && hit.sim.scene.welds.length > 0) hit.sim.pierce(hit.chunk, origin, dir, v, r);
    else hit.sim.knockOut(hit.chunk, hit.point, dir, v, r);
    return hit;
  }

  /** A blast at ``point``: every object's welds within ``radius`` break, then every shape within
   *  it is pushed away with ``impulsePerArea`` (both in units: Sim.explode converts and picks). */
  explode(point: V3, radius: number, impulsePerArea: number): void {
    for (const sim of this.objects) sim.breakNear(point, radius);
    this.box3d.explode({ position: v3(point), radius, falloff: 0.5 * radius, impulsePerArea });
  }

  /** How many bodies still move (Box3D puts bodies at rest to sleep). */
  get awake(): number { return this.box3d.getAwakeBodyCount(); }

  /** Put every body to sleep (until something wakes it: a hit, a shot, a blast). */
  sleep(): void { for (const sim of this.objects) sim.sleep(); }

  /** Destroyed (dispose): a calibration that outlived it must not join it (PhysicsRun.join). */
  disposed = false;

  dispose(): void {
    this.box3d.destroy();
    this.disposed = true;
  }
}

/** One chunked object in a World. */
export class Sim {
  readonly o: SimOptions;
  readonly world: World;
  /** The tag of chunk 0 (World.claim). */
  readonly tag0: number;
  bodies: Box3dBody[] = [];
  welds: Weld[] = [];
  /** Welds broken since the last reset. */
  broken = 0;
  /** Chunks that fell off the ground since the last reset (World.fallLimit), asleep where they went. */
  lost = new Set<number>();
  /** The chunks a shot knocked out (free). */
  private readonly freed = new Set<number>();
  /** Each weld's load in the last step, Pa. */
  lastLoad = new Float32Array(0);
  /** Each weld's breaking load, Pa. */
  limit = new Float32Array(0);
  /** Per-weld base loads from calibrate(); null until then (every weld at ``glue``). */
  base: Float32Array | null = null;
  /** Where it rests (reset() places it there); identity = the scene's own rest pose. */
  pose: Pose = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };
  /** Each weld's anchor in its two bodies' frames (they share the scene's rest rotation). */
  private readonly anchors: [Box3dVec3, Box3dVec3][];
  private readonly restRotation: Box3dQuat;
  /** Each chunk's welds, for brittle breaks and shots. */
  private readonly weldsOf: number[][];
  private readonly ownsWorld: boolean;
  enabled = true;

  /** ``b3``: the engine (loadBox3d()); ``scene``: the chunked object; ``world``: the World it
   *  joins (none: a World of its own, made with ``options``' dt and substeps). */
  constructor(b3: Box3dModule, readonly scene: PhysicsScene, options: Partial<SimOptions> = {}, world?: World) {
    this.o = { ...DEFAULTS, ...options };
    this.ownsWorld = !world;
    this.world = world ?? new World(b3, { friction: this.o.friction, dt: this.o.dt, substeps: this.o.substeps });
    this.tag0 = this.world.claim(scene.chunks.length);
    this.world.objects.push(this);
    const r = scene.rotation;
    this.restRotation = r ? { x: r[0], y: r[1], z: r[2], w: r[3] } : ROT0;
    this.anchors = scene.welds.map((w) => [w.a, w.b].map((c) => {
      const [x, y, z] = rotate(conj(this.restRotation), w.anchor.map((x, k) => x - scene.chunks[c].position[k]) as V3);
      return { x, y, z };
    }) as [Box3dVec3, Box3dVec3]);
    this.weldsOf = scene.chunks.map(() => []);
    scene.welds.forEach((w, i) => { this.weldsOf[w.a].push(i); this.weldsOf[w.b].push(i); });
    if (scene.welds.length === 0) this.base = new Float32Array(0); // nothing to calibrate
    this.reset();
  }

  /** Rebuild the object, whole, at its pose: lifted by ``lift`` metres, turned ``tilt`` rad about
   *  its own z axis through its footprint's centre (its rest frame's origin). */
  reset({ lift = 0, tilt = 0 } = {}): void {
    this.held = false;
    this.build(this.whole(lift, tilt));
  }

  /** Where each chunk is while it is whole, at its pose (lifted and turned as `reset` says). */
  private whole(lift = 0, tilt = 0): (chunk: number) => { position: Box3dVec3; rotation: Box3dQuat } {
    const { scene } = this, [px, py, pz] = this.pose.position, [qx, qy, qz, qw] = this.pose.rotation;
    const turn = qmul({ x: qx, y: qy, z: qz, w: qw }, { x: 0, y: 0, z: Math.sin(tilt / 2), w: Math.cos(tilt / 2) });
    const rotation = qmul(turn, this.restRotation);
    return (i) => {
      const [x, y, z] = rotate(turn, scene.chunks[i].position);
      return { position: v3([x + px, y + py + lift / this.world.unit, z + pz]), rotation };
    };
  }

  /** Held at its pose, whole: it pushes what it meets, and nothing moves it but `moveTo`, until `letGo`. */
  held = false;

  hold(): void {
    this.held = true;
    for (const body of this.bodies) body.setType("kinematic");
  }

  /** Held: at another pose after the next step. */
  moveTo(pose: Pose): void {
    this.pose = pose;
    const at = this.whole();
    this.bodies.forEach((body, i) => body.setTargetTransform(at(i), this.world.dt, true));
  }

  /** Free from here, at the speed that it was moved with. */
  letGo(): void {
    if (!this.held) return;
    this.held = false;
    for (const body of this.bodies) {
      body.setType(this.o.body);
      body.setAwake(true);
    }
  }

  /** Go on from where ``other``, a Sim of the same scene in another World, is now: its pose, its
   *  pieces, their speeds. */
  follow(other: Sim): void {
    this.pose = other.pose;
    this.build((i) => ({ position: other.bodies[i].getPosition(), rotation: other.bodies[i].getRotation() }));
    other.welds.forEach((w, i) => { if (!w.alive) this.breakWeld(i); });
    this.lost = new Set(other.lost);
    for (const chunk of other.freed) this.free(chunk);
    this.bodies.forEach((body, i) => {
      const from = other.bodies[i];
      body.setLinearVelocity(from.getLinearVelocity());
      body.setAngularVelocity(from.getAngularVelocity());
    });
    this.bodies.forEach((body, i) => body.setAwake(other.bodies[i].isAwake()));
  }

  /** Its bodies, each where ``at`` says, and every weld between them. */
  private build(at: (chunk: number) => { position: Box3dVec3; rotation: Box3dQuat }): void {
    for (const body of this.bodies) body.destroy(); // its welds with it
    this.lost.clear();
    this.freed.clear();
    const { scene, o } = this;
    const shrink = 0.5 * scene.voxelSize * o.gap;
    this.bodies = scene.chunks.map((chunk, i) => {
      const body = this.world.box3d.createBody({ type: o.body, ...at(i) });
      for (const [cx, cy, cz, hx, hy, hz] of chunk.boxes)
        body.createBox({
          halfExtents: { x: hx - shrink, y: hy - shrink, z: hz - shrink }, offset: { x: cx, y: cy, z: cz },
          density: o.density, friction: o.friction, restitution: o.restitution,
          userData: this.tag0 + i, enableHitEvents: true, // tagged as its chunk, for hits
        });
      body.setUserData(this.tag0 + i); // rays read the chunk off the body hit
      if (!this.enabled) body.setEnabled(false);
      return body;
    });
    // Each weld's frame: the anchor in each body's frame (the bodies start with the same rotation).
    this.welds = scene.welds.map((w, i) => {
      const [anchorA, anchorB] = this.anchors[i];
      const joint = this.world.box3d.createWeldJoint(this.bodies[w.a], this.bodies[w.b], {
        localFrameA: { position: anchorA, rotation: ROT0 },
        localFrameB: { position: anchorB, rotation: ROT0 },
      });
      return { joint, area: w.area, alive: true };
    });
    this.broken = 0;
    this.lastLoad = new Float32Array(this.welds.length);
    if (!this.base) this.limit = new Float32Array(this.welds.length).fill(o.glue);
  }

  /** Per-weld strengths from the object's own loads, with unbreakable welds left ``settle`` s at
   *  rest (an object may first tip onto its stable side) then ``measure`` s more: each weld's base
   *  is the larger of the typical settled load (p90 over the welds) and its own peak over the run,
   *  and it breaks at ``setStrength(k)`` x that. So one glue holds most welds, the few that carry
   *  the object get their own margin, and the object stands for k > 1. A fixed glue does not
   *  carry over: loads concentrate (the sloth's settled p50/p90/max: 1.3/10/131 kPa, the blob's
   *  0.4/2.2/21), and the most loaded weld would set it for all. Returns the p90 load.
   *  Steps the whole World, so calibrate a Sim alone in its own and hand its ``base`` on. */
  calibrate(options: { settle?: number; measure?: number } = {}): number {
    const run = this.calibrating(options);
    for (;;) {
      const r = run.next();
      if (r.done) return r.value;
    }
  }

  /** calibrate() one step at a time, yielding the fraction done, so a viewer can spread the
   *  ~7 simulated seconds over several frames and show progress. Returns the p90 load. */
  *calibrating({ settle = 6, measure = 1 } = {}): Generator<number, number> {
    this.o.glue = Number.POSITIVE_INFINITY;
    this.base = null;
    this.reset();
    const whole = new Float32Array(this.welds.length), settled = new Float32Array(this.welds.length);
    const steps = Math.round((settle + measure) / this.world.dt), from = Math.round(settle / this.world.dt);
    for (let i = 0; i < steps; i++) {
      this.step();
      this.lastLoad.forEach((l, j) => {
        whole[j] = Math.max(whole[j], l);
        if (i >= from) settled[j] = Math.max(settled[j], l);
      });
      yield (i + 1) / steps;
    }
    const typical = [...settled].sort((a, b) => a - b)[Math.floor(0.9 * (settled.length - 1))] ?? 0;
    this.base = whole.map((l) => Math.max(l, typical));
    this.setStrength(this.o.strength);
    this.reset();
    return typical;
  }

  /** Every weld breaks at ``k`` x its calibrated base load (needs calibrate()). */
  setStrength(k: number): void {
    if (!this.base) throw new Error("setStrength() needs calibrate() first");
    this.o.strength = k;
    this.limit = this.base.map((b) => k * b);
  }

  /** The glue vanishes: every weld breaks at once. A hollow object (the sloth) collapses under its
   *  own weight; a solid one stands like a dry-stone wall, its chunks nested in each other. Weak
   *  glue or glue dissolving over a few seconds does not do it: most welds carry far less than
   *  their base load, and pieces freed one by one settle onto each other and stay standing. */
  unglue(): void {
    this.welds.forEach((_, i) => this.breakWeld(i));
  }

  /** Step its World (with every object in it). */
  step(): void {
    this.world.step();
  }

  /** After a World step: break every weld whose load passes the glue; brittle, loosen the chunks
   *  hit too fast; put to sleep the chunks that fell off the ground. */
  afterStep(hits: ReturnType<Box3dWorld["getContactEvents"]>["hit"]): void {
    if (this.held) return;
    this.welds.forEach((w, i) => {
      if (!w.alive) return;
      const load = Math.max(norm(w.joint.getConstraintForce()) / w.area,
        norm(w.joint.getConstraintTorque()) / w.area ** 1.5);
      this.lastLoad[i] = load;
      if (load > this.limit[i]) this.breakWeld(i);
    });
    // Brittle: a chunk hit faster than shatterSpeed (by the ground or another chunk) comes loose,
    // kicked away from the hit by ``burst`` x the excess speed, so the pieces separate rather
    // than lie where they broke.
    if (Number.isFinite(this.o.shatterSpeed))
      for (const hit of hits) {
        const excess = hit.approachSpeed * this.world.unit - this.o.shatterSpeed; // m/s
        if (excess <= 0) continue;
        for (const tag of [hit.shapeUserDataA, hit.shapeUserDataB]) {
          const chunk = tag - this.tag0;
          if (chunk < 0 || chunk >= this.bodies.length || !this.weldsOf[chunk].some((i) => this.welds[i].alive)) continue;
          for (const i of this.weldsOf[chunk]) this.breakWeld(i);
          const body = this.bodies[chunk], p = body.getPosition(), v = body.getLinearVelocity();
          const away: V3 = [p.x - hit.point.x, p.y - hit.point.y, p.z - hit.point.z];
          const k = (this.o.burst * excess) / this.world.unit / (Math.hypot(...away) || 1);
          body.setLinearVelocity({ x: v.x + k * away[0], y: v.y + k * away[1], z: v.z + k * away[2] });
        }
      }
    this.bodies.forEach((body, i) => {
      if (!this.lost.has(i) && body.getPosition().y < this.world.fallLimit) {
        body.setAwake(false);
        this.lost.add(i);
      }
    });
  }

  /** Each chunk's [x, y, z, qx, qy, qz, qw] in the World, packed. */
  transforms(out: Float32Array = new Float32Array(7 * this.bodies.length)): Float32Array {
    this.bodies.forEach((b, i) => {
      const p = b.getPosition(), q = b.getRotation();
      out.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w], 7 * i);
    });
    return out;
  }

  /** An explosion at ``point``: the welds within ``radius`` of it break (every object's), then
   *  every shape within ``radius`` is pushed away, about ``speed`` m/s to a voxel-thick piece of
   *  this object (Box3D pushes per m² of shape, so the impulse per area is speed x density x voxel
   *  size: a thin shell's pieces fly as fast as a solid's, not faster). Breaking first is what makes
   *  it local: whole, the welds pass the push to the entire object. */
  explode(point: V3, { radius = 0.3, speed = 4 } = {}): void {
    const u = this.world.unit;
    this.world.explode(point, radius / u, (speed / u) * this.o.density * this.scene.voxelSize);
  }

  /** Knock ``chunk`` out where ``point`` was hit along ``dir``: all its welds break, and those
   *  within ``radius`` (units) of the hit, and it is kicked to about ``speed`` units/s (impulse = speed x its
   *  mass). */
  knockOut(chunk: number, point: V3, dir: V3, speed: number, radius: number): void {
    const body = this.bodies[chunk];
    for (const i of this.weldsOf[chunk]) this.breakWeld(i);
    this.breakNear(point, radius);
    body.applyLinearImpulse(v3(dir.map((d) => d * speed * body.getMass())), v3(point), true);
  }

  /** A chunk passes through those it was welded to: voxel edges interlock, and would hold it. */
  private free(chunk: number): void {
    if (this.freed.has(chunk)) return;
    this.freed.add(chunk);
    for (const i of this.weldsOf[chunk]) {
      const { a, b } = this.scene.welds[i];
      this.world.box3d.createFilterJoint(this.bodies[a], this.bodies[b]);
    }
  }

  /** Knock out ``first``, back the way the shot came at half the speed (the one way that is free: into the
   *  object it would jam), and every other chunk whose middle is within ``radius`` of the line, onwards. */
  pierce(first: number, origin: V3, dir: V3, speed: number, radius: number): void {
    const t = this.transforms();
    for (let k = 0; k < this.bodies.length; k++) {
      if (this.lost.has(k)) continue;
      const at: V3 = [t[7 * k], t[7 * k + 1], t[7 * k + 2]];
      const to = at.map((a, i) => a - origin[i]);
      const along = to[0] * dir[0] + to[1] * dir[1] + to[2] * dir[2];
      const off = Math.hypot(...to.map((a, i) => a - along * dir[i]));
      if (k !== first && !(along > 0 && off < radius)) continue;
      this.knockOut(k, at, dir, k === first ? -speed / 2 : speed, 0);
      this.free(k);
    }
  }

  /** Break every live weld whose anchor (as body A carries it now) lies within ``radius`` of ``point``. */
  breakNear(point: V3, radius: number): void {
    this.scene.welds.forEach((w, i) => {
      if (!this.welds[i].alive) return;
      const p = this.bodies[w.a].getWorldPoint(this.anchors[i][0]);
      if (Math.hypot(p.x - point[0], p.y - point[1], p.z - point[2]) < radius) this.breakWeld(i);
    });
  }

  breakWeld(i: number): void {
    const w = this.welds[i];
    if (!w.alive) return;
    w.joint.destroy(true);
    w.alive = false;
    this.broken += 1;
  }

  /** The pieces the object is in (groups of chunks still welded together): their sizes in chunks,
   *  largest first. */
  pieceSizes(): number[] {
    const parent = this.scene.chunks.map((_, i) => i);
    const root = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    this.scene.welds.forEach((w, i) => { if (this.welds[i].alive) parent[root(w.a)] = root(w.b); });
    const size = new Map<number, number>();
    parent.forEach((_, i) => size.set(root(i), (size.get(root(i)) ?? 0) + 1));
    return [...size.values()].sort((a, b) => b - a);
  }

  /** How many of its chunks still move (Box3D puts bodies at rest to sleep). */
  get awake(): number { return this.bodies.reduce((n, b) => n + (b.isAwake() ? 1 : 0), 0); }

  /** Put its bodies to sleep (until something wakes them: a hit, a shot, a blast). */
  sleep(): void { for (const body of this.bodies) body.setAwake(false); }

  /** Take it out of the World (``false``: nothing collides with it, rays and blasts pass it, its
   *  bodies keep where they are) or back in; reset() keeps the setting. */
  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    for (const body of this.bodies) body.setEnabled(on);
  }

  /** Leave the World (its own: free it). */
  dispose(): void {
    if (this.ownsWorld) {
      this.world.dispose();
      return;
    }
    for (const body of this.bodies) body.destroy();
    this.world.objects.splice(this.world.objects.indexOf(this), 1);
  }
}
