// A glTF's animations (skinned, morph-target or node clips) on the item timeline: one clip at a time,
// posed at a time in seconds by three's AnimationMixer. Frame k of the timeline is time k / fps, so a
// clip plays in real time at any rate; between frames it is posed at once (drawAt), when the scene
// interpolates.
import * as THREE from "three";

/** The most poses `extent` is measured at, and the most skinned vertices it goes over for it. */
const POSES = 33, SKINNED = 500_000;

export class GltfClips {
  readonly names: string[];
  /** What fills the whole clip, in the frame its root is in: like a sequence's, its box stays put as it plays. */
  extent = new THREE.Box3();
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions: THREE.AnimationAction[];
  private index = 0;

  constructor(private readonly root: THREE.Object3D, clips: THREE.AnimationClip[]) {
    this.names = clips.map((c, i) => c.name || `Animation ${i + 1}`);
    this.mixer = new THREE.AnimationMixer(root);
    this.actions = clips.map((c) => {
      const action = this.mixer.clipAction(c);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true; // its end holds its last pose, not its first
      return action;
    });
    this.actions[0].play();
    this.measure();
    this.pose(0);
  }

  private measure(): void {
    const { root } = this, { parent } = root, skinned: THREE.SkinnedMesh[] = [];
    root.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) skinned.push(o);
    });
    const vertices = skinned.reduce((n, m) => n + m.geometry.getAttribute("position").count, 0);
    const poses = Math.max(2, Math.min(POSES, Math.floor(SKINNED / Math.max(1, vertices))));
    const own = skinned.map(() => new THREE.Box3());
    this.extent = new THREE.Box3();
    root.parent = null; // measured in its parent's frame, not in the world
    for (let i = 0; i < poses; i++) {
      this.pose((this.duration * i) / (poses - 1));
      root.updateMatrixWorld(true);
      skinned.forEach((m, k) => {
        m.computeBoundingBox();
        own[k].union(m.boundingBox!);
      });
      this.extent.expandByObject(root);
    }
    root.parent = parent;
    root.updateWorldMatrix(true, true);
    // three culls a skinned mesh by these, and would by those of the pose it first draws.
    skinned.forEach((m, k) => {
      m.boundingBox = own[k];
      m.boundingSphere = own[k].getBoundingSphere(new THREE.Sphere());
    });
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
    this.measure();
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
