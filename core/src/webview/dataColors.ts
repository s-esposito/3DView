// Colouring what is drawn by data instead of its own colours (an item's `colorBy`): how far away it is, how high, which way
// it faces. One function of a point in the world, over uniforms of the object it is of: a material has it as its output
// (nothing lights it), a splat as its colour, at its centre, blended as any other (lighting.ts).
import * as THREE from "three";
import {
  Fn, If, cameraWorldMatrix, clamp, dot, floor, int, mix, normalFlat, normalWorld, normalize, output,
  positionView, sRGBTransferEOTF, uniform, uniformArray, vec3, vec4, viewportOpaqueMipTexture,
} from "three/tsl";
import type { TslNode } from "@sparkjsdev/radix";
import { COLOR_BY, COLOR_MAPS, type ColorBy, type ColorMap } from "../shared/messages";

/** Each map as evenly spaced colours, from the lowest value to the highest. viridis and inferno are matplotlib's (CC0). */
const STOPS: Record<ColorMap, string> = {
  viridis: "440154 48186a 472d7b 424086 3b528b 33638d 2c728e 26828e 21918c 1fa088 28ae80 3fbc73 5ec962 84d44b addc30 d8e219 fde725",
  inferno: "000004 0b0724 210c4a 3d0965 57106e 71196e 8a226a a32c61 bc3754 d24644 e45a31 f1731d f98e09 fcac11 f9cb35 f2ea69 fcffa4",
  gray: "000000 ffffff",
  diverging: "2b5fc0 f0f0f0 c0392b",
};
const COUNT = 17;

/** The colour (sRGB, 0..1) of a value from 0 to 1. The GPU's is `DataColors.color`. */
export function mapColor(map: ColorMap, value: number): [number, number, number] {
  const stops = STOPS[map].split(" "), at = THREE.MathUtils.clamp(value, 0, 1) * (stops.length - 1), i = Math.min(Math.floor(at), stops.length - 2);
  const [a, b] = [stops[i], stops[i + 1]].map((hex) => [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255));
  return a.map((v, k) => v + (b[k] - v) * (at - i)) as [number, number, number];
}

/** How an object is coloured: `range` is what the map's ends stand for. */
export interface Paint {
  by: ColorBy;
  map: ColorMap;
  range: [number, number];
}

/** The middle of `values`, without the strays at either end, and at least `width` wide: what is flat has one colour, not
 *  the GPU's rounding of it. Null where there are none. */
export function rangeOf(values: number[], width: number): [number, number] | null {
  if (values.length === 0) return null;
  values.sort((a, b) => a - b);
  const at = (share: number) => values[Math.round(share * (values.length - 1))];
  const [min, max] = values.length > 50 ? [at(0.02), at(0.98)] : [at(0), at(1)];
  const middle = (min + max) / 2;
  return max - min >= width ? [min, max] : [middle - width / 2, middle + width / 2];
}

/** What a see-through fat line writes. It is not blended: its colour has what is behind it in it already
 *  (Line2NodeMaterial), so with its own alpha the page would shine through the canvas. */
const solid = (color: TslNode) => vec4(color.rgb, mix((viewportOpaqueMipTexture() as TslNode).a, 1, color.a)) as unknown as TslNode;

/** The output of a fat line that may be see-through and has no colours by data. */
export const fadedLine = solid(output as unknown as TslNode);

export class DataColors {
  private readonly stops = uniformArray(COLOR_MAPS.flatMap((map) => Array.from({ length: COUNT }, (_, i) => new THREE.Vector3(...mapColor(map, i / (COUNT - 1))))), "vec3");
  /** From the world to the scene's frame, and what is ahead of the camera in it: how far away a point is, as its depth. */
  private readonly toScene = uniform(new THREE.Matrix4());
  private readonly ahead = uniform(new THREE.Vector4());
  private paints = new Map<THREE.Object3D, Paint>();
  private readonly bound = new WeakSet<THREE.Material>();
  private readonly output: TslNode;

  constructor() {
    const setting = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => this.settingOf(object!));
    this.output = Fn((given) => {
      const builder = given as unknown as { material: THREE.Material & { isLine2NodeMaterial?: boolean }; hasGeometryAttribute(name: string): boolean };
      const out = vec4(output).toVar(), faded = builder.material.isLine2NodeMaterial && builder.material.transparent;
      If(setting.x.greaterThan(0.5), () => {
        const facing = (builder.hasGeometryAttribute("normal") ? normalWorld : cameraWorldMatrix.mul(vec4(normalFlat, 0)).xyz) as TslNode;
        const color = sRGBTransferEOTF(this.color(cameraWorldMatrix.mul(vec4(positionView, 1)).xyz, facing, setting)) as TslNode;
        out.assign(vec4(faded ? (mix(vec3(viewportOpaqueMipTexture() as TslNode), color, out.a) as TslNode) : color, out.a));
      });
      if (faded) out.assign(solid(out));
      return out;
    })() as unknown as TslNode;
  }

  /** For the draws from here on: how what is under each of these roots is coloured, with the scene's `root` seen by `camera`. */
  show(paints: Map<THREE.Object3D, Paint>, root: THREE.Object3D, camera: THREE.Camera): void {
    this.paints = paints;
    this.toScene.value.copy(root.matrixWorld).invert();
    const { elements: m } = camera.matrixWorldInverse;
    this.ahead.value.set(-m[2], -m[6], -m[10], -m[14]);
  }

  /** For the uniform of an object: what it is coloured by (0: its own colours), which map, and its range. */
  settingOf(object: THREE.Object3D): THREE.Vector4 {
    for (let o: THREE.Object3D | null = object; o; o = o.parent) {
      const paint = this.paints.get(o);
      if (!paint) continue;
      // A point or a line faces no way.
      if (paint.by === "normal" && ["isSprite", "isPoints", "isLine", "isLineSegments2"].some((is) => is in object)) break;
      return new THREE.Vector4(COLOR_BY.indexOf(paint.by) + 1, COLOR_MAPS.indexOf(paint.map), ...paint.range);
    }
    return new THREE.Vector4();
  }

  /** The colour (sRGB) of the point `at` of the world, which faces `normal`. */
  color(at: TslNode, normal: TslNode, setting: TslNode): TslNode {
    return Fn(() => {
      const out = vec3(0).toVar();
      If(setting.x.greaterThan(2.5), () => {
        out.assign(normalize(this.toScene.mul(vec4(normal, 0)).xyz).mul(0.5).add(0.5));
      }).Else(() => {
        const value = dot(vec4(at, 1), this.ahead).toVar();
        If(setting.x.greaterThan(1.5), () => {
          value.assign(this.toScene.mul(vec4(at, 1)).y.negate()); // the scene's y points down
        });
        const place = clamp(value.sub(setting.z).div(setting.w.sub(setting.z)), 0, 1).mul(COUNT - 1).toVar();
        const below = clamp(floor(place), 0, COUNT - 2).toVar(), first = int(setting.y).mul(COUNT).add(int(below)).toVar();
        const stop = (i: TslNode) => this.stops.element(i as never) as unknown as TslNode;
        out.assign(mix(stop(first), stop(first.add(1)), place.sub(below)));
      });
      return out;
    })();
  }

  /** Give the materials under `root` this output, once each. */
  bind(root: THREE.Object3D): void {
    root.traverse((o) => {
      if (o.userData.overlay) return;
      for (const material of [(o as THREE.Mesh).material ?? []].flat()) {
        if (this.bound.has(material)) continue;
        this.bound.add(material);
        // On a plain material too: three copies it onto the node material that it draws it with.
        (material as THREE.Material & { outputNode?: unknown }).outputNode = this.output;
        material.needsUpdate = true;
      }
    });
  }
}
