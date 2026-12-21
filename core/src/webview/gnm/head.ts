// A GNM Head as a mesh: GnmModel's vertices in a three.js geometry, rewritten in place when the head
// changes (positions, normals, bounds), so the asset keeps one mesh, one material and its shading
// pairs. Neutral grey, as every uncoloured mesh, in metres with +y up (the Viewer turns it upright).
import * as THREE from "three";
import { GnmModel } from "./model";

export class GnmHead {
  readonly mesh: THREE.Mesh;

  constructor(readonly model: GnmModel) {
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

  /** Rewrite the mesh from the model's current identity, expression and pose. */
  update(): void {
    const { geometry } = this.mesh;
    const position = geometry.getAttribute("position") as THREE.BufferAttribute;
    this.model.vertices(position.array as Float32Array);
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
}
