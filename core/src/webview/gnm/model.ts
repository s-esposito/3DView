// GNM Head (Google's Generative aNthropometric Model, github.com/google/GNM, Apache-2.0): the
// parametric head a `gnm_head.npz` holds, evaluated as GNM's NumPy implementation does
// (gnm/shape/gnm_common.py) for the released model — world-aligned rotations, no deformation rig:
//
//   bind    = template + identity · identity basis + expression · expression basis
//   joints  = template joints + identity · joint identity basis
//   posed   = linear blend skinning of (bind + pose correctives) over the joints' forward kinematics
//
// The bind pose with its correctives is linear in what changes, so it is one sum (rowSum.ts): rows
// [template; identity basis; expression basis; correctives] times [1; identity; expression; features].
// Pure: typed arrays only, no three.js or DOM, so it is tested under node against GNM's own outputs
// (test/gnm.test.ts, fixtures/gnm).
import type { NpyArray } from "../npz";
import { RowSum } from "./rowSum";

/** Whether an .npz's arrays are a GNM model (and not point tracks or a chunked object). */
export function isGnmModel(arrays: Map<string, NpyArray>): boolean {
  return arrays.has("vertex_identity_basis") && arrays.has("expression_basis");
}

export class GnmModel {
  readonly vertexCount: number;
  readonly jointNames: string[];
  readonly identityCount: number;
  readonly expressionCount: number;
  /** The mesh as triangles (GNM's own `triangles`: its quads, split). */
  readonly triangles: Uint32Array;
  /** Each triangle corner's texture coordinates (GNM's `triangle_uvs`), if the model has them. */
  readonly triangleUvs?: Float32Array;
  /** Its vertex groups (a weight per vertex), by name. */
  private readonly groups = new Map<string, Float32Array>();

  private readonly templateJoints: Float32Array;
  private readonly jointIdentityBasis: Float32Array;
  private readonly parents: Int32Array;
  private readonly weights: Float32Array;
  /** The bind pose's rows; its coefficients hold the identity, expression and pose features. */
  private readonly bind: RowSum;

  private readonly rotations: Float32Array;
  private readonly translation = new Float32Array(3);
  private readonly joints: Float32Array;

  constructor(arrays: Map<string, NpyArray>) {
    const get = (name: string, dtype: string, shape: (number | undefined)[]): NpyArray["data"] => {
      const array = arrays.get(name);
      if (!array) throw new Error(`Not a GNM model: no ${name}`);
      if (array.dtype !== dtype || array.shape.length !== shape.length || shape.some((d, i) => d !== undefined && d !== array.shape[i])) {
        throw new Error(`GNM model: ${name} is ${array.dtype} (${array.shape}), expected ${dtype} (${shape.map((d) => d ?? "n")})`);
      }
      return array.data;
    };
    const variant = arrays.get("variant")?.data;
    if (Array.isArray(variant) && variant[0] === "body") throw new Error("GNM Body is not supported yet, only GNM Head");
    const frame = arrays.get("rotation_frame")?.data;
    if (Array.isArray(frame) && frame[0] !== "world_aligned") {
      throw new Error(`GNM model: rotation frame "${frame[0]}" is not supported (only "world_aligned")`);
    }
    if ([...arrays.keys()].some((k) => k.startsWith("deformation_rig/"))) {
      throw new Error("GNM model: deformation rigs are not supported");
    }

    const template = get("template_vertex_positions", "f4", [undefined, 3]) as Float32Array;
    const V = (this.vertexCount = template.length / 3);
    this.templateJoints = get("template_joint_positions", "f4", [undefined, 3]) as Float32Array;
    const J = this.templateJoints.length / 3;
    const identityBasis = get("vertex_identity_basis", "f4", [undefined, V, 3]) as Float32Array;
    const I = (this.identityCount = identityBasis.length / (3 * V));
    this.jointIdentityBasis = get("joint_identity_basis", "f4", [I, J, 3]) as Float32Array;
    const expressionBasis = get("expression_basis", "f4", [undefined, V, 3]) as Float32Array;
    const E = (this.expressionCount = expressionBasis.length / (3 * V));
    this.parents = get("joint_parent_indices", "i4", [J]) as Int32Array;
    this.weights = get("skinning_weights", "f4", [J, V]) as Float32Array;
    const correctives = get("pose_correctives_regressor", "f4", [9 * J, 3 * V]) as Float32Array;
    const triangles = get("triangles", "i4", [undefined, 3]) as Int32Array;
    if (triangles.some((v) => v < 0 || v >= V)) throw new Error("GNM model: a triangle names a vertex it does not have");
    this.triangles = new Uint32Array(triangles);
    if (this.parents.some((p, j) => (j === 0 ? p !== -1 : p < 0 || p >= j))) {
      throw new Error("GNM model: joint parents must come before their children, the root first");
    }
    const uvs = arrays.get("triangle_uvs");
    if (uvs?.dtype === "f4" && uvs.data.length === 2 * triangles.length) this.triangleUvs = uvs.data as Float32Array;
    const groupNames = arrays.get("vertex_group_names")?.data;
    const groups = arrays.get("vertex_groups");
    if (Array.isArray(groupNames) && groups?.dtype === "f4" && groups.data.length === groupNames.length * V) {
      groupNames.forEach((name, g) => this.groups.set(name, (groups.data as Float32Array).subarray(g * V, (g + 1) * V)));
    }
    const names = arrays.get("joint_names")?.data;
    this.jointNames = Array.isArray(names) ? names : Array.from({ length: J }, (_, j) => `joint ${j}`);

    // The rows are copied: what the arrays held is garbage once the caller lets go of them.
    this.bind = new RowSum(1 + I + E + 9 * J, 3 * V);
    let row = 0;
    for (const matrix of [template, identityBasis, expressionBasis, correctives]) {
      for (let i = 0; i < matrix.length; i += 3 * V) this.bind.row(row++).set(matrix.subarray(i, i + 3 * V));
    }
    this.bind.coefficients[0] = 1; // the template
    this.rotations = new Float32Array(3 * J);
    this.joints = this.templateJoints.slice();
  }

  /** A vertex group's weights, or undefined if the model has no such group. */
  vertexGroup(name: string): Float32Array | undefined {
    return this.groups.get(name);
  }

  get jointCount(): number {
    return this.jointNames.length;
  }

  /** Identity coefficients (missing ones 0, non-numbers 0). */
  setIdentity(coefficients: ArrayLike<number>): void {
    const identity = this.bind.coefficients.subarray(1, 1 + this.identityCount);
    identity.forEach((_, k) => { identity[k] = finite(coefficients[k]); });
    this.joints.set(this.templateJoints);
    identity.forEach((c, k) => add(this.joints, this.jointIdentityBasis, k, c));
  }

  /** Expression coefficients (missing ones 0, non-numbers 0). */
  setExpression(coefficients: ArrayLike<number>): void {
    const from = 1 + this.identityCount;
    const expression = this.bind.coefficients.subarray(from, from + this.expressionCount);
    expression.forEach((_, k) => { expression[k] = finite(coefficients[k]); });
  }

  /** Per-joint axis-angle rotations (3 per joint, radians, world-aligned) and the root's translation (m). */
  setPose(rotations: ArrayLike<number>, translation: ArrayLike<number> = [0, 0, 0]): void {
    this.rotations.forEach((_, i) => { this.rotations[i] = finite(rotations[i]); });
    this.translation.forEach((_, i) => { this.translation[i] = finite(translation[i]); });
  }

  /** The posed vertices, x y z each, in metres (+y up). */
  vertices(out: Float32Array = new Float32Array(3 * this.vertexCount)): Float32Array {
    const { vertexCount: V, jointCount: J, weights } = this;
    const R = Array.from({ length: J }, (_, j) => rotation(this.rotations, j));
    // Bind pose, plus the pose correctives: features (R - I), 9 per joint, times the regressor.
    const features = this.bind.coefficients.subarray(1 + this.identityCount + this.expressionCount);
    R.forEach((r, j) => r.forEach((value, e) => { features[9 * j + e] = value - (e % 4 === 0 ? 1 : 0); }));
    const bind = this.bind.run();
    // Forward kinematics, then each joint's bind-to-world transform: rotation W, translation T - W joint.
    const W: number[][] = [];
    const T: number[][] = [];
    for (let j = 0; j < J; j++) {
      const p = this.parents[j];
      // Its offset from its parent (the root's: from the origin, moved by the translation).
      const at = [0, 1, 2].map((c) => this.joints[3 * j + c] + (j === 0 ? this.translation[c] : -this.joints[3 * p + c]));
      W.push(j === 0 ? R[0] : multiply(W[p], R[j]));
      T.push(j === 0 ? at : [0, 1, 2].map((c) => T[p][c] + dot(W[p], c, at)));
    }
    const B = T.map((t, j) => [0, 1, 2].map((c) => t[c] - dot(W[j], c, this.joints.subarray(3 * j, 3 * j + 3))));
    for (let i = 0; i < V; i++) {
      const x = bind[3 * i], y = bind[3 * i + 1], z = bind[3 * i + 2];
      let ox = 0, oy = 0, oz = 0;
      for (let j = 0; j < J; j++) {
        const w = weights[j * V + i];
        if (w === 0) continue;
        const r = W[j], b = B[j];
        ox += w * (r[0] * x + r[1] * y + r[2] * z + b[0]);
        oy += w * (r[3] * x + r[4] * y + r[5] * z + b[1]);
        oz += w * (r[6] * x + r[7] * y + r[8] * z + b[2]);
      }
      out[3 * i] = ox;
      out[3 * i + 1] = oy;
      out[3 * i + 2] = oz;
    }
    return out;
  }
}

const finite = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** out += c · row k of `basis` (rows of out.length). */
function add(out: Float32Array, basis: Float32Array, k: number, c: number): void {
  if (c === 0) return;
  const n = out.length;
  const row = basis.subarray(k * n, (k + 1) * n);
  for (let i = 0; i < n; i++) out[i] += c * row[i];
}

/** Rodrigues, as gnm_common.axis_angle_to_rotation_matrix (its epsilon on the squared angle). Row-major. */
function rotation(rotations: Float32Array, j: number): number[] {
  const x = rotations[3 * j], y = rotations[3 * j + 1], z = rotations[3 * j + 2];
  const angle = Math.sqrt(Math.max(x * x + y * y + z * z, 1e-8));
  const a = x / angle, b = y / angle, c = z / angle;
  const s = Math.sin(angle), t = 1 - Math.cos(angle);
  return [
    1 - t * (b * b + c * c), t * a * b - s * c, t * a * c + s * b,
    t * a * b + s * c, 1 - t * (a * a + c * c), t * b * c - s * a,
    t * a * c - s * b, t * b * c + s * a, 1 - t * (a * a + b * b),
  ];
}

function multiply(p: number[], q: number[]): number[] {
  return Array.from({ length: 9 }, (_, e) => {
    const r = Math.floor(e / 3), c = e % 3;
    return p[3 * r] * q[c] + p[3 * r + 1] * q[3 + c] + p[3 * r + 2] * q[6 + c];
  });
}

/** Row `r` of the 3x3 `m` times `v`. */
function dot(m: number[], r: number, v: ArrayLike<number>): number {
  return m[3 * r] * v[0] + m[3 * r + 1] * v[1] + m[3 * r + 2] * v[2];
}
