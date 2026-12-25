// A lens as wide as a camera's blur asks for: the points of it that a picture is drawn from, and a camera moved to
// one of them. What lies at the focus stays where it is in the picture, the rest shifts, and the mean of all these
// drawings is the blurred picture (averager.ts). Pure.
import * as THREE from "three";
import type { ShotSettings } from "./shotLayer";

/** The `i`-th number of a sequence in `base` that fills 0..1 evenly, however many of it are taken. */
function halton(i: number, base: number): number {
  let value = 0;
  for (let share = 1 / base; i > 0; i = Math.floor(i / base), share /= base) value += (i % base) * share;
  return value;
}

/** One drawing of many: where on the lens it is from (within a circle of radius 1), and how far it is shifted in the
 *  picture, in pixels (within half a one: the mean then has smooth edges). */
export interface LensPoint {
  lens: [number, number];
  shift: [number, number];
}

/** The first is the middle of both: alone, it is the picture without a blur. */
export function lensPoint(i: number): LensPoint {
  const radius = Math.sqrt(halton(i, 2)), angle = 2 * Math.PI * halton(i, 3);
  return {
    lens: [radius * Math.cos(angle), radius * Math.sin(angle)],
    shift: i === 0 ? [0, 0] : [halton(i, 5) - 0.5, halton(i, 7) - 0.5],
  };
}

/** What of a camera's settings makes its blur. */
type LensSettings = Pick<ShotSettings, "projection" | "blur" | "focus" | "fov">;

/** How many drawings a picture, or a video's frame, is the mean of, with a camera that blurs. */
export const SAMPLES = { picture: 64, video: 16 } as const;
export const MAX_SAMPLES = 1024;

export const blurs = ({ projection, blur }: LensSettings): boolean => projection === "perspective" && blur > 0;

/** How many drawings a picture with `shot` is the mean of: as `given`, else one where it does not blur. */
export function samplesOf(shot: { settings: LensSettings } | undefined, blurred: number, given?: number): number {
  if (given === undefined) return shot && blurs(shot.settings) ? blurred : 1;
  if (!Number.isInteger(given) || given < 1 || given > MAX_SAMPLES) throw new Error(`samples: a whole number from 1 to ${MAX_SAMPLES}.`);
  return given;
}

/** The lens as a disc, in the scene's units: its `radius`, with which a far-off point of light is `blur` of the
 *  picture's height wide, and how far away all is sharp. */
export interface Lens {
  radius: number;
  focus: number;
}

export function lensOf(settings: LensSettings): Lens {
  const { blur, focus, fov } = settings;
  return { radius: blurs(settings) ? blur * focus * Math.tan(THREE.MathUtils.degToRad(fov / 2)) : 0, focus };
}

/** Move `camera` to a point of its lens (none: only its picture is shifted), for a picture of `size` pixels; what it returns puts it back. */
export function toLensPoint(
  camera: THREE.Camera, { lens, shift }: LensPoint, { radius, focus }: Lens = { radius: 0, focus: 1 }, size: { width: number; height: number }
): () => void {
  const position = camera.position.clone(), projection = camera.projectionMatrix.clone();
  const [x, y] = lens.map((v) => v * radius), m = camera.projectionMatrix.elements;
  camera.position.add(new THREE.Vector3(x, y, 0).applyQuaternion(camera.quaternion));
  const flat = (camera as THREE.OrthographicCamera).isOrthographicCamera; // its picture is shifted alike at every depth
  const [dx, dy] = [(2 * shift[0]) / size.width, (2 * shift[1]) / size.height];
  if (flat) {
    m[12] += dx;
    m[13] += dy;
  } else {
    m[8] -= (x * m[0]) / focus + dx;
    m[9] -= (y * m[5]) / focus + dy;
  }
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  return () => {
    camera.position.copy(position);
    camera.projectionMatrix.copy(projection);
    camera.projectionMatrixInverse.copy(projection).invert();
    camera.updateMatrixWorld(); // a click's ray starts from it
  };
}
