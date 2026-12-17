// SPIKE (exp/shadows, TODO.md v2.5.0): three's shadow maps for the scene's suns, off unless
// the page URL has `?shadows=1`. Also the probe scripts/shadow-probe.mjs times frames through.
import * as THREE from "three";
import { MeshBasicNodeMaterial, type WebGPURenderer } from "three/webgpu";
import {
  Fn, clamp, cross, dot, float, instanceIndex, log, max, normalize, select, sqrt, uint, uniform, varyingProperty,
  vec2, vec3, vec4, vertexIndex,
} from "three/tsl";
import { GpuSplatReader } from "@sparkjsdev/radix";
import type { AnyGpuSplatReader, GpuArrays, TslNode } from "@sparkjsdev/radix";
import type { LightLayer } from "./lightLayer";

const param = new URLSearchParams(globalThis.location?.search ?? "").get("shadows");
/** `?shadows=0` keeps shadows off but installs the probe, for a baseline. */
export const SHADOW_SPIKE = param !== null;

/** off; live: the map redrawn every frame; cached: drawn once, then only sampled. */
export type ShadowMode = "off" | "live" | "cached";

export class SunShadows {
  mode: ShadowMode = param === "1" ? "live" : "off";
  mapSize = 2048;
  private readonly center = new THREE.Vector3();

  /** Before each render: who casts and receives, and the suns' maps fitted to the content. */
  update(
    renderer: WebGPURenderer,
    root: THREE.Object3D,
    lights: readonly LightLayer[],
    sphere: { center: THREE.Vector3; radius: number }
  ): void {
    const on = this.mode !== "off";
    renderer.shadowMap.enabled = on;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    root.traverse((o) => {
      // Lit surfaces only (Lambert: splat ellipsoids): helpers, light markers, frustums and
      // unlit twins are neither.
      const material = (o as THREE.Mesh).material as Partial<THREE.MeshStandardMaterial & THREE.MeshLambertMaterial> | undefined;
      if ((o as THREE.Mesh).isMesh && (material?.isMeshStandardMaterial || material?.isMeshLambertMaterial)) {
        o.castShadow = on;
        o.receiveShadow = on;
      }
    });
    for (const { directionalLight } of lights) {
      directionalLight.castShadow = on && directionalLight.visible;
      if (directionalLight.castShadow) {
        this.fit(directionalLight, sphere);
      }
    }
  }

  /** The sun's box around the content sphere, wherever its marker stands: near may be negative. */
  private fit(light: THREE.DirectionalLight, { center, radius }: { center: THREE.Vector3; radius: number }): void {
    const { shadow } = light;
    shadow.mapSize.set(this.mapSize, this.mapSize);
    shadow.autoUpdate = this.mode === "live";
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
  /** Each frame's time, in ms. */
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
  for (let i = 0; i < frames; i++) {
    const start = performance.now();
    draw();
    await finish();
    times.push(performance.now() - start);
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

/** The layer splat casters are on: only a sun's shadow camera sees it. */
const CASTER_LAYER = 1;
/** Opacity a ray must meet in one Gaussian for it to stop the light (S4 tunes it). */
const CASTER_OPACITY = 0.3;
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
