// A camera as a scene item ("camera"): a shot that is kept, with a lens and a picture size of its own. Its frame is a
// COLMAP camera's: it looks along its +z, y down. (CameraLayer is a reconstruction's frustums.) What the view shows of
// it is a marker, never in a capture.
import * as THREE from "three";
import type { Bounds, CameraParams, ProjectionMode } from "../shared/messages";
import { orthoHalfHeight } from "./blenderCamera";
import { isPoint } from "./config";
import { buildFatLines, disposeObject } from "./builders";
import type { SceneLayer } from "./sceneLayer";

/** A camera's parameters, every one set (messages.ts CameraParams). */
export type ShotSettings = Required<CameraParams>;

export const DEFAULT_SHOT_SIZE: [number, number] = [1920, 1080];
export const SHOT_FOV = [1, 150] as const;
export const MAX_SHOT_SIDE = 16384;
export const MAX_BLUR = 0.2;
/** Of one that is all sharp, and turned by hand. */
export const PLAIN_SHOT = { blur: 0, lookAt: null, autofocus: false } as const;
const MARKER_COLOR = 0x00b8ff;
const PROJECTIONS: readonly ProjectionMode[] = ["perspective", "orthographic"];

const positive = (v: unknown, or: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : or);
const tanHalf = (fov: number) => Math.tan(THREE.MathUtils.degToRad(fov / 2));

/** `params` over `base`; what cannot be used of them is left out. Turned orthographic, it sees as much at its focus as
 *  before, unless told otherwise. */
export function mergeShot(base: ShotSettings, { projection, fov, orthoHeight, size, focus, blur, lookAt, autofocus }: CameraParams): ShotSettings {
  const at = lookAt === null || isPoint(lookAt) || typeof (lookAt as { item?: unknown })?.item === "string" ? lookAt! : base.lookAt;
  const merged: ShotSettings = {
    projection: projection && PROJECTIONS.includes(projection) ? projection : base.projection,
    fov: THREE.MathUtils.clamp(positive(fov, base.fov), ...SHOT_FOV),
    orthoHeight: positive(orthoHeight, base.orthoHeight),
    size: Array.isArray(size) && size.length === 2
      ? [0, 1].map((i) => THREE.MathUtils.clamp(Math.round(positive(size[i], base.size[i])), 1, MAX_SHOT_SIDE)) as [number, number]
      : base.size,
    focus: positive(focus, base.focus),
    blur: blur === 0 ? 0 : Math.min(positive(blur, base.blur), MAX_BLUR),
    lookAt: at,
    autofocus: at !== null && (typeof autofocus === "boolean" ? autofocus : !positive(focus, 0) && (!!lookAt || base.autofocus)),
  };
  if (merged.projection === "orthographic" && base.projection === "perspective" && orthoHeight === undefined) {
    merged.orthoHeight = heightAt(merged.focus, merged.fov);
  }
  return merged;
}

/** How much of the scene a lens sees at a distance, from top to bottom. */
export const heightAt = (distance: number, fov: number) => 2 * orthoHalfHeight(distance, fov);

/** A lens' focal length, as on a camera whose picture is 36 mm along its longer side; and back. */
export const focalLength = (fov: number, [width, height]: readonly number[]) => 18 / (tanHalf(fov) * Math.max(width / height, 1));
export const fovOf = (mm: number, [width, height]: readonly number[]) =>
  THREE.MathUtils.radToDeg(2 * Math.atan(18 / (mm * Math.max(width / height, 1))));

/** From a three.js camera's frame (looks along -z, y up) to a shot's, and back. */
export const TURNED = new THREE.Quaternion(1, 0, 0, 0);

/** A size, where only one side may be given: the other keeps `size`'s proportions. */
export function sizeOf(size: readonly [number, number], width?: number, height?: number): [number, number] {
  const wide = size[0] / size[1];
  return [width ?? (height ? height * wide : size[0]), height ?? (width ? width / wide : size[1])];
}

/** Where a picture of `size` is shown whole in an area of the view: in its middle, with room around for what is not of it. */
export function frameIn([width, height]: readonly [number, number], area: { width: number; height: number }): { width: number; height: number } {
  const across = area.width - 2 * Math.min(24, area.width * 0.06), down = area.height - 2 * Math.min(48, area.height * 0.1);
  const scale = Math.min(across / width, down / height);
  return { width: width * scale, height: height * scale };
}

export interface Pose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

/** A camera to look through and to take pictures with: a camera item, or a reconstruction's photo. */
export interface Shot {
  readonly label: string;
  readonly settings: ShotSettings;
  /** Where it is in the world, as a three.js camera (it looks along -z, y up). */
  pose(): Pose;
}

export class ShotLayer implements SceneLayer, Shot {
  readonly kind = "camera" as const;
  readonly aside = true;
  readonly object = new THREE.Group();
  visible = true;

  private marker = new THREE.Object3D();

  /** `settings`: replaced, never written into, for a draw too (the timeline, aim.ts); its marker is of those `set`.
   *  `reach`: how far that goes, in the scene's units; it is picked by it. */
  constructor(readonly id: string, public label: string, public settings: ShotSettings, private reach: number) {
    this.build();
  }

  set(params: CameraParams): void {
    this.settings = mergeShot(this.settings, params);
    this.build();
  }

  /** Resize the marker (the scene's extent changed). */
  setSize(reach: number): void {
    if (reach === this.reach) return;
    this.reach = reach;
    this.build();
  }

  showMarker(on: boolean): void {
    this.marker.visible = on;
  }

  /** The corners of its marker's picture, from the top left, clockwise: as long as wide, whatever its lens. */
  private corners(): [number, number, number][] {
    const { projection, fov, size: [width, height] } = this.settings, aspect = width / height;
    const slope = projection === "orthographic" ? 0.5 : tanHalf(fov);
    const depth = this.reach / Math.hypot(1, slope, slope * aspect), y = slope * depth, x = y * aspect;
    return [[-x, -y, depth], [x, -y, depth], [x, y, depth], [-x, y, depth]];
  }

  private build(): void {
    const { visible } = this.marker;
    disposeObject(this.marker);
    const corners = this.corners(), [left, right] = corners;
    const flat = this.settings.projection === "orthographic";
    const top = [0, left[1] - (right[0] - left[0]) * 0.25, left[2]]; // over the picture, a triangle: this way up
    this.marker = buildFatLines([
      ...corners.map((c) => [flat ? [c[0], c[1], 0] : [0, 0, 0], c]),
      ...corners.map((c, i) => [c, corners[(i + 1) % 4]]),
      [left, top], [top, right],
    ].flat(2), MARKER_COLOR, 2);
    this.marker.visible = visible;
    this.object.add(this.marker);
  }

  pose(): Pose {
    const position = new THREE.Vector3(), quaternion = new THREE.Quaternion();
    this.object.updateWorldMatrix(true, false);
    this.object.matrixWorld.decompose(position, quaternion, new THREE.Vector3());
    return { position, quaternion: quaternion.multiply(TURNED) };
  }

  /** How far in front of it a point of the world is, along where it looks. */
  distanceTo(point: THREE.Vector3): number {
    const { position, quaternion } = this.pose();
    return point.clone().sub(position).dot(new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion));
  }

  setVisible(visible: boolean): void {
    this.visible = this.object.visible = visible;
  }

  /** Its marker's box, to pick it by. */
  bounds(): Bounds {
    const [[x, y], , [x2, y2, z]] = this.corners();
    return { min: [x, y, 0], max: [x2, y2, z] };
  }

  setBoxVisible(): void {}
  setWireframe(): void {}
  setShaded(): void {}
  applyAssetOptions(): void {}

  dispose(): void {
    this.object.removeFromParent();
    disposeObject(this.marker);
  }
}
