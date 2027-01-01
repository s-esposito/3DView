// The surface that a ray meets, of whatever is drawn: meshes by their triangles, points, lines and bulbs by what they
// cover, 3DGS by how much of each Gaussian the ray goes through, read from the packed data (nothing is unpacked). Pure.
import * as THREE from "three";
import { Encoding, Splats, type ArrayData } from "@sparkjsdev/radix/core";
import type { LineSegments2 } from "three/examples/jsm/lines/webgpu/LineSegments2.js";
import { PointCloud } from "./builders";
import type { Sections } from "./sections";
import { SplatObject } from "./splats";

/** Something on the ray: how far along it, and what share of the light behind it stops. */
export interface Hit {
  t: number;
  alpha: number;
}

/** Together less than this is no surface. */
const FAINT = 0.1;
/** A point or a line is met within so many pixels of its middle, however thin it is drawn. */
const LEAST_REACH = 4;
/** Radix draws a Gaussian this far out, squared, in standard deviations. */
const EDGE = 8;

/** How far away is what one sees along a ray: where half of all it shows is in front. So neither a faint floater nor what
 *  shows through a dense surface counts. */
export function depthOf(hits: Hit[]): number | null {
  const sorted = [...hits].sort((a, b) => a.t - b.t);
  const all = 1 - sorted.reduce((through, h) => through * (1 - h.alpha), 1);
  if (all < FAINT) return null;
  let through = 1;
  return sorted.find((h) => 1 - (through *= 1 - h.alpha) >= all / 2 - 1e-9)?.t ?? null;
}

/** The point (in the world) of the surface that `ray` meets first in what `roots` draw; null: none. `pixel`: how large one is
 *  in the world at a distance along the ray. What `sections` hide is not met. */
export function surfaceAt(roots: THREE.Object3D[], ray: THREE.Ray, pixel: (t: number) => number, sections?: Sections): THREE.Vector3 | null {
  const hits: Hit[] = [], raycaster = new THREE.Raycaster(ray.origin, ray.direction);
  for (const root of roots) {
    root.updateWorldMatrix(true, true);
    root.traverseVisible((o) => {
      const bulbs = o.userData.bulbs as Bulbs | undefined;
      if (bulbs) hits.push(...pointHit(bulbs.centers, inFrame(ray, o), (t) => Math.max((bulbs.size / 2) * o.matrixWorld.getMaxScaleOnAxis(), LEAST_REACH * pixel(t))));
      if (o.userData.overlay) return;
      const stays = sections?.test(o);
      if (o instanceof SplatObject) {
        const { nodes, starts } = o.parts ?? { nodes: [o], starts: [0, o.data.count] };
        nodes.forEach((node, i) => {
          if (node.visible) for (const hit of splatHits(o.data, inFrame(ray, node), sections?.test(node), starts[i], starts[i + 1])) hits.push(hit);
        });
      } else if (o instanceof PointCloud) {
        const reach = Math.max(o.pointSize * Math.SQRT1_2, LEAST_REACH); // it is drawn as a square
        hits.push(...pointHit(o.points.getAttribute("position"), inFrame(ray, o), (t) => reach * pixel(t), stays));
      } else if ("isLineSegments2" in o) hits.push(...lineHit(o as LineSegments2, inFrame(ray, o), pixel, stays));
      else if (o instanceof THREE.Mesh) {
        const { opacity } = Array.isArray(o.material) ? o.material[0] : o.material;
        // Once, where the ray meets the edge of two triangles.
        const met = opacity > 0 ? raycaster.intersectObject(o, false).filter((h, i, all) => h.distance - (all[i - 1]?.distance ?? -1) > 1e-6) : [];
        for (const { distance, point } of met) if (!stays || stays(o.worldToLocal(point))) hits.push({ t: distance, alpha: opacity });
      }
    });
  }
  const t = depthOf(hits);
  return t === null ? null : ray.at(t, new THREE.Vector3());
}

/** `ray` in an object's own frame; its direction keeps its length in the world, so a `t` means the same in both. */
function inFrame(ray: THREE.Ray, object: THREE.Object3D): THREE.Ray {
  const toLocal = object.matrixWorld.clone().invert(), origin = ray.origin.clone().applyMatrix4(toLocal);
  return new THREE.Ray(origin, ray.origin.clone().add(ray.direction).applyMatrix4(toLocal).sub(origin));
}

/** Balls drawn as instances of one, as `userData.bulbs`: their centres, and how wide each is. */
export interface Bulbs {
  centers: THREE.BufferAttribute;
  size: number;
}

type Stays = (point: THREE.Vector3) => boolean;

/** The nearest of these points on the ray, which is in their frame; `reach`: how far off it one may be, in the world. */
function pointHit(position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, { origin: o, direction: d }: THREE.Ray, reach: (t: number) => number, stays?: Stays): Hit[] {
  const length2 = d.lengthSq(), at = new THREE.Vector3();
  let nearest = Infinity;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i) - o.x, y = position.getY(i) - o.y, z = position.getZ(i) - o.z;
    const t = (x * d.x + y * d.y + z * d.z) / length2;
    if (!(t > 0 && t < nearest)) continue;
    const off2 = (x * x + y * y + z * z) / length2 - t * t; // in the world, as the frame's scale is d's
    if (off2 <= reach(t) ** 2 && (!stays || stays(at.set(x, y, z).add(o)))) nearest = t;
  }
  return nearest < Infinity ? [{ t: nearest, alpha: 1 }] : [];
}

/** The nearest of the lines that are drawn, on a ray in their frame. */
function lineHit({ geometry, material }: LineSegments2, { origin: o, direction: d }: THREE.Ray, pixel: (t: number) => number, stays?: Stays): Hit[] {
  const starts = geometry.getAttribute("instanceStart"), ends = geometry.getAttribute("instanceEnd");
  const reach = Math.max(material.linewidth / 2, LEAST_REACH), length2 = d.lengthSq();
  const from = new THREE.Vector3(), along = new THREE.Vector3();
  let nearest = Infinity;
  for (let i = 0; i < Math.min(geometry.instanceCount, starts.count); i++) {
    from.fromBufferAttribute(starts, i).sub(o);
    along.fromBufferAttribute(ends, i).sub(o).sub(from);
    // Its point nearest to the ray.
    const across = d.dot(along), flat = length2 * along.lengthSq() - across * across;
    if (flat > 0) from.addScaledVector(along, THREE.MathUtils.clamp((across * d.dot(from) - length2 * along.dot(from)) / flat, 0, 1));
    const t = from.dot(d) / length2;
    if (t > 0 && t < nearest && from.lengthSq() / length2 - t * t <= (reach * pixel(t)) ** 2 && (!stays || stays(from.add(o)))) nearest = t;
  }
  return nearest < Infinity ? [{ t: nearest, alpha: material.opacity }] : [];
}

/** What `ray`, in the frame of the splats, takes from each Gaussian, from `start` on and before `end`. */
export function splatHits(data: ArrayData, { origin: o, direction: d }: THREE.Ray, stays?: Stays, start = 0, end = data.count): Hit[] {
  const { bundle } = Splats.get(data), splat = Splats.makeSplat(), hits: Hit[] = [];
  const near = nearRay(data, o, d), v = new THREE.Vector3(), along = new THREE.Vector3(), turn = new THREE.Quaternion();
  for (let i = start; i < end; i++) {
    if (!near(i)) continue;
    const { center, scales, quaternion, opacity } = Splats.load(bundle, i, splat);
    if (stays && !stays(v.copy(center as THREE.Vector3))) continue; // whole, as it is drawn
    // In the Gaussian's own frame, where it is a ball of radius 1.
    turn.copy(quaternion as THREE.Quaternion).invert();
    const least = 1e-4 * Math.max(scales.x, scales.y, scales.z);
    const [a, b] = [v.copy(center as THREE.Vector3).sub(o), along.copy(d)].map((w) => {
      w.applyQuaternion(turn);
      return w.set(w.x / Math.max(scales.x, least), w.y / Math.max(scales.y, least), w.z / Math.max(scales.z, least));
    });
    const t = a.dot(b) / b.lengthSq(), off2 = a.lengthSq() - t * t * b.lengthSq();
    if (t > 0 && off2 < EDGE) hits.push({ t, alpha: Math.min(opacity, 1) * Math.exp(-Math.max(off2, 0) / 2) });
  }
  return hits;
}

let halves: Float32Array | undefined;

/** Whether a Gaussian may reach the ray: a quick look at its centre and its longest side. Nearly all of millions are not. */
function nearRay(data: ArrayData, o: THREE.Vector3, d: THREE.Vector3): (i: number) => boolean {
  const { bundle } = Splats.get(data), length2 = d.lengthSq();
  const reaches = (x: number, y: number, z: number, longest: number): boolean => {
    x -= o.x;
    y -= o.y;
    z -= o.z;
    const along = x * d.x + y * d.y + z * d.z;
    return x * x + y * y + z * z - (along * along) / length2 <= EDGE * longest * longest;
  };
  if ("packed" in bundle.channels) {
    const words = bundle.channels.packed.data as Uint32Array;
    const half = (halves ??= Float32Array.from({ length: 1 << 16 }, (_, h) => Encoding.decodeHalf(h)));
    const { lnScaleMin, lnScaleMax } = bundle.meta.encoding as { lnScaleMin: number; lnScaleMax: number };
    const scale = Float32Array.from({ length: 256 }, (_, code) => code && Math.exp(lnScaleMin + ((code - 1) * (lnScaleMax - lnScaleMin)) / 254));
    return (i) => {
      const w = words[4 * i + 3], yx = words[4 * i + 1];
      if (words[4 * i] >>> 24 === 0) return false;
      return reaches(half[yx & 0xffff], half[yx >>> 16], half[words[4 * i + 2] & 0xffff],
        scale[Math.max(w & 0xff, (w >>> 8) & 0xff, (w >>> 16) & 0xff)]);
    };
  }
  const splat = Splats.makeSplat();
  return (i) => {
    const { center: c, scales: s } = Splats.load(bundle, i, splat);
    return reaches(c.x, c.y, c.z, Math.max(s.x, s.y, s.z));
  };
}
