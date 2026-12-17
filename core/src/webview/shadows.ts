// Shadows of directional (sun) lights, for the light items whose `castShadow` is on. three draws
// and filters each sun's map; this adds the splats to it. `SplatCaster` draws them into the map,
// `SplatReceiver` reads it where they are shaded (lighting.ts), and `SunShadows` decides when a
// map is drawn and what it covers.
import * as THREE from "three";
import { MeshBasicNodeMaterial, MeshLambertNodeMaterial, type WebGPURenderer } from "three/webgpu";
import {
  Fn, If, abs, clamp, cross, dot, exp, float, floor, fract, instanceIndex, ivec2, log, max, mix, normalize, select,
  sqrt, step, texture as sampleTexture, uint, uniform, varyingProperty, vec2, vec3, vec4, vertexIndex,
} from "three/tsl";
import { GpuSplatReader } from "@sparkjsdev/radix";
import type { AnyGpuSplatReader, GpuArrays, TslNode } from "@sparkjsdev/radix";
import type { LightLayer } from "./lightLayer";
import type { SplatObject } from "./splats";

/** The layer splat casters are on: only a sun's shadow camera sees it. */
const CASTER_LAYER = 1;
/** The layer of the suns and the primer (see SunShadows.drawMaps). */
const PRIMER_LAYER = 2;

/** Where a splat's disc ends: the opacity below which a Gaussian stops no light. Higher, captures
 *  made of many faint Gaussians get holes in their shadow (0.3 did); lower, discs outgrow
 *  RECEIVER_LIFT and shade their own neighbours (0.02 did). Stray floaters above it do cast: they
 *  are larger than the rest rather than fainter, but a higher cut for large Gaussians gave real
 *  captures holes too. */
const CASTER_OPACITY = 0.1;
/** How far a Gaussian's centre is lifted along its normal before it is looked up, in units of its
 *  own extent that way (σ): the radius of an opaque one's disc. On a slope the disc of a neighbour
 *  nearer the sun reaches over this one by that much; a flat Gaussian, whose disc lies in the
 *  surface, hardly rises. */
const RECEIVER_LIFT = Math.sqrt(2 * Math.log(1 / CASTER_OPACITY));
/** A lookup's margin against its own surface: map texels along the normal, and depth. */
const TEXEL_LIFT = 1.5;
const DEPTH_BIAS = 0.0005;
/** How fast light coming through a translucent body fades with its thickness: to 1/e over this
 *  much of the object's radius. */
const GLOW_DEPTH = 0.1;
/** A map's width and height. */
const MAP_SIZE = 2048;

/** What suns light: glTF and PLY meshes (Standard), OBJ ones (Phong) and splat ellipsoids (Lambert);
 *  helpers, light markers, frustums and unlit twins are none of these. */
const isLit = (m: THREE.Material) =>
  ["isMeshStandardMaterial", "isMeshPhongMaterial", "isMeshLambertMaterial"].some((flag) => flag in m);
const isSeeThrough = (m: THREE.Material) => m.transparent || ((m as THREE.MeshPhysicalMaterial).transmission ?? 0) > 0;

export class SunShadows {
  /** What the maps were last drawn of, as numbers (see `note`). */
  private readonly drawn: number[] = [];
  private noted = 0;
  private changed = false;
  private readonly casters = new Map<SplatObject, SplatCaster>();
  /** Casters whose object went (hidden, removed, a sequence's last frame), for the next one. */
  private readonly spare: SplatCaster[] = [];
  private readonly primer = new THREE.Mesh(new THREE.BufferGeometry(), new MeshLambertNodeMaterial());
  private readonly primerCamera = new THREE.OrthographicCamera();
  private readonly primerTarget = new THREE.RenderTarget(1, 1);
  private readonly box = new THREE.Box3();
  private readonly part = new THREE.Box3();
  private readonly sphere = new THREE.Sphere();
  private readonly center = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene) {
    this.primer.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3)); // no area
    this.primer.geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(9), 3));
    this.primer.receiveShadow = true;
    this.primer.frustumCulled = false;
    this.primer.layers.set(PRIMER_LAYER);
    this.primerCamera.layers.set(PRIMER_LAYER);
    scene.add(this.primer);
  }

  /**
   * Before each render: bring the maps of the `casting` ones of `lights` up to date with what
   * `root` shows, splats included. They are redrawn only when that, or a sun, changed; between
   * panes that show different items, so every time. `held`: whether another pane draws a splat
   * object, whose caster is then only hidden.
   */
  update(
    renderer: WebGPURenderer, root: THREE.Object3D, lights: readonly LightLayer[], casting: readonly LightLayer[],
    splats: ReadonlyMap<SplatObject, GpuArrays>, held: (object: SplatObject) => boolean
  ): void {
    for (const light of lights) {
      const { directionalLight: sun } = light;
      const on = casting.includes(light);
      // One way. Turned off again, three disposes the light's shadow node, and a mesh not drawn
      // meanwhile (a hidden item, the primer) keeps a shader compiled around it, which throws
      // when next drawn. So off is an intensity of 0.
      sun.castShadow ||= on;
      sun.shadow.intensity = on ? 1 : 0;
      sun.shadow.autoUpdate = false;
    }
    this.dropCasters(held);
    if (casting.length === 0) {
      return;
    }
    renderer.shadowMap.enabled = true;
    root.updateMatrixWorld();
    this.noted = 0;
    this.changed = casting.some((l) => !l.directionalLight.shadow.map);
    for (const light of casting) {
      this.note(light.directionalLight.id, ...light.object.matrixWorld.elements);
    }
    this.syncCasters(splats);
    this.measure(root);
    if (this.changed || this.noted !== this.drawn.length) {
      this.drawn.length = this.noted;
      casting.forEach((light) => this.fit(renderer, light.directionalLight));
      this.drawMaps(renderer);
    }
  }

  /** Compare what the maps show with what they were last drawn of, value by value, in order. */
  private note(...values: number[]): void {
    for (const value of values) {
      if (this.drawn[this.noted] !== value) {
        this.drawn[this.noted] = value;
        this.changed = true;
      }
      this.noted += 1;
    }
  }

  private dropCasters(held: (object: SplatObject) => boolean): void {
    for (const [object, caster] of this.casters) {
      if (!held(object)) {
        this.casters.delete(object);
        caster.mesh.removeFromParent();
        // One spare a layout is what a sequence needs; a new one compiles a shader.
        if (this.spare.some((other) => other.lit === caster.lit)) {
          caster.dispose();
        } else {
          this.spare.push(caster);
        }
      }
    }
  }

  private syncCasters(splats: ReadonlyMap<SplatObject, GpuArrays>): void {
    for (const [object, caster] of this.casters) caster.mesh.visible = splats.has(object);
    for (const [object, arrays] of splats) {
      let caster = this.casters.get(object);
      if (!caster) {
        const spare = this.spare.findIndex((c) => c.lit === object.lit);
        caster = spare < 0 ? new SplatCaster(object.lit) : this.spare.splice(spare, 1)[0];
        this.casters.set(object, caster);
        this.scene.add(caster.mesh);
      }
      caster.sync(object, arrays);
      this.note(object.id, object.version, ...object.matrixWorld.elements);
    }
  }

  /** The sphere the maps cover: every visible lit mesh, and the bulk of every splat object. */
  private measure(root: THREE.Object3D): void {
    this.box.makeEmpty();
    root.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || ![mesh.material].flat().some(isLit)) {
        return;
      }
      mesh.castShadow = ![mesh.material].flat().some(isSeeThrough); // a map knows no half shadow
      mesh.receiveShadow = true;
      this.note(mesh.id, mesh.geometry.id, mesh.castShadow ? 1 : 0, ...mesh.matrixWorld.elements);
      let box = mesh.userData.extent as THREE.Box3 | undefined; // splat ellipsoids bring their own
      if (!box) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        box = mesh.geometry.boundingBox!;
      }
      this.box.union(this.part.copy(box).applyMatrix4(mesh.matrixWorld));
    });
    for (const [object, caster] of this.casters) {
      if (caster.mesh.visible) this.box.union(this.part.copy(object.extent).applyMatrix4(object.matrixWorld));
    }
    this.box.getBoundingSphere(this.sphere);
    this.sphere.radius = Math.max(this.sphere.radius, 1e-6) * 1.01;
  }

  /** Put the sun's shadow box around that sphere, wherever its marker stands: near may be negative. */
  private fit(renderer: WebGPURenderer, sun: THREE.DirectionalLight): void {
    const { shadow } = sun;
    const { camera } = shadow;
    sun.layers.enable(PRIMER_LAYER);
    shadow.mapSize.set(MAP_SIZE, MAP_SIZE);
    shadow.needsUpdate = true;
    camera.coordinateSystem = renderer.coordinateSystem; // else only known after its first render
    shadow.updateMatrices(sun); // places the camera
    const c = this.center.copy(this.sphere.center).applyMatrix4(camera.matrixWorldInverse);
    const r = this.sphere.radius;
    camera.left = c.x - r;
    camera.right = c.x + r;
    camera.bottom = c.y - r;
    camera.top = c.y + r;
    camera.near = -c.z - r;
    camera.far = -c.z + r;
    camera.updateProjectionMatrix();
    // A layer above 0 also makes three keep this camera's own mask rather than the view's.
    camera.layers.enable(CASTER_LAYER);
    shadow.normalBias = TEXEL_LIFT * texelOf(shadow);
    shadow.bias = -DEPTH_BIAS;
  }

  /**
   * three draws a light's map only when a mesh it lights comes up: in a scene of splats alone
   * never, and else possibly after Radix has shaded the splats that read it. So render one
   * invisible receiving mesh first, under the suns alone; the main render then finds the maps
   * up to date (needsUpdate cleared).
   */
  private drawMaps(renderer: WebGPURenderer): void {
    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(this.primerTarget);
    // A camera of its own each time: three updates a map once per camera and browser frame, which
    // would leave a capture taken right after an edit with the shadows from before it.
    renderer.render(this.scene, this.primerCamera.clone());
    renderer.setRenderTarget(target);
  }
}

/** The world length over which light through `object` fades (SplatReceiver.visibility). */
export function glowLength(object: SplatObject): number {
  const { min, max } = object.extent;
  return (GLOW_DEPTH * min.distanceTo(max) * object.matrixWorld.getMaxScaleOnAxis()) / 2;
}

/** A map texel's width, in world units. */
function texelOf(shadow: THREE.DirectionalLightShadow): number {
  return (shadow.camera.right - shadow.camera.left) / shadow.mapSize.width;
}

/** Quads per instance: instancing a lone quad is slow on many GPUs. */
const BATCH = 128;

const batch = (() => {
  const index = new Uint32Array(BATCH * 6);
  for (let i = 0; i < BATCH; i++) {
    index.set([0, 1, 2, 2, 1, 3].map((v) => v + 4 * i), 6 * i);
  }
  return {
    index: new THREE.BufferAttribute(index, 1),
    position: new THREE.BufferAttribute(new Float32Array(BATCH * 4 * 3), 3), // unread: three wants one
  };
})();

const _matrix = new THREE.Matrix4();
const _matrix3 = new THREE.Matrix3();

/**
 * A splat object in the suns' shadow maps: per Gaussian, the disc a light ray sees of it, drawn
 * into depth. It reads the very GPU arrays Radix draws, and needs no sort (it is depth-tested).
 *
 * With the Gaussian's ellipsoid as a linear map S of the unit sphere, the rays along d touch the
 * sphere, in its space, on the great circle perpendicular to S⁻¹d; S of that disc is the
 * ellipsoid's outline, lying where the Gaussian is densest along each ray.
 */
class SplatCaster {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, MeshBasicNodeMaterial>;
  private readonly reader: AnyGpuSplatReader;
  private arrays?: GpuArrays;
  private version = -1;

  /** `lit`: for material splats, whose layout is another. */
  constructor(readonly lit: boolean) {
    const reader = (this.reader = lit ? GpuSplatReader.for("extSplats") : GpuSplatReader.for("packedSplats"));
    // Both in the object's own units, per shadow camera: the way light goes, and a map texel.
    const ray = uniform(new THREE.Vector3()).onObjectUpdate(({ camera, object }, self) =>
      camera!.getWorldDirection(self.value).applyMatrix3(_matrix3.setFromMatrix4(_matrix.copy(object!.matrixWorld).invert())).normalize()
    );
    const texel = uniform(0).onObjectUpdate(({ camera, object }) => {
      const { left, right } = camera as THREE.OrthographicCamera;
      return (right - left) / MAP_SIZE / object!.matrixWorld.getMaxScaleOnAxis();
    });
    const corner = varyingProperty("vec2", "vCasterCorner");
    const material = new MeshBasicNodeMaterial({ side: THREE.DoubleSide });
    material.positionNode = Fn(() => {
      const index = uint(instanceIndex).mul(BATCH).add(uint(vertexIndex).shiftRight(uint(2))).toVar();
      const v = uint(vertexIndex).bitAnd(uint(3));
      const splat = reader.loadSplat(index).toVar();
      const uv = vec2(float(v.bitAnd(uint(1))), float(v.shiftRight(uint(1)))).mul(2).sub(1);
      corner.assign(uv);
      const q = vec4(splat.get("quaternion")).normalize().toVar();
      const s = vec3(splat.get("scales")).toVar();
      // Half a texel at least, or it falls between the map's samples.
      s.assign(sqrt(s.mul(s).add(texel.mul(texel).mul(0.25))));
      const rotate = (p: TslNode, w: TslNode) => p.add(cross(q.xyz, cross(q.xyz, p).add(p.mul(w))).mul(2));
      const e = vec3(normalize(rotate(vec3(ray), q.w.negate()).div(s)) as TslNode).toVar();
      // Two unit vectors perpendicular to e (Duff et al. 2017).
      const sign = select(e.z.greaterThanEqual(0), float(1), float(-1)).toVar();
      const a = float(-1).div(sign.add(e.z)).toVar();
      const b = e.x.mul(e.y).mul(a).toVar();
      const t1 = vec3(sign.mul(e.x).mul(e.x).mul(a).add(1), sign.mul(b), sign.mul(e.x).negate());
      const t2 = vec3(b, sign.add(e.y.mul(e.y).mul(a)), e.y.negate());
      // Out to where the Gaussian's opacity falls to the cut; nothing if it never reaches it.
      const opacity = clamp(splat.get("opacity"), 0, 1);
      const radius = sqrt(max(log(max(opacity, float(1e-6)).div(CASTER_OPACITY)).mul(2), float(0)));
      const onDisc = t1.mul(uv.x).add(t2.mul(uv.y)).mul(radius);
      // Past the last splat the reader gives zeros: opacity 0, an empty quad.
      return vec3(splat.get("center")).add(rotate(s.mul(onDisc), q.w));
    })();
    material.maskNode = dot(corner, corner).lessThanEqual(1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(batch.index);
    geometry.setAttribute("position", batch.position);
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.layers.set(CASTER_LAYER);
  }

  /** Follow `source`: its placement (its matrixWorld up to date) and its data. */
  sync(source: SplatObject, arrays: GpuArrays): void {
    if (this.arrays !== arrays || this.version !== source.version) {
      this.arrays = arrays;
      this.version = source.version;
      this.reader.bind(arrays);
      this.mesh.geometry.instanceCount = Math.ceil(arrays.count / BATCH);
    }
    this.mesh.matrix.copy(source.matrixWorld);
    this.mesh.matrixWorldNeedsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** One light slot's shadow map as the splat shading reads it, at each Gaussian's centre. */
export class SplatReceiver {
  private readonly on = uniform(0);
  /** The sun's share of the light on the scene: what its shadow takes from a baked colour. */
  readonly share = uniform(0);
  private readonly matrix = uniform(new THREE.Matrix4());
  private readonly texel = uniform(0);
  private readonly none = new THREE.DepthTexture(1, 1);
  private readonly map;

  constructor() {
    this.none.compareFunction = THREE.LessEqualCompare;
    // In a target of its own: three takes a loose depth texture for a multisampled one.
    new THREE.RenderTarget(1, 1, { depthTexture: this.none });
    this.map = sampleTexture(this.none);
  }

  /** After the maps are drawn, before the splats are shaded. */
  bind(light: THREE.DirectionalLight | undefined): void {
    const depth = light?.visible && light.shadow.intensity > 0 ? light.shadow.map?.depthTexture : undefined;
    this.on.value = depth ? 1 : 0;
    this.map.value = depth ?? this.none;
    if (light && depth) {
      this.matrix.value.copy(light.shadow.matrix);
      this.texel.value = texelOf(light.shadow);
    }
  }

  /**
   * The light that reaches world point `P`, 0 to 1, looked up `lift` along its normal `N`: `x`
   * what falls on it, `y` what comes through it from behind, fading with the thickness of what is
   * in the way over the world length `glow` (0: opaque, `y` is `x`).
   */
  visibility(P: TslNode, N: TslNode, lift: TslNode, glow: TslNode, webgpu: boolean): TslNode {
    return Fn(() => {
      const lit = vec2(1).toVar();
      const lifted = vec3(P).add(vec3(N).mul(this.texel.mul(TEXEL_LIFT).add(float(lift).mul(RECEIVER_LIFT))));
      const c = this.matrix.mul(vec4(lifted, 1)).xyz.toVar();
      const off = abs(c.sub(0.5)); // beyond the map's box nothing is known: lit
      If(this.on.greaterThan(0.5).and(max(off.x, max(off.y, off.z)).lessThan(0.5)), () => {
        const uv = vec2(c.x, c.y.oneMinus());
        const ref = c.z.sub(DEPTH_BIAS).toVar();
        const fade = float(glow).div(this.texel.mul(MAP_SIZE)).toVar(); // the box is as deep as wide
        const thickness = float(0).toVar();
        if (webgpu) {
          // Compute has no comparison sampling in three: the same 2x2 filter by hand.
          const at = uv.mul(MAP_SIZE).sub(0.5).toVar();
          const base = floor(at).toVar();
          const f = fract(at).toVar();
          const tap = (x: number, y: number) =>
            (this.map.load(ivec2(clamp(base.add(vec2(x, y)), vec2(0), vec2(MAP_SIZE - 1)))) as TslNode).x;
          const depths = vec4(tap(0, 0), tap(1, 0), tap(0, 1), tap(1, 1)).toVar();
          const filtered = (v: TslNode) => mix(mix(v.x, v.y, f.x), mix(v.z, v.w, f.x), f.y);
          lit.x.assign(filtered(step(vec4(ref), depths)));
          thickness.assign(filtered(max(vec4(ref).sub(depths), vec4(0))));
        } else {
          // A fragment stage: the GPU compares and filters, but does not tell the depth. Bisect it.
          const passes = (depth: TslNode) => this.map.sample(uv).compare(depth) as TslNode;
          lit.x.assign(passes(ref));
          If(fade.greaterThan(0).and(lit.x.lessThan(1)), () => {
            for (let part = 2; part > 0.1; part /= 2) {
              const deeper = thickness.add(fade.mul(part)).toVar();
              thickness.assign(select(passes(ref.sub(deeper)).lessThan(0.5), deeper, thickness));
            }
          });
        }
        lit.y.assign(select(fade.greaterThan(0), exp(thickness.div(max(fade, float(1e-9))).negate()), lit.x));
      });
      return lit;
    })();
  }
}
