// Unified scene lighting: owns the built-in Studio lights (world-space hemisphere + key
// directional) and syncs every visible LightLayer (up to MAX_LIGHTS) to both its three.js
// PointLight (for meshes and splat ellipsoids) and the GPU relighting shader for material
// splats (PLYs carrying roughness/metallic beside nx ny nz, plus optional subsurface `sss`).
//
// Each material splat's colour is computed on the GPU from its normal and material as Radix
// projects it, every frame, so moving a light or the camera needs no re-upload and no re-sort.
// The shading is per Gaussian (not per pixel), as are the shadows it receives (shadows.ts).
import * as THREE from "three";
import {
  Fn, If, abs, clamp, cross, dot, exp2, float, floor, fract, log2, max, min, mix, normalize, reflect, select,
  smoothstep, sqrt, sRGBTransferEOTF, step, texture as sampleTexture, uniform, vec2, vec3, vec4,
} from "three/tsl";
import { GpuArrayReader, GpuSplatReader, GpuSplats } from "@sparkjsdev/radix";
import type { GpuArrays, SplatGenerator, SplatGeneratorContext, SplatNode, StoredSplats, TslNode } from "@sparkjsdev/radix";
import type { ToneMappingMode } from "../shared/messages";
import type { LightLayer } from "./lightLayer";
import { PlacedParts } from "./splatParts";
import { PER_SPLAT, type SplatObject } from "./splats";
import { BY_VALUE, type DataColors } from "./dataColors";
import type { Sections } from "./sections";
import { SplatReceiver, glowLength } from "./shadows";

/** The subsurface term: its tint (what is left of white light scattered back out), strength
 *  and wrap, as BananaGauss's reference shading (tools/preview.py there) has them. */
const SUBSURFACE_TINT = [1, 0.68, 0.44] as const;
const SUBSURFACE_STRENGTH = 0.24;
const SUBSURFACE_WRAP = 0.5;

/** Built-in Studio rig: matches the viewer's v2.0.2 mesh lighting exactly. */
export const STUDIO_HEMI_SKY = 0xffffff;
export const STUDIO_HEMI_GROUND = 0x333344;
export const STUDIO_HEMI_INTENSITY = 1.5;
export const STUDIO_KEY_COLOR = 0xffffff;
export const STUDIO_KEY_INTENSITY = 2.0;
export const STUDIO_KEY_POSITION = [1, 2, 1] as const;

/** Default scene-wide ambient strength (matches Three's v2.0.2 environmentIntensity). */
export const DEFAULT_AMBIENT = 0.6;

/** Available scene tone-mapping modes, in Display UI order. */
export const TONE_MAPPING_MODES: readonly ToneMappingMode[] = ["none", "aces", "agx", "neutral"];
export const DEFAULT_TONE_MAPPING: ToneMappingMode = "none";

/** Map our public ToneMappingMode string to three.js's ToneMapping enum. */
export function threeToneMapping(mode: ToneMappingMode, exposure = 0): THREE.ToneMapping {
  return {
    none: exposure === 0 ? THREE.NoToneMapping : THREE.LinearToneMapping, // the first knows no exposure
    aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping,
  }[mode];
}

/** CubeUV dimensions matching Three.js PMREMGenerator (`_generateCubeUVSize`). */
export function cubeUvParams(imageHeight: number): { texelWidth: number; texelHeight: number; maxMip: number } {
  const maxMip = Math.log2(imageHeight) - 2;
  const texelHeight = 1 / imageHeight;
  const texelWidth = 1 / (3 * Math.max(Math.pow(2, maxMip), 7 * 16));
  return { texelWidth, texelHeight, maxMip };
}

/** 1x1 black placeholder texture used before Viewer.initRenderer builds the PMREM. */
function emptyEnvTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

/** Lights the shader takes at once; the scene's first visible ones that shine. */
export const MAX_LIGHTS = 4;

/**
 * Three.js PointLight intensity (decay = 2) that matches the splat shader's irradiance at
 * distance d: both deliver E = π · intensity · (reach / d²), so at the scene centre (d² = reach)
 * a white Lambert surface facing the light reflects its albedo (E / π = intensity).
 */
export function pointLightIntensity(intensity: number, reach: number): number {
  return intensity * Math.PI * reach;
}

/**
 * Three.js DirectionalLight intensity that matches the splat shader's irradiance: both deliver
 * E = π · intensity, so a white Lambert surface facing the sun reflects its albedo (E / π = intensity)
 * and toggling a light between Point and Directional keeps identical brightness at the scene centre.
 */
export function directionalLightIntensity(intensity: number): number {
  return intensity * Math.PI;
}

/** One scene light (point, directional or spot) as the splat shader reads it: in the three.js world. */
class LightUniforms {
  readonly on = uniform(0);
  /** 0 = point or spot light (`position` is world pos), 1 = directional sun (`position` is unit L toward light). */
  readonly directional = uniform(0);
  readonly position = uniform(new THREE.Vector3());
  /** A spot light's: 1, the unit vector toward it along its axis, and the cosines of its cone and of
   *  where its edge begins (three's SpotLight `angle` and `penumbra`). */
  readonly spot = uniform(0);
  readonly axis = uniform(new THREE.Vector3());
  readonly coneCos = uniform(0);
  readonly penumbraCos = uniform(0);
  /** Colour x intensity, linear RGB. */
  readonly radiance = uniform(new THREE.Vector3());
  /** Point light's squared distance to the scene's centre: intensity is what falls there. */
  readonly reach = uniform(1);
  /** Its shadow, where it casts one. */
  readonly shadow: SplatReceiver;

  constructor(slot: number) {
    this.shadow = new SplatReceiver(slot);
  }
}

/** A Gaussian's extent (σ) along the world direction `N`, in world units. */
const extentAlong = (splat: SplatNode, N: TslNode, toWorld: TslNode): TslNode => {
  const q = normalize(vec4(splat.get("quaternion")));
  const s = vec3(splat.get("scales"));
  const along = (axis: TslNode) => {
    const turned = axis.add(cross(q.xyz, cross(q.xyz, axis).add(axis.mul(q.w))).mul(2));
    return dot(toWorld.mul(vec4(turned, 0)).xyz, N);
  };
  return s.mul(vec3(along(vec3(1, 0, 0)), along(vec3(0, 1, 0)), along(vec3(0, 0, 1)))).length();
};

/** The Studio rig's light on an average surface, in a light item's intensity units. */
const STUDIO_SHARE = 0.7;

export type LitSplatData = StoredSplats & { object: SplatObject };

export class SceneLighting {
  /** Built-in Studio lights in world space (added directly to `scene`, not `root`). */
  readonly studioGroup = new THREE.Group();
  readonly hemisphere: THREE.HemisphereLight;
  readonly key: THREE.DirectionalLight;

  readonly lights = Array.from({ length: MAX_LIGHTS }, (_, slot) => new LightUniforms(slot));
  readonly studioOn = uniform(0);
  readonly shadedOn = uniform(0);
  /** Scene-wide ambient strength (mirrors scene.environmentIntensity for meshes). */
  readonly ambientUniform = uniform(DEFAULT_AMBIENT);
  /** Per-object diffuse wrap (translucency), bound before each lit splat object's projection. */
  readonly objectWrap = uniform(0);
  /** The world length over which light through the object fades (shadows.ts). */
  readonly objectGlow = uniform(0);
  /** Its roughness and metalness (SplatObject): factors on a material PLY's own, else the values. */
  readonly objectRoughness = uniform(1);
  readonly objectMetalness = uniform(0);
  /** What it is coloured by (DataColors.settingOf). */
  readonly objectPaint = uniform(new THREE.Vector4());
  /** Each splat's value (carry.ts); a material's subsurface weight while it is not coloured by one. */
  private readonly numbers = new GpuArrayReader(PER_SPLAT);
  /** What of it moves on its own. */
  private readonly parts = new PlacedParts();
  /** The sections that cut it (sections.ts), as bits. */
  private readonly objectCuts = uniform(0, "int");
  /** PMREM environment map shared with meshes (set once Viewer.initRenderer builds it). */
  private readonly envTexNode = sampleTexture(emptyEnvTexture());
  private readonly envOn = uniform(0);
  private readonly envTexelWidth = uniform(1);
  private readonly envTexelHeight = uniform(1);
  private readonly envMaxMip = uniform(4);
  private readonly envMaxSize = uniform(16);
  /** cos/sin of environment yaw rotation (matching Three's materialEnvRotation = R_y(-yaw)). */
  private readonly envYawCos = uniform(1);
  private readonly envYawSin = uniform(0);

  /** Lit splats' source (material PLYs): one program for every native material object. */
  readonly generator: SplatGenerator<LitSplatData>;
  /** Opt-in relit source for plain packed 3DGS: derives normal from each Gaussian's thinnest axis. */
  readonly packedGenerator: SplatGenerator<LitSplatData>;
  /** Plain 3DGS while a light casts shadows, or a section cuts, and of what moves in parts: its baked colours dimmed where a light is blocked. */
  readonly bakedGenerator: SplatGenerator<LitSplatData>;

  /** The renderer's backend, set before any splat is shaded. */
  webgpu = false;
  private _studio = false;
  private _shaded = false;
  private _ambient = DEFAULT_AMBIENT;
  private _toneMapping: ToneMappingMode = DEFAULT_TONE_MAPPING;
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();

  constructor(private readonly sections: Sections, private readonly data: DataColors) {
    this.hemisphere = new THREE.HemisphereLight(STUDIO_HEMI_SKY, STUDIO_HEMI_GROUND, STUDIO_HEMI_INTENSITY);
    this.key = new THREE.DirectionalLight(STUDIO_KEY_COLOR, STUDIO_KEY_INTENSITY);
    this.key.position.set(...STUDIO_KEY_POSITION);
    this.studioGroup.add(this.hemisphere, this.key);
    this.setStudio(this._studio);

    const reader = GpuSplatReader.for("extSplats");
    this.generator = {
      generateSplat: (index, context) => {
        const splat = reader.loadSplat(index);
        const rgb = this.shade(
          splat,
          () => {
            const pbr = reader.loadPbr(index);
            return {
              normal: pbr.get("normal"),
              roughness: pbr.get("roughness").mul(this.objectRoughness),
              metallic: pbr.get("metallic").mul(this.objectMetalness),
              sss: this.numbers.load("value", index),
            };
          },
          context!,
          false
        );
        return GpuSplats.Splat(
          splat.get("center"),
          splat.get("scales"),
          splat.get("quaternion"),
          this.painted(rgb, splat, index, () => reader.loadPbr(index).get("normal"), context!),
          this.shownOf(splat, context!),
          splat.get("index")
        );
      },
      bind: ({ splats, object }) => {
        reader.bind(splats);
        this.bindObject(object, splats, 1);
      },
    };

    const packedReader = GpuSplatReader.for("packedSplats");
    this.packedGenerator = {
      generateSplat: (index, context) => {
        const splat = this.parts.place(packedReader.loadSplat(index), index);
        const rgb = this.shade(
          splat,
          () => ({
            normal: GpuSplats.normalOf(splat),
            roughness: this.objectRoughness,
            metallic: this.objectMetalness,
            sss: float(0),
          }),
          context!,
          true
        );
        return GpuSplats.Splat(
          splat.get("center"),
          splat.get("scales"),
          splat.get("quaternion"),
          this.painted(rgb, splat, index, () => GpuSplats.normalOf(splat), context!),
          this.shownOf(splat, context!),
          splat.get("index")
        );
      },
      bind: ({ splats, object }) => {
        packedReader.bind(splats, "splats");
        this.bindObject(object, splats, 0);
      },
    };

    const bakedReader = GpuSplatReader.for("packedSplats");
    this.bakedGenerator = {
      generateSplat: (index, context) => {
        const splat = this.parts.place(bakedReader.loadSplat(index), index);
        return GpuSplats.Splat(
          splat.get("center"),
          splat.get("scales"),
          splat.get("quaternion"),
          this.painted(this.shadowed(splat, context!), splat, index, () => GpuSplats.normalOf(splat), context!),
          this.shownOf(splat, context!),
          splat.get("index")
        );
      },
      bind: ({ splats, object }) => {
        bakedReader.bind(splats, "splats");
        this.bindShown(object, splats);
      },
    };
  }

  /** What of an object is drawn, and in which colours. */
  private bindShown(object: SplatObject, splats: GpuArrays): void {
    this.parts.bind(object.parts);
    this.objectCuts.value = this.sections.bitsOf(object);
    this.objectPaint.value.copy(this.data.settingOf(object));
    const numbers = this.objectPaint.value.x === BY_VALUE ? "values" : "subsurface";
    this.numbers.bind(splats, numbers in splats.bundles ? numbers : undefined); // none: they read as 0
  }

  /** What a lit or relit object is shaded with, before its projection. */
  private bindObject(object: SplatObject, splats: GpuArrays, metalness: number): void {
    this.bindShown(object, splats);
    this.objectWrap.value = object.wrap;
    this.objectGlow.value = glowLength(object);
    this.objectRoughness.value = object.roughness ?? 1;
    this.objectMetalness.value = object.metalness ?? metalness;
  }

  get studio(): boolean {
    return this._studio;
  }

  setStudio(on: boolean): void {
    this._studio = on;
    this.hemisphere.visible = on;
    this.key.visible = on;
    this.studioOn.value = on ? 1 : 0;
  }

  get shaded(): boolean {
    return this._shaded;
  }

  setShaded(on: boolean): void {
    this._shaded = on;
    this.shadedOn.value = on ? 1 : 0;
  }

  get ambient(): number {
    return this._ambient;
  }

  setAmbient(value: number): void {
    this._ambient = Math.max(0, value);
    this.ambientUniform.value = this._ambient;
  }

  get toneMapping(): ToneMappingMode {
    return this._toneMapping;
  }

  /** In stops: 0 as it is. */
  exposure = 0;

  setToneMapping(mode: ToneMappingMode): void {
    if (TONE_MAPPING_MODES.includes(mode)) this._toneMapping = mode;
  }

  /** Have `renderer` map what is lit to colours of the screen so. */
  tone(renderer: { toneMapping: THREE.ToneMapping; toneMappingExposure: number }): void {
    renderer.toneMapping = threeToneMapping(this._toneMapping, this.exposure);
    renderer.toneMappingExposure = 2 ** this.exposure;
  }

  /** Set the environment yaw rotation in radians (matches Three's `scene.environmentRotation.y`). */
  setEnvironmentRotation(radians: number): void {
    this.envYawCos.value = Math.cos(radians);
    this.envYawSin.value = Math.sin(radians);
  }

  /** Bind the scene's PMREM environment texture (the same one meshes reflect) to material splats. */
  setEnvironment(env: THREE.Texture | null): void {
    if (!env) {
      this.envOn.value = 0;
      return;
    }
    const image = env.image as { height?: number } | undefined;
    const height = image?.height ?? 256;
    const { texelWidth, texelHeight, maxMip } = cubeUvParams(height);
    this.envTexNode.value = env;
    this.envTexelWidth.value = texelWidth;
    this.envTexelHeight.value = texelHeight;
    this.envMaxMip.value = maxMip;
    this.envMaxSize.value = Math.pow(2, maxMip);
    this.envOn.value = 1;
  }

  /** Sync every LightLayer's marker, three.js lights, and the splat shader's uniforms, for a pane
   *  the lights `here` are in. */
  update(layers: readonly LightLayer[], center: THREE.Vector3, live: boolean, here: (light: LightLayer) => boolean = () => true): void {
    let active = 0;
    for (const light of layers) {
      light.showMarker(live && here(light));
      const shining = light.shining;
      if (light.visible && !here(light)) {
        // At no strength rather than off: another set of lights would have three build every lit
        // mesh's shader again, each pane of each frame.
        for (const three of light.threeLights) three.visible = three === shining;
        shining.intensity = 0;
        continue;
      }
      if (!light.visible || active >= MAX_LIGHTS) {
        for (const three of light.threeLights) three.visible = false;
        continue;
      }
      const u = this.lights[active++];
      u.on.value = 1;
      const { kind, color, intensity, angle, penumbra } = light.settings;
      this.tmpColor.setHex(color);
      u.radiance.value.set(this.tmpColor.r, this.tmpColor.g, this.tmpColor.b).multiplyScalar(intensity);
      for (const three of light.threeLights) three.visible = three === shining;
      shining.color.setHex(color);

      if (kind === "directional") {
        shining.intensity = directionalLightIntensity(intensity);
        u.directional.value = 1;
        light.worldDirectionToward(u.position.value);
        u.reach.value = 1;
        u.spot.value = 0;
      } else {
        light.object.updateWorldMatrix(true, false);
        this.tmpPos.setFromMatrixPosition(light.object.matrixWorld);
        // From where it was put: one the timeline moves is dimmer further away, not turned up to match.
        const reach = Math.max((light.home ?? this.tmpPos).distanceToSquared(center), 1e-12);
        // A spot is a point light's cone: the same intensity along its axis.
        shining.intensity = pointLightIntensity(intensity, reach);
        u.directional.value = 0;
        u.position.value.copy(this.tmpPos);
        u.reach.value = reach;
        u.spot.value = kind === "spot" ? 1 : 0;
        if (kind === "spot") {
          light.worldDirectionToward(u.axis.value);
          const cone = THREE.MathUtils.degToRad(angle);
          u.coneCos.value = Math.cos(cone);
          u.penumbraCos.value = Math.cos(cone * (1 - penumbra));
        }
      }
    }
    for (let i = active; i < MAX_LIGHTS; i++) {
      this.lights[i].on.value = 0;
    }
  }

  /** Point each slot at its light's shadow map, after the maps are drawn. `layers`: those of `update` in the pane. */
  bindShadows(layers: readonly LightLayer[]): void {
    const shining = layers.filter((l) => l.visible).slice(0, MAX_LIGHTS);
    const total = this._ambient + (this._studio ? STUDIO_SHARE : 0) + shining.reduce((sum, l) => sum + l.settings.intensity, 0);
    this.lights.forEach((u, i) => {
      u.shadow.bind(shining[i]);
      u.shadow.share.value = total > 0 ? (shining[i]?.settings.intensity ?? 0) / total : 0;
    });
  }

  /** A splat's opacity: nothing where a section hides its centre. */
  private shownOf(splat: SplatNode, context: SplatGeneratorContext): TslNode {
    const at = context.objectToWorld.mul(vec4(splat.get("center"), 1)).xyz;
    return float(splat.get("opacity")).mul(this.sections.keeps(at, this.objectCuts));
  }

  /** `rgb`, or the colour of the data that the object is coloured by. The thinnest axis has no sign: it is turned to the viewer. */
  private painted(rgb: TslNode, splat: SplatNode, index: TslNode, normalOf: () => TslNode, context: SplatGeneratorContext): TslNode {
    return Fn(() => {
      const out = vec3(rgb).toVar();
      If(this.objectPaint.x.greaterThan(0.5), () => {
        const toWorld = context.objectToWorld, center = splat.get("center");
        const own = vec3(normalOf()).toVar(); // a file may leave them at zero
        const n = normalize(vec3(toWorld.mul(vec4(select(dot(own, own).lessThan(1e-12), GpuSplats.normalOf(splat), own), 0)).xyz)).toVar();
        const toEye = toWorld.mul(vec4(vec3(context.viewOrigin).sub(center), 0)).xyz;
        out.assign(this.data.color(toWorld.mul(vec4(center, 1)).xyz, select(dot(n, toEye).lessThan(0), n.negate(), n), this.numbers.load("value", index), this.objectPaint));
      });
      return out;
    })();
  }

  /** A baked colour under the lights' shadows: dimmed, in linear light, by the share each one blocks. */
  private shadowed(splat: SplatNode, context: SplatGeneratorContext): TslNode {
    return Fn(() => {
      const toWorld = context.objectToWorld;
      const P = toWorld.mul(vec4(splat.get("center"), 1)).xyz.toVar();
      const n = normalize(vec3(toWorld.mul(vec4(GpuSplats.normalOf(splat), 0)).xyz)).toVar();
      const lift = extentAlong(splat, n, toWorld).toVar();
      const left = float(1).toVar();
      for (const { shadow, position, directional } of this.lights) {
        // The thinnest axis has no sign: take the side the light is on.
        const L = select(directional.greaterThan(0.5), position, vec3(position).sub(P));
        const N = select(dot(n, L).lessThan(0), n.negate(), n);
        const reach = shadow.visibility(P, N, lift, float(0), this.webgpu).x;
        left.subAssign(float(reach).oneMinus().mul(shadow.share));
      }
      return vec3(splat.get("rgb")).mul(max(left, float(0)).pow(1 / 2.2));
    })();
  }

  /** The splat's colour under the Studio rig and point lights, shaded in world space. */
  private shade(
    splat: SplatNode,
    loadSurface: () => { normal: TslNode; roughness: TslNode; metallic: TslNode; sss: TslNode },
    context: SplatGeneratorContext,
    faceViewer: boolean
  ) {
    return Fn(() => {
      const outRgb = vec3(splat.get("rgb")).toVar();
      // Warp-uniform branch: when Shaded is off (Shift+S), skip PBR reads and all shading.
      If(this.shadedOn.greaterThan(0.5), () => {
        const toWorld = context.objectToWorld;
        const surf = loadSurface();
        const normal = toWorld.mul(vec4(surf.normal, 0)).xyz;
        // Degenerate zero-normal splats keep their raw file colours.
        If(dot(normal, normal).greaterThan(1e-12), () => {
          const P = toWorld.mul(vec4(splat.get("center"), 1)).xyz.toVar();
          const eye = toWorld.mul(vec4(context.viewOrigin, 1)).xyz;
          const nRaw = normalize(vec3(normal));
          const toEye = vec3(eye.sub(P));
          const V = toEye.div(sqrt(max(dot(toEye, toEye), float(1e-12)))).toVar();
          // Plain 3DGS thinnest-axis normals have a ± sign ambiguity: orient toward the viewer.
          const N = (faceViewer ? select(dot(nRaw, V).lessThan(0), nRaw.negate(), nRaw) : nRaw).toVar();
          const ndv = max(dot(N, V), float(1e-3)).toVar();
          const albedo = (sRGBTransferEOTF(max(splat.get("rgb"), vec3(0))) as unknown as ReturnType<typeof vec3>).toVar();
          const metallic = surf.metallic.toVar();
          const oneMinusMetallic = float(1).sub(metallic).toVar();
          const rough = max(surf.roughness, float(0.04)).toVar();
          const rough2 = rough.mul(rough);
          const a2 = rough2.mul(rough2).toVar();
          const rPlus1 = rough.add(1);
          const k = rPlus1.mul(rPlus1).div(8).toVar();
          const oneMinusK = float(1).sub(k).toVar();
          const gV = ndv.div(ndv.mul(oneMinusK).add(k)).toVar();
          const invPi = float(1 / Math.PI);
          const F0 = mix(vec3(0.04), albedo, metallic).toVar();
          const oneMinusF0 = vec3(1).sub(F0).toVar();
          const diffuseBase = oneMinusMetallic.mul(albedo).mul(invPi).toVar();
          // a metal lets no light in
          const sss = surf.sss;
          const scattered = albedo.mul(vec3(...SUBSURFACE_TINT)).mul(SUBSURFACE_STRENGTH).mul(sss).mul(oneMinusMetallic).mul(invPi).toVar();

          // Shared GGX + Lambert direct light evaluation for a given light direction L, irradiance E, and diffuse wrap.
          // `reach`: the share of it that arrives on the surface (x) and through it (y).
          const evalDirect = (L: TslNode, irradiance: TslNode, wrap: TslNode, reach: TslNode = vec2(1)) => {
            const hv = vec3(L).add(V);
            const H = hv.div(sqrt(max(dot(hv, hv), float(1e-12))));
            const ndlRaw = dot(N, L);
            const ndl = max(ndlRaw, float(0));
            const ndlWrap = max(ndlRaw.add(wrap).div(wrap.add(1)), float(0));
            const ndh = max(dot(N, H), float(0));
            const vdh = clamp(dot(V, H), 0, 1);
            const denom = ndh.mul(ndh).mul(a2.sub(1)).add(1);
            const D = a2.div(denom.mul(denom).mul(Math.PI));
            const G = ndl.div(ndl.mul(oneMinusK).add(k)).mul(gV);
            const omv = float(1).sub(vdh);
            const omv2 = omv.mul(omv);
            const F = F0.add(oneMinusF0.mul(omv2.mul(omv2).mul(omv)));
            const specular = F.mul(D.mul(G).div(max(ndl, float(1e-3)).mul(ndv).mul(4)));
            const diffuse = vec3(1).sub(F).mul(diffuseBase);
            const glow = max(ndlRaw.add(SUBSURFACE_WRAP), float(0)).div(1 + SUBSURFACE_WRAP);
            // What wrap adds to Lambert came through the surface, as the subsurface glow did.
            const through = diffuse.mul(ndlWrap.sub(ndl)).add(scattered.mul(glow));
            return diffuse.add(specular).mul(ndl).mul(reach.x).add(through.mul(reach.y)).mul(irradiance);
          };

          const lit = vec3(0).toVar();

          // Studio lights (world space): warp-uniform branch skips all studio ALU when off.
          If(this.studioOn.greaterThan(0.5), () => {
            const sky = new THREE.Color(STUDIO_HEMI_SKY);
            const ground = new THREE.Color(STUDIO_HEMI_GROUND);
            const keyCol = new THREE.Color(STUDIO_KEY_COLOR);
            const keyDir = new THREE.Vector3(...STUDIO_KEY_POSITION).normalize();
            const hemiWeight = N.y.mul(0.5).add(0.5);
            const hemiIrradiance = mix(vec3(ground.r, ground.g, ground.b), vec3(sky.r, sky.g, sky.b), hemiWeight).mul(STUDIO_HEMI_INTENSITY);
            const studioHemi = diffuseBase.mul(hemiIrradiance);
            const studioKey = evalDirect(
              vec3(keyDir.x, keyDir.y, keyDir.z),
              vec3(keyCol.r, keyCol.g, keyCol.b).mul(STUDIO_KEY_INTENSITY),
              this.objectWrap
            );
            lit.addAssign(studioHemi.add(studioKey));
          });

          // Environment lighting (PMREM IBL, matching Three's MeshStandardMaterial).
          // Warp-uniform branch skips all 3 PMREM texture fetches when ambient == 0 or no env.
          If(this.ambientUniform.greaterThan(0).and(this.envOn.greaterThan(0.5)), () => {
            // Uses explicit LOD 0 (`sample(uv).level(0)`) so it is legal in WebGPU compute shaders
            // as well as WebGL2, and Karis's analytic DFG approximation (no LUT texture fetch).
            const sampleCubeUvMip = (dir: ReturnType<typeof vec3>, mipRaw: TslNode) => {
              const ad = abs(dir);
              const xDom = ad.x.greaterThan(ad.z).and(ad.x.greaterThan(ad.y));
              const zDom = ad.x.greaterThan(ad.z).not().and(ad.z.greaterThan(ad.y));
              const faceX = select(dir.x.greaterThan(0), float(0), float(3));
              const faceY = select(dir.y.greaterThan(0), float(1), float(4));
              const faceZ = select(dir.z.greaterThan(0), float(2), float(5));
              const face = select(xDom, faceX, select(zDom, faceZ, faceY));

              const ax = max(ad.x, float(1e-6));
              const ay = max(ad.y, float(1e-6));
              const az = max(ad.z, float(1e-6));
              const uvX = select(dir.x.greaterThan(0), vec2(dir.z, dir.y), vec2(dir.z.negate(), dir.y)).div(ax);
              const uvY = select(dir.y.greaterThan(0), vec2(dir.x.negate(), dir.z.negate()), vec2(dir.x.negate(), dir.z)).div(ay);
              const uvZ = select(dir.z.greaterThan(0), vec2(dir.x.negate(), dir.y), vec2(dir.x, dir.y)).div(az);
              const faceUv = select(xDom, uvX, select(zDom, uvZ, uvY)).add(1).mul(0.5);

              const filterInt = max(float(4).sub(mipRaw), float(0));
              const mipInt = max(mipRaw, float(4));
              const faceSize = exp2(mipInt);
              const isBottom = face.greaterThan(2.5);
              const col = select(isBottom, face.sub(3), face);
              const uPix = faceUv.x.mul(faceSize.sub(2)).add(1).add(col.mul(faceSize)).add(filterInt.mul(48));
              const vPix = faceUv.y.mul(faceSize.sub(2)).add(1)
                .add(select(isBottom, faceSize, float(0)))
                .add(this.envMaxSize.sub(faceSize).mul(4));
              return this.envTexNode.sample(vec2(uPix.mul(this.envTexelWidth), vPix.mul(this.envTexelHeight))).level(float(0)).rgb;
            };

            const samplePmrem = (dirWorld: TslNode, rIn: TslNode) => {
              // PMREMGenerator renders into a render target with inverted Y; rotate by R_y(-yaw)
              // to match Three's `materialEnvRotation.mul(vec3(x, -y, z))` in PMREMNode.js.
              const dw = vec3(dirWorld);
              const d = vec3(
                dw.x.mul(this.envYawCos).sub(dw.z.mul(this.envYawSin)),
                dw.y.negate(),
                dw.x.mul(this.envYawSin).add(dw.z.mul(this.envYawCos))
              );
              // Three.js roughnessToMip piecewise curve.
              const mip0 = float(1.0).sub(rIn).mul(5.0).add(-2.0); // [0.8, 1.0] -> [-1, -2]
              const mip1 = float(0.8).sub(rIn).mul(7.5).add(-1.0); // [0.4, 0.8] -> [2, -1]
              const mip2 = float(0.4).sub(rIn).div(0.095).add(2.0); // [0.305, 0.4] -> [3, 2]
              const mip3 = float(0.305).sub(rIn).div(0.095).add(3.0); // [0.21, 0.305] -> [4, 3]
              const mip4 = log2(max(rIn.mul(1.16), float(1e-4))).mul(-2.0);
              const mipRaw = select(
                rIn.greaterThanEqual(0.8), mip0,
                select(rIn.greaterThanEqual(0.4), mip1,
                  select(rIn.greaterThanEqual(0.305), mip2,
                    select(rIn.greaterThanEqual(0.21), mip3, mip4)))
              );
              const mip = clamp(mipRaw, float(-2), this.envMaxMip);
              const mipInt = floor(mip);
              const mipF = fract(mip);
              const c0 = sampleCubeUvMip(d, mipInt);
              const c1 = sampleCubeUvMip(d, mipInt.add(1));
              return mix(c0, c1, mipF);
            };

            // Reflection direction blended toward N by roughness^4 (matching Three's createRadianceContext).
            const rRaw = vec3(mix(reflect(V.negate(), N), N, a2));
            const R = rRaw.div(sqrt(max(dot(rRaw, rRaw), float(1e-12))));
            const envSpec = samplePmrem(R, rough);
            // roughness = 1.0 maps directly to mip = -2 (mipF = 0): single texture fetch.
            const envDiffDir = vec3(
              N.x.mul(this.envYawCos).sub(N.z.mul(this.envYawSin)),
              N.y.negate(),
              N.x.mul(this.envYawSin).add(N.z.mul(this.envYawCos))
            );
            const envDiff = sampleCubeUvMip(envDiffDir, float(-2));
            // Karis analytic DFG + multiscattering energy conservation (matching Three's PhysicalLightingModel).
            const dfgR = rough.mul(vec4(-1, -0.0275, -0.572, 0.022)).add(vec4(1, 0.0425, 1.04, -0.04));
            const a004 = min(dfgR.x.mul(dfgR.x), exp2(ndv.mul(-9.28))).mul(dfgR.x).add(dfgR.y);
            const fab = vec2(-1.04, 1.04).mul(a004).add(dfgR.zw);
            const fssEss = F0.mul(fab.x).add(fab.y);
            const ess = fab.x.add(fab.y);
            const ems = float(1).sub(ess);
            const favg = F0.add(oneMinusF0.div(21));
            const fms = fssEss.mul(favg).div(max(vec3(1).sub(favg.mul(ems)), vec3(1e-4)));
            const totalSpec = fssEss.add(fms.mul(ems)).mul(envSpec);
            const kD = max(vec3(1).sub(fssEss).sub(fms.mul(ems)), vec3(0)).mul(oneMinusMetallic).mul(albedo);
            lit.addAssign(totalSpec.add(kD.mul(envDiff)).mul(this.ambientUniform));
          });

          // Scene light items: point and spot lights (E = π · radiance · reach / d², a spot's times its
          // cone) and directional sun lights
          // (E = π · radiance along unit vector L stored in light.position). Each slot uses warp-uniform
          // branches so unused slots and inactive light kinds execute zero ALU.
          const lift = extentAlong(splat, N, toWorld).toVar();
          const glowDepth = select(this.objectWrap.greaterThan(0).or(sss.greaterThan(0)), this.objectGlow, float(0));
          for (const light of this.lights) {
            If(light.on.greaterThan(0.5), () => {
              // Branch-free point/directional select: a directional light stores unit L in
              // `position` and has no falloff; a point light derives L and reach / d² from P.
              const isDir = light.directional.greaterThan(0.5);
              const toLight = vec3(light.position.sub(P));
              const d2 = max(dot(toLight, toLight), float(1e-12));
              const L = select(isDir, vec3(light.position), toLight.div(sqrt(d2)));
              // A spot's cone fades out over its edge, as three's SpotLight does.
              const cone = select(
                light.spot.greaterThan(0.5),
                smoothstep(light.coneCos, light.penumbraCos, dot(L, light.axis)),
                float(1)
              );
              const falloff = select(isDir, float(1), light.reach.div(d2).mul(cone));
              const irradiance = light.radiance.mul(falloff).mul(Math.PI);
              const reach = light.shadow.visibility(P, N, lift, glowDepth, this.webgpu).toVar();
              lit.addAssign(evalDirect(L, irradiance, this.objectWrap, reach));
            });
          }

          // Encode linear HDR radiance with unclamped NaN-safe sRGB OETF so Radix's draw-pass
          // sRGB EOTF recovers exact linear HDR into Three's framebuffer, where renderer.toneMapping
          // runs identically across meshes and material splats. Clamping the pow() base >= 0.0031308
          // avoids pow(0, 0.41666) -> NaN on WGSL/SPIR-V/NVIDIA when ambient == 0 and lit == 0.
          const c = max(lit, vec3(0));
          const srgbHi = max(c, vec3(0.0031308)).pow(0.41666).mul(1.055).sub(0.055);
          const srgbLo = c.mul(12.92);
          outRgb.assign(mix(srgbLo, srgbHi, step(0.0031308, c)));
        });
      });
      return outRgb;
    })();
  }
}
