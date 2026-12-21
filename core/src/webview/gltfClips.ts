// A glTF's animations (skinned, morph-target or node clips) on the item timeline: one clip at a time,
// posed at a time in seconds by three's AnimationMixer. Frame k of the timeline is time k / fps, so a
// clip plays in real time at any rate; between frames it is posed at once (drawAt), when the scene
// interpolates.
import * as THREE from "three";

export class GltfClips {
  readonly names: string[];
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions: THREE.AnimationAction[];
  private index = 0;

  constructor(root: THREE.Object3D, clips: THREE.AnimationClip[]) {
    this.names = clips.map((c, i) => c.name || `Animation ${i + 1}`);
    this.mixer = new THREE.AnimationMixer(root);
    this.actions = clips.map((c) => {
      const action = this.mixer.clipAction(c);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true; // its end holds its last pose, not its first
      return action;
    });
    this.actions[0].play();
    this.pose(0);
  }

  /** The clip playing (an index into names). */
  get clip(): number {
    return this.index;
  }

  /** Its length, in seconds. */
  get duration(): number {
    return this.actions[this.index].getClip().duration;
  }

  /** Play clip `index` instead (clamped), posed at `seconds`. */
  setClip(index: number, seconds: number): void {
    const next = Math.min(Math.max(Math.round(index), 0), this.actions.length - 1);
    if (next === this.index) return;
    this.actions[this.index].stop();
    this.index = next;
    this.actions[next].play();
    this.pose(seconds);
  }

  /** Pose the clip at `seconds`, held within it. */
  pose(seconds: number): void {
    const action = this.actions[this.index];
    action.time = Math.min(Math.max(seconds, 0), this.duration);
    action.paused = false; // a clip that reached its end pauses there (clampWhenFinished)
    action.enabled = true;
    this.mixer.update(0);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
  }
}
