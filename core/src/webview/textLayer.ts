// A text as a scene item ("text"): upright and facing the view, a set size on screen, at a point of the scene
// or of another item, which it then follows. Its name in the Scene list is what it says. Drawn in the scene
// (a sprite with a canvas texture), not as DOM, so captures and videos have it.
import * as THREE from "three";
import { SpriteNodeMaterial } from "three/webgpu";
import type { Bounds, TextParams } from "../shared/messages";
import { hexColor } from "./config";
import type { SceneLayer } from "./sceneLayer";

/** A text's parameters, every one set (messages.ts TextParams; what it says is the layer's label). */
export interface TextSettings {
  size: number;
  color: number;
  /** The item it is placed in; null: the scene. */
  item: string | null;
  occluded: boolean;
}

export const DEFAULT_TEXT: TextSettings = { size: 20, color: 0xffffff, item: null, occluded: false };
export const TEXT_SIZE = [4, 400] as const;

const LINE = 1.25; // of the size
const OUTLINE = 0.2;
const MAX_TEXTURE = 4096;

/** `params` over `base`; what cannot be used of them is left out. */
export function mergeText(base: TextSettings, { size, color, item, occluded }: TextParams): TextSettings {
  return {
    size: typeof size === "number" && Number.isFinite(size) ? THREE.MathUtils.clamp(size, ...TEXT_SIZE) : base.size,
    color: color !== undefined ? new THREE.Color(color).getHex() : base.color,
    item: item === undefined ? base.item : item || null,
    occluded: occluded ?? base.occluded,
  };
}

/** The other way: the settings as the API gives them, without those at their default. */
export function textFields({ size, color, item, occluded }: TextSettings): TextParams {
  return {
    ...(size !== DEFAULT_TEXT.size && { size }),
    ...(color !== DEFAULT_TEXT.color && { color: hexColor(color) }),
    ...(item !== null && { item }),
    ...(occluded && { occluded }),
  };
}

/** The outline that keeps a text readable on anything: dark around a light one, light around a dark one. */
export function outlineOf(color: number): string {
  const { r, g, b } = new THREE.Color(color); // linear
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? "#101010" : "#ffffff";
}

/** Just above a box: over the middle of it, along `up` (a direction in its frame). */
export function above({ min, max }: Bounds, up: THREE.Vector3): THREE.Vector3 {
  const box = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
  const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5), u = up.clone().normalize();
  const reach = Math.abs(u.x) * half.x + Math.abs(u.y) * half.y + Math.abs(u.z) * half.z;
  return box.getCenter(new THREE.Vector3()).addScaledVector(u, reach * 1.1);
}

const _view = new THREE.Vector3();

/** The world size of one pixel of a view `height` pixels high, at a point; 0 behind the camera (its matrices up to date). */
export function pixelAt(point: THREE.Vector3, camera: THREE.Camera, height: number): number {
  const depth = -_view.copy(point).applyMatrix4(camera.matrixWorldInverse).z;
  const perspective = camera.projectionMatrix.elements[15] === 0;
  if (depth <= 0) return 0;
  return ((perspective ? depth : 1) * 2) / (camera.projectionMatrix.elements[5] * height);
}

export class TextLayer implements SceneLayer {
  readonly kind = "text" as const;
  readonly aside = true;
  /** Its place, in the frame of `holder`. */
  readonly object = new THREE.Group();
  /** Under the root: the frame of the item it is placed in (`follow`), else the root's own. */
  readonly holder = new THREE.Group();
  visible = true;

  private readonly material = new SpriteNodeMaterial({ transparent: true, depthWrite: false });
  private readonly sprite = new THREE.Sprite(this.material as unknown as THREE.SpriteMaterial);
  private readonly at = new THREE.Vector3();
  /** What the texture was drawn from, and the text's size in pixels of a view at scale 1. */
  private drawn = "";
  private width = 1;
  private height = 1;

  constructor(readonly id: string, public label: string, public settings: TextSettings) {
    this.holder.matrixAutoUpdate = false;
    this.holder.add(this.object);
    this.object.add(this.sprite);
    this.sprite.matrixWorldAutoUpdate = false; // set for each draw
    this.sprite.frustumCulled = false;
  }

  /** Have it in the frame `matrix` (in the root's). */
  follow(matrix: THREE.Matrix4): void {
    this.holder.matrix.copy(matrix);
    this.holder.matrixWorldNeedsUpdate = true;
    this.object.updateWorldMatrix(true, false);
  }

  /** Ready it for a draw by `camera` into a view `height` pixels high on screen, drawn at `scale` times that.
   *  `shown`: whether what it is placed in is. */
  pose(camera: THREE.Camera, height: number, scale: number, shown: boolean): void {
    const pixel = shown ? pixelAt(this.at.setFromMatrixPosition(this.object.matrixWorld), camera, height) : 0;
    this.sprite.visible = pixel > 0 && this.label.trim() !== "";
    if (!this.sprite.visible) return;
    this.rasterize(scale);
    this.sprite.renderOrder = this.settings.occluded ? 10 : 11; // over the splats and what else is transparent
    if (this.material.depthTest !== this.settings.occluded) {
      this.material.depthTest = this.settings.occluded;
      this.material.needsUpdate = true;
    }
    this.sprite.matrixWorld.makeScale(this.width * pixel, this.height * pixel, 1).setPosition(this.at);
  }

  /** Whether a point of the view, in pixels from its own place there, is on it. */
  covers(dx: number, dy: number): boolean {
    return this.sprite.visible && Math.abs(dx) <= this.width / 2 && Math.abs(dy) <= this.height / 2;
  }
  /** Its width and height there. */
  get extent(): [number, number] {
    return [this.width, this.height];
  }

  /** Draw the text anew, if it or its scale changed. */
  private rasterize(scale: number): void {
    const { size, color } = this.settings;
    const key = [size, color, scale.toFixed(3), this.label].join("|");
    if (key === this.drawn) return;
    this.drawn = key;
    const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d")!;
    const lines = this.label.split("\n");
    const font = (px: number) => `600 ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    ctx.font = font(size);
    const pad = size * OUTLINE;
    this.width = Math.max(...lines.map((l) => ctx.measureText(l).width), 1) + 2 * pad;
    this.height = lines.length * size * LINE + 2 * pad;
    const s = Math.min(scale, MAX_TEXTURE / this.width, MAX_TEXTURE / this.height);
    canvas.width = Math.max(1, Math.ceil(this.width * s));
    canvas.height = Math.max(1, Math.ceil(this.height * s));
    ctx.scale(canvas.width / this.width, canvas.height / this.height);
    ctx.font = font(size);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 2 * pad * 0.8;
    ctx.strokeStyle = outlineOf(color);
    ctx.fillStyle = hexColor(color);
    const each = (draw: (line: string, x: number, y: number) => void) =>
      lines.forEach((line, i) => draw(line, this.width / 2, pad + (i + 0.5) * size * LINE));
    each((...a) => ctx.strokeText(...a));
    each((...a) => ctx.fillText(...a));
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    this.material.map?.dispose();
    this.material.map = texture;
    this.material.needsUpdate = true;
  }

  setVisible(visible: boolean): void {
    this.visible = this.object.visible = visible;
  }
  setBoxVisible(): void {}
  setWireframe(): void {}
  setShaded(): void {}
  applyAssetOptions(): void {}
  /** A point: like a light, it is no part of the scene's extent. */
  bounds(): undefined {
    return undefined;
  }
  dispose(): void {
    this.holder.removeFromParent();
    this.material.map?.dispose();
    this.material.dispose();
  }
}
