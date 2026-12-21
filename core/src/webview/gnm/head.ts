// A GNM Head as a mesh: GnmModel's vertices in a three.js geometry, rewritten in place when the head
// changes (positions, normals, bounds), so the asset keeps one mesh, one material and its shading
// pairs. Neutral grey, as every uncoloured mesh, in metres with +y up (the Viewer turns it upright).
import * as THREE from "three";
import type { HeadParams } from "../../shared/messages";
import type { GnmDecoder } from "./decoder";
import type { GnmModel } from "./model";
import {
  NEUTRAL_HEAD, expressionCoefficients, headFields, identityCoefficients, jointRotations, mergeHead,
  type HeadState,
} from "./params";

export class GnmHead {
  readonly mesh: THREE.Mesh;
  private current: HeadState = NEUTRAL_HEAD;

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

  /** Merge `params` in and reshape the head; false when nothing changed. */
  set(params: HeadParams): boolean {
    const next = mergeHead(this.current, params);
    if (JSON.stringify(next) === JSON.stringify(this.current)) return false;
    const { model } = this;
    if (next.identity !== this.current.identity || next.identitySeed !== this.current.identitySeed) {
      model.setIdentity(identityCoefficients(next, model.identityCount));
    }
    const face = (s: HeadState) => JSON.stringify([s.expressions, s.variation, s.expression]);
    if (face(next) !== face(this.current)) model.setExpression(expressionCoefficients(next, this.decoder));
    model.setPose(jointRotations(next, model.jointNames));
    this.current = next;
    this.update();
    return true;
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
