// A parametric human: a mesh that is linear in its identity and expression coefficients, posed by a
// skeleton. GNM Head, GNM Body and SMPL-X are all this; a reader per family (gnm/model.ts,
// smplx/model.ts) turns its file into the `ModelData` evaluated here:
//
//   bind    = template + identity · identity basis + expression · expression basis + pose correctives
//   joints  = template joints + identity · joint identity basis + expression · joint expression basis
//   posed   = linear blend skinning of `bind` over the joints' forward kinematics
//
// The sums are kept apart by what changes them: the identity's (the largest) runs only when the identity
// changes, the expression's covers only the vertices an expression moves (a quarter of a body).
// Pure: typed arrays only, no three.js or DOM, so it is tested under node (test/gnm.test.ts).
import { RowSum } from "./rowSum";

export interface ModelData {
  /** Vertices, x y z each, in metres (+y up). */
  template: Float32Array;
  /** Row k: how coefficient k moves every vertex (as `template`), and every joint. */
  identityBasis: Float32Array;
  expressionBasis: Float32Array;
  templateJoints: Float32Array;
  jointIdentityBasis: Float32Array;
  /** Left out where expressions move no joint. */
  jointExpressionBasis?: Float32Array;
  jointNames: string[];
  /** Each joint's parent, before it in the list; the root is first, its parent -1. */
  parents: Int32Array;
  /** What moves the vertices: a row of vertex weights per skinning joint (the joints, unless `rig`). */
  weights: Float32Array;
  /** Row 9k + e: how entry e of (rotation - I) of joint `correctivesFrom` + k moves every vertex. */
  correctives?: Float32Array;
  correctivesFrom?: number;
  /** Each joint's 3x3 frame, row-major, its third column along the bone: rotations are given in it. */
  boneFrames?: Float32Array;
  /** Skinning joints that follow a joint, turned about its bone by part of a joint's twist (needs `boneFrames`). */
  rig?: { follows: Int32Array; twistOf: Int32Array; fraction: Float32Array };
  triangles: Uint32Array;
  /** Each triangle corner's texture coordinates. */
  triangleUvs?: Float32Array;
  /** A weight per vertex, by name. */
  groups?: Map<string, Float32Array>;
  /** Identity coefficients from draws of N(0, 1), where they are not such draws themselves. */
  identityFrom?: (draws: number[]) => number[];
}

export class ParametricModel {
  readonly vertexCount: number;
  readonly jointNames: string[];
  readonly identityCount: number;
  readonly expressionCount: number;
  readonly triangles: Uint32Array;
  readonly triangleUvs?: Float32Array;
  readonly identityFrom: (draws: number[]) => number[];
  private readonly groups?: Map<string, Float32Array>;

  private readonly templateJoints: Float32Array;
  private readonly jointIdentityBasis: Float32Array;
  private readonly jointExpressionBasis?: Float32Array;
  private readonly parents: Int32Array;
  private readonly boneFrames?: Float32Array;
  private readonly rig?: ModelData["rig"];
  private readonly correctivesFrom: number;

  /** The identity's rows, then the template: added last, so that the sum stays small (and exact) until then. */
  private readonly shape: RowSum;
  /** `shape`'s sum, until the identity changes. */
  private shaped?: Float32Array;
  /** The expression's rows, over the vertices `moved` by any of them. */
  private readonly face: RowSum;
  private readonly moved: Uint32Array;
  private readonly correctives?: RowSum;
  /** The weights that are not 0: vertex i's are [starts[i], starts[i + 1]) of `joint` and `weight`. */
  private readonly starts: Uint32Array;
  private readonly joint: Uint16Array;
  private readonly weight: Float32Array;

  private readonly rotations: Float32Array;
  private readonly translation = new Float32Array(3);
  private readonly bind: Float32Array;

  constructor(data: ModelData) {
    const n = data.template.length;
    const V = (this.vertexCount = n / 3);
    const I = (this.identityCount = data.identityBasis.length / n);
    const E = (this.expressionCount = data.expressionBasis.length / n);
    this.jointNames = data.jointNames;
    this.triangles = data.triangles;
    this.triangleUvs = data.triangleUvs;
    this.groups = data.groups;
    this.identityFrom = data.identityFrom ?? ((draws) => draws);
    this.templateJoints = data.templateJoints;
    this.jointIdentityBasis = data.jointIdentityBasis;
    this.jointExpressionBasis = data.jointExpressionBasis;
    this.parents = data.parents;
    this.boneFrames = data.boneFrames;
    this.rig = data.rig;
    this.correctivesFrom = data.correctivesFrom ?? 0;
    if (data.triangles.some((v) => v >= V)) throw new Error("a triangle names a vertex the model does not have");
    if (data.parents.some((p, j) => (j === 0 ? p !== -1 : p < 0 || p >= j))) {
      throw new Error("joint parents must come before their children, the root first");
    }

    // The rows are copied: what `data` held is garbage once the caller lets go of it.
    this.shape = new RowSum(I + 1, n);
    for (let k = 0; k < I; k++) this.shape.row(k).set(data.identityBasis.subarray(k * n, (k + 1) * n));
    this.shape.row(I).set(data.template);
    this.shape.coefficients[I] = 1;

    const { expressionBasis } = data;
    const moves = new Uint8Array(V);
    for (let at = 0; at < expressionBasis.length; at += n) {
      for (let v = 0, i = at; v < V; v++, i += 3) {
        if (moves[v] === 0 && (expressionBasis[i] !== 0 || expressionBasis[i + 1] !== 0 || expressionBasis[i + 2] !== 0)) moves[v] = 1;
      }
    }
    const moved = (this.moved = Uint32Array.from(moves.keys()).filter((v) => moves[v] === 1));
    this.face = new RowSum(E, 3 * moved.length);
    for (let k = 0; k < E; k++) {
      const row = this.face.row(k);
      for (let i = 0; i < moved.length; i++) {
        for (let c = 0; c < 3; c++) row[3 * i + c] = expressionBasis[k * n + 3 * moved[i] + c];
      }
    }
    if (data.correctives) {
      this.correctives = new RowSum(data.correctives.length / n, n);
      for (let k = 0; k < data.correctives.length / n; k++) {
        this.correctives.row(k).set(data.correctives.subarray(k * n, (k + 1) * n));
      }
    }

    const { weights } = data;
    const joints: number[] = [], values: number[] = [];
    this.starts = new Uint32Array(V + 1);
    for (let i = 0; i < V; i++) {
      for (let at = i; at < weights.length; at += V) {
        if (weights[at] === 0) continue;
        joints.push((at - i) / V);
        values.push(weights[at]);
      }
      this.starts[i + 1] = joints.length;
    }
    this.joint = Uint16Array.from(joints);
    this.weight = Float32Array.from(values);

    this.rotations = new Float32Array(3 * this.jointCount);
    this.bind = new Float32Array(n);
  }

  /** A vertex group's weights, or undefined if the model has no such group. */
  vertexGroup(name: string): Float32Array | undefined {
    return this.groups?.get(name);
  }

  get jointCount(): number {
    return this.jointNames.length;
  }

  /** Turn per-joint axis-angle rotations given along the model's axes into what setPose takes, in place. */
  toJointFrames(rotations: Float32Array): Float32Array {
    const { boneFrames } = this;
    if (!boneFrames) return rotations;
    for (let j = 0; j < this.jointCount; j++) {
      const r = rotations.subarray(3 * j, 3 * j + 3), f = boneFrames.subarray(9 * j, 9 * j + 9);
      r.set([0, 1, 2].map((c) => f[c] * r[0] + f[3 + c] * r[1] + f[6 + c] * r[2])); // the frame's transpose
    }
    return rotations;
  }

  /** Identity coefficients (missing ones 0, non-numbers 0). */
  setIdentity(coefficients: ArrayLike<number>): void {
    const { coefficients: c } = this.shape;
    for (let k = 0; k < this.identityCount; k++) {
      const value = Math.fround(finite(coefficients[k]));
      if (value === c[k]) continue;
      c[k] = value;
      this.shaped = undefined;
    }
  }

  /** Expression coefficients (missing ones 0, non-numbers 0). */
  setExpression(coefficients: ArrayLike<number>): void {
    for (let k = 0; k < this.expressionCount; k++) this.face.coefficients[k] = finite(coefficients[k]);
  }

  /** Per-joint axis-angle rotations (3 per joint, radians, in the model's own frame for them) and the
   *  root's translation (m). */
  setPose(rotations: ArrayLike<number>, translation: ArrayLike<number> = [0, 0, 0]): void {
    this.rotations.forEach((_, i) => { this.rotations[i] = finite(rotations[i]); });
    this.translation.forEach((_, i) => { this.translation[i] = finite(translation[i]); });
  }

  /** The posed vertices, x y z each, in metres (+y up). */
  vertices(out: Float32Array = new Float32Array(3 * this.vertexCount)): Float32Array {
    // Each joint's rotation, as an axis-angle vector along the model's axes and as a matrix.
    const turns = this.jointNames.map((_, j) => {
      const r = Array.from(this.rotations.subarray(3 * j, 3 * j + 3));
      return this.boneFrames ? transform(this.boneFrames.subarray(9 * j, 9 * j + 9), r) : r;
    });
    const R = turns.map(rotation);
    const bind = this.bindPose(R);
    const X = this.skinningTransforms(turns, R);
    const { starts, joint, weight } = this;
    for (let i = 0; i < this.vertexCount; i++) {
      const x = bind[3 * i], y = bind[3 * i + 1], z = bind[3 * i + 2];
      let ox = 0, oy = 0, oz = 0;
      for (let s = starts[i]; s < starts[i + 1]; s++) {
        const w = weight[s], k = 12 * joint[s];
        ox += w * (X[k] * x + X[k + 1] * y + X[k + 2] * z + X[k + 9]);
        oy += w * (X[k + 3] * x + X[k + 4] * y + X[k + 5] * z + X[k + 10]);
        oz += w * (X[k + 6] * x + X[k + 7] * y + X[k + 8] * z + X[k + 11]);
      }
      out[3 * i] = ox;
      out[3 * i + 1] = oy;
      out[3 * i + 2] = oz;
    }
    return out;
  }

  /** The unposed vertices, with the pose correctives of the joints' rotations R. */
  private bindPose(R: number[][]): Float32Array {
    const { bind, moved, correctives } = this;
    this.shaped ??= this.shape.run().slice();
    bind.set(this.shaped);
    const face = this.face.run();
    for (let i = 0; i < moved.length; i++) {
      for (let c = 0; c < 3; c++) bind[3 * moved[i] + c] += face[3 * i + c];
    }
    if (correctives) {
      R.slice(this.correctivesFrom).forEach((r, k) =>
        r.forEach((value, e) => { correctives.coefficients[9 * k + e] = value - (e % 4 === 0 ? 1 : 0); }));
      const offsets = correctives.run();
      for (let i = 0; i < bind.length; i++) bind[i] += offsets[i];
    }
    return bind;
  }

  /** Each skinning joint's bind-to-world transform: 12 numbers, its rotation (row-major), its translation. */
  private skinningTransforms(turns: number[][], R: number[][]): Float64Array {
    const { parents, rig, boneFrames } = this;
    const joints = Float64Array.from(this.templateJoints);
    addRows(joints, this.jointIdentityBasis, this.shape.coefficients, this.identityCount);
    if (this.jointExpressionBasis) addRows(joints, this.jointExpressionBasis, this.face.coefficients, this.expressionCount);
    // Forward kinematics: rotation W, position T.
    const W: number[][] = [], T: number[][] = [];
    for (let j = 0; j < R.length; j++) {
      const p = parents[j];
      // Its offset from its parent (the root's: from the origin, moved by the translation).
      const at = [0, 1, 2].map((c) => joints[3 * j + c] + (j === 0 ? this.translation[c] : -joints[3 * p + c]));
      W.push(j === 0 ? R[0] : multiply(W[p], R[j]));
      T.push(j === 0 ? at : transform(W[p], at).map((v, c) => v + T[p][c]));
    }
    const count = rig ? rig.follows.length : R.length;
    const out = new Float64Array(12 * count);
    for (let d = 0; d < count; d++) {
      const j = rig ? rig.follows[d] : d;
      let r = W[j];
      const driver = rig ? rig.twistOf[d] : -1;
      if (rig && boneFrames && driver >= 0) {
        // Turned about j's bone by its share of the driver's twist; j's own twist is in W already.
        const axis = [boneFrames[9 * j + 2], boneFrames[9 * j + 5], boneFrames[9 * j + 8]];
        const angle = (rig.fraction[d] - (driver === j ? 1 : 0)) * twistAbout(turns[driver], axis);
        r = multiply(r, rotation(axis.map((a) => a * angle)));
      }
      const moved = transform(r, joints.subarray(3 * j, 3 * j + 3));
      out.set(r, 12 * d);
      for (let c = 0; c < 3; c++) out[12 * d + 9 + c] = T[j][c] - moved[c];
    }
    return out;
  }
}

const finite = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** out += Σ_k c[k] · row k of `basis` (`count` rows of out.length). */
function addRows(out: Float64Array, basis: Float32Array, c: ArrayLike<number>, count: number): void {
  for (let k = 0; k < count; k++) {
    if (c[k] === 0) continue;
    for (let i = 0; i < out.length; i++) out[i] += c[k] * basis[k * out.length + i];
  }
}

/** Rodrigues, row-major, as GNM's axis_angle_to_rotation_matrix (its epsilon on the squared angle). */
function rotation([x, y, z]: number[]): number[] {
  const angle = Math.sqrt(Math.max(x * x + y * y + z * z, 1e-8));
  const a = x / angle, b = y / angle, c = z / angle;
  const s = Math.sin(angle), t = 1 - Math.cos(angle);
  return [
    1 - t * (b * b + c * c), t * a * b - s * c, t * a * c + s * b,
    t * a * b + s * c, 1 - t * (a * a + c * c), t * b * c - s * a,
    t * a * c - s * b, t * b * c + s * a, 1 - t * (a * a + b * b),
  ];
}

/** How far the axis-angle rotation `r` turns about the unit `axis` (its swing-twist decomposition). */
function twistAbout(r: number[], axis: number[]): number {
  const half = Math.hypot(...r) / 2;
  const scale = half < 1e-6 ? 0.5 : (0.5 * Math.sin(half)) / half;
  return 2 * Math.atan2(scale * (r[0] * axis[0] + r[1] * axis[1] + r[2] * axis[2]), Math.cos(half));
}

function multiply(p: number[], q: number[]): number[] {
  return Array.from({ length: 9 }, (_, e) => {
    const r = Math.floor(e / 3), c = e % 3;
    return p[3 * r] * q[c] + p[3 * r + 1] * q[3 + c] + p[3 * r + 2] * q[6 + c];
  });
}

/** The 3x3 `m` times `v`. */
function transform(m: ArrayLike<number>, v: ArrayLike<number>): number[] {
  return [0, 1, 2].map((r) => m[3 * r] * v[0] + m[3 * r + 1] * v[1] + m[3 * r + 2] * v[2]);
}
