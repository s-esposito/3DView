// Relighting: the scene's point lights (lightLayer.ts) on the splats whose file carries a
// material (a normal, roughness and metallic per Gaussian: Radix's "ext" layout, which its PLY
// reader fills from `nx ny nz`, `roughness`, `metallic`; and a subsurface weight, `sss`, in a
// bundle of ours, splats.ts). Each such splat's colour is computed on the GPU from its own
// normal and material as it is projected, every frame, so moving a light or the camera needs
// no re-upload and no re-sort. The file's colour is the albedo.
//
// The shading is per Gaussian (not per pixel): right for small Gaussians, faceted for large
// ones. No shadows. Per light: GGX specular + Lambert diffuse with Fresnel-Schlick, the diffuse
// optionally wrapped past the terminator (translucency), a warm wrapped term on the subsurface
// weight (light coming back out of marble, wax, skin), and an ambient share; summed, then
// ACES tone mapping. With no light shining, lit splats show their file's colours.
import * as THREE from "three";
import { clamp, dot, float, length, max, mix, normalize, pow, select, sqrt, uniform, vec3, vec4 } from "three/tsl";
import { GpuArrayReader, GpuSplatReader, GpuSplats } from "@sparkjsdev/radix";
import type { SplatGenerator, SplatGeneratorContext, SplatNode, PbrNode, StoredSplats, TslNode } from "@sparkjsdev/radix";
import { SUBSURFACE } from "./splats";

/** The subsurface term: its tint (what is left of white light scattered back out), strength
 *  and wrap, as BananaGauss's reference shading (tools/preview.py there) has them. */
const SUBSURFACE_TINT = [1, 0.68, 0.44] as const;
const SUBSURFACE_STRENGTH = 0.24;
const SUBSURFACE_WRAP = 0.5;

/** Lights the shader takes at once; the scene's first ones that shine. */
export const MAX_LIGHTS = 4;

/** One light as the shader reads it: in the three.js world. */
class LightUniforms {
  readonly on = uniform(0);
  readonly position = uniform(new THREE.Vector3());
  /** Colour x intensity, linear RGB. */
  readonly radiance = uniform(new THREE.Vector3());
  /** Its squared distance to the scene's centre: the intensity is what falls there, whatever
   *  the scene's units. */
  readonly reach = uniform(1);
  readonly ambient = uniform(0);
  /** How far its diffuse light wraps past the terminator (0: none). */
  readonly wrap = uniform(0);
}

export class SplatLighting {
  readonly lights = Array.from({ length: MAX_LIGHTS }, () => new LightUniforms());
  /** Any light shining: off, lit splats keep their file's colours. */
  readonly any = uniform(0);

  /** Lit splats' source: one program for every lit object, each bound to its arrays. */
  readonly generator: SplatGenerator<StoredSplats>;

  constructor() {
    const reader = GpuSplatReader.for("extSplats");
    const subsurface = new GpuArrayReader(SUBSURFACE);
    this.generator = {
      generateSplat: (index, context) => {
        const splat = reader.loadSplat(index);
        const rgb = this.shade(splat, reader.loadPbr(index), subsurface.load("weight", index), context!);
        return GpuSplats.Splat(
          splat.get("center"),
          splat.get("scales"),
          splat.get("quaternion"),
          rgb,
          splat.get("opacity"),
          splat.get("index")
        );
      },
      bind: ({ splats }) => {
        reader.bind(splats);
        subsurface.bind(splats, "subsurface");
      },
    };
  }

  /** The splat's colour under the lights. Its center and normal are in the object's frame,
   *  the lights in the world's: shaded in the world (the camera through the object's). */
  private shade(splat: SplatNode, pbr: PbrNode, sss: TslNode, context: SplatGeneratorContext) {
    const toWorld = context.objectToWorld;
    const P = toWorld.mul(vec4(splat.get("center"), 1)).xyz;
    const normal = toWorld.mul(vec4(pbr.get("normal"), 0)).xyz;
    const eye = toWorld.mul(vec4(context.viewOrigin, 1)).xyz;
    const N = normalize(normal);
    const V = normalize(eye.sub(P));
    const ndv = max(dot(N, V), float(1e-3));
    const albedo = pow(max(splat.get("rgb"), vec3(0)), vec3(2.2));
    const metallic = pbr.get("metallic");
    const rough = max(pbr.get("roughness"), float(0.04));
    const a2 = rough.mul(rough).mul(rough).mul(rough);
    const k = rough.add(1).mul(rough.add(1)).div(8);
    const F0 = mix(vec3(0.04), albedo, metallic);
    // a metal lets no light in
    const scattered = albedo.mul(vec3(...SUBSURFACE_TINT)).mul(SUBSURFACE_STRENGTH).mul(sss).mul(float(1).sub(metallic));

    const each = this.lights.map((light) => {
      const toLight = light.position.sub(P);
      const d2 = max(dot(toLight, toLight), float(1e-12));
      const L = toLight.div(sqrt(d2));
      const H = normalize(L.add(V));
      const ndl = max(dot(N, L), float(0));
      const ndlWrap = max(dot(N, L).add(light.wrap).div(light.wrap.add(1)), float(0));
      const ndh = max(dot(N, H), float(0));
      const vdh = clamp(dot(V, H), 0, 1);
      const denom = ndh.mul(ndh).mul(a2.sub(1)).add(1);
      const D = a2.div(denom.mul(denom).mul(Math.PI));
      const G = ndl.div(ndl.mul(float(1).sub(k)).add(k)).mul(ndv.div(ndv.mul(float(1).sub(k)).add(k)));
      const F = F0.add(vec3(1).sub(F0).mul(pow(float(1).sub(vdh), 5)));
      const specular = F.mul(D.mul(G).div(max(ndl, float(1e-3)).mul(ndv).mul(4)));
      const diffuse = vec3(1).sub(F).mul(float(1).sub(metallic)).mul(albedo).div(Math.PI);
      const radiance = light.radiance.mul(light.reach.div(d2));
      const direct = diffuse.mul(ndlWrap).add(specular.mul(ndl)).mul(Math.PI).mul(radiance);
      const glow = max(dot(N, L).add(SUBSURFACE_WRAP), float(0)).div(1 + SUBSURFACE_WRAP);
      return direct.add(scattered.mul(glow).mul(radiance)).add(albedo.mul(light.ambient)).mul(light.on);
    });
    const lit = each.slice(1).reduce((sum, term) => sum.add(term), each[0]);

    // ACES (Narkowicz), then back to the display's gamma, as the file's colours are.
    const mapped = clamp(lit.mul(lit.mul(2.51).add(0.03)).div(lit.mul(lit.mul(2.43).add(0.59)).add(0.14)), 0, 1);
    const shaded = pow(mapped, vec3(1 / 2.2));
    // A splat with no normal (a plain 3DGS file's zeros) keeps its own colour.
    const on = this.any.greaterThan(0.5).and(length(normal).greaterThan(1e-6));
    return select(on, shaded, splat.get("rgb"));
  }
}
