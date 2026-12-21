// GNM Head (Google's Generative aNthropometric Model, github.com/google/GNM, Apache-2.0): the
// parametric head a `gnm_head.npz` holds, evaluated as GNM's NumPy implementation does
// (gnm/shape/gnm_common.py) for the released model — world-aligned rotations, no deformation rig:
//
//   bind    = template + identity · identity basis + expression · expression basis
//   joints  = template joints + identity · joint identity basis
//   posed   = linear blend skinning of (bind + pose correctives) over the joints' forward kinematics
//
// Pure: typed arrays only, no three.js or DOM, so it is tested under node against GNM's own outputs
// (test/gnm.test.ts, fixtures/gnm). Coefficient changes are applied incrementally — a slider moves one
// component, which costs one basis row, not all 636 — and summed from scratch now and then, so float
// rounding cannot drift.
import type { NpyArray } from "../npz";

/** Incremental updates between two sums from scratch. */
const RESUM_AFTER = 1000;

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

  private readonly template: Float32Array;
  private readonly templateJoints: Float32Array;
  private readonly identityBasis: Float32Array;
  private readonly jointIdentityBasis: Float32Array;
  private readonly expressionBasis: Float32Array;
  private readonly parents: Int32Array;
  private readonly weights: Float32Array;
  private readonly correctives: Float32Array;

  private readonly identity: Float32Array;
  private readonly expression: Float32Array;
  private readonly rotations: Float32Array;
  private readonly translation = new Float32Array(3);
  /** identity · basis and expression · basis, and the joints, as last summed. */
  private readonly identitySum: Float32Array;
  private readonly expressionSum: Float32Array;
  private readonly joints: Float32Array;
  private updates = 0;

  constructor(arrays: Map<string, NpyArray>) {
    const get = (name: string, dtype: string, shape: (number | undefined)[]): NpyArray["data"] => {
      const array = arrays.get(name);
      if (!array) throw new Error(`Not a GNM model: no ${name}`);
      if (array.dtype !== dtype || array.shape.length !== shape.length || shape.some((d, i) => d !== undefined && d !== array.shape[i])) {
        throw new Error(`GNM model: ${name} is ${array.dtype} (${array.shape}), expected ${dtype} (${shape.map((d) => d ?? "n")})`);
      }
      return array.data;
    };
    const frame = arrays.get("rotation_frame")?.data;
    if (Array.isArray(frame) && frame[0] !== "world_aligned") {
      throw new Error(`GNM model: rotation frame "${frame[0]}" is not supported (only "world_aligned")`);
    }
    if ([...arrays.keys()].some((k) => k.startsWith("deformation_rig/"))) {
      throw new Error("GNM model: deformation rigs are not supported");
    }

    this.template = get("template_vertex_positions", "f4", [undefined, 3]) as Float32Array;
    const V = (this.vertexCount = this.template.length / 3);
    this.templateJoints = get("template_joint_positions", "f4", [undefined, 3]) as Float32Array;
    const J = this.templateJoints.length / 3;
    this.identityBasis = get("vertex_identity_basis", "f4", [undefined, V, 3]) as Float32Array;
    const I = (this.identityCount = this.identityBasis.length / (3 * V));
    this.jointIdentityBasis = get("joint_identity_basis", "f4", [I, J, 3]) as Float32Array;
    this.expressionBasis = get("expression_basis", "f4", [undefined, V, 3]) as Float32Array;
    const E = (this.expressionCount = this.expressionBasis.length / (3 * V));
    this.parents = get("joint_parent_indices", "i4", [J]) as Int32Array;
    this.weights = get("skinning_weights", "f4", [J, V]) as Float32Array;
    this.correctives = get("pose_correctives_regressor", "f4", [9 * J, 3 * V]) as Float32Array;
    const triangles = get("triangles", "i4", [undefined, 3]) as Int32Array;
    if (triangles.some((v) => v < 0 || v >= V)) throw new Error("GNM model: a triangle names a vertex it does not have");
    this.triangles = new Uint32Array(triangles);
    if (this.parents.some((p, j) => (j === 0 ? p !== -1 : p < 0 || p >= j))) {
      throw new Error("GNM model: joint parents must come before their children, the root first");
    }
    const names = arrays.get("joint_names")?.data;
    this.jointNames = Array.isArray(names) ? names : Array.from({ length: J }, (_, j) => `joint ${j}`);

    this.identity = new Float32Array(I);
    this.expression = new Float32Array(E);
    this.rotations = new Float32Array(3 * J);
    this.identitySum = new Float32Array(3 * V);
    this.expressionSum = new Float32Array(3 * V);
    this.joints = this.templateJoints.slice();
  }

  get jointCount(): number {
    return this.jointNames.length;
  }

  /** Identity coefficients (missing ones 0, non-numbers 0). */
  setIdentity(coefficients: ArrayLike<number>): void {
    this.update(this.identity, coefficients, (k, delta) => {
      add(this.identitySum, this.identityBasis, k, delta);
      add(this.joints, this.jointIdentityBasis, k, delta);
    });
  }

  /** Expression coefficients (missing ones 0, non-numbers 0). */
  setExpression(coefficients: ArrayLike<number>): void {
    this.update(this.expression, coefficients, (k, delta) => add(this.expressionSum, this.expressionBasis, k, delta));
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
    const bind = out;
    for (let i = 0; i < 3 * V; i++) bind[i] = this.template[i] + this.identitySum[i] + this.expressionSum[i];
    R.forEach((r, j) => r.forEach((value, e) => add(bind, this.correctives, 9 * j + e, value - (e % 4 === 0 ? 1 : 0))));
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

  /** Apply the changed coefficients one basis row each; past RESUM_AFTER updates, sum all from scratch. */
  private update(current: Float32Array, next: ArrayLike<number>, apply: (k: number, delta: number) => void): void {
    for (let k = 0; k < current.length; k++) {
      const value = finite(next[k]);
      if (value === current[k]) continue;
      apply(k, value - current[k]);
      current[k] = value;
      this.updates++;
    }
    if (this.updates > RESUM_AFTER) this.resum();
  }

  private resum(): void {
    this.updates = 0;
    this.identitySum.fill(0);
    this.expressionSum.fill(0);
    this.joints.set(this.templateJoints);
    this.identity.forEach((c, k) => {
      add(this.identitySum, this.identityBasis, k, c);
      add(this.joints, this.jointIdentityBasis, k, c);
    });
    this.expression.forEach((c, k) => add(this.expressionSum, this.expressionBasis, k, c));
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
