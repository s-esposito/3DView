// What a timeline can animate: one entry per property, with what takes it back after the draw. A new one is an
// entry here and its name in messages.ts TimelineProperty; the checks, the player and an editor read this list.
import * as THREE from "three";
import { PHYSICS_EVENTS, type PhysicsEvent, type TimelineProperty } from "../../shared/messages";
import { AssetLayer } from "../assetLayer";
import { LightLayer } from "../lightLayer";
import { MAX_BLUR, SHOT_FOV, ShotLayer } from "../shotLayer";
import { evenScale } from "../groupLayer";
import { Mount } from "../mount";
import { cssColor, isPoint } from "../config";
import { hasScale, type SceneLayer } from "../sceneLayer";

/** What the values of a property are, as the player computes with them. */
interface ValueTypes {
  number: number;
  vector: THREE.Vector3;
  rotation: THREE.Quaternion;
  color: THREE.Color;
  switch: boolean;
  /** The id of a camera item. */
  camera: string;
  /** What happens to it in the physics. */
  event: PhysicsEvent;
}
export type ValueType = keyof ValueTypes;

/** What is drawn, for the properties of no item: the camera of the draw and what it looks at (both in the
 *  world), the way from the scene's frame to the world, and the scene's ambient light. */
export interface Stage {
  camera: THREE.Camera;
  target: THREE.Vector3;
  root: THREE.Object3D;
  /** The view's tilt about the way it looks, in radians. */
  roll: number;
  /** The middle of the scene, in its own frame. */
  center: THREE.Vector3;
  ambient: number;
  /** The frames an item has of its own (a sequence, an animation), if any, and what goes to a position in them. */
  frames(item: SceneLayer): { count: number; at: number } | undefined;
  goTo(item: SceneLayer, position: number): void;
  /** Whether it is a body that moves in the physics. */
  falls(item: SceneLayer): boolean;
}

interface Entry<T extends ValueType, On> {
  type: T;
  /** Whether it is a property of this item. */
  has?(item: SceneLayer, stage: Stage): boolean;
  read(on: On, stage: Stage): ValueTypes[T];
  /** What a pattern without keys scales, where `apply` changes what `read` gives for good. */
  full?: ValueTypes[T];
  /** Note what `apply` changes; what it returns puts that back. Properties that share one are kept once. */
  keep?(on: On): () => void;
  /** Show `value`. */
  apply(on: On, value: ValueTypes[T], stage: Stage, center?: THREE.Vector3): void;
  /** How many parts it can have a pattern run over (a string's bulbs), and scaling each by its factor. */
  parts?(on: On): number;
  applyToParts?(on: On, factors: Float32Array): void;
  /** It moves the camera: only for a draw with the camera the timeline has. */
  camera?: true;
}
const item = <T extends ValueType, L extends SceneLayer = SceneLayer>(e: Entry<T, L>) => ({ ...e, of: "item" as const });
const scene = <T extends ValueType>(e: Entry<T, Stage>) => ({ ...e, of: "scene" as const });
const isLight = (l: SceneLayer) => l instanceof LightLayer;
const stringOf = (l: SceneLayer) => (l instanceof AssetLayer ? l.lightString : undefined);
const glows = (l: SceneLayer) => isLight(l) || !!stringOf(l);
/** What a light and a string of lights share: settings, replaced (never written into) for the draw. */
const lamp = (l: SceneLayer) => (l instanceof LightLayer ? l : stringOf(l)!) as { settings: { intensity: number } };
const patch = <S extends object>(on: { settings: S }, part: Partial<S>) => void (on.settings = { ...on.settings, ...part });
const turns = (l: SceneLayer) => placed(l) && l.kind !== "text" // always faces the view, at its own size
  && !(l instanceof ShotLayer && l.settings.lookAt); // turns to that
const isLens = (l: SceneLayer): l is ShotLayer => l instanceof ShotLayer && l.settings.projection === "perspective";
const placed = (l: SceneLayer) => l.kind !== "environment"; // an environment has no place, and is in use, not visible

const look = ({ camera, target, roll }: Stage) => {
  camera.lookAt(target);
  camera.rotateZ(roll);
};

const UP = new THREE.Vector3(0, 1, 0), ORIGIN = new THREE.Vector3();
const _turn = new THREE.Quaternion();

/** Turn `position` and `quaternion` by `degrees` about the vertical axis through `center`. */
function orbit(position: THREE.Vector3, quaternion: THREE.Quaternion, center: THREE.Vector3, degrees: number): void {
  _turn.setFromAxisAngle(UP, THREE.MathUtils.degToRad(degrees));
  position.sub(center).applyQuaternion(_turn).add(center);
  quaternion.premultiply(_turn);
}

const worldQuaternion = (o: THREE.Object3D) => o.getWorldQuaternion(new THREE.Quaternion());

function keepPlace(l: SceneLayer): () => void {
  const { object } = l;
  const position = object.position.clone(), quaternion = object.quaternion.clone(), scale = object.scale.clone();
  const home = l instanceof LightLayer ? l.home : undefined;
  if (l instanceof LightLayer) {
    object.updateWorldMatrix(true, false);
    l.home ??= new THREE.Vector3().setFromMatrixPosition(object.matrixWorld); // its reach goes by where it was put
  }
  return () => {
    object.position.copy(position);
    object.quaternion.copy(quaternion);
    object.scale.copy(scale);
    object.updateMatrix(); // the scene's bounds read it
    if (l instanceof LightLayer) l.home = home;
  };
}

function keepLamp(l: SceneLayer): () => void {
  const on = lamp(l), { settings } = on, string = stringOf(l);
  return () => {
    on.settings = settings;
    if (string) string.factors = null;
  };
}

function keepShot(l: ShotLayer): () => void {
  const { settings } = l;
  return () => void (l.settings = settings);
}

function keepShown(l: SceneLayer): () => void {
  if (l instanceof LightLayer) return keepLamp(l);
  const { visible } = l, shown = l.object.visible;
  return () => {
    l.visible = visible;
    l.object.visible = shown;
  };
}

function keepCamera({ camera }: Stage): () => void {
  const position = camera.position.clone(), quaternion = camera.quaternion.clone();
  return () => {
    camera.position.copy(position);
    camera.quaternion.copy(quaternion);
  };
}

/** In the order they are applied: an orbit turns an item from where its position has it, and what is not
 *  visible has no intensity. */
export const PROPERTIES = {
  position: item<"vector">({
    type: "vector", has: placed, keep: keepPlace,
    read: (l) => l.object.position.clone(), apply: (l, v) => void l.object.position.copy(v),
  }),
  rotation: item<"rotation">({
    type: "rotation", has: turns, keep: keepPlace,
    read: (l) => l.object.quaternion.clone(), apply: (l, q) => void l.object.quaternion.copy(q),
  }),
  scale: item<"vector">({
    type: "vector", has: hasScale, keep: keepPlace,
    read: (l) => l.object.scale.clone(), apply: (l, v) => void (l.kind === "group" ? l.object.scale.setScalar(evenScale(v.toArray())) : l.object.scale.copy(v)),
  }),
  orbit: item<"number">({
    type: "number", keep: keepPlace, read: () => 0,
    has: placed,
    // One attached to another goes round that, both in the frame it is placed in.
    apply: (l, degrees, stage, center) =>
      orbit(l.object.position, l.object.quaternion, center ?? (l.object.parent instanceof Mount ? ORIGIN : stage.center), degrees),
  }),
  intensity: item<"number">({
    type: "number", has: glows, keep: keepLamp, read: (l) => lamp(l).settings.intensity,
    apply: (l, v) => patch(lamp(l), { intensity: Math.max(0, v) }),
    parts: (l) => stringOf(l)?.settings.count ?? 0,
    applyToParts: (l, factors) => {
      const string = stringOf(l)!, had = string.factors;
      string.factors = had ? factors.map((f, i) => f * had[i]) : factors;
    },
  }),
  color: item<"color">({
    type: "color", has: glows, keep: keepLamp,
    read: (l) => new THREE.Color(l instanceof LightLayer ? l.settings.color : stringOf(l)!.settings.colors[0]),
    apply: (l, c) => {
      if (l instanceof LightLayer) patch(l, { color: c.getHex() });
      else patch(stringOf(l)!, { colors: [c.getHex()] });
    },
  }),
  reveal: item<"number">({
    type: "number", has: (l) => !!stringOf(l), keep: keepLamp, read: (l) => stringOf(l)!.settings.reveal,
    apply: (l, v) => patch(stringOf(l)!, { reveal: v }),
  }),
  shift: item<"number">({
    type: "number", has: (l) => !!stringOf(l), keep: keepLamp, read: (l) => stringOf(l)!.settings.shift,
    apply: (l, v) => patch(stringOf(l)!, { shift: v }),
  }),
  // Not taken back after the draw: where an item is in its animation is playback, not how it was set.
  progress: item<"number">({
    type: "number", has: (l, stage) => (stage.frames(l)?.count ?? 0) > 1,
    read: (l, stage) => stage.frames(l)!.at / (stage.frames(l)!.count - 1), full: 1,
    apply: (l, v, stage) => stage.goTo(l, THREE.MathUtils.clamp(v, 0, 1) * (stage.frames(l)!.count - 1)),
  }),
  // Of the simulation's take (physics/takes.ts), not laid over the scene.
  physics: item<"event">({ type: "event", has: (l, stage) => stage.falls(l), read: () => "release", apply: () => {} }),
  visible: item<"switch">({
    type: "switch", has: (l) => placed(l) && l.kind !== "camera", keep: keepShown, read: () => true,
    apply: (l, on) => { // one a person hid stays hidden
      if (on) return;
      // A light shines at no strength: without it, three would build every lit mesh's shader again.
      if (l instanceof LightLayer) patch(l, { intensity: 0 });
      else l.visible = l.object.visible = false;
    },
  }),
  // A camera's (shotLayer.ts); it turns to what it looks at once all is in its place (Viewer.showTimeline).
  lookAt: item<"vector", ShotLayer>({
    type: "vector", has: (l) => l instanceof ShotLayer && isPoint(l.settings.lookAt), keep: keepShot,
    read: (l) => new THREE.Vector3(...(l.settings.lookAt as [number, number, number])),
    apply: (l, v) => patch(l, { lookAt: v.toArray() }),
  }),
  focus: item<"number", ShotLayer>({
    type: "number", has: (l) => isLens(l) && !l.settings.autofocus, keep: keepShot,
    read: (l) => l.settings.focus, apply: (l, v) => patch(l, { focus: Math.max(1e-6, v) }),
  }),
  fov: item<"number", ShotLayer>({
    type: "number", has: isLens, keep: keepShot,
    read: (l) => l.settings.fov, apply: (l, v) => patch(l, { fov: THREE.MathUtils.clamp(v, ...SHOT_FOV) }),
  }),
  blur: item<"number", ShotLayer>({
    type: "number", has: isLens, keep: keepShot,
    read: (l) => l.settings.blur, apply: (l, v) => patch(l, { blur: THREE.MathUtils.clamp(v, 0, MAX_BLUR) }),
  }),
  ambient: scene<"number">({
    type: "number", read: (s) => s.ambient, apply: (s, v) => void (s.ambient = Math.max(0, v)),
    keep: (s) => {
      const { ambient } = s;
      return () => void (s.ambient = ambient);
    },
  }),
  // Which camera the view goes with: `TimelinePlayer.star`, not laid over the scene.
  camera: scene<"camera">({ type: "camera", read: () => "", apply: () => {} }),
  cameraPosition: scene<"vector">({
    type: "vector", camera: true, keep: keepCamera,
    read: (s) => s.root.worldToLocal(s.camera.position.clone()),
    apply: (s, v) => {
      s.camera.position.copy(s.root.localToWorld(v.clone()));
      look(s);
    },
  }),
  cameraTarget: scene<"vector">({
    type: "vector", camera: true, keep: keepCamera,
    read: (s) => s.root.worldToLocal(s.target.clone()),
    apply: (s, v) => {
      s.target.copy(s.root.localToWorld(v.clone()));
      look(s);
    },
  }),
  cameraOrbit: scene<"number">({
    type: "number", camera: true, keep: keepCamera, read: () => 0,
    apply: (s, degrees) => orbit(s.camera.position, s.camera.quaternion, s.target, degrees * upSign(s.root)),
  }),
} satisfies Record<TimelineProperty, unknown>;

/** Turning the scene Upright turns its vertical axis over: the same way round for the camera as for the items. */
const upSign = (root: THREE.Object3D) => (UP.clone().applyQuaternion(worldQuaternion(root)).y < 0 ? -1 : 1);

export const PROPERTY_NAMES = Object.keys(PROPERTIES) as TimelineProperty[];

export type Value = ValueTypes[ValueType];
/** An entry as the player uses any of them, whatever its values are and what it is of. */
export type AnyEntry = Omit<Entry<ValueType, unknown>, "apply"> & {
  of: "item" | "scene";
  apply(on: unknown, value: Value, stage: Stage, center?: THREE.Vector3): void;
};
export const entryOf = (property: TimelineProperty) => PROPERTIES[property] as unknown as AnyEntry;

/** `value` from a key as its type computes with it, or why it is none. */
export function parseValue(type: ValueType, value: unknown): Value {
  switch (type) {
    case "number":
      if (typeof value === "number" && Number.isFinite(value)) return value;
      throw new Error("value must be a number");
    case "switch":
      if (typeof value === "boolean") return value;
      throw new Error("value must be true or false");
    case "camera":
      if (typeof value === "string" && value) return value;
      throw new Error("value must be the id of a camera item");
    case "event":
      if (PHYSICS_EVENTS.includes(value as PhysicsEvent)) return value as PhysicsEvent;
      throw new Error(`value must be one of ${PHYSICS_EVENTS.join(", ")}`);
    case "vector":
      if (isPoint(value)) return new THREE.Vector3(...value);
      throw new Error("value must be [x, y, z]");
    case "rotation":
      if (isPoint(value)) {
        const [x, y, z] = value.map(THREE.MathUtils.degToRad);
        return new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
      }
      throw new Error("value must be [x, y, z] in degrees");
    case "color": {
      const color = cssColor(value);
      if (color) return color;
      throw new Error("value must be a CSS color");
    }
  }
}

/** From `a` to `b`: per component, colours in linear light, rotations the short way round. */
export function mixValues(a: Value, b: Value, f: number): Value {
  if (typeof a === "number") return a + ((b as number) - a) * f;
  if (typeof a === "boolean" || typeof a === "string") return a;
  if (a instanceof THREE.Quaternion) return a.clone().slerp(b as THREE.Quaternion, f);
  if (a instanceof THREE.Color) return a.clone().lerp(b as THREE.Color, f);
  return a.clone().lerp(b as THREE.Vector3, f);
}
