// Pure material PLY decoder shared by the off-main-thread Web Worker (`materialWorker.ts`)
// and Node unit tests (`splats.ts` fallback). Keeps zero Three.js or DOM imports so the
// inlined worker bundle stays lean (~40 KB minified) and passes boundary checks cleanly.
import { ArrayData, defineBundle, PlyFile, Splats } from "@sparkjsdev/radix/core";
import type { ExtSplats } from "@sparkjsdev/radix/core";
import type { Bounds } from "../shared/messages";
import { plyNumbers } from "./values";

/** One number per Gaussian, beside Radix's layouts, which have no room for it: a material's subsurface weight (a PLY's
 *  `sss`; every material carries it, zeros without: the lit splats share one program, which reads it), or the value that it
 *  is coloured by (carry.ts). Both in one form, as the lit program reads them from one place: it has all the textures that
 *  WebGPU allows a stage (16). */
export const PER_SPLAT = defineBundle({ value: "float32" });

/** Decode the ASCII prefix (up to 64 KB) of a PLY file as latin1 (1 byte = 1 char). */
function readPlyHeader(input: Uint8Array): string {
  return new TextDecoder("latin1").decode(input.subarray(0, Math.min(input.length, 65536)));
}

/** Whether a PLY declares a material on its Gaussians (`roughness` or `metallic`). A plain
 *  3DGS file's `nx ny nz` (zeros, by its training code) are not one. */
export function hasMaterial(input: Uint8Array): boolean {
  const head = readPlyHeader(input);
  const end = head.indexOf("end_header");
  if (!head.startsWith("ply") || end < 0) {
    return false;
  }
  return /^property \S+ (roughness|metallic|metalness)\s*$/m.test(head.slice(0, end));
}

/** A material PLY's Gaussians for the lit shader: what Radix reads, plus `sss`. */
export async function readMaterial(input: Uint8Array): Promise<ArrayData> {
  const { splats } = await PlyFile.read(input as Uint8Array<ArrayBuffer>);
  const value = new Float32Array(splats.capacity);
  plyNumbers(input, (name) => name === "sss").get("sss")?.forEach((w, i) => (value[i] = Math.min(Math.max(w, 0), 1)));
  return splats.addBundle("subsurface", PER_SPLAT, { data: { value } });
}

/** Scan finite center count and AABB from a Radix `extSplats` ArrayData without unpacking. */
export function scanExtBounds(material: ArrayData): { count: number; bounds: Bounds } {
  const bundle = material.bundles.extSplats as ExtSplats;
  const center = { x: 0, y: 0, z: 0 };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let count = 0;
  for (let i = 0; i < material.count; i++) {
    Splats.loadCenter(bundle, i, center);
    const { x, y, z } = center;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    count++;
  }
  const bounds: Bounds = Number.isFinite(minX)
    ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
    : { min: [-1, -1, -1], max: [1, 1, 1] };
  return { count, bounds };
}

/** Single-pass material PLY decode + AABB scan (runs inside the Web Worker in browser). */
export async function decodeMaterialSync(
  input: Uint8Array
): Promise<{ material: ArrayData; count: number; bounds: Bounds }> {
  const material = await readMaterial(input);
  const { count, bounds } = scanExtBounds(material);
  return { material, count, bounds };
}
