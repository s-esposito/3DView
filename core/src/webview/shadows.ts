// SPIKE (exp/shadows, TODO.md v2.5.0): three's shadow maps for the scene's suns, off unless
// the page URL has `?shadows=1`. Also the probe scripts/shadow-probe.mjs times frames through.
import * as THREE from "three";
import { MeshBasicNodeMaterial, MeshLambertNodeMaterial, type WebGPURenderer } from "three/webgpu";
import {
  Fn, clamp, cross, dot, float, instanceIndex, log, max, normalize, select, sqrt, uint, uniform, varyingProperty,
  vec2, vec3, vec4, vertexIndex, fract, floor, ivec2, mix, step, If, texture as sampleTexture,
} from "three/tsl";
import { GpuSplatReader } from "@sparkjsdev/radix";
import type { AnyGpuSplatReader, GpuArrays, TslNode } from "@sparkjsdev/radix";
import type { LightLayer } from "./lightLayer";

/** The layer splat casters are on: only a sun's shadow camera sees it. */
const CASTER_LAYER = 1;
/** The layer of the suns and the primer (see SunShadows.render). */
const PRIMER_LAYER = 2;

const query = new URLSearchParams(globalThis.location?.search ?? "");
const param = query.get("shadows");
/** `?shadows=0` keeps shadows off but installs the probe, for a baseline. */
export const SHADOW_SPIKE = param !== null;

/** off; live: the map redrawn every frame; cached: drawn once, then only sampled. */
export type ShadowMode = "off" | "live" | "cached";

export class SunShadows {
  mode: ShadowMode = param === "1" ? "live" : "off";
  mapSize = 2048;
  private readonly center = new THREE.Vector3();
  private readonly primer = new THREE.Mesh(new THREE.BufferGeometry(), new MeshLambertNodeMaterial());
  private readonly primerCamera = new THREE.OrthographicCamera();
  private readonly primerTarget = new THREE.RenderTarget(1, 1);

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
   * Draw the maps that are due, before the main render. three draws a light's map only when a
   * mesh it lights comes up: in a scene of splats alone never, and else possibly after Radix has
   * shaded the splats that read it. So render one invisible receiving mesh first, under the suns
   * alone; the main render then finds the maps up to date (needsUpdate cleared).
   */
  render(renderer: WebGPURenderer, lights: readonly LightLayer[]): void {
    if (!lights.some(({ directionalLight: sun }) => sun.visible && sun.shadow.intensity > 0 && sun.shadow.needsUpdate)) {
      return;
    }
    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(this.primerTarget);
    // A camera of its own each time: three updates a map once per camera and browser frame, which
    // would leave a capture taken right after an edit with the shadows from before it.
    renderer.render(this.scene, this.primerCamera.clone());
    renderer.setRenderTarget(target);
  }

  /** Before each render: who casts and receives, and the suns' maps fitted to the content. */
  update(
    renderer: WebGPURenderer,
    root: THREE.Object3D,
    lights: readonly LightLayer[],
    sphere: { center: THREE.Vector3; radius: number }
  ): void {
    const on = this.mode !== "off";
    // One way, like each light's castShadow below. Turned off again, three disposes the light's
    // shadow node, and a mesh not drawn meanwhile (a hidden item, the primer) keeps a shader
    // compiled around it, which throws when next drawn. So off is an intensity of 0.
    renderer.shadowMap.enabled ||= on;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    root.traverse((o) => {
      // Lit surfaces only (Lambert: splat ellipsoids): helpers, light markers, frustums and
      // unlit twins are neither.
      const material = (o as THREE.Mesh).material as Partial<THREE.MeshStandardMaterial & THREE.MeshLambertMaterial> | undefined;
      if ((o as THREE.Mesh).isMesh && (material?.isMeshStandardMaterial || material?.isMeshLambertMaterial)) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    for (const { directionalLight: sun } of lights) {
      sun.castShadow ||= on;
      sun.shadow.intensity = on ? 1 : 0;
      sun.shadow.autoUpdate = false;
      if (on && sun.visible) {
        sun.layers.enable(PRIMER_LAYER);
        this.fit(renderer, sun, sphere);
      }
    }
  }

  /** The sun's box around the content sphere, wherever its marker stands: near may be negative. */
  private fit(renderer: WebGPURenderer, light: THREE.DirectionalLight, { center, radius }: { center: THREE.Vector3; radius: number }): void {
    const { shadow } = light;
    shadow.mapSize.set(this.mapSize, this.mapSize);
    shadow.needsUpdate ||= this.mode === "live" || !shadow.map;
    shadow.camera.coordinateSystem = renderer.coordinateSystem; // else only known after its first render
    light.updateWorldMatrix(true, false);
    light.target.updateWorldMatrix(true, false);
    shadow.updateMatrices(light); // places the camera
    const c = this.center.copy(center).applyMatrix4(shadow.camera.matrixWorldInverse);
    const r = radius * 1.01;
    const camera = shadow.camera;
    camera.left = c.x - r;
    camera.right = c.x + r;
    camera.bottom = c.y - r;
    camera.top = c.y + r;
    camera.near = -c.z - r;
    camera.far = -c.z + r;
    camera.updateProjectionMatrix();
    // A layer above 0 also makes three keep this camera's own mask rather than the view's.
    camera.layers.enable(CASTER_LAYER);
    camera.userData.texel = (2 * r) / this.mapSize;
    shadow.normalBias = ((2 * r) / this.mapSize) * 1.5; // in world units: 1.5 texels
    shadow.bias = -0.0005;
  }
}

export interface ProbeResult {
  backend: string;
  adapter: string;
  /** Frame times in ms, each the mean of a few frames. */
  times: number[];
}

/** Render `frames` frames back to back, each waited for on the GPU, and time them. */
export async function probeFrames(renderer: WebGPURenderer, draw: () => void, frames: number): Promise<ProbeResult> {
  const backend = renderer.backend as unknown as {
    gl?: WebGL2RenderingContext;
    device?: { queue: { onSubmittedWorkDone(): Promise<void> }; adapterInfo?: { vendor: string; architecture: string } };
  };
  const { gl, device } = backend;
  const pixel = new Uint8Array(4);
  const finish = async () => {
    if (device) {
      await device.queue.onSubmittedWorkDone();
    } else if (gl) {
      // gl.finish() does not block in Chrome; reading a pixel back does.
      const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
    }
  };
  for (let i = 0; i < 30; i++) { // pipelines compiled, sorts landed
    draw();
    await finish();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const times: number[] = [];
  const PER_WAIT = 8; // so that the wait's own latency is shared
  for (let i = 0; i < frames; i += PER_WAIT) {
    const start = performance.now();
    for (let k = 0; k < PER_WAIT; k++) draw();
    await finish();
    times.push((performance.now() - start) / PER_WAIT);
  }
  const debug = gl?.getExtension("WEBGL_debug_renderer_info");
  return {
    backend: gl ? "webgl2" : "webgpu",
    adapter: gl
      ? String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
      : `${device?.adapterInfo?.vendor} ${device?.adapterInfo?.architecture}`,
    times,
  };
}

/** Where a disc ends: the opacity below which a Gaussian stops no light. Higher, captures made of
 *  many faint Gaussians get holes in their shadow (0.3 did); lower, discs outgrow RECEIVER_LIFT
 *  and shade their own neighbours (0.02 did). Keeping texels by chance, so that faint ones add up
 *  as on screen, was tried: it speckles. */
const CASTER_OPACITY = Number(query.get("cut") ?? 0.1);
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

const _inverse = new THREE.Matrix4();

/**
 * A splat object in the suns' shadow maps: per Gaussian, the disc a light ray sees of it, drawn
 * into depth. It reads the very GPU arrays Radix draws, and needs no sort (it is depth-tested).
 *
 * With the Gaussian's ellipsoid as a linear map S of the unit sphere, the rays along d touch the
 * sphere, in its space, on the great circle perpendicular to S⁻¹d; S of that disc is the
 * ellipsoid's outline, lying where the Gaussian is densest along each ray.
 */
export class SplatCaster {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, MeshBasicNodeMaterial>;
  private readonly reader: AnyGpuSplatReader;
  private bound?: GpuArrays;

  constructor(private readonly source: THREE.Object3D, layout: "extSplats" | "packedSplats") {
    const reader = (this.reader = GpuSplatReader.for(layout as "packedSplats"));
    const ray = uniform(new THREE.Vector3()).onObjectUpdate(({ camera, object }, self) =>
      camera!.getWorldDirection(self.value).applyMatrix3(new THREE.Matrix3().setFromMatrix4(_inverse.copy(object!.matrixWorld).invert())).normalize()
    );
    // A texel, in the object's units: smaller Gaussians would fall between the map's samples.
    const texel = uniform(0).onObjectUpdate(({ camera, object }) =>
      ((camera!.userData.texel as number | undefined) ?? 0) / object!.matrixWorld.getMaxScaleOnAxis()
    );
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
      s.assign(sqrt(s.mul(s).add(texel.mul(texel).mul(0.25))));
      const rotate = (p: TslNode, w: TslNode) => p.add(cross(q.xyz, cross(q.xyz, p).add(p.mul(w))).mul(2));
      const e = vec3(normalize(rotate(vec3(ray), q.w.negate()).div(s)) as TslNode).toVar();
      // Two unit vectors perpendicular to e (Duff et al. 2017).
      const sign = select(e.z.greaterThanEqual(0), float(1), float(-1)).toVar();
      const a = float(-1).div(sign.add(e.z)).toVar();
      const b = e.x.mul(e.y).mul(a).toVar();
      const t1 = vec3(sign.mul(e.x).mul(e.x).mul(a).add(1), sign.mul(b), sign.mul(e.x).negate());
      const t2 = vec3(b, sign.add(e.y.mul(e.y).mul(a)), e.y.negate());
      // Out to where the Gaussian's opacity falls to CASTER_OPACITY; nothing if it never reaches it.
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

  /** Follow the source's placement and, when its arrays were replaced, its data. */
  sync(arrays: GpuArrays): void {
    if (this.bound !== arrays) {
      this.bound = arrays;
      this.reader.bind(arrays);
      this.mesh.geometry.instanceCount = Math.ceil(arrays.count / BATCH);
    }
    this.source.updateWorldMatrix(true, false);
    this.mesh.matrix.copy(this.source.matrixWorld);
    this.mesh.matrixWorldNeedsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** How far a Gaussian's centre is lifted along its normal before it is looked up, in units of its
 *  largest scale: its neighbours' discs stand off the surface by about that much. */
const RECEIVER_LIFT = Number(query.get("lift") ?? 1);

/** One light slot's shadow map as the splat shading reads it, at each Gaussian's centre. */
export class SplatReceiver {
  private readonly on = uniform(0);
  private readonly matrix = uniform(new THREE.Matrix4());
  private readonly size = uniform(1);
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
      this.size.value = light.shadow.mapSize.width;
      this.texel.value = light.shadow.camera.userData.texel as number;
    }
  }

  /** The light that reaches world point `P` (normal `N`, a splat `scale` big): 0 to 1. */
  visibility(P: TslNode, N: TslNode, scale: TslNode, webgpu: boolean): TslNode {
    return Fn(() => {
      const lit = float(1).toVar();
      If(this.on.greaterThan(0.5), () => {
        const lifted = vec3(P).add(vec3(N).mul(this.texel.mul(1.5).add(float(scale).mul(RECEIVER_LIFT))));
        const c = this.matrix.mul(vec4(lifted, 1)).xyz.toVar();
        const uv = vec2(c.x, c.y.oneMinus());
        const ref = c.z.sub(0.0005).toVar();
        if (!webgpu) {
          lit.assign(this.map.sample(uv).compare(ref) as TslNode); // fragment stage: filtered 2x2 by the GPU
          return;
        }
        // Compute has no comparison sampling in three: the same 2x2 filter by hand.
        const at = uv.mul(this.size).sub(0.5).toVar();
        const base = floor(at).toVar();
        const f = fract(at).toVar();
        const tap = (x: number, y: number) => {
          const p = clamp(base.add(vec2(x, y)), vec2(0), vec2(this.size.sub(1)));
          return step(ref, (this.map.load(ivec2(p)) as TslNode).x);
        };
        lit.assign(mix(mix(tap(0, 0), tap(1, 0), f.x), mix(tap(0, 1), tap(1, 1), f.x), f.y) as TslNode);
      });
      return lit;
    })();
  }
}
