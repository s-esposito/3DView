// What an item attached to another hangs from: a node under the root that takes the other's place, as that is drawn,
// whenever three asks for matrices. So the item goes along with whatever moves the other (a hand, the timeline, the
// physics, another mount) in no particular order, and is still no part of the other's own object, which is walked for
// its meshes and disposed of whole.
import * as THREE from "three";

const _position = new THREE.Vector3(), _turn = new THREE.Quaternion(), _scale = new THREE.Vector3();

/** The same place and turn, at scale 1 (in place). */
export function unscaled(place: THREE.Matrix4): THREE.Matrix4 {
  place.decompose(_position, _turn, _scale);
  return place.compose(_position, _turn, _scale.set(1, 1, 1));
}

export class Mount extends THREE.Group {
  /** `frame`: what it goes along with; while that is not there (being read again), it stays where it was.
   *  `scaled`: whether it takes its scale too. An item's is often its size: what stands on a table is not to be as flat. */
  constructor(private readonly frame: () => THREE.Object3D | undefined, private readonly scaled: () => boolean) {
    super();
    this.matrixAutoUpdate = false;
  }

  /** Take that place; `matrix` is then it in the scene's frame. The root's own matrices are up to date. */
  private take(): void {
    const frame = this.frame(), root = this.parent;
    if (!root) return;
    if (frame) {
      frame.updateWorldMatrix(true, false);
      this.matrix.copy(root.matrixWorld).invert().multiply(frame.matrixWorld);
      if (!this.scaled()) unscaled(this.matrix);
    }
    this.matrixWorld.multiplyMatrices(root.matrixWorld, this.matrix);
  }

  override updateMatrixWorld(): void {
    this.take();
    for (const child of this.children) child.updateMatrixWorld(true);
  }

  override updateWorldMatrix(updateParents: boolean, updateChildren: boolean): void {
    if (updateParents) this.parent?.updateWorldMatrix(true, false);
    this.take();
    if (updateChildren) for (const child of this.children) child.updateWorldMatrix(false, true);
  }
}

/** The frame an item's object is placed in, in the scene's; null: that itself. */
export function frameOf(object: THREE.Object3D): THREE.Matrix4 | null {
  const { parent } = object;
  if (!(parent instanceof Mount)) return null;
  parent.updateWorldMatrix(true, false);
  return parent.matrix;
}

/** An item's place in the scene's frame. */
export function placeInScene(object: THREE.Object3D): THREE.Matrix4 {
  object.updateMatrix();
  const frame = frameOf(object);
  return frame ? frame.clone().multiply(object.matrix) : object.matrix.clone();
}

/** How large an item is drawn: its scale, and that of the groups it is in. */
export function scaleInScene(object: THREE.Object3D): THREE.Vector3 {
  const frame = frameOf(object);
  return frame ? object.scale.clone().multiplyScalar(frame.getMaxScaleOnAxis()) : object.scale;
}

/** A point of the scene's frame in the one an item is placed in. */
export function toItsFrame(object: THREE.Object3D, point: THREE.Vector3): THREE.Vector3 {
  const frame = frameOf(object);
  return frame ? point.clone().applyMatrix4(frame.clone().invert()) : point.clone();
}

/** Put an item somewhere in the scene's frame, its scale left as it is. */
export function putInScene(object: THREE.Object3D, position: THREE.Vector3, quaternion?: THREE.Quaternion): void {
  object.position.copy(toItsFrame(object, position));
  if (!quaternion) return;
  const frame = frameOf(object);
  object.quaternion.copy(quaternion);
  if (frame) object.quaternion.premultiply(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(frame)).invert());
}
