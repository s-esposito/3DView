// A GNM Head's or Body's parameters (messages.ts HeadParams, BodyParams) turned into what its model takes: merged with what
// the head has, the named expressions decoded, a seed turned into identity coefficients, degrees into
// GNM's axis-angle joint rotations. Pure.
import { HEAD_EXPRESSIONS, type BodyParams, type HeadExpression, type JointAngles } from "../../shared/messages";
import type { ParametricModel } from "../parametric/model";
import type { GnmDecoder } from "./decoder";

type Angles3 = [number, number, number];

/** A figure's (a head's or a body's) parameters, every field filled; `expression` / `identity` null while the named
 *  expressions / the seed are in use. */
export interface FigureState {
  expressions: Partial<Record<HeadExpression, number>>;
  variation: number;
  expression: number[] | null;
  identitySeed: number;
  identity: number[] | null;
  neck: Angles3;
  head: Angles3;
  eyes: [number, number];
  /** A body's other joints (GnmFigure.set keeps those it has). */
  joints: JointAngles;
  /** The animation playing (its URL and name), or null. Changed by GnmFigure.setAnimation once its file is
   *  read, never by mergeFigure. */
  animation: string | null;
  animationName: string | null;
  /** The texture tiles in use (URLs and names, by tile), or null; as the animation, set once read. */
  textures: Record<string, string> | null;
  textureNames: Record<string, string> | null;
}

/** The joints with fields of their own (`neck`, `head`, `eyes`). */
export const HEAD_JOINTS: readonly string[] = ["neck", "head", "left_eye", "right_eye"];

export const NEUTRAL: FigureState = {
  expressions: {}, variation: 0, expression: null, identitySeed: 0, identity: null,
  neck: [0, 0, 0], head: [0, 0, 0], eyes: [0, 0], joints: {}, animation: null, animationName: null,
  textures: null, textureNames: null,
};

const finite = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const seed = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(Math.abs(Math.trunc(v)), 2 ** 31 - 1) : fallback;
const angles = <T extends number[]>(v: unknown, fallback: T): T =>
  Array.isArray(v) ? (fallback.map((d, i) => Math.max(-90, Math.min(90, finite(v[i], d)))) as T) : fallback;
const coefficients = (v: unknown): number[] | undefined => (Array.isArray(v) ? v.map((c) => finite(c)) : undefined);

/** `params` merged into `state`: each field given replaces the figure's, what is not valid is ignored.
 *  The animation and the textures are left as they are (their files are read first: Viewer.setFigure). */
export function mergeFigure(state: FigureState, params: BodyParams): FigureState {
  const next = { ...state };
  if (params.expressions && typeof params.expressions === "object") {
    next.expressions = {};
    for (const name of HEAD_EXPRESSIONS) {
      const weight = Math.min(finite(params.expressions[name]), 1);
      if (weight > 0) next.expressions[name] = weight;
    }
    next.expression = null;
  }
  next.variation = seed(params.variation, next.variation);
  const expression = coefficients(params.expression);
  if (expression) next.expression = expression;
  if (params.identitySeed !== undefined) {
    next.identitySeed = seed(params.identitySeed, next.identitySeed);
    next.identity = null;
  }
  const identity = coefficients(params.identity);
  if (identity) next.identity = identity;
  next.neck = angles(params.neck, next.neck);
  next.head = angles(params.head, next.head);
  next.eyes = angles(params.eyes, next.eyes);
  if (params.joints && typeof params.joints === "object" && !Array.isArray(params.joints)) {
    next.joints = {};
    for (const [name, v] of Object.entries(params.joints)) {
      if (!Array.isArray(v)) continue;
      const turned = [0, 1, 2].map((c) => Math.max(-180, Math.min(180, finite(v[c])))) as Angles3;
      if (turned.some((d) => d !== 0)) next.joints[name] = turned;
    }
  }
  return next;
}

/** Every field of `state`, as setHead / setBody take them: merged into any figure, it gives that one `state`. */
export function fullFigure(state: FigureState): BodyParams {
  return {
    expressions: { ...state.expressions }, variation: state.variation, identitySeed: state.identitySeed,
    neck: [...state.neck], head: [...state.head], eyes: [...state.eyes], joints: { ...state.joints },
    animation: state.animation, ...(state.animationName && { animationName: state.animationName }),
    textures: state.textures && { ...state.textures }, ...(state.textureNames && { textureNames: { ...state.textureNames } }),
    ...(state.expression && { expression: state.expression }),
    ...(state.identity && { identity: state.identity }),
  };
}

/** The fields of `state` not at their default: what `state` and the manifest carry. */
export function figureFields(state: FigureState): BodyParams {
  const out: BodyParams = {};
  if (state.expression) out.expression = state.expression;
  else {
    if (Object.keys(state.expressions).length > 0) out.expressions = { ...state.expressions };
    if (state.variation !== 0) out.variation = state.variation;
  }
  if (state.identity) out.identity = state.identity;
  else if (state.identitySeed !== 0) out.identitySeed = state.identitySeed;
  for (const key of ["neck", "head", "eyes"] as const) {
    if (state[key].some((d) => d !== 0)) (out as Record<string, number[]>)[key] = [...state[key]];
  }
  if (Object.keys(state.joints).length > 0) out.joints = { ...state.joints };
  if (state.animation) {
    out.animation = state.animation;
    if (state.animationName) out.animationName = state.animationName;
  }
  if (state.textures) {
    out.textures = { ...state.textures };
    if (state.textureNames) out.textureNames = { ...state.textureNames };
  }
  return out;
}

/** The expression coefficients: the raw ones, else the named expressions decoded — their mix
 *  (normalised, as GNM's blend_expressions does) scaled by their sum up to 1, so one weight moves the
 *  face linearly from neutral (GNM is linear in its coefficients; the decoder is not, and its zero
 *  input is no neutral face). */
export function expressionCoefficients(state: FigureState, decoder: GnmDecoder): ArrayLike<number> {
  if (state.expression) return state.expression;
  const weights = HEAD_EXPRESSIONS.map((name) => state.expressions[name] ?? 0);
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return [];
  const latent = state.variation === 0 ? [] : gaussians(state.variation * 2 + 1, decoder.latentSize);
  const out = decoder.decode(latent, weights.map((w) => w / sum));
  const amount = Math.min(sum, 1);
  return amount === 1 ? out : out.map((c) => c * amount);
}

/** The identity coefficients: the raw ones, else drawn from N(0, 1) by the seed (0: the average one). */
export function identityCoefficients(state: FigureState, model: Pick<ParametricModel, "identityCount" | "identityFrom">): ArrayLike<number> {
  return state.identity ?? (state.identitySeed === 0 ? [] : model.identityFrom(gaussians(state.identitySeed * 2, model.identityCount)));
}

/** The neck's, the head's and both eyes' rotations, by joint name: axis-angle along the model's axes (radians,
 *  3 per joint). */
export function headRotations(state: FigureState, jointNames: readonly string[]): Float32Array {
  const out = new Float32Array(3 * jointNames.length);
  const byName: Record<string, Angles3> = {
    neck: state.neck, head: state.head,
    left_eye: [state.eyes[0], state.eyes[1], 0], right_eye: [state.eyes[0], state.eyes[1], 0],
  };
  jointNames.forEach((name, j) => {
    const a = byName[name];
    if (a) out.set(axisAngle(a), 3 * j);
  });
  return out;
}

/** What setPose takes: the head's rotations, and a body's other joints, given in their bones' frames as it is. */
export function jointRotations(state: FigureState, model: ParametricModel): Float32Array {
  const out = model.toJointFrames(headRotations(state, model.jointNames));
  for (const [name, angles] of Object.entries(state.joints)) {
    out.set(angles.map((d) => (d * Math.PI) / 180), 3 * model.jointNames.indexOf(name));
  }
  return out;
}

/** [nod, turn, tilt] degrees → axis-angle: turn (about +y) of nod (about +x) of tilt (about +z). In
 *  GNM's frame +x is the head's left, +y up, +z where it faces, so a positive nod looks down, a positive
 *  turn toward its left, a positive tilt toward its right shoulder. */
export function axisAngle([nod, turn, tilt]: Angles3): Angles3 {
  const half = (d: number) => (d * Math.PI) / 360;
  const [x, y, z] = [half(nod), half(turn), half(tilt)];
  // Quaternions (w, x, y, z): q = qy · qx · qz.
  const qy = [Math.cos(y), 0, Math.sin(y), 0];
  const qx = [Math.cos(x), Math.sin(x), 0, 0];
  const qz = [Math.cos(z), 0, 0, Math.sin(z)];
  const [w, i, j, k] = multiply(multiply(qy, qx), qz);
  const s = Math.hypot(i, j, k);
  if (s < 1e-12) return [0, 0, 0];
  const angle = 2 * Math.atan2(s, w);
  return [(i / s) * angle, (j / s) * angle, (k / s) * angle];
}

function multiply([aw, ax, ay, az]: number[], [bw, bx, by, bz]: number[]): number[] {
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

/** `count` draws from N(0, 1), the same for the same seed everywhere: mulberry32, Box–Muller. */
export function gaussians(seed: number, count: number): number[] {
  let t = seed >>> 0;
  const uniform = () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
  const out: number[] = [];
  while (out.length < count) {
    const u = 1 - uniform(); // (0, 1]: log(0) is not a number
    const v = uniform();
    const r = Math.sqrt(-2 * Math.log(u));
    out.push(r * Math.cos(2 * Math.PI * v), r * Math.sin(2 * Math.PI * v));
  }
  return out.slice(0, count);
}
