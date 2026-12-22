// A loaded mesh's material as `setMaterial` changes it (API 9): its colour, roughness and metalness,
// and whether its texture maps are drawn. A value given is the material's own factor, which three
// multiplies its maps by (a colour tints the colour map, roughness and metalness scale theirs); one
// not given is the file's. An AssetLayer keeps what the file had beside each material it shows.
import * as THREE from "three";
import type { MaterialParams } from "../shared/messages";
import { hexColor } from "./config";

export interface Surface {
  /** null: the file's own. */
  color: number | null;
  roughness: number | null;
  metalness: number | null;
  textures: boolean;
}

export const FILE_SURFACE: Surface = { color: null, roughness: null, metalness: null, textures: true };

/** A CSS colour, or undefined for one three cannot read (it keeps the colour it has: two starts tell). */
function readColor(css: unknown): number | undefined {
  if (typeof css !== "string") return undefined;
  const [a, b] = [0x000000, 0xffffff].map((start) => new THREE.Color(start).set(css).getHex());
  return a === b ? a : undefined;
}

/** `params` merged into `base`, clamped; null gives the file's own back, what is not valid is ignored. */
export function mergeSurface(base: Surface, params: MaterialParams): Surface {
  const factor = (v: unknown, was: number | null) =>
    v === null ? null : typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : was;
  return {
    color: params.color === null ? null : (readColor(params.color) ?? base.color),
    roughness: factor(params.roughness, base.roughness),
    metalness: factor(params.metalness, base.metalness),
    textures: typeof params.textures === "boolean" ? params.textures : base.textures,
  };
}

/** The other way: every field, as `setMaterial` takes them. */
export function surfaceParams(s: Surface): MaterialParams {
  return { ...s, color: s.color === null ? null : hexColor(s.color) };
}

/** As the API gives it: the fields that are not the file's own. */
export function surfaceFields(s: Surface): MaterialParams {
  return Object.fromEntries(
    Object.entries(surfaceParams(s)).filter(([key, value]) => value !== FILE_SURFACE[key as keyof Surface])
  );
}

const MAPS = [
  "map", "normalMap", "bumpMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "lightMap",
  "alphaMap", "displacementMap",
] as const;

/** What a material had when it was loaded: all that a Surface changes. */
export interface FileMaterial {
  color: THREE.Color;
  roughness: number;
  metalness: number;
  emissive?: THREE.Color;
  maps: Partial<Record<(typeof MAPS)[number], THREE.Texture>>;
}

export function readFileMaterial(material: THREE.Material): FileMaterial {
  const m = material as THREE.MeshStandardMaterial; // or a MeshBasicMaterial (an unlit glTF's): no light, fewer fields
  return {
    color: m.color.clone(),
    roughness: m.roughness,
    metalness: m.metalness,
    emissive: m.emissive?.clone(),
    maps: Object.fromEntries(MAPS.filter((key) => m[key]).map((key) => [key, m[key]])),
  };
}

/** A material as it is drawn, for the panel: null for what it does not have (an unlit glTF's or a splat's). */
export interface ShownSurface {
  color: number | null;
  roughness: number | null;
  metalness: number | null;
  /** Whether its textures are drawn; null when the file has none. */
  textures: boolean | null;
}

/** Of several materials, the first: a value set is all of theirs. */
export function shownSurface(materials: THREE.Material[], files: FileMaterial[], surface: Surface): ShownSurface {
  const first = materials[0] as THREE.MeshStandardMaterial;
  return {
    color: first.color.getHex(),
    roughness: first.roughness ?? null,
    metalness: first.metalness ?? null,
    textures: files.some((file) => Object.keys(file.maps).length > 0) ? surface.textures : null,
  };
}

/** Draw `lit`, loaded as `file`, as `surface` says; and its unlit twin, which has its colour and colour map. */
export function applySurface(lit: THREE.Material, unlit: THREE.Material, file: FileMaterial, surface: Surface): void {
  const m = lit as THREE.MeshStandardMaterial;
  const twin = unlit as THREE.MeshBasicMaterial;
  const bare = !surface.textures;
  m.color.set(surface.color ?? file.color);
  if (m.isMeshStandardMaterial) {
    m.roughness = surface.roughness ?? file.roughness;
    // A factor there to carry its map says nothing without it (a glTF's are 1: all metal, all aglow).
    m.metalness = surface.metalness ?? (bare && file.maps.metalnessMap ? 0 : file.metalness);
    if (bare && file.maps.emissiveMap) m.emissive.set(0x000000);
    else m.emissive.copy(file.emissive!);
  }
  for (const key of MAPS) {
    const map = (surface.textures && file.maps[key]) || null;
    if (!(key in m) || (m[key] ?? null) === map) continue;
    m[key] = map;
    m.needsUpdate = true; // whether there is a map is compiled in
  }
  twin.color.copy(m.color);
  if (twin.map !== (m.map ?? null)) {
    twin.map = m.map;
    twin.needsUpdate = true;
  }
}
