// SPIKE (exp/shadows): frame timing for scripts/shadow-probe.mjs.
import type { WebGPURenderer } from "three/webgpu";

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
