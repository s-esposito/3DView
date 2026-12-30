// SectionLayer (kind and type "section"): a box or a plane that cuts the scene open: what is outside it, or inside, is not
// drawn (sections.ts). It hides, it does not delete: bounds, physics and files are as without it. Its frame is a unit box
// about its place, or the plane at y = 0 of it with the inside below; its scale is how large the box is.
import * as THREE from "three";
import type { SectionParams, SectionSettings } from "../shared/messages";
import { buildFatLines, disposeObject } from "./builders";
import type { SceneLayer } from "./sceneLayer";
import type { Cut } from "./sections";

const MARKER_COLOR = 0xffa62b;

export const DEFAULT_SECTION: SectionSettings = { shape: "box", hide: "outside", items: null };

/** `params` over `base`; what cannot be used of them is left out. */
export function mergeSection(base: SectionSettings, { shape, hide, items }: SectionParams): SectionSettings {
  return {
    shape: shape === "box" || shape === "plane" ? shape : base.shape,
    hide: hide === "outside" || hide === "inside" ? hide : base.hide,
    items: items === null ? null : Array.isArray(items) ? [...new Set(items.filter((id) => typeof id === "string"))] : base.items,
  };
}

export class SectionLayer implements SceneLayer {
  readonly kind = "section" as const;
  readonly aside = true;
  readonly object = new THREE.Group();
  visible = true;

  private marker = new THREE.Object3D();

  constructor(readonly id: string, public label: string, public settings: SectionSettings) {
    this.build();
  }

  set(params: SectionParams): void {
    this.settings = mergeSection(this.settings, params);
    this.build();
  }

  /** What it cuts, where it is by now (its matrixWorld up to date). */
  get cut(): Cut {
    const { shape, hide } = this.settings, { matrixWorld } = this.object;
    // Of no size, it has no frame of its own, and nothing in it: all of the world is as if beside it.
    const inverse = !Math.abs(matrixWorld.determinant()) ? new THREE.Matrix4().makeScale(0, 0, 0).setPosition(9, 0, 0) : matrixWorld.clone().invert();
    return { shape, hide, inverse };
  }

  showMarker(on: boolean): void {
    this.marker.visible = on;
  }

  private build(): void {
    const { visible } = this.marker;
    disposeObject(this.marker);
    const h = 0.5, { shape, hide } = this.settings, lines: number[] = [];
    if (shape === "box") {
      for (const a of [-h, h]) for (const b of [-h, h]) lines.push(-h, a, b, h, a, b, a, -h, b, a, h, b, a, b, -h, a, b, h);
    } else {
      const tip = hide === "outside" ? -0.2 : 0.2; // an arrow to the side it takes away
      lines.push(-h, 0, -h, h, 0, -h, h, 0, -h, h, 0, h, h, 0, h, -h, 0, h, -h, 0, h, -h, 0, -h);
      lines.push(0, 0, 0, 0, tip, 0, 0, tip, 0, 0.04, tip * 0.75, 0, 0, tip, 0, -0.04, tip * 0.75, 0);
    }
    this.marker = buildFatLines(lines, MARKER_COLOR, 2);
    this.marker.visible = visible;
    this.object.add(this.marker);
  }

  setVisible(visible: boolean): void {
    this.visible = this.object.visible = visible;
  }
  setBoxVisible(): void {}
  setWireframe(): void {}
  setShaded(): void {}
  applyAssetOptions(): void {}
  bounds(): undefined {
    return undefined;
  }
  dispose(): void {
    disposeObject(this.object);
    this.object.removeFromParent();
  }
}
