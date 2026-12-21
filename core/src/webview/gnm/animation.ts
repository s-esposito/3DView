// A GNM Head animation: an .npz of GNM's own call parameters, batched over T frames — what
// `np.savez(path, expression=..., rotations=..., translation=...)` writes from a GNM fit:
//
//   expression   (T, 383)    expression coefficients
//   rotations    (T, J, 3)   joint rotations, axis-angle (radians, world-aligned)
//   translation  (T, 3)      the root joint's translation (metres)
//   identity     (I) or (T, I)  identity coefficients
//
// each optional (but one of expression / rotations); what a clip leaves out, the head's own
// parameters give. float32 or float64. Pure.
import type { NpyArray } from "../npz";

/** The model's sizes a clip must fit. */
export interface ClipFit {
  identityCount: number;
  expressionCount: number;
  jointCount: number;
}

/** Whether an .npz's arrays are an animation clip (and no model of its own). */
export function isGnmAnimation(arrays: Map<string, NpyArray>): boolean {
  return !arrays.has("template_vertex_positions") && (arrays.has("expression") || arrays.has("rotations"));
}

export class HeadAnimation {
  readonly frameCount: number;
  readonly expression?: Float32Array[];
  readonly rotations?: Float32Array[];
  readonly translation?: Float32Array[];
  readonly identity?: Float32Array[];

  constructor(arrays: Map<string, NpyArray>, fit: ClipFit) {
    if (!isGnmAnimation(arrays)) throw new Error("Not a GNM animation: it needs expression or rotations, per frame");
    const counts = new Set<number>();
    /** Its rows, each `size` numbers; `perFrame` false also takes one row for every frame. */
    const rows = (name: string, size: number, perFrame = true): Float32Array[] | undefined => {
      const array = arrays.get(name);
      if (!array) return undefined;
      const { dtype, shape } = array;
      if (dtype !== "f4" && dtype !== "f8") throw new Error(`GNM animation: ${name} is ${dtype}, not floats`);
      const data = array.data as Float32Array | Float64Array;
      const once = !perFrame && shape.length === 1;
      const frames = once ? 1 : shape[0];
      if (data.length !== frames * size) {
        throw new Error(`GNM animation: ${name} is (${shape}), expected (frames, ${size === 3 * fit.jointCount ? `${fit.jointCount}, 3` : size})`);
      }
      if (!once) counts.add(frames);
      return Array.from({ length: frames }, (_, t) => Float32Array.from(data.subarray(t * size, (t + 1) * size)));
    };
    this.expression = rows("expression", fit.expressionCount);
    this.rotations = rows("rotations", 3 * fit.jointCount);
    this.translation = rows("translation", 3);
    this.identity = rows("identity", fit.identityCount, false);
    if (counts.size !== 1) throw new Error(`GNM animation: its arrays disagree on the number of frames (${[...counts]})`);
    this.frameCount = [...counts][0];
    if (this.frameCount === 0) throw new Error("GNM animation: no frames");
  }

  /** Frame `t`'s identity: a clip with one identity row holds it for every frame. */
  identityAt(t: number): Float32Array | undefined {
    return this.identity?.[this.identity.length === 1 ? 0 : t];
  }
}
