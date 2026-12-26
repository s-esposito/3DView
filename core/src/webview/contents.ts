// What is in an item, and what is wrong with it: for the `getReport` message and the Inspector. Pure.
import * as THREE from "three";
import type { Bounds, ItemContents, ItemProblem } from "../shared/messages";
import { PointCloud } from "./builders";
import { SplatObject } from "./splats";

export interface Facts {
  contents: ItemContents;
  problems: ItemProblem[];
}

/** An item this many times as far from the others' middle as they are is far off, if there are others enough to say so. */
const FAR = 10;
const FEWEST_OTHERS = 3;

/** The point sets of an object: its meshes' vertices and its clouds' points, but what is only laid over it. */
function eachShape(object: THREE.Object3D, visit: (geometry: THREE.BufferGeometry, owner: THREE.Object3D, isMesh: boolean) => void): void {
  object.traverse((o) => {
    if (o.userData.overlay) return;
    if (o instanceof PointCloud) visit(o.points, o, false);
    else if (o instanceof THREE.Points) visit(o.geometry, o, false);
    else if (o instanceof THREE.Mesh) visit(o.geometry, o, true);
  });
}

/** What a loaded object holds: its triangles and points. */
export function factsOf(object: THREE.Object3D): Facts {
  const contents: ItemContents = {};
  let broken = 0, total = 0, inwards = 0;
  eachShape(object, (geometry, owner, isMesh) => {
    const position = geometry.getAttribute("position");
    if (!position) return;
    const copies = owner instanceof THREE.InstancedMesh ? owner.count : 1;
    total += position.count;
    broken += countBroken(position);
    if (!isMesh) return void (contents.points = (contents.points ?? 0) + position.count);
    contents.vertices = (contents.vertices ?? 0) + position.count * copies;
    contents.triangles = (contents.triangles ?? 0) + Math.floor((geometry.index ?? position).count / 3) * copies;
    if (facesInwards(position, geometry.index)) inwards++;
  });
  object.traverse((o) => {
    if (o instanceof SplatObject) contents.splats = (contents.splats ?? 0) + o.data.count;
  });
  const drawn = (contents.triangles ?? 0) + (contents.points ?? 0) + (contents.splats ?? 0);
  return { contents, problems: [...problemsOf(drawn, broken, total, contents.vertices ? "vertices" : "points"), ...(inwards > 0 ? [INSIDE_OUT] : [])] };
}

const INSIDE_OUT: ItemProblem = { kind: "insideOut", message: "Its faces look inwards: it is inside out, unless it is a room to be seen from within" };

/** What is wrong with `drawn` things of which `broken` positions of `total` are no numbers. */
export function problemsOf(drawn: number, broken: number, total: number, what: string): ItemProblem[] {
  if (drawn === 0) return [{ kind: "empty", message: "There is nothing in it" }];
  return broken > 0 ? [{ kind: "notFinite", message: `${broken} of its ${total} ${what} are NaN or infinite` }] : [];
}

type Positions = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

/** How many of these positions are no numbers. */
export function countBroken(position: Positions): number {
  let n = 0;
  for (let i = 0; i < position.count; i++) if (!Number.isFinite(position.getX(i) + position.getY(i) + position.getZ(i))) n++;
  return n;
}

/** Whether a mesh is closed, with its faces turned to its inside: the volume within them is then negative. Of a closed
 *  one the faces' areas, as vectors, add up to nothing, however its vertices are shared. */
function facesInwards(position: Positions, index: THREE.BufferAttribute | null): boolean {
  const count = (index ?? position).count, [a, b, c, origin] = [0, 0, 0, 0].map(() => new THREE.Vector3());
  const sum = new THREE.Vector3(), cross = new THREE.Vector3();
  let area = 0, volume = 0, begun = false;
  for (let i = 0; i + 2 < count; i += 3) {
    [a, b, c].forEach((v, k) => v.fromBufferAttribute(position, index ? index.getX(i + k) : i + k));
    if (!Number.isFinite(a.x + a.y + a.z + b.x + b.y + b.z + c.x + c.y + c.z)) continue;
    if (!begun) [begun] = [true, origin.copy(a)]; // near it, or a mesh far from its origin loses its volume to rounding
    a.sub(origin), b.sub(origin), c.sub(origin);
    volume += a.dot(cross.crossVectors(b, c));
    cross.crossVectors(b.sub(a), c.sub(a));
    sum.add(cross);
    area += cross.length();
  }
  return volume < 0 && sum.length() < 0.01 * area && -volume > 1e-3 * area ** 1.5;
}

/** The box of an object's vertices and points that are numbers; empty if none is. */
export function finiteBox(object: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3(), v = new THREE.Vector3();
  object.updateWorldMatrix(true, true);
  eachShape(object, (geometry, owner) => {
    const position = geometry.getAttribute("position");
    for (let i = 0; i < (position?.count ?? 0); i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(owner.matrixWorld);
      if (Number.isFinite(v.x + v.y + v.z)) box.expandByPoint(v);
    }
  });
  return box;
}

/** Which of these boxes are far off all the others. */
export function farOff(boxes: readonly (Bounds | null)[]): boolean[] {
  const spheres = boxes.map((b) => b && new THREE.Box3(new THREE.Vector3(...b.min), new THREE.Vector3(...b.max)).getBoundingSphere(new THREE.Sphere()));
  const there = spheres.filter((s) => s !== null);
  if (there.length <= FEWEST_OTHERS) return boxes.map(() => false);
  const middle = new THREE.Vector3(...(["x", "y", "z"] as const).map((k) => median(there.map((s) => s.center[k]))));
  const usual = median(there.map((s) => s.center.distanceTo(middle) + s.radius));
  return spheres.map((s) => !!s && s.center.distanceTo(middle) - s.radius > FAR * usual);
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
