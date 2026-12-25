// Aiming a camera: turned to what it looks at, wherever either of them is by now, with its picture upright. Pure.
import * as THREE from "three";
import type { SceneLayer } from "./sceneLayer";
import type { ShotLayer } from "./shotLayer";
import { frameOf, toItsFrame } from "./mount";

/** Turn `object` at a point of its parent's frame, as a camera item looks (along its +z, y down), with `up` upwards in
 *  its picture. Looking straight along that, it is as if it had only tilted there from the way it is turned. */
export function turnTo(object: THREE.Object3D, at: THREE.Vector3, up: THREE.Vector3): void {
  const ahead = at.clone().sub(object.position).normalize();
  if (!ahead.lengthSq()) return; // it is there: any way will do
  const own = (y: number, z: number) => new THREE.Vector3(0, y, z).applyQuaternion(object.quaternion);
  const usable = [up, own(-1, 0), own(0, -Math.sign(ahead.dot(up)))].find((v) => v.clone().cross(ahead).lengthSq() > 1e-6)!;
  object.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(at, object.position, usable.clone().negate()));
}

/** The point of an item that a camera looks at, in the world: the middle of all it ever fills, so it is steady while the
 *  item moves in itself; where it is, if it has no size. `frame`: what its content moves with. */
export function middleOf(layer: SceneLayer, frame: THREE.Object3D): THREE.Vector3 {
  frame.updateWorldMatrix(true, false);
  const bounds = layer.aside ? null : layer.bounds(), middle = new THREE.Vector3();
  if (bounds) middle.addVectors(new THREE.Vector3(...bounds.min), new THREE.Vector3(...bounds.max)).multiplyScalar(0.5);
  return middle.applyMatrix4(frame.matrixWorld);
}

/** Have `shot` look at a point of the scene's frame (`up` too), and (autofocus) be sharp there; what it returns takes that back. */
export function aim(shot: ShotLayer, at: THREE.Vector3, up: THREE.Vector3): () => void {
  const { object, settings } = shot, turn = object.quaternion.clone(), frame = frameOf(object);
  const its = toItsFrame(object, at), focus = object.position.distanceTo(its) * (frame?.getMaxScaleOnAxis() ?? 1);
  if (focus < 1e-9) return () => {};
  turnTo(object, its, frame ? up.clone().transformDirection(frame.clone().invert()) : up);
  if (settings.autofocus) shot.settings = { ...settings, focus };
  return () => {
    object.quaternion.copy(turn);
    shot.settings = settings;
  };
}
