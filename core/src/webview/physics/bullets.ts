// The bullets in flight, as drawn: where each is comes from the simulation's clock (run.ts Shot).
import * as THREE from "three";
import type { Shot } from "./run";

/** Of the distance a bullet flies: its radius, and how far its trace reaches back. */
const RADIUS = 0.009;
const TRACE = 0.12;

export class Bullets {
  readonly object = new THREE.Group();
  /** Along +y, one unit of flight long. */
  private readonly head = new THREE.CapsuleGeometry(RADIUS, 2.5 * RADIUS, 4, 12);
  private readonly trace = new THREE.ConeGeometry(0.6 * RADIUS, TRACE, 10).rotateX(Math.PI).translate(0, -TRACE / 2, 0);
  private readonly brass = new THREE.MeshBasicMaterial({ color: 0xffd08a });
  private readonly glow = new THREE.MeshBasicMaterial({ color: 0xff8a1f });

  /** Show these shots, and no others. */
  show(shots: readonly Shot[]): void {
    while (this.object.children.length < shots.length) {
      this.object.add(new THREE.Group().add(new THREE.Mesh(this.head, this.brass), new THREE.Mesh(this.trace, this.glow)));
    }
    this.object.children.forEach((bullet, i) => {
      const shot = shots[i];
      bullet.visible = shot !== undefined;
      if (!shot) return;
      const way = shot.to.clone().sub(shot.from);
      bullet.position.copy(shot.from).addScaledVector(way, shot.flown);
      bullet.scale.setScalar(way.length());
      bullet.quaternion.setFromUnitVectors(UP, way.normalize());
    });
  }
}

const UP = new THREE.Vector3(0, 1, 0);
