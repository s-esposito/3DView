// A string of lights as a scene item (2.15): hundreds of bulbs along a path, each a small glowing ball in
// a soft halo, on an optional wire. An AssetLayer holds one (adoptLightString), which gives it the gizmo,
// panes, box, undo and removal. It glows but lights nothing: at most MAX_LIGHTS lights shine, so what
// it should light takes a light item or two.
//
// What each bulb gives is one instanced attribute (its colour, and how lit it is), worked out again before
// each draw (`update`), so the timeline can have every bulb at its own strength.
import * as THREE from "three";
import { MeshBasicNodeMaterial, SpriteNodeMaterial } from "three/webgpu";
import { float, instancedDynamicBufferAttribute, instancedBufferAttribute, positionLocal, uv, vec3, vec4 } from "three/tsl";
import type { Bounds, LightStringParams } from "../shared/messages";
import { cssColor, hexColor, isPoint } from "./config";
import type { Bulbs } from "./pick";

export interface LightStringSettings {
  /** The path the bulbs hang along, in the item's frame. */
  points: [number, number, number][];
  count: number;
  /** A bulb's diameter; null: by the path's size. */
  size: number | null;
  /** 0xRRGGBB, taken in turn along the string. */
  colors: number[];
  intensity: number;
  /** A halo's diameter, in bulbs'; 0: none. */
  glow: number;
  /** The wire's colour; null: no wire. */
  wire: number | null;
  /** The share of the bulbs that is lit, from the first. */
  reveal: number;
  /** How many bulbs along the colours have moved. */
  shift: number;
}

/** A coil up a cone, one unit in size, its tip up (-y): a tree's. */
const COIL = Array.from({ length: 97 }, (_, i): [number, number, number] => {
  const f = i / 96, turn = f * 6 * 2 * Math.PI, r = 0.5 * (1 - 0.94 * f);
  return [r * Math.cos(turn), 0.5 - f, r * Math.sin(turn)];
});

export const MAX_BULBS = 5000;
export const DEFAULT_LIGHT_STRING: LightStringSettings = {
  points: COIL, count: 120, size: null, colors: [0xffc46b], intensity: 1, glow: 6, wire: 0x16301c, reveal: 1, shift: 0,
};

const within = (v: unknown, lo: number, hi: number, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : fallback;

/** `params` merged into `base`: clamped, what is not valid ignored, null the default (`wire`: no wire). */
export function mergeLightString(base: LightStringSettings, params: LightStringParams): LightStringSettings {
  const { points, count, size, colors, wire } = params;
  const read = Array.isArray(colors) ? colors.map(cssColor).filter((c) => c !== undefined).map((c) => c.getHex()) : [];
  return {
    points: Array.isArray(points) && points.length > 1 && points.every(isPoint) ? points : base.points,
    count: Math.round(within(count, 1, MAX_BULBS, base.count)),
    size: size === null ? null : typeof size === "number" && size > 0 ? size : base.size,
    colors: read.length > 0 ? read : base.colors,
    intensity: within(params.intensity, 0, 20, base.intensity),
    glow: within(params.glow, 0, 50, base.glow),
    wire: wire === null ? null : (cssColor(wire)?.getHex() ?? base.wire),
    reveal: within(params.reveal, 0, 1, base.reveal),
    shift: within(params.shift, -1e6, 1e6, base.shift),
  };
}

/** The other way: the settings as the API gives them, without those at their default. */
export function lightStringFields(s: LightStringSettings): LightStringParams {
  const d = DEFAULT_LIGHT_STRING;
  return {
    ...(s.points !== d.points && { points: s.points }),
    ...(s.count !== d.count && { count: s.count }),
    ...(s.size !== null && { size: s.size }),
    ...(s.colors.join() !== d.colors.join() && { colors: s.colors.map(hexColor) }),
    ...(s.intensity !== d.intensity && { intensity: s.intensity }),
    ...(s.glow !== d.glow && { glow: s.glow }),
    ...(s.wire !== d.wire && { wire: s.wire === null ? null : hexColor(s.wire) }),
    ...(s.reveal !== d.reveal && { reveal: s.reveal }),
    ...(s.shift !== d.shift && { shift: s.shift }),
  };
}

/** Each bulb's colour (linear) and strength, 4 numbers a bulb, into `out`. `factors`: what the timeline
 *  scales each one by. */
export function bulbValues(s: LightStringSettings, factors: ArrayLike<number> | null, out: Float32Array): void {
  const palette = s.colors.map((c) => new THREE.Color(c));
  const n = palette.length, mixed = new THREE.Color();
  const lit = s.reveal * s.count;
  for (let i = 0; i < s.count; i++) {
    const at = (((i - s.shift) % n) + n) % n, k = Math.floor(at);
    mixed.lerpColors(palette[k % n], palette[(k + 1) % n], at - k).toArray(out, 4 * i);
    out[4 * i + 3] = s.intensity * Math.min(Math.max(lit - i, 0), 1) * (factors ? factors[i] : 1);
  }
}

export class LightString {
  readonly object = new THREE.Group();
  bounds!: Bounds;
  /** What the timeline scales each bulb by, while it does. */
  factors: Float32Array | null = null;
  private values!: THREE.InstancedBufferAttribute;
  /** What the bulbs show: neither changes in place, so the same two need no work. */
  private written?: { settings: LightStringSettings; factors: Float32Array | null };
  private readonly wireLit = new THREE.MeshStandardMaterial({ roughness: 0.7 });
  private readonly wireUnlit = new THREE.MeshBasicMaterial();
  private wire?: THREE.Mesh;
  private shaded = false;

  constructor(public settings: LightStringSettings) {
    this.build();
  }

  /** The settings from now on. What only changes how lit the bulbs are is `update`'s. */
  set(settings: LightStringSettings): void {
    const before = this.settings;
    this.settings = settings;
    if ((["points", "count", "size", "glow", "wire"] as const).some((k) => before[k] !== settings[k])) this.build();
  }

  /** The wire lit or not: the scene's Shaded. The bulbs glow either way. */
  show(shaded: boolean): void {
    this.shaded = shaded;
    if (this.wire) this.wire.material = shaded ? this.wireLit : this.wireUnlit;
  }

  /** Bring the bulbs up to date, before a draw. */
  update(): void {
    const { settings, factors } = this;
    if (this.written?.settings === settings && this.written.factors === factors) return;
    this.written = { settings, factors };
    bulbValues(settings, factors, this.values.array as Float32Array);
    this.values.needsUpdate = true;
  }

  private build(): void {
    this.clear();
    const { points, count, glow, wire } = this.settings;
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, "centripetal");
    curve.arcLengthDivisions = Math.max(200, 10 * points.length);
    const box = new THREE.Box3().setFromPoints(curve.points);
    const size = this.settings.size ?? Math.max(box.getSize(new THREE.Vector3()).length() / 80, 1e-6);
    const centers = new Float32Array(3 * count);
    for (let i = 0; i < count; i++) {
      const at = curve.getPointAt(count > 1 ? i / (count - 1) : 0.5);
      at.toArray(centers, 3 * i);
      box.expandByPoint(at);
    }
    box.expandByScalar(size / 2);
    this.bounds = { min: box.min.toArray(), max: box.max.toArray() };

    this.written = undefined;
    this.values = new THREE.InstancedBufferAttribute(new Float32Array(4 * count), 4);
    const hung = new THREE.InstancedBufferAttribute(centers, 3);
    const center = instancedBufferAttribute(hung, "vec3") as unknown as ReturnType<typeof vec3>;
    const value = instancedDynamicBufferAttribute(this.values, "vec4") as unknown as ReturnType<typeof vec4>;

    // Off, a bulb is dark glass; on, its colour, toward white the stronger it is.
    const ball = new THREE.SphereGeometry(0.5, 12, 8);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = ball.index;
    geometry.attributes = ball.attributes;
    geometry.instanceCount = count;
    const glass = new MeshBasicNodeMaterial();
    glass.positionNode = positionLocal.mul(size).add(center);
    glass.colorNode = value.xyz.mul(value.w.add(0.05)).add(vec3(value.w.mul(0.3)));
    const bulbs = new THREE.Mesh(geometry, glass);
    bulbs.frustumCulled = false; // culled by the geometry's own box: a single ball's

    bulbs.userData.bulbs = { centers: hung, size } satisfies Bulbs;
    this.object.add(bulbs);
    if (glow > 0) {
      const soft = new SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      soft.positionNode = center;
      soft.scaleNode = float(size * glow);
      soft.colorNode = value.xyz.mul(value.w);
      const edge = uv().sub(0.5).length().mul(2).oneMinus().clamp(0, 1);
      soft.opacityNode = edge.mul(edge).mul(edge).mul(0.7);
      const halos = new THREE.Sprite(soft as unknown as THREE.SpriteMaterial);
      halos.count = count;
      halos.frustumCulled = false;
      halos.renderOrder = 1; // over the splats, which write no depth
      this.object.add(halos);
    }
    if (wire !== null) {
      for (const m of [this.wireLit, this.wireUnlit]) m.color.setHex(wire);
      const tube = new THREE.TubeGeometry(curve, Math.min(8 * points.length, 4000), size / 8, 4);
      this.object.add((this.wire = new THREE.Mesh(tube)));
      this.show(this.shaded);
    }
    for (const o of this.object.children) o.userData.overlay = true; // no body of its own (collision, sizes)
  }

  private clear(): void {
    for (const o of [...this.object.children] as (THREE.Mesh | THREE.Sprite)[]) {
      o.removeFromParent();
      if (o === this.wire) o.geometry.dispose();
      else {
        if (o instanceof THREE.Mesh) o.geometry.dispose(); // a sprite's quad is every sprite's
        (o.material as THREE.Material).dispose();
      }
    }
    this.wire = undefined;
  }

  dispose(): void {
    this.clear();
    this.wireLit.dispose();
    this.wireUnlit.dispose();
  }
}
