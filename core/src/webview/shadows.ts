// Shadows of the light items whose `castShadow` is on: a sun's in one map, seen along its rays; a
// spot's in one, seen from it; a point light's in a cube of six. three draws and filters each
// light's map; this adds the splats to it. `SplatCaster` draws them into the map, `SplatReceiver`
// reads it where they are shaded (lighting.ts), and `LightShadows` decides when a map is drawn and
// what it covers.
import * as THREE from "three";
import { CubeRenderTarget, MeshBasicNodeMaterial, MeshLambertNodeMaterial, type WebGPURenderer } from "three/webgpu";
import {
  Fn, If, Loop, abs, clamp, cross, dot, exp, float, floor, fract, instanceIndex, int, ivec2, log, max, mix, normalize, select,
  sin, sqrt, step, texture as sampleTexture, cubeTexture, uint, uniform, varyingProperty, vec2, vec3, vec4, vertexIndex,
  viewZToPerspectiveDepth, vogelDiskSample, PCFShadowFilter, PointShadowFilter, interleavedGradientNoise, reference,
  modelWorldMatrix, renderGroup, screenCoordinate, normalWorldGeometry, positionWorld,
} from "three/tsl";
import { GpuSplatReader } from "@sparkjsdev/radix";
import type { AnyGpuSplatReader, GpuArrays, TslNode } from "@sparkjsdev/radix";
import type { LightLayer } from "./lightLayer";
import type { Sections } from "./sections";
import { PlacedParts } from "./splatParts";
import type { SplatObject } from "./splats";

/** The layer splat casters are on: only a light's shadow camera sees it. */
const CASTER_LAYER = 1;
/** The layer of the casting lights and the primer (see LightShadows.drawMaps). */
const PRIMER_LAYER = 2;

/** Where a splat's disc ends: the opacity below which a Gaussian stops no light. Higher, captures
 *  made of many faint Gaussians get holes in their shadow (0.3 did); lower, discs outgrow
 *  RECEIVER_LIFT and shade their own neighbours (0.02 did). Stray floaters above it do cast: they
 *  are larger than the rest rather than fainter, but a higher cut for large Gaussians gave real
 *  captures holes too. */
const CASTER_OPACITY = 0.1;
/** How far a Gaussian's centre is lifted along its normal before it is looked up, in units of its
 *  own extent that way (σ): the radius of an opaque one's disc. On a slope the disc of a neighbour
 *  nearer the light reaches over this one by that much; a flat Gaussian, whose disc lies in the
 *  surface, hardly rises. */
const RECEIVER_LIFT = Math.sqrt(2 * Math.log(1 / CASTER_OPACITY));
/** A lookup's margin against its own surface: map texels along the normal, and depth. */
const TEXEL_LIFT = 1.5;
const DEPTH_BIAS = 0.0005;
/** How fast light coming through a translucent body fades with its thickness: to 1/e over this
 *  much of the object's radius. */
const GLOW_DEPTH = 0.1;
/** A sun's or a spot's map: its width and height. */
const MAP_SIZE = 2048;
/** A point light's: of each of its six faces. */
const CUBE_SIZE = 1024;
/** A point or spot light's depth margin, as a share of the distance to it. */
const DISTANCE_BIAS = 0.002;
/** The blur of a light's shadows at `shadowSoftness` 1, as a share of its map's width. */
const SOFT_SHARE = 1 / 32;
/** Lookups of a soft shadow, on a Vogel disc turned per pixel (a mesh's) or per Gaussian: three's
 *  PCF takes 5, too few for a wide blur. */
const SOFT_TAPS = 16;
/** Steps to find how thick what is in the way is, from twice the depth that light fades over down to an eighth. */
const BISECTIONS = 5;

/** The width of a light's map (of each face, a point light's). */
const sizeOf = (three: THREE.Light) => (three instanceof THREE.PointLight ? CUBE_SIZE : MAP_SIZE);

/** The blur radius, in texels of a map `size` wide, beyond the one texel a lookup filters anyway. */
const softTexels = (light: LightLayer, size: number) => light.settings.shadowSoftness * SOFT_SHARE * size;

// (three's types lag: its filters take one object, and a reference has setGroup.)
const threeFilter = (filter: unknown) => filter as (inputs: object) => TslNode;
const perRender = (name: string, type: string, shadow: unknown): TslNode =>
  (reference(name, type, shadow) as unknown as TslNode).setGroup(renderGroup);
/** A mesh's lookup in a light's map (`shadow.filterNode`): three's own PCF (`sharp`) while `radius`
 *  is 1, else SOFT_TAPS `at` offsets on a disc `radius` texels wide (in map widths), turned per pixel. */
const soften = (shadow: unknown, sharp: () => TslNode, at: (offset: TslNode) => TslNode) => {
  const radius = perRender("radius", "float", shadow);
  const result = float(0).toVar();
  If(radius.lessThanEqual(1), () => {
    result.assign(sharp());
  }).Else(() => {
    const width = perRender("mapSize", "vec2", shadow).x;
    const spin = interleavedGradientNoise(screenCoordinate.xy).mul(2 * Math.PI);
    let sum: TslNode = float(0);
    for (let i = 0; i < SOFT_TAPS; i++) sum = sum.add(at(vogelDiskSample(int(i), int(SOFT_TAPS), spin).mul(radius.div(width))));
    result.assign(sum.div(SOFT_TAPS));
  });
  return result;
};

/** `depth` in a point or spot light's map (perspective: D(z) = f (z - n) / (z (f - n)), so 1 - D + n / (f - n)
 *  goes as 1 / z), brought to `ratio` times its distance from the light. */
const atRatio = (depth: TslNode, ratio: TslNode, shadow: { camera: unknown }): TslNode => {
  const near = perRender("near", "float", shadow.camera);
  const far = perRender("far", "float", shadow.camera);
  const top = near.div(far.sub(near)).add(1);
  return top.sub(top.sub(depth).div(ratio));
};
/** The margin of a lookup there: a share of the distance. A fixed depth, as three's own `bias` is, will not
 *  do: with near close to the light (one inside the scene), depth changes so little further off that 0.0005
 *  was over half a meter there, and what stands on a floor lost its shadow around the feet. */
const nearer = (depth: TslNode, shadow: { camera: unknown }) => atRatio(depth, float(1 - DISTANCE_BIAS), shadow);

/** How a sun's or a spot's map depth changes across the map along the surface that is lit, per map width:
 *  what a wide blur looks up around a point is compared with the surface there, not with the point's own
 *  depth, or a floor the light falls on at a slant shades itself. A plane p goes to the map by the inverse
 *  transpose of the world's way there, perspective or not; in it, z falls by p.x / p.z along x. */
const slope = (shadow: { matrix: THREE.Matrix4 }): TslNode => {
  const back = uniform(new THREE.Matrix4()).setGroup(renderGroup).onRenderUpdate((_frame, self) =>
    self.value.copy(shadow.matrix).invert()
  ) as unknown as TslNode;
  const plane = vec4(normalWorldGeometry, dot(normalWorldGeometry, positionWorld).negate());
  const across = (column: number) => dot(back.element(int(column)), plane);
  return vec2(across(0), across(1).negate()).div(across(2)).negate(); // y: a lookup's goes down the map
};

/** A sun's or a spot's map. */
const softFilter = Fn(({ depthTexture, shadowCoord, shadow, depthLayer }: any) => {
  const at = vec3(shadowCoord).toVar();
  const fall = slope(shadow).toVar();
  return soften(
    shadow,
    () => threeFilter(PCFShadowFilter)({ depthTexture, shadowCoord: at, shadow, depthLayer }),
    (o) => sampleTexture(depthTexture, at.xy.add(o)).compare(at.z.add(dot(fall, o)))
  );
});
const softSpotFilter = Fn(({ depthTexture, shadowCoord, shadow, depthLayer }: any) => {
  const at = vec3(shadowCoord);
  return threeFilter(softFilter)({ depthTexture, shadowCoord: vec3(at.xy, nearer(at.z, shadow)), shadow, depthLayer });
});

/** A point light's cube: across a face, a texel is 2 / its width (at a distance of 1). */
const softCubeFilter = Fn(({ depthTexture, bd3D, dp: depth, shadow }: any) => {
  const dp = nearer(float(depth), shadow).toVar();
  const d = vec3(bd3D);
  const a = abs(d);
  const t1 = normalize(cross(d, select(a.x.greaterThan(a.z), vec3(0, 1, 0), vec3(1, 0, 0))));
  const t2 = cross(d, t1);
  const deep = (v: TslNode) => max(abs(v.x), max(abs(v.y), abs(v.z))); // the depth its face's camera gives v
  return soften(
    shadow,
    () => threeFilter(PointShadowFilter)({ depthTexture, bd3D, dp, shadow }),
    (o) => {
      const to = d.add(t1.mul(o.x).add(t2.mul(o.y)).mul(2)).toVar();
      // Where the ray along `to` meets the surface, as `slope` has it for a flat map.
      const ratio = dot(normalWorldGeometry, d).div(dot(normalWorldGeometry, to)).mul(deep(to)).div(deep(d));
      return cubeTexture(depthTexture, to).compare(atRatio(dp, max(ratio, float(0.01)), shadow));
    }
  );
});

/** What lights shade: meshes and splat ellipsoids; helpers, light markers, frustums and unlit twins
 *  have other materials. */
const isLit = (m: THREE.Material) => "isMeshStandardMaterial" in m;
/** A shadows-only primitive (primitives.ts): it receives, and casts nothing. */
const isCatcher = (m: THREE.Material) => "isShadowNodeMaterial" in m;
const isSeeThrough = (m: THREE.Material) => m.transparent || ((m as THREE.MeshPhysicalMaterial).transmission ?? 0) > 0;

export class LightShadows {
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
  /** What a map must reach in depth, beyond `sphere`: the shadow catchers too. */
  private readonly reach = new THREE.Box3();
  private readonly reachSphere = new THREE.Sphere();
  private readonly reachCenter = new THREE.Vector3();
  private readonly center = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene, private readonly sections: Sections) {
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
   * `root` shows, splats included. They are redrawn only when that, or a casting light, changed; between
   * panes that show different items, so every time. `held`: whether another pane draws a splat
   * object, whose caster is then only hidden. `ever`: the lights that cast in some pane, `casting` in this one.
   */
  update(
    renderer: WebGPURenderer, root: THREE.Object3D, lights: readonly LightLayer[], ever: readonly LightLayer[], casting: readonly LightLayer[],
    splats: ReadonlyMap<SplatObject, GpuArrays>, held: (object: SplatObject) => boolean
  ): void {
    for (const light of lights) {
      for (const three of light.threeLights) {
        const casts = ever.includes(light) && three === light.shining, on = casts && casting.includes(light);
        // One way. Turned off again, three disposes the light's shadow node, and a mesh not drawn
        // meanwhile (a hidden item, the primer) keeps a shader compiled around it, which throws
        // when next drawn. So off is an intensity of 0.
        // Another light that casts is another shader for all that is lit: in every pane at once, not one more in each.
        // The filter is part of the shader three builds when the light first casts: set before.
        if (casts) (three.shadow as THREE.LightShadow & { filterNode?: unknown }).filterNode ??=
          three instanceof THREE.PointLight ? softCubeFilter : three instanceof THREE.SpotLight ? softSpotFilter : softFilter;
        three.castShadow ||= casts;
        three.shadow.mapSize.setScalar(sizeOf(three));
        three.shadow.intensity = on ? 1 : 0;
        three.shadow.autoUpdate = false;
      }
    }
    if (ever.length > 0) renderer.shadowMap.enabled = true;
    this.dropCasters(held);
    // A map is drawn before anything reads it, also in a pane where its light is off: three makes its texture anew when it
    // is first drawn into, and what did not move since would still read the one before.
    const first = ever.filter((l) => !l.shining.shadow.map);
    const drawn = [...casting, ...first.filter((l) => !casting.includes(l))];
    if (drawn.length === 0) {
      return;
    }
    root.updateMatrixWorld();
    this.noted = 0;
    this.changed = first.length > 0;
    for (const light of drawn) {
      // Softness changes no map, only how it is read: three's `radius`, and SplatReceiver.bind.
      light.shining.shadow.radius = 1 + softTexels(light, sizeOf(light.shining));
      this.note(light.shining.id, light.settings.angle, ...light.object.matrixWorld.elements);
    }
    this.note(...this.sections.state);
    this.syncCasters(splats);
    this.measure(root);
    if (this.changed || this.noted !== this.drawn.length) {
      this.drawn.length = this.noted;
      for (const { shining: three } of drawn) {
        if (three instanceof THREE.DirectionalLight) this.fit(renderer, three);
        else this.fitFrom(three);
      }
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
        caster = spare < 0 ? new SplatCaster(object.lit, this.sections) : this.spare.splice(spare, 1)[0];
        this.casters.set(object, caster);
        this.scene.add(caster.mesh);
      }
      const cuts = this.sections.bitsOf(object);
      caster.sync(object, arrays, cuts);
      this.note(object.id, cuts, object.version, ...object.matrixWorld.elements, ...(object.parts?.numbers ?? []));
    }
  }

  /** The sphere the maps cover: every visible lit mesh and the bulk of every splat object; and the
   *  one they reach in depth, shadow catchers included. A catcher only receives, so it widens no map
   *  (a large one would coarsen and blur every shadow), but one beyond the far plane would get none. */
  private measure(root: THREE.Object3D): void {
    this.box.makeEmpty();
    this.reach.makeEmpty();
    const skeletons = new Set<THREE.Skeleton>();
    root.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      const materials = mesh.isMesh ? [mesh.material].flat() : [];
      if (materials.some(isCatcher)) {
        mesh.castShadow = false;
        mesh.receiveShadow = true;
      } else if (materials.some(isLit)) {
        mesh.castShadow = !materials.some(isSeeThrough); // a map knows no half shadow
        mesh.receiveShadow = true;
      } else {
        return;
      }
      // The positions' version: a geometry rewritten in place (a GNM Head) changes nothing else.
      const shape = mesh.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
      this.note(mesh.id, mesh.geometry.id, shape?.version ?? 0, mesh.castShadow ? 1 : 0, this.sections.bitsOf(mesh), ...mesh.matrixWorld.elements);
      // A material's textures cut its shape out (a leaf's alpha): its version changes as they come and go.
      this.note(...materials.map((m) => m.version));
      // An animated glTF moves through its bones and morph weights, not its geometry.
      const skinned = mesh as THREE.SkinnedMesh;
      if (skinned.isSkinnedMesh && !skeletons.has(skinned.skeleton)) {
        skeletons.add(skinned.skeleton); // often shared by several meshes
        for (const bone of skinned.skeleton.bones) this.note(bone.id, ...bone.matrixWorld.elements);
      }
      if (mesh.morphTargetInfluences) this.note(mesh.id, ...mesh.morphTargetInfluences);
      let box = mesh.userData.extent as THREE.Box3 | undefined; // splat ellipsoids bring their own
      // Its whole clip's (GltfClips): its geometry's is of the bind pose, wherever its bones have it.
      if (skinned.isSkinnedMesh) box ??= skinned.boundingBox ?? undefined;
      if (!box) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        box = mesh.geometry.boundingBox!;
      }
      (mesh.castShadow ? this.box : this.reach).union(this.part.copy(box).applyMatrix4(mesh.matrixWorld));
    });
    for (const [object, caster] of this.casters) {
      if (caster.mesh.visible) for (const { box, of } of object.extents) this.box.union(this.part.copy(box).applyMatrix4(of.matrixWorld));
    }
    this.box.getBoundingSphere(this.sphere);
    this.sphere.radius = Math.max(this.sphere.radius, 1e-6) * 1.01;
    this.reach.union(this.box).getBoundingSphere(this.reachSphere);
  }

  /** Put the sun's shadow box around that sphere, wherever its marker stands: near may be negative. */
  private fit(renderer: WebGPURenderer, sun: THREE.DirectionalLight): void {
    const { shadow } = sun;
    const { camera } = shadow;
    sun.layers.enable(PRIMER_LAYER);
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
    const reach = this.reachCenter.copy(this.reachSphere.center).applyMatrix4(camera.matrixWorldInverse);
    camera.far = Math.max(-c.z + r, -reach.z + this.reachSphere.radius);
    camera.updateProjectionMatrix();
    // A layer above 0 also makes three keep this camera's own mask rather than the view's.
    camera.layers.enable(CASTER_LAYER);
    shadow.normalBias = TEXEL_LIFT * texelOf(shadow);
    shadow.bias = -DEPTH_BIAS;
  }

  /** Put a point light's six cameras' (or a spot's one's) near and far around that sphere. */
  private fitFrom(light: THREE.PointLight | THREE.SpotLight): void {
    const { shadow } = light;
    const { camera } = shadow;
    const size = sizeOf(light);
    light.layers.enable(PRIMER_LAYER);
    shadow.needsUpdate = true;
    const r = this.sphere.radius;
    const d = this.center.setFromMatrixPosition(light.matrixWorld).distanceTo(this.sphere.center);
    // Inside the sphere, as near as depth precision allows.
    camera.near = Math.max(d - r, r * 1e-3);
    const position = this.reachCenter.setFromMatrixPosition(light.matrixWorld);
    camera.far = Math.max(d + r, position.distanceTo(this.reachSphere.center) + this.reachSphere.radius);
    camera.updateProjectionMatrix();
    camera.layers.enable(CASTER_LAYER);
    // A texel's width at a distance of 1 (SplatCaster reads it): a cube's faces are 90° wide, a
    // spot's map spans its cone (three sets its camera's fov).
    const fov = light instanceof THREE.PointLight ? Math.PI / 2 : 2 * light.angle;
    const spread = (camera.userData.spread = (2 * Math.tan(fov / 2)) / size);
    // A texel at the sphere's centre; three moves along the normal in world units.
    shadow.normalBias = TEXEL_LIFT * Math.max(d, r) * spread;
    shadow.bias = 0; // the filters have their own (see nearer)
  }

  /**
   * three draws a light's map only when a mesh it lights comes up: in a scene of splats alone
   * never, and else possibly after Radix has shaded the splats that read it. So render one
   * invisible receiving mesh first, under the casting lights alone; the main render then finds the maps
   * up to date (needsUpdate cleared).
   */
  private drawMaps(renderer: WebGPURenderer): void {
    const target = renderer.getRenderTarget(), scissor = renderer.getScissorTest();
    renderer.setRenderTarget(this.primerTarget);
    renderer.setScissorTest(false); // a pane's: on WebGL2 it would cut the clearing of a point light's map
    // A camera of its own each time: three updates a map once per camera and browser frame, which
    // would leave a capture taken right after an edit with the shadows from before it.
    renderer.render(this.scene, this.primerCamera.clone());
    renderer.setScissorTest(scissor);
    renderer.setRenderTarget(target);
  }
}

/** The world length over which light through `object` fades (SplatReceiver.visibility). */
export function glowLength(object: SplatObject): number {
  const size = Math.max(0, ...object.extents.map(({ box, of }) => box.min.distanceTo(box.max) * of.matrixWorld.getMaxScaleOnAxis()));
  return (GLOW_DEPTH * size) / 2;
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
 * A splat object in the lights' shadow maps: per Gaussian, the disc a light ray sees of it, drawn
 * into depth. A sun's rays are parallel; a point light's go out from it, one per Gaussian. It
 * reads the very GPU arrays Radix draws, and needs no sort (it is depth-tested).
 *
 * With the Gaussian's ellipsoid as a linear map S of the unit sphere, the rays along d touch the
 * sphere, in its space, on the great circle perpendicular to S⁻¹d; S of that disc is the
 * ellipsoid's outline, lying where the Gaussian is densest along each ray.
 */
class SplatCaster {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, MeshBasicNodeMaterial>;
  private readonly reader: AnyGpuSplatReader;
  /** The sections that cut it, as bits. */
  private readonly cuts = uniform(0, "int");
  private readonly parts = new PlacedParts();
  private arrays?: GpuArrays;
  private version = -1;

  /** `lit`: for material splats, whose layout is another. */
  constructor(readonly lit: boolean, sections: Sections) {
    const reader = (this.reader = lit ? GpuSplatReader.for("extSplats") : GpuSplatReader.for("packedSplats"));
    // In the object's own units, per shadow camera: the way a sun's light goes, where a point or
    // spot light is, and a map texel (a sun's; theirs per unit of distance from it).
    const perspective = uniform(0).onObjectUpdate(({ camera }) => ((camera as THREE.PerspectiveCamera).isPerspectiveCamera ? 1 : 0));
    const ray = uniform(new THREE.Vector3()).onObjectUpdate(({ camera, object }, self) =>
      camera!.getWorldDirection(self.value).applyMatrix3(_matrix3.setFromMatrix4(_matrix.copy(object!.matrixWorld).invert())).normalize()
    );
    const eye = uniform(new THREE.Vector3()).onObjectUpdate(({ camera, object }, self) =>
      self.value.setFromMatrixPosition(camera!.matrixWorld).applyMatrix4(_matrix.copy(object!.matrixWorld).invert())
    );
    const texel = uniform(0).onObjectUpdate(({ camera, object }) => {
      if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) return camera!.userData.spread as number;
      const { left, right } = camera as THREE.OrthographicCamera;
      return (right - left) / MAP_SIZE / object!.matrixWorld.getMaxScaleOnAxis();
    });
    const corner = varyingProperty("vec2", "vCasterCorner");
    const material = new MeshBasicNodeMaterial({ side: THREE.DoubleSide });
    material.positionNode = Fn(() => {
      const index = uint(instanceIndex).mul(BATCH).add(uint(vertexIndex).shiftRight(uint(2))).toVar();
      const v = uint(vertexIndex).bitAnd(uint(3));
      const splat = this.parts.place(reader.loadSplat(index), index).toVar();
      const center = vec3(splat.get("center")).toVar();
      const away = center.sub(eye).toVar();
      const isPoint = perspective.greaterThan(0.5);
      const here = select(isPoint, texel.mul(away.length()), texel);
      const uv = vec2(float(v.bitAnd(uint(1))), float(v.shiftRight(uint(1)))).mul(2).sub(1);
      corner.assign(uv);
      const q = vec4(splat.get("quaternion")).normalize().toVar();
      const s = vec3(splat.get("scales")).toVar();
      // Half a texel at least, or it falls between the map's samples.
      s.assign(sqrt(s.mul(s).add(here.mul(here).mul(0.25))));
      const rotate = (p: TslNode, w: TslNode) => p.add(cross(q.xyz, cross(q.xyz, p).add(p.mul(w))).mul(2));
      const light = select(isPoint, normalize(away), vec3(ray));
      const e = vec3(normalize(rotate(light, q.w.negate()).div(s)) as TslNode).toVar();
      // Two unit vectors perpendicular to e (Duff et al. 2017).
      const sign = select(e.z.greaterThanEqual(0), float(1), float(-1)).toVar();
      const a = float(-1).div(sign.add(e.z)).toVar();
      const b = e.x.mul(e.y).mul(a).toVar();
      const t1 = vec3(sign.mul(e.x).mul(e.x).mul(a).add(1), sign.mul(b), sign.mul(e.x).negate());
      const t2 = vec3(b, sign.add(e.y.mul(e.y).mul(a)), e.y.negate());
      // Out to where the Gaussian's opacity falls to the cut; nothing if it never reaches it.
      const kept = sections.keeps(modelWorldMatrix.mul(vec4(center, 1)).xyz, this.cuts);
      const opacity = clamp(splat.get("opacity"), 0, 1).mul(kept);
      const radius = sqrt(max(log(max(opacity, float(1e-6)).div(CASTER_OPACITY)).mul(2), float(0)));
      const onDisc = t1.mul(uv.x).add(t2.mul(uv.y)).mul(radius);
      // Past the last splat the reader gives zeros: opacity 0, an empty quad.
      return center.add(rotate(s.mul(onDisc), q.w));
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
  sync(source: SplatObject, arrays: GpuArrays, cuts: number): void {
    this.cuts.value = cuts;
    source.parts?.update();
    this.parts.bind(source.parts);
    if (this.arrays !== arrays || this.version !== source.version) {
      this.arrays = arrays;
      this.version = source.version;
      this.reader.bind(arrays);
      this.mesh.geometry.instanceCount = Math.ceil(arrays.count / BATCH);
    }
    if (source.parts) this.mesh.matrix.identity(); // they are placed in the world
    else this.mesh.matrix.copy(source.matrixWorld);
    this.mesh.matrixWorldNeedsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** Which map a light slot reads (SplatReceiver's `kind`); 0: none. */
const SUN = 1;
const POINT = 2;
const SPOT = 3;

/** One light slot's shadow map as the splat shading reads it, at each Gaussian's centre. */
export class SplatReceiver {
  /** What is bound: nothing, a sun's map, a point light's cube or a spot's map. */
  private readonly kind = uniform(0);
  /** The light's share of the light on the scene: what its shadow takes from a baked colour. */
  readonly share = uniform(0);
  /** A sun's or a spot's: world to map coordinates. */
  private readonly matrix = uniform(new THREE.Matrix4());
  /** A sun's map texel, in world units. */
  private readonly texel = uniform(0);
  /** A point or spot light: where it is, its cameras' near and far, and a texel's width at a distance of 1. */
  private readonly origin = uniform(new THREE.Vector3());
  private readonly near = uniform(1);
  private readonly far = uniform(2);
  private readonly spread = uniform(0);
  /** The blur's radius, in texels; 0: a single lookup. */
  private readonly soft = uniform(0);
  private readonly none = new THREE.DepthTexture(1, 1);
  private readonly noSpot = new THREE.DepthTexture(1, 1);
  private readonly noCube = new THREE.CubeDepthTexture(1);
  private readonly map;
  private readonly spotMap;
  private readonly cube;

  /** `slot`: which of the lights it is, of which there is one each. */
  constructor(private readonly slot: number) {
    for (const depth of [this.none, this.noSpot, this.noCube]) depth.compareFunction = THREE.LessEqualCompare;
    // In a target of its own: three takes a loose depth texture for a multisampled one.
    new THREE.RenderTarget(1, 1, { depthTexture: this.none });
    new THREE.RenderTarget(1, 1, { depthTexture: this.noSpot });
    // (three's types predate CubeDepthTexture.)
    new CubeRenderTarget(1).depthTexture = this.noCube as unknown as THREE.DepthTexture;
    this.map = sampleTexture(this.none);
    // A node of its own: a sun's map is loaded texel by texel, a spot's sampled with a comparison.
    this.spotMap = sampleTexture(this.noSpot);
    // A direction of its own: the default one reads the camera, which a compute stage has not.
    this.cube = cubeTexture(this.noCube as unknown as THREE.CubeTexture, vec3(0, 0, 1));
  }

  /** After the maps are drawn, before the splats are shaded. */
  bind(light: LightLayer | undefined): void {
    const three = light?.shining;
    const depth = three?.visible && three.shadow.intensity > 0 ? three.shadow.map?.depthTexture : undefined;
    const kind = !depth ? 0 : three instanceof THREE.DirectionalLight ? SUN : three instanceof THREE.SpotLight ? SPOT : POINT;
    this.kind.value = kind;
    this.map.value = (kind === SUN && depth) || this.none;
    this.spotMap.value = (kind === SPOT && depth) || this.noSpot;
    this.cube.value = (kind === POINT && depth) || (this.noCube as unknown as THREE.CubeTexture);
    if (!light || !three || !kind) return;
    const { shadow } = three;
    this.soft.value = softTexels(light, sizeOf(three));
    if (kind !== POINT) this.matrix.value.copy(shadow.matrix);
    if (kind === SUN) {
      this.texel.value = texelOf(shadow as THREE.DirectionalLightShadow);
    } else {
      this.origin.value.setFromMatrixPosition(three.matrixWorld);
      this.near.value = shadow.camera.near;
      this.far.value = shadow.camera.far;
      this.spread.value = shadow.camera.userData.spread as number;
    }
  }

  /**
   * The light that reaches world point `P`, 0 to 1, looked up `lift` along its normal `N`: `x`
   * what falls on it, `y` what comes through it from behind, fading with the thickness of what is
   * in the way over the world length `glow` (0: opaque, `y` is `x`).
   */
  visibility(P: TslNode, N: TslNode, lift: TslNode, glow: TslNode, webgpu: boolean): TslNode {
    // One in each program: three would keep a function's text for all of them, and it has the names that the first
    // program gave this light's uniforms and maps.
    return Fn((builder: any) => {
      const made = builder.getDataFromNode(this.map, builder.shaderStage, builder.globalCache);
      made.splatShadow ??= this.lookup(webgpu);
      return made.splatShadow(P, N, lift, glow);
    })();
  }

  /** As a function that the shader calls: written out where it is used, inside all that the light shades, three took seconds to build it. */
  private lookup(webgpu: boolean): (...at: TslNode[]) => TslNode {
    const lookup = Fn(([P, N, lift, glow]: any) => {
      const lit = vec2(1).toVar();
      // Where only pass / fail is known, bisect the thickness of what is in the way, over `fade`;
      // then what comes through it.
      const bisect = (passes: (depth: TslNode) => TslNode, ref: TslNode, fade: TslNode, thickness: TslNode) =>
        If(fade.greaterThan(0).and(lit.x.lessThan(1)), () => {
          const part = fade.mul(2).toVar();
          Loop(BISECTIONS, () => {
            const deeper = thickness.add(part).toVar();
            thickness.assign(select(passes(ref.sub(deeper)).lessThan(0.5), deeper, thickness));
            part.mulAssign(0.5);
          });
        });
      const through = (fade: TslNode, thickness: TslNode) =>
        lit.y.assign(select(fade.greaterThan(0), exp(thickness.div(max(fade, float(1e-9))).negate()), lit.x));
      // A soft shadow: what falls on it is the mean of lookups `at` offsets (in texels) on a disc
      // `soft` wide, turned per Gaussian; what comes through stays the centre's.
      const soften = (at: (texels: TslNode) => TslNode) =>
        If(this.soft.greaterThan(0), () => {
          const spin = fract(sin(dot(vec3(P), vec3(12.9898, 78.233, 37.719))).mul(43758.5453)).mul(2 * Math.PI).toVar();
          const sum = float(0).toVar();
          Loop(SOFT_TAPS, ({ i }) => {
            sum.addAssign(at(vogelDiskSample(int(i), int(SOFT_TAPS), spin).mul(this.soft).toVar()));
          });
          lit.x.assign(sum.div(SOFT_TAPS));
        });

      const lifted = vec3(P).add(vec3(N).mul(this.texel.mul(TEXEL_LIFT).add(float(lift).mul(RECEIVER_LIFT))));
      const c = this.matrix.mul(vec4(lifted, 1)).xyz.toVar();
      const off = abs(c.sub(0.5)); // beyond the map's box nothing is known: lit
      If(this.kind.equal(SUN).and(max(off.x, max(off.y, off.z)).lessThan(0.5)), () => {
        const uv = vec2(c.x, c.y.oneMinus());
        const ref = c.z.sub(DEPTH_BIAS).toVar();
        const fade = float(glow).div(this.texel.mul(MAP_SIZE)).toVar(); // the box is as deep as wide
        const thickness = float(0).toVar();
        if (webgpu) {
          // Compute has no comparison sampling in three: the same 2x2 filter by hand.
          const texels = (at: TslNode) => {
            const p = vec2(at).mul(MAP_SIZE).sub(0.5).toVar();
            const base = floor(p).toVar();
            const f = fract(p).toVar();
            const tap = (x: number, y: number) =>
              (this.map.load(ivec2(clamp(base.add(vec2(x, y)), vec2(0), vec2(MAP_SIZE - 1)))) as TslNode).x;
            const depths = vec4(tap(0, 0), tap(1, 0), tap(0, 1), tap(1, 1)).toVar();
            const filtered = (v: TslNode) => mix(mix(v.x, v.y, f.x), mix(v.z, v.w, f.x), f.y);
            return { depths, filtered };
          };
          const { depths, filtered } = texels(uv);
          lit.x.assign(filtered(step(vec4(ref), depths)));
          thickness.assign(filtered(max(vec4(ref).sub(depths), vec4(0))));
          soften((o) => {
            const at = texels(uv.add(vec2(o).div(MAP_SIZE)));
            return at.filtered(step(vec4(ref), at.depths));
          });
        } else {
          // A fragment stage: the GPU compares and filters, but does not tell the depth. Bisect it.
          const passes = (depth: TslNode, o?: TslNode) =>
            this.map.sample(o ? uv.add(vec2(o).div(MAP_SIZE)) : uv).compare(depth) as TslNode;
          lit.x.assign(passes(ref));
          bisect(passes, ref, fade, thickness);
          soften((o) => passes(ref, o));
        }
        through(fade, thickness);
      });

      // A point or spot light: depths are distances along its camera's axis, compared in the map's
      // own (perspective) depth. The 2x2 texels around a lookup are compared and averaged (by
      // textureGatherCompare, the one comparison a compute stage has); a fragment stage filters them itself.
      If(this.kind.greaterThanEqual(POINT), () => {
        const texel = vec3(P).sub(this.origin).length().mul(this.spread);
        const at = vec3(P).add(vec3(N).mul(texel.mul(TEXEL_LIFT).add(float(lift).mul(RECEIVER_LIFT)))).toVar();
        const v = at.sub(this.origin).toVar();
        const compared = (node: TslNode) => (webgpu ? dot(node.gather() as TslNode, vec4(0.25)) : node);
        const depthOf = (depth: TslNode) => viewZToPerspectiveDepth(max(depth, this.near).negate(), this.near, this.far);
        const lookUp = (z: TslNode, passes: (depth: TslNode, o?: TslNode) => TslNode) => {
          const ref = z.mul(1 - DISTANCE_BIAS).toVar();
          lit.x.assign(passes(ref));
          const fade = float(glow).toVar(); // the depth is a distance here
          const thickness = float(0).toVar();
          bisect(passes, ref, fade, thickness);
          soften((o) => passes(ref, o));
          through(fade, thickness);
        };
        If(this.kind.equal(SPOT), () => {
          const clip = this.matrix.mul(vec4(at, 1)).toVar();
          const z = clip.w; // the depth along its axis
          const uv = vec2(clip.x, clip.w.sub(clip.y)).div(clip.w).toVar();
          const edge = abs(uv.sub(0.5));
          If(z.greaterThanEqual(this.near).and(z.lessThanEqual(this.far)).and(max(edge.x, edge.y).lessThan(0.5)), () => {
            lookUp(z, (depth, o) =>
              compared(this.spotMap.sample(o ? uv.add(vec2(o).div(MAP_SIZE)) : uv).compare(depthOf(depth)) as TslNode)
            );
          });
        }).Else(() => {
          const a = abs(v);
          const z = max(a.x, max(a.y, a.z)).toVar(); // the depth a face's camera gives it
          If(z.greaterThanEqual(this.near).and(z.lessThanEqual(this.far)), () => {
            // Offsets across the face: a texel there is z * 2 / CUBE_SIZE wide (Duff et al. 2017's basis).
            const d = normalize(v).toVar();
            const sign = select(d.z.greaterThanEqual(0), float(1), float(-1));
            const k = float(-1).div(sign.add(d.z));
            const b = d.x.mul(d.y).mul(k);
            const t1 = vec3(float(1).add(sign.mul(d.x).mul(d.x).mul(k)), sign.mul(b), sign.mul(d.x).negate());
            const t2 = vec3(b, sign.add(d.y.mul(d.y).mul(k)), d.y.negate());
            const across = (o: TslNode) => v.add(t1.mul(vec2(o).x).add(t2.mul(vec2(o).y)).mul(z.mul(2 / CUBE_SIZE)));
            lookUp(z, (depth, o) => compared(this.cube.sample(o ? across(o) : v).compare(depthOf(depth)) as TslNode));
          });
        });
      });
      return lit;
    });
    const input = (name: string, type: string) => ({ name, type });
    return (lookup as any).setLayout({
      name: `splatShadow${this.slot}`, type: "vec2", inputs: [input("P", "vec3"), input("N", "vec3"), input("lift", "float"), input("glow", "float")],
    });
  }
}
