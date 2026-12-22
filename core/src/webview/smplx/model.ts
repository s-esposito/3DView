// Reads an SMPL-X body model (Pavlakos et al., CVPR 2019), the `SMPLX_*.npz` its authors distribute, as a
// ParametricModel. Written from the published equations, with none of their code; the model files are
// licensed to whoever downloads them and are never shipped with the viewer. What the file holds, for V
// vertices, J = 55 joints and S shape and expression directions:
//
//   v_template (V, 3)   shapedirs (V, 3, S)   posedirs (V, 3, 9 (J - 1))   f (F, 3)
//   J_regressor (J, V)  weights (V, J)        kintree_table (2, J): each joint's parent, and itself
//
// The joints are regressed from the unposed vertices, so shape and expression both move them. The root
// has no pose correctives. Metres, +y up, facing +z; the pelvis is near the origin, not on the floor.
import type { NpyArray } from "../npz";
import { ParametricModel } from "../parametric/model";

/** Whether an .npz's arrays are a model of the SMPL family. */
export function isSmplModel(arrays: Map<string, NpyArray>): boolean {
  return arrays.has("v_template") && arrays.has("shapedirs") && arrays.has("J_regressor");
}

const side = (name: string) => [`left_${name}`, `right_${name}`];
const hand = (s: string) => ["index", "middle", "pinky", "ring", "thumb"].flatMap((f) => [1, 2, 3].map((k) => `${s}_${f}${k}`));
/** SMPL-X's joints, in its order. */
export const SMPLX_JOINTS = [
  "pelvis", ...side("hip"), "spine1", ...side("knee"), "spine2", ...side("ankle"), "spine3", ...side("foot"),
  "neck", ...side("collar"), "head", ...side("shoulder"), ...side("elbow"), ...side("wrist"),
  "jaw", "left_eye", "right_eye", ...hand("left"), ...hand("right"),
];

export function readSmplxModel(arrays: Map<string, NpyArray>): ParametricModel {
  const get = (name: string, shape: (number | undefined)[]): ArrayLike<number> => {
    const array = arrays.get(name);
    if (!array) throw new Error(`Not an SMPL-X model: no ${name}`);
    if (array.shape.length !== shape.length || shape.some((d, i) => d !== undefined && d !== array.shape[i])) {
      throw new Error(`SMPL-X model: ${name} is (${array.shape}), expected (${shape.map((d) => d ?? "n")})`);
    }
    if (Array.isArray(array.data)) throw new Error(`SMPL-X model: ${name} is not numbers`);
    return array.data instanceof BigInt64Array ? Array.from(array.data, Number) : array.data;
  };
  const J = arrays.get("J_regressor")?.shape[0];
  if (J !== SMPLX_JOINTS.length) throw new Error(`Only SMPL-X is supported of the SMPL family (55 joints; this model has ${J})`);

  const template = Float32Array.from(get("v_template", [undefined, 3]));
  const n = template.length, V = n / 3;
  const directions = byRow(get("shapedirs", [V, 3, undefined]), n);
  const S = directions.length / n;
  // 300 of shape and 100 of expression; the first release had 10 of each.
  const I = S === 20 ? 10 : 300;
  if (S !== 20 && S <= I) throw new Error(`SMPL-X model: shapedirs has ${S} directions, expected 20 or 400`);

  // The joints of the template and of every direction: the regressor is linear.
  const regressor = get("J_regressor", [J, V]);
  const regress = (rows: Float32Array): Float32Array => {
    const out = new Float32Array((rows.length / n) * 3 * J);
    for (let j = 0; j < J; j++) {
      for (let v = 0; v < V; v++) {
        const w = regressor[j * V + v];
        if (w === 0) continue;
        for (let k = 0; k * n < rows.length; k++) {
          for (let c = 0; c < 3; c++) out[3 * (k * J + j) + c] += w * rows[k * n + 3 * v + c];
        }
      }
    }
    return out;
  };
  const jointDirections = regress(directions);

  // The root's parent is written as an unsigned -1.
  const kintree = get("kintree_table", [2, J]);
  const parents = Int32Array.from({ length: J }, (_, j) => (j === 0 ? -1 : kintree[j]));
  return new ParametricModel({
    template,
    identityBasis: directions.subarray(0, I * n),
    expressionBasis: directions.subarray(I * n),
    templateJoints: regress(template),
    jointIdentityBasis: jointDirections.subarray(0, I * 3 * J),
    jointExpressionBasis: jointDirections.subarray(I * 3 * J),
    jointNames: SMPLX_JOINTS,
    parents,
    weights: byRow(get("weights", [V, J]), V),
    correctives: byRow(get("posedirs", [V, 3, 9 * (J - 1)]), n),
    correctivesFrom: 1,
    triangles: Uint32Array.from(get("f", [undefined, 3])),
  });
}

/** An array whose last axis is the direction, turned so that it is the first: a row of n per direction. */
function byRow(data: ArrayLike<number>, n: number): Float32Array {
  const rows = data.length / n;
  const out = new Float32Array(data.length);
  for (let i = 0; i < n; i++) for (let k = 0; k < rows; k++) out[k * n + i] = data[i * rows + k];
  return out;
}
