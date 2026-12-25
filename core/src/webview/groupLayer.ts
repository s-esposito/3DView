// GroupLayer (kind and type "group"): a scene item with nothing of its own but a place and one size, for others to be
// attached to (mount.ts). What is in it moves, turns, resizes, shows and hides with it.
import * as THREE from "three";
import type { SceneLayer } from "./sceneLayer";

export class GroupLayer implements SceneLayer {
  readonly kind = "group" as const;
  readonly object = new THREE.Group();
  visible = true;

  constructor(readonly id: string, public label: string) {}

  setVisible(visible: boolean): void {
    this.visible = this.object.visible = visible;
  }
  setBoxVisible(): void {}
  setWireframe(): void {}
  setShaded(): void {}
  applyAssetOptions(): void {}
  bounds(): undefined {
    return undefined;
  }
  dispose(): void {
    this.object.removeFromParent();
  }
}

/** A group's one scale from three: an uneven one would shear what is turned in it. */
export const evenScale = ([x, y, z]: readonly number[]): number => Math.cbrt(Math.abs(x * y * z));
