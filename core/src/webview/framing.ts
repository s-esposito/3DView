// Where a camera goes so that points just fill its picture: as near as they allow, whichever way it looks. Pure.
import * as THREE from "three";
import { bulkBox } from "./splats";

export interface Framing {
  /** How the camera is turned, as a three.js one (it looks along -z, y up). */
  turned: THREE.Quaternion;
  /** What is up where the points are. */
  up: THREE.Vector3;
  /** Its lens: the vertical field of view in degrees, or null for an orthographic one. */
  fov: number | null;
  /** Its picture's width over its height. */
  aspect: number;
  /** What stays free on each side, as a share of the picture. */
  margin: number;
  /** The middle of what is framed; or what the camera is to look straight at, if it is to (`straight`). */
  middle: THREE.Vector3;
  straight?: boolean;
  /** In the picture for a whole turn, of them or of the camera, about the upright axis through `middle`. */
  turn?: boolean;
}

export interface Framed {
  position: THREE.Vector3;
  /** How far ahead of it is the point it is about: beside `middle`, or of a turn on its axis, so that it stays there. */
  focus: number;
  /** How much an orthographic one shows from top to bottom. */
  height: number;
}

/** How finely a turn is looked at: heights, and angles. */
const RINGS = 512;
const TURNS = 64;
/** How many points are enough to tell where most of them are. */
const SAMPLES = 20000;

/** `points`: x y z each, in the frame of all the rest. Null: there are none. */
export function frame(points: Float32Array, { turned, up, fov, aspect, margin, middle, straight, turn }: Framing): Framed | null {
  const seen = turn ? wholeTurn(points, middle, up) : points;
  const [right, top, back] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((v) => new THREE.Vector3(...v as [number, number, number]).applyQuaternion(turned));
  const share = 1 - 2 * margin, half = fov === null ? 0 : Math.tan(THREE.MathUtils.degToRad(fov / 2)) * share, wide = half * aspect;
  // A point is in the picture if x + wide * z is at most the camera's, and so for the other three sides: the largest of each count.
  let [l, r, b, t, near] = [-Infinity, -Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < seen.length; i += 3) {
    const [px, py, pz] = [seen[i] - middle.x, seen[i + 1] - middle.y, seen[i + 2] - middle.z];
    if (!Number.isFinite(px + py + pz)) continue;
    const x = px * right.x + py * right.y + pz * right.z, y = px * top.x + py * top.y + pz * top.z, z = px * back.x + py * back.y + pz * back.z;
    l = Math.max(l, wide * z - x);
    r = Math.max(r, wide * z + x);
    b = Math.max(b, half * z - y);
    t = Math.max(t, half * z + y);
    near = Math.max(near, z);
  }
  if (near === -Infinity) return null;
  if (straight || turn) l = r = Math.max(l, r); // it goes round `middle`: straight over it
  if (straight) b = t = Math.max(b, t);
  const across = Math.max(l + r, 1e-6), down = Math.max(b + t, 1e-6);
  const height = Math.max(down, across / aspect) / share;
  const away = fov === null ? near + height : Math.max(across / (2 * wide), down / (2 * half));
  const x = (r - l) / 2, y = (t - b) / 2;
  const position = middle.clone().addScaledVector(right, x).addScaledVector(top, y).addScaledVector(back, away);
  // Of a turn, where it looks across the axis; from above there is no one such point.
  const axis = up.clone().normalize(), aside = position.clone().sub(middle).projectOnPlane(axis), over = back.clone().projectOnPlane(axis);
  const focus = turn && over.length() > 0.05 ? aside.length() / over.length() : away;
  return { position, focus: focus > 0 ? focus : away, height };
}

/** All the places that `points` come to in a whole turn, at their widest at each height. */
function wholeTurn(points: Float32Array, middle: THREE.Vector3, up: THREE.Vector3): Float32Array {
  const axis = up.clone().normalize(), side = new THREE.Vector3(...(Math.abs(axis.x) < 0.9 ? [1, 0, 0] as const : [0, 1, 0] as const)).cross(axis).normalize();
  const other = axis.clone().cross(side), p = new THREE.Vector3();
  const each = (visit: (height: number, radius: number) => void) => {
    for (let i = 0; i + 2 < points.length; i += 3) {
      p.fromArray(points, i).sub(middle);
      if (!Number.isFinite(p.x + p.y + p.z)) continue;
      const height = p.dot(axis);
      visit(height, Math.sqrt(Math.max(p.lengthSq() - height * height, 0)));
    }
  };
  let low = Infinity, high = -Infinity;
  each((height) => [low, high] = [Math.min(low, height), Math.max(high, height)]);
  if (low > high) return new Float32Array();
  // A ring for all at about one height, there once at its top and once at its bottom.
  const rings = new Float32Array(RINGS).fill(-1), step = (high - low) / RINGS || 1;
  each((height, radius) => {
    const i = Math.min(Math.floor((height - low) / step), RINGS - 1);
    rings[i] = Math.max(rings[i], radius);
  });
  const out: number[] = [];
  rings.forEach((radius, i) => {
    if (radius < 0) return;
    for (const height of [low + i * step, Math.min(low + (i + 1) * step, high)]) {
      for (let k = 0; k < TURNS; k++) {
        const angle = (2 * Math.PI * k) / TURNS;
        out.push(...p.copy(middle).addScaledVector(axis, height).addScaledVector(side, radius * Math.cos(angle)).addScaledVector(other, radius * Math.sin(angle)).toArray());
      }
    }
  });
  return new Float32Array(out);
}

/** `points` without the few far away that a capture trails: a splat's, a reconstruction's. */
export function bulkOf(points: Float32Array): Float32Array {
  const step = 3 * Math.max(1, Math.floor(points.length / 3 / SAMPLES)), axes: number[][] = [[], [], []];
  for (let i = 0; i + 2 < points.length; i += step) if (Number.isFinite(points[i] + points[i + 1] + points[i + 2])) axes.forEach((axis, k) => axis.push(points[i + k]));
  const { min, max } = bulkBox(axes);
  const kept = new Float32Array(points.length);
  let n = 0;
  for (let i = 0; i + 2 < points.length; i += 3) {
    const [x, y, z] = [points[i], points[i + 1], points[i + 2]];
    if (x >= min.x && x <= max.x && y >= min.y && y <= max.y && z >= min.z && z <= max.z) kept.set([x, y, z], 3 * n++);
  }
  return kept.subarray(0, 3 * n);
}
