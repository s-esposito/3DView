// Relighting: one point light on the splats whose file carries a material (a normal,
// roughness and metallic per Gaussian: Radix's "ext" layout, which its PLY reader fills
// from `nx ny nz`, `roughness`, `metallic`). Each such splat's colour is computed on the
// GPU from its own normal and material as it is projected, every frame, so moving the
// light or the camera needs no re-upload and no re-sort. The file's colour is the albedo.
//
// The shading is per Gaussian (not per pixel): right for small Gaussians, faceted for
// large ones. No shadows. GGX specular + Lambert diffuse with Fresnel-Schlick, a little
// ambient, an optional wrap of the diffuse past the terminator (translucency), ACES tone
// mapping. Other splats and meshes are untouched.
import * as THREE from "three";
import { clamp, dot, float, length, max, mix, normalize, pow, select, sqrt, uniform, vec3, vec4 } from "three/tsl";
import { GpuSplatReader, GpuSplats } from "@sparkjsdev/radix";
import type { SplatGenerator, SplatGeneratorContext, SplatNode, PbrNode, StoredSplats } from "@sparkjsdev/radix";

/** The light, as the shader reads it: every value in the three.js world. */
export class SplatLighting {
  readonly enabled = uniform(1);
  readonly position = uniform(new THREE.Vector3());
  /** Colour x intensity, linear RGB. */
  readonly radiance = uniform(new THREE.Vector3(1, 1, 1));
  /** The light's squared distance to the scene's centre: the intensity is what falls
   *  there, whatever the scene's units. */
  readonly reach = uniform(1);
  readonly ambient = uniform(0.05);
  /** How far diffuse light wraps past the terminator (0: none). */
  readonly wrap = uniform(0);

  /** Lit splats' source: one program for every lit object, each bound to its arrays. */
  readonly generator: SplatGenerator<StoredSplats>;

  constructor() {
    const reader = GpuSplatReader.for("extSplats");
    this.generator = {
      generateSplat: (index, context) => {
        const splat = reader.loadSplat(index);
        const rgb = this.shade(splat, reader.loadPbr(index), context!);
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
      },
    };
  }

  /** The splat's colour under the light. Its center and normal are in the object's frame,
   *  the light in the world's: shaded in the world (the camera through the object's). */
  private shade(splat: SplatNode, pbr: PbrNode, context: SplatGeneratorContext) {
    const toWorld = context.objectToWorld;
    const P = toWorld.mul(vec4(splat.get("center"), 1)).xyz;
    const normal = toWorld.mul(vec4(pbr.get("normal"), 0)).xyz;
    const eye = toWorld.mul(vec4(context.viewOrigin, 1)).xyz;
    const N = normalize(normal);
    const albedo = pow(max(splat.get("rgb"), vec3(0)), vec3(2.2));
    const metallic = pbr.get("metallic");
    const rough = max(pbr.get("roughness"), float(0.04));

    const toLight = this.position.sub(P);
    const d2 = max(dot(toLight, toLight), float(1e-12));
    const L = toLight.div(sqrt(d2));
    const V = normalize(eye.sub(P));
    const H = normalize(L.add(V));
    const ndl = max(dot(N, L), float(0));
    // Diffuse wraps past the terminator by `wrap` (a translucent material's soft shadow line).
    const ndlWrap = max(dot(N, L).add(this.wrap).div(this.wrap.add(1)), float(0));
    const ndv = max(dot(N, V), float(1e-3));
    const ndh = max(dot(N, H), float(0));
    const vdh = clamp(dot(V, H), 0, 1);

    const a2 = rough.mul(rough).mul(rough).mul(rough);
    const denom = ndh.mul(ndh).mul(a2.sub(1)).add(1);
    const D = a2.div(denom.mul(denom).mul(Math.PI));
    const k = rough.add(1).mul(rough.add(1)).div(8);
    const G = ndl.div(ndl.mul(float(1).sub(k)).add(k)).mul(ndv.div(ndv.mul(float(1).sub(k)).add(k)));
    const F0 = mix(vec3(0.04), albedo, metallic);
    const F = F0.add(vec3(1).sub(F0).mul(pow(float(1).sub(vdh), 5)));
    const specular = F.mul(D.mul(G).div(max(ndl, float(1e-3)).mul(ndv).mul(4)));
    const diffuse = vec3(1).sub(F).mul(float(1).sub(metallic)).mul(albedo).div(Math.PI);
    const radiance = this.radiance.mul(this.reach.div(d2));
    const lit = diffuse.mul(ndlWrap).add(specular.mul(ndl)).mul(Math.PI).mul(radiance).add(albedo.mul(this.ambient));

    // ACES (Narkowicz), then back to the display's gamma, as the file's colours are.
    const mapped = clamp(lit.mul(lit.mul(2.51).add(0.03)).div(lit.mul(lit.mul(2.43).add(0.59)).add(0.14)), 0, 1);
    const shaded = pow(mapped, vec3(1 / 2.2));
    // A splat with no normal (a plain 3DGS file's zeros) keeps its own colour.
    const on = this.enabled.greaterThan(0.5).and(length(normal).greaterThan(1e-6));
    return select(on, shaded, splat.get("rgb"));
  }
}
