// SPIKE (exp/shadows, TODO.md v2.5.0): three's shadow maps for the scene's suns, off unless
// the page URL has `?shadows=1`. Also the probe scripts/shadow-probe.mjs times frames through.
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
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
