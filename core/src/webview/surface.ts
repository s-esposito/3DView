// A loaded mesh's material as `setMaterial` changes it (API 9): its colour, roughness and metalness,
// how opaque it is (API 15) and whether its texture maps are drawn. A value given is the material's own factor, which three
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
  /** 0 to 1, of what the file's own is. */
  opacity: number;
  textures: boolean;
}

export const FILE_SURFACE: Surface = { color: null, roughness: null, metalness: null, opacity: 1, textures: true };

/** A CSS colour, or undefined for one three cannot read (it keeps the colour it has: two starts tell). */
function readColor(css: unknown): number | undefined {
  if (typeof css !== "string") return undefined;
  const [a, b] = [0x000000, 0xffffff].map((start) => new THREE.Color(start).set(css).getHex());
  return a === b ? a : undefined;
}

/** `params` merged into `base`, clamped; null gives the file's own back, what is not valid is ignored. */
export function mergeSurface(base: Surface, params: MaterialParams): Surface {
  const factor = <T extends number | null>(v: unknown, was: T) =>
    v === null ? null : typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : was;
  return {
    color: params.color === null ? null : (readColor(params.color) ?? base.color),
    roughness: factor(params.roughness, base.roughness),
    metalness: factor(params.metalness, base.metalness),
    opacity: factor(params.opacity, base.opacity) ?? 1,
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

/** Factors that say how strong a map is, and nothing without it: a glTF's are 1 (all metal, all glass). */
const CARRIED = { metalnessMap: "metalness", transmissionMap: "transmission", clearcoatMap: "clearcoat", iridescenceMap: "iridescence" } as const;
type Carried = keyof typeof CARRIED;

/** What a material had when it was loaded: all that a Surface changes. */
export interface FileMaterial {
  color: THREE.Color;
  roughness: number;
  metalness: number;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
  alphaTest: number;
  emissive?: THREE.Color;
  /** Every texture it has, by its field. */
  maps: Record<string, THREE.Texture | undefined>;
  /** The factors its maps carry. */
  carried: Partial<Record<Carried, number>>;
}

export function readFileMaterial(material: THREE.Material): FileMaterial {
  const m = material as THREE.MeshPhysicalMaterial; // or a MeshBasicMaterial (an unlit glTF's): no light, fewer fields
  return {
    color: m.color.clone(),
    roughness: m.roughness,
    metalness: m.metalness,
    opacity: m.opacity,
    transparent: m.transparent,
    depthWrite: m.depthWrite,
    alphaTest: m.alphaTest,
    emissive: m.emissive?.clone(),
    maps: Object.fromEntries(Object.entries(m).filter(([, value]) => value instanceof THREE.Texture)),
    carried: Object.fromEntries((Object.keys(CARRIED) as Carried[]).filter((map) => m[map]).map((map) => [map, m[CARRIED[map]]])),
  };
}

/** A material as it is drawn, for the panel: null for what it does not have (an unlit glTF's or a splat's). */
export interface ShownSurface {
  color: number | null;
  roughness: number | null;
  metalness: number | null;
  opacity: number | null;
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
    opacity: surface.opacity,
    textures: files.some((file) => Object.values(file.maps).some(Boolean)) ? surface.textures : null,
  };
}

/** Where a mesh made see-through is drawn: after the splats, which write no depth. Before them, those behind it would
 *  cover it. (So it also covers splats in front of it.) */
export const SEE_THROUGH_ORDER = 1;

/** Draw `material` at `opacity` of what it had. What is behind it shows, so it writes no depth. */
export function fade(material: THREE.Material, opacity: number, had: { opacity: number; transparent: boolean; depthWrite: boolean; alphaTest?: number }): void {
  const transparent = had.transparent || opacity < 1;
  if (material.transparent !== transparent) material.needsUpdate = true; // its blending is compiled in
  material.transparent = transparent;
  material.depthWrite = had.depthWrite && opacity === 1;
  material.opacity = had.opacity * opacity;
  // What is cut out is told by the alpha after the opacity. Never 0: that there is a test is compiled in.
  if (had.alphaTest) material.alphaTest = Math.max(had.alphaTest * opacity, 1e-4);
}

/** Draw `lit`, loaded as `file`, as `surface` says; and its unlit twin, which has its colour and colour map. */
export function applySurface(lit: THREE.Material, unlit: THREE.Material, file: FileMaterial, surface: Surface): void {
  const m = lit as THREE.MeshPhysicalMaterial;
  const twin = unlit as THREE.MeshBasicMaterial;
  const bare = !surface.textures;
  m.color.set(surface.color ?? file.color);
  if (m.isMeshStandardMaterial) {
    m.roughness = surface.roughness ?? file.roughness;
    m.metalness = file.metalness;
    for (const map of Object.keys(file.carried) as Carried[]) m[CARRIED[map]] = bare ? 0 : file.carried[map]!;
    m.metalness = surface.metalness ?? m.metalness;
    if (bare && file.maps.emissiveMap) m.emissive.set(0x000000);
    else m.emissive.copy(file.emissive!);
  }
  const fields = m as unknown as Record<string, THREE.Texture | null>;
  for (const key of Object.keys(file.maps)) {
    const map = (surface.textures && file.maps[key]) || null;
    if (fields[key] === map) continue;
    fields[key] = map;
    m.needsUpdate = true; // whether there is a map is compiled in
  }
  for (const material of [m, twin]) fade(material, surface.opacity, file);
  twin.color.copy(m.color);
  if (twin.map !== (m.map ?? null)) {
    twin.map = m.map;
    twin.needsUpdate = true;
  }
}
