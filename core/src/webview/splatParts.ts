// A splat object in parts that move on their own: a breakable object's chunks (physics/chunkedObject.ts). They are drawn as
// one, as every object that Radix draws costs the processor a submission to the GPU, and there may be hundreds of parts: the
// poses are in a small texture, from which the shaders place each splat (Radix's in lighting.ts, the shadow maps' in shadows.ts).
import * as THREE from "three";
import { Fn, If, Loop, cross, dot, float, int, ivec2, normalize, texture, uniform, vec3, vec4 } from "three/tsl";
import { GpuSplats, type SplatNode, type TslNode } from "@sparkjsdev/radix";

/** Texels per part: the rows of its matrix; its rotation; its scale (0: it has more than one), whether it shows, its first splat. */
const TEXELS = 5;
const NUMBERS = 4 * TEXELS;

const IDENTITY = new THREE.Matrix4();

export class SplatParts {
  /** A row per part. */
  readonly poses: THREE.DataTexture;
  readonly numbers: Float32Array;
  private readonly matrix = new THREE.Matrix4();

  /** `nodes`: what places each part, under the splat object; `starts`: its first splat, and at the end how many there are. */
  constructor(readonly nodes: readonly THREE.Object3D[], readonly starts: readonly number[]) {
    this.numbers = new Float32Array(NUMBERS * nodes.length);
    this.poses = new THREE.DataTexture(this.numbers, TEXELS, nodes.length, THREE.RGBAFormat, THREE.FloatType);
  }

  /** Have the texture say where the parts are in the world now, by their `matrixWorld`. */
  update(): void {
    const { numbers } = this, p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    let changed = false;
    this.nodes.forEach((node, i) => {
      const m = node.matrixWorld.elements;
      node.matrixWorld.decompose(p, q, s);
      const slant = Math.max(...[[0, 4], [0, 8], [4, 8]].map(([a, b]) => Math.abs(m[a] * m[b] + m[a + 1] * m[b + 1] + m[a + 2] * m[b + 2])));
      const even = Math.max(Math.abs(s.x - s.y), Math.abs(s.x - s.z)) < 1e-5 * s.x && slant < 1e-5 * s.x * s.x;
      const row = [
        m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14],
        q.x, q.y, q.z, q.w, even ? s.x : 0, node.visible ? 1 : 0, this.starts[i], 0,
      ];
      row.forEach((value, k) => {
        const at = NUMBERS * i + k, was = numbers[at];
        numbers[at] = value;
        changed ||= numbers[at] !== was;
      });
    });
    if (changed) this.poses.needsUpdate = true;
  }

  /** Where the object is for Radix: the identity, as its splats are placed in the world. Radix reads the first 16 elements, and
   *  sorts again when any is another than when it last did: the poses follow them. */
  placement(): THREE.Matrix4 {
    this.update();
    this.matrix.elements = [...IDENTITY.elements, ...this.numbers] as unknown as THREE.Matrix4["elements"];
    return this.matrix;
  }
}

const NONE = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
NONE.needsUpdate = true;

/** The parts of the object that a shader draws, if it has any. */
export class PlacedParts {
  private readonly count = uniform(0, "int");
  /** Steps that find a part among so many. */
  private readonly steps = uniform(0, "int");
  private readonly poses = texture(NONE);

  bind(parts: SplatParts | undefined): void {
    this.count.value = parts?.nodes.length ?? 0;
    this.steps.value = Math.ceil(Math.log2(Math.max(this.count.value, 1)));
    this.poses.value = parts?.poses ?? NONE;
  }

  /** The object's splat `index`, as its data has it, in the world, where its part is; of one without parts, as it is. */
  place(splat: SplatNode, index: TslNode): SplatNode {
    return (Fn(() => {
      const out = splat.toVar();
      If(this.count.greaterThan(0), () => {
        const texel = (part: TslNode, k: number) => vec4((this.poses as any).load(ivec2(k, part)));
        // The last part that starts at the splat or before it.
        const part = int(0).toVar(), last = this.count.sub(1).toVar();
        Loop({ start: int(0), end: this.steps, type: "int", condition: "<" }, () => {
          const middle = part.add(last).add(1).div(2).toVar();
          If(texel(middle, 4).z.lessThanEqual(float(index)), () => {
            part.assign(middle);
          }).Else(() => {
            last.assign(middle.sub(1));
          });
        });
        const rows = [0, 1, 2].map((k) => texel(part, k).toVar()), turn = texel(part, 3).toVar(), more = texel(part, 4).toVar();
        const by = (v: TslNode) => vec3(dot(rows[0].xyz, v), dot(rows[1].xyz, v), dot(rows[2].xyz, v));
        const q = normalize(vec4(splat.get("quaternion"))).toVar(), scales = vec3(splat.get("scales")).toVar();
        const center = by(splat.get("center")).add(vec3(rows[0].w, rows[1].w, rows[2].w)).toVar();
        const rgb = splat.get("rgb"), opacity = float(splat.get("opacity")).mul(more.y), own = splat.get("index");
        If(more.x.greaterThan(0), () => {
          const turned = vec4(q.xyz.mul(turn.w).add(turn.xyz.mul(q.w)).add(cross(turn.xyz, q.xyz)), turn.w.mul(q.w).sub(dot(turn.xyz, q.xyz)));
          out.assign(GpuSplats.Splat(center, scales.mul(more.x), turned, rgb, opacity, own));
        }).Else(() => {
          // Its item is stretched one way: so is each Gaussian, whose axes are others then.
          const axis = (v: TslNode, length: TslNode) => by(v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2))).mul(length).toVar();
          const a = axis(vec3(1, 0, 0), scales.x), b = axis(vec3(0, 1, 0), scales.y), c = axis(vec3(0, 0, 1), scales.z);
          const squares = a.mul(a).add(b.mul(b)).add(c.mul(c));
          const products = a.xxy.mul(a.yzz).add(b.xxy.mul(b.yzz)).add(c.xxy.mul(c.yzz));
          out.assign(GpuSplats.fromCov(GpuSplats.CovSplat(center, squares, products, rgb, opacity, vec3(0), own)));
        });
      });
      return out;
    }) as unknown as () => SplatNode)();
  }
}
