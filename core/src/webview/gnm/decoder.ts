// GNM's semantic expression sampler (vendor/gnm): a small network that turns a 64-number latent plus
// weights over 20 named expression classes into GNM Head's 383 expression coefficients, evaluated as
// GNM's `semantic_sampler._MlpDecoder.predict` does (dense layers; relu, or linear). Pure.
import type { NpyArray } from "../npz";

/** The decoder's classes, in GNM's order (semantic_sampler.Expression). */
export const EXPRESSION_CLASSES = [
  "surprise", "disgust", "suck", "compress_face", "stretch_face", "happy", "squint", "platysma",
  "blow", "funneler", "smile_wide", "corners_down", "pucker", "wink_left", "wink_right",
  "mouth_left", "mouth_right", "lips_roll_in", "snarl", "tongue_center",
] as const;

interface Layer {
  kernel: Float32Array; // (in, out), row-major
  bias: Float32Array;
  relu: boolean;
}

export class GnmDecoder {
  readonly latentSize: number;
  readonly conditionSize: number;
  readonly outputSize: number;
  private readonly layers: Layer[] = [];

  constructor(arrays: Map<string, NpyArray>) {
    const scalar = (name: string) => {
      const data = arrays.get(name)?.data;
      if (!data || Array.isArray(data) || data.length !== 1) throw new Error(`GNM decoder: no ${name}`);
      return Number(data[0]);
    };
    this.latentSize = scalar("latent_dim");
    this.conditionSize = scalar("condition_dim");
    const activations = arrays.get("activations")?.data;
    if (!Array.isArray(activations) || activations.length === 0) throw new Error("GNM decoder: no activations");
    let size = this.latentSize + this.conditionSize;
    activations.forEach((activation, i) => {
      const kernel = arrays.get(`kernel_${i}`);
      const bias = arrays.get(`bias_${i}`);
      if (activation !== "relu" && activation !== "linear") throw new Error(`GNM decoder: activation "${activation}"`);
      if (kernel?.dtype !== "f4" || bias?.dtype !== "f4" || kernel.shape[0] !== size || kernel.shape[1] !== bias.shape[0]) {
        throw new Error(`GNM decoder: layer ${i} does not fit`);
      }
      this.layers.push({ kernel: kernel.data as Float32Array, bias: bias.data as Float32Array, relu: activation === "relu" });
      size = bias.shape[0];
    });
    this.outputSize = size;
  }

  /** Expression coefficients for a latent (latentSize numbers) and class weights (conditionSize). */
  decode(latent: ArrayLike<number>, condition: ArrayLike<number>): Float32Array {
    let x = new Float32Array(this.latentSize + this.conditionSize);
    for (let i = 0; i < this.latentSize; i++) x[i] = latent[i] ?? 0;
    for (let i = 0; i < this.conditionSize; i++) x[this.latentSize + i] = condition[i] ?? 0;
    for (const { kernel, bias, relu } of this.layers) {
      const y = bias.slice();
      const n = y.length;
      x.forEach((xi, i) => {
        if (xi === 0) return;
        const row = kernel.subarray(i * n, (i + 1) * n);
        for (let k = 0; k < n; k++) y[k] += xi * row[k];
      });
      if (relu) y.forEach((v, k) => { if (v < 0) y[k] = 0; });
      x = y;
    }
    return x;
  }
}
