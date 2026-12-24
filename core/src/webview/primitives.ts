// Geometric primitives as scene items (2.10): a plane, box, sphere, cylinder or cone, one unit in
// size (sized by the item's scale), in a material of its own. An AssetLayer holds one (adoptPrimitive)
// and gives it everything else an asset has: gizmo, panes, wireframe, box, physics, undo, removal.
//
// "Shadows only" turns the surface into a shadow catcher: it draws nothing but the shadows cast onto
// it (three's ShadowNodeMaterial, black at `shadowStrength`), and still hides what is behind it as a
// floor would, through a depth-only twin drawn first (the catcher is transparent, so drawn after the
// meshes: alone it would hide the splats behind it, not the meshes).
import * as THREE from "three";
import { MeshBasicNodeMaterial, ShadowNodeMaterial } from "three/webgpu";
import type { MaterialParams, PrimitiveShape } from "../shared/messages";
import { hexColor } from "./config";
import { SEE_THROUGH_ORDER, fade } from "./surface";

/** A primitive's material, as its Inspector section and `setMaterial` change it. */
export interface PrimitiveMaterial {
  color: number;
  roughness: number;
  metalness: number;
  opacity: number;
  shadowOnly: boolean;
  /** The shadow's opacity while shadows-only. */
  shadowStrength: number;
}

export const DEFAULT_PRIMITIVE_MATERIAL: PrimitiveMaterial = {
  color: 0xcccccc,
  roughness: 0.5,
  metalness: 0,
  opacity: 1,
  shadowOnly: false,
  shadowStrength: 0.5,
};

/** A shape as the panel names it: "Plane", "Box", ... */
export const shapeName = (shape: PrimitiveShape) => `${shape[0].toUpperCase()}${shape.slice(1)}`;

/** A number from 0 to 1, or `fallback` for anything that is not a number. */
const unit = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : fallback;

/** `params` merged into `base`, clamped, what is not valid ignored (three keeps the colour it has for
 *  one it cannot read), null the default; what does not apply to a primitive (wrap, relight, textures) ignored. */
export function mergePrimitiveMaterial(base: PrimitiveMaterial, params: MaterialParams): PrimitiveMaterial {
  const d = DEFAULT_PRIMITIVE_MATERIAL;
  return {
    color: params.color === null ? d.color
      : params.color !== undefined ? new THREE.Color().setHex(base.color).set(params.color).getHex() : base.color,
    roughness: params.roughness === null ? d.roughness : unit(params.roughness, base.roughness),
    metalness: params.metalness === null ? d.metalness : unit(params.metalness, base.metalness),
    opacity: params.opacity === null ? d.opacity : unit(params.opacity, base.opacity),
    shadowOnly: typeof params.shadowOnly === "boolean" ? params.shadowOnly : base.shadowOnly,
    shadowStrength: unit(params.shadowStrength, base.shadowStrength),
  };
}

/** The other way: the material as the API gives it, without those at their default but `color`. */
export function primitiveFields(m: PrimitiveMaterial): MaterialParams & { color: string } {
  const d = DEFAULT_PRIMITIVE_MATERIAL;
  return {
    color: hexColor(m.color),
    ...(m.roughness !== d.roughness && { roughness: m.roughness }),
    ...(m.metalness !== d.metalness && { metalness: m.metalness }),
    ...(m.opacity !== d.opacity && { opacity: m.opacity }),
    ...(m.shadowOnly && { shadowOnly: true }),
    ...(m.shadowStrength !== d.shadowStrength && { shadowStrength: m.shadowStrength }),
  };
}

/**
 * A shape's geometry, one unit across and centred on its origin, in the scene's frame: COLMAP's, +y
 * down, so "up" (a plane's face, a cone's tip) is -y; the Upright turn shows it the right way up.
 */
export function primitiveGeometry(shape: PrimitiveShape): THREE.BufferGeometry {
  switch (shape) {
    case "plane":
      return new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2); // its face from +z to -y
    case "box":
      return new THREE.BoxGeometry(1, 1, 1);
    case "sphere":
      return new THREE.SphereGeometry(0.5, 48, 24);
    case "cylinder":
      return new THREE.CylinderGeometry(0.5, 0.5, 1, 48);
    case "cone":
      return new THREE.ConeGeometry(0.5, 1, 48).rotateX(Math.PI); // its tip from +y to -y
  }
}

const SOLID = { opacity: 1, transparent: false, depthWrite: true };

/** One primitive: a mesh whose material follows its settings and the scene's Shaded / Wireframe. */
export class Primitive {
  readonly mesh: THREE.Mesh;
  private readonly lit = new THREE.MeshStandardMaterial();
  private readonly unlit = new THREE.MeshBasicMaterial();
  /** Shadows only: the surface writes depth and nothing else, so it hides what is behind it. */
  private readonly holdout = new MeshBasicNodeMaterial({ colorWrite: false });
  /** Shadows only: the shadows on it, drawn over the holdout (same geometry, a child). */
  private readonly catcher: THREE.Mesh;
  private shaded = false;
  private wireframe = false;
  settings: PrimitiveMaterial;

  constructor(readonly shape: PrimitiveShape, settings: PrimitiveMaterial) {
    const geometry = primitiveGeometry(shape);
    const side = shape === "plane" ? THREE.DoubleSide : THREE.FrontSide;
    for (const m of [this.lit, this.unlit, this.holdout]) m.side = side;
    this.mesh = new THREE.Mesh(geometry, this.unlit);
    this.catcher = new THREE.Mesh(geometry, new ShadowNodeMaterial({ color: 0x000000, transparent: true, side }));
    this.catcher.receiveShadow = true;
    // Before the splats, which write no depth: drawn after them, it would shade those in front of it.
    this.catcher.renderOrder = -1;
    this.catcher.userData.overlay = true; // no geometry of its own (collision, sizes)
    this.mesh.add(this.catcher);
    this.settings = settings;
    this.set(settings);
  }

  set(settings: PrimitiveMaterial): void {
    this.settings = settings;
    for (const m of [this.lit, this.unlit]) {
      m.color.setHex(settings.color);
      fade(m, settings.opacity, SOLID);
    }
    this.lit.roughness = settings.roughness;
    this.lit.metalness = settings.metalness;
    (this.catcher.material as THREE.Material).opacity = settings.shadowStrength;
    this.show(this.shaded, this.wireframe);
  }

  /** Lit or unlit, wireframe or not: the scene's switches. A catcher shows shadows only while the
   *  scene is shaded, as everything else does; unlit, it still hides what is behind it. */
  show(shaded: boolean, wireframe: boolean): void {
    this.shaded = shaded;
    this.wireframe = wireframe;
    this.lit.wireframe = this.unlit.wireframe = wireframe;
    const only = this.settings.shadowOnly;
    // Before the catcher, as the holdout.
    this.mesh.renderOrder = this.settings.opacity < 1 && !only ? SEE_THROUGH_ORDER : -2;
    this.mesh.material = only ? this.holdout : shaded ? this.lit : this.unlit;
    // shadows.ts sets it for lit meshes only: the holdout, the one it last set, would go on casting.
    if (only) this.mesh.castShadow = false;
    this.catcher.visible = only && shaded;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    for (const m of [this.lit, this.unlit, this.holdout, this.catcher.material as THREE.Material]) m.dispose();
  }
}
