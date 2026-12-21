// A GNM Head as a mesh: GnmModel's vertices in a three.js geometry, rewritten in place when the head
// changes (positions, normals, bounds), so the asset keeps one mesh, one material and its shading
// pairs. Neutral grey, as every uncoloured mesh, in metres with +y up (the Viewer turns it upright).
// An animation (animation.ts) gives it frames: what the clip holds for the frame drawn, the head's
// own parameters for the rest.
import * as THREE from "three";
import type { HeadParams } from "../../shared/messages";
import type { HeadAnimation } from "./animation";
import type { GnmDecoder } from "./decoder";
import type { GnmModel } from "./model";
import {
  NEUTRAL_HEAD, expressionCoefficients, headFields, identityCoefficients, jointRotations, mergeHead,
  type HeadState,
} from "./params";

export class GnmHead {
  readonly mesh: THREE.Mesh;
  private current: HeadState = NEUTRAL_HEAD;
  /** The expression coefficients of `current`'s named expressions (decoded once per change). */
  private face: ArrayLike<number> = [];
  private clip?: HeadAnimation;
  private index = 0;
  /** Drawn between two frames (drawAt): setFrame draws a frame again even if it is the same one. */
  private between = false;

  constructor(readonly model: GnmModel, private readonly decoder: GnmDecoder) {
    const geometry = new THREE.BufferGeometry();
    // Both rewritten as the head changes (computeVertexNormals reuses the normals it finds).
    for (const name of ["position", "normal"]) {
      const attribute = new THREE.BufferAttribute(new Float32Array(3 * model.vertexCount), 3);
      geometry.setAttribute(name, attribute.setUsage(THREE.DynamicDrawUsage));
    }
    geometry.setIndex(new THREE.BufferAttribute(model.triangles, 1));
    this.mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness: 0, roughness: 1 })
    );
    this.update();
  }

  /** Its parameters, every field filled. */
  get state(): HeadState {
    return this.current;
  }

  /** Its parameters not at their default (ItemState.head, the manifest). */
  get fields(): HeadParams {
    return headFields(this.current);
  }

  /** The animation playing, if any. */
  get animation(): HeadAnimation | undefined {
    return this.clip;
  }

  /** The animation's frame drawn. */
  get frame(): number {
    return this.index;
  }

  /** Merge `params` in and reshape the head; false when nothing changed. */
  set(params: HeadParams): boolean {
    const next = mergeHead(this.current, params);
    if (JSON.stringify(next) === JSON.stringify(this.current)) return false;
    const face = (s: HeadState) => JSON.stringify([s.expressions, s.variation, s.expression]);
    if (face(next) !== face(this.current)) this.face = expressionCoefficients(next, this.decoder);
    this.current = next;
    this.apply();
    return true;
  }

  /** Play `clip` (from `url`, called `name`) from its first frame, or none. */
  setAnimation(clip: HeadAnimation | undefined, url: string | null, name: string | null): void {
    this.clip = clip;
    this.index = 0;
    this.current = { ...this.current, animation: clip ? url : null, animationName: clip ? name : null };
    this.apply();
  }

  /** Draw the animation's frame `frame`, clamped to it. */
  setFrame(frame: number): void {
    const index = Math.min(Math.max(Math.round(frame), 0), Math.max((this.clip?.frameCount ?? 1) - 1, 0));
    if (index === this.index && !this.between) return;
    this.index = index;
    this.apply();
  }

  /** Draw the animation at a position between two frames: its parameters interpolated, linearly (the
   *  rotations too, as axis-angle: fine between neighbouring frames). */
  drawAt(position: number): void {
    if (!this.clip) return;
    this.apply(Math.min(Math.max(position, 0), this.clip.frameCount - 1));
  }

  /** Set the model from the animation at `position` (a frame, or between two), and the head's own
   *  parameters where it says nothing. */
  private apply(position = this.index): void {
    const { model, clip, current: s } = this;
    this.between = position !== this.index;
    const a = Math.floor(position), f = position - a;
    const at = (rows: Float32Array[] | undefined): ArrayLike<number> | undefined => {
      if (!rows) return undefined;
      const r0 = rows[Math.min(a, rows.length - 1)], r1 = rows[Math.min(a + 1, rows.length - 1)];
      return f === 0 || r0 === r1 ? r0 : r0.map((v, i) => v + f * (r1[i] - v));
    };
    model.setIdentity(at(clip?.identity) ?? identityCoefficients(s, model.identityCount));
    model.setExpression(at(clip?.expression) ?? this.face);
    model.setPose(at(clip?.rotations) ?? jointRotations(s, model.jointNames), at(clip?.translation));
    this.update();
  }

  /** Rewrite the mesh from the model's current identity, expression and pose. */
  update(): void {
    const { geometry } = this.mesh;
    const position = geometry.getAttribute("position") as THREE.BufferAttribute;
    this.model.vertices(position.array as Float32Array);
    position.needsUpdate = true; // bumps its version: shadows.ts redraws the maps
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
}
