// What sections (sectionLayer.ts) hide, on the GPU and off it. One test of a point in the world, over a few slots of
// uniforms: a material has it as its mask (three's shadow pass reads that too), a splat as its opacity, asked at its centre
// (lighting.ts, shadows.ts). A section that comes, goes or moves changes uniforms only.
import * as THREE from "three";
import { Fn, If, abs, cameraWorldMatrix, float, int, max, positionView, select, uniform, uniformArray, vec4 } from "three/tsl";
import type { TslNode } from "@sparkjsdev/radix";
import type { SectionShape, SectionHide } from "../shared/messages";

/** How many count at a time. */
export const MAX_SECTIONS = 4;

/** A section as it cuts: `inverse` takes the world to its own frame, where a box is one unit wide about the origin and a plane
 *  the one at y = 0, with its inside below (+y, as COLMAP's y points down). */
export interface Cut {
  shape: SectionShape;
  hide: SectionHide;
  inverse: THREE.Matrix4;
}

// (three's types lag: an element of an array is any node.)
const slot = (of: ReturnType<typeof uniformArray>, i: number) => of.element(int(i)) as unknown as TslNode;

/** Half a box's side, and a little: what just fits in one is in it, for all that a pixel's place is worked out from its depth. */
const HALF = 0.5005;

const _point = new THREE.Vector3();

/** Whether a cut hides a point, which is in the frame that `inverse` is from. The GPU's is `Sections.keeps`. */
function hides({ shape, hide, inverse }: Cut, point: THREE.Vector3): boolean {
  const { x, y, z } = _point.copy(point).applyMatrix4(inverse);
  const out = shape === "box" ? Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) - HALF : -y;
  return hide === "outside" ? out > 0 : out < 0;
}

export class Sections {
  private readonly inverses = uniformArray(Array.from({ length: MAX_SECTIONS }, () => new THREE.Matrix4()), "mat4");
  /** Per slot: 1 a box, 0 a plane; and 1 where it hides its outside, -1 its inside. */
  private readonly kinds = uniformArray(Array.from({ length: MAX_SECTIONS }, () => new THREE.Vector2()), "vec2");
  private cuts: Cut[] = [];
  /** By the root of what they cut: the slots that do, as bits. */
  private bits = new Map<THREE.Object3D, number>();
  /** The materials that have the mask, with the sides they are drawn from uncut. */
  private readonly masked = new WeakMap<THREE.Material, THREE.Side>();
  private readonly mask: TslNode;

  constructor() {
    const slots = uniform(0, "int").onObjectUpdate(({ object }) => this.bitsOf(object!));
    this.mask = this.keeps(cameraWorldMatrix.mul(vec4(positionView, 1)).xyz, slots);
  }

  /** For the draws from here on: the cuts, in their slots (MAX_SECTIONS at most), and by the root of what they cut, which of
   *  them do, as bits. */
  show(cuts: Cut[], bits: Map<THREE.Object3D, number>): void {
    this.bits = bits;
    this.cuts = cuts;
    this.cuts.forEach(({ shape, hide, inverse }, i) => {
      (this.inverses.array[i] as THREE.Matrix4).copy(inverse);
      (this.kinds.array[i] as THREE.Vector2).set(shape === "box" ? 1 : 0, hide === "outside" ? 1 : -1);
    });
  }

  /** What they cut goes by these numbers. */
  get state(): number[] {
    return this.cuts.flatMap(({ shape, hide, inverse }) => [shape === "box" ? 1 : 0, hide === "outside" ? 1 : 0, ...inverse.elements]);
  }

  /** What they do to `objects` goes by this: empty, nothing. */
  keyOf(objects: THREE.Object3D[]): string {
    const bits = objects.map((o) => this.bitsOf(o));
    return bits.some(Boolean) ? [...bits, ...this.state].join() : "";
  }

  /** The slots that cut an object, as bits. */
  bitsOf(object: THREE.Object3D): number {
    for (let o: THREE.Object3D | null = object; o; o = o.parent) {
      const bits = this.bits.get(o);
      if (bits !== undefined) return bits;
    }
    return 0;
  }

  /** Whether a point of `object`, in its own frame, stays; undefined: all do. */
  test(object: THREE.Object3D): ((point: THREE.Vector3) => boolean) | undefined {
    const bits = this.bitsOf(object);
    const cuts = this.cuts.filter((_, i) => bits & (1 << i)).map((c) => ({ ...c, inverse: c.inverse.clone().multiply(object.matrixWorld) }));
    return cuts.length > 0 ? (point) => !cuts.some((c) => hides(c, point)) : undefined;
  }

  /** Whether the point `at` of the world stays, with the cuts in `slots`. */
  keeps(at: TslNode, slots: TslNode): TslNode {
    return Fn(() => {
      const kept = float(1).toVar();
      If(slots.notEqual(int(0)), () => {
        for (let i = 0; i < MAX_SECTIONS; i++) {
          If(slots.bitAnd(int(1 << i)).notEqual(int(0)), () => {
            const p = slot(this.inverses, i).mul(vec4(at, 1)).xyz.toVar(), kind = slot(this.kinds, i);
            const out = select(kind.x.greaterThan(0.5), max(max(abs(p.x), abs(p.y)), abs(p.z)).sub(HALF), p.y.negate());
            If(out.mul(kind.y).greaterThan(0), () => {
              kept.assign(0);
            });
          });
        }
      });
      return kept;
    })();
  }

  /** Give the materials under `root` the mask, once each, and while it is `cut` both their sides: one sees into it. */
  bind(root: THREE.Object3D, cut: boolean): void {
    root.traverse((o) => {
      for (const material of [(o as THREE.Mesh).material ?? []].flat()) {
        if (!this.masked.has(material)) {
          if (!cut) continue;
          this.masked.set(material, material.side);
          // On a plain material too: three copies it onto the node material that it draws it with.
          (material as THREE.Material & { maskNode?: unknown }).maskNode = this.mask.greaterThan(0.5);
          material.needsUpdate = true;
        }
        const side = cut ? THREE.DoubleSide : this.masked.get(material)!;
        if (material.side === side) continue;
        material.side = side;
        material.needsUpdate = true;
      }
    });
  }
}
