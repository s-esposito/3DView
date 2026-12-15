// Pure material PLY decoder shared by the off-main-thread Web Worker (`materialWorker.ts`)
// and Node unit tests (`splats.ts` fallback). Keeps zero Three.js or DOM imports so the
// inlined worker bundle stays lean (~40 KB minified) and passes boundary checks cleanly.
import { ArrayData, defineBundle, PlyFile, Splats } from "@sparkjsdev/radix/core";
import type { ExtSplats } from "@sparkjsdev/radix/core";
import type { Bounds } from "../shared/messages";

/** A material's subsurface weight per Gaussian (a PLY's `sss`), beside Radix's "ext" layout,
 *  which has no room for it. Every material carries the bundle (zeros without `sss`): the
 *  lit splats share one program, which reads it. */
export const SUBSURFACE = defineBundle({ weight: "unorm8" }, { packing: 4 });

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
  const weight = new Uint8Array(splats.capacity);
  fillVertexPropertyUnorm8(input, "sss", weight);
  return splats.addBundle("subsurface", SUBSURFACE, { data: { weight } });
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

const PLY_SIZES: Record<string, number> = {
  char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, float: 4, int32: 4, uint32: 4, float32: 4, double: 8, float64: 8,
};

/** Read one float vertex property of a binary PLY straight into a clamped unorm8 array
 *  (zero intermediate Float32Array, zero per-vertex closures). No-op when absent. */
function fillVertexPropertyUnorm8(input: Uint8Array, name: string, out: Uint8Array): void {
  const head = readPlyHeader(input);
  const end = /end_header\r?\n/.exec(head);
  const format = /^format binary_(little|big)_endian/m.exec(head);
  const vertex = /^element (\S+) (\d+)\s*$/m.exec(head);
  if (!end || !format || vertex?.[1] !== "vertex") {
    return;
  }
  let stride = 0;
  let at = -1;
  const body = head.slice(vertex.index + vertex[0].length, end.index).split(/^element /m)[0];
  for (const [, type, property] of body.matchAll(/^property (\S+) (\S+)\s*$/gm)) {
    if (property === name && (type === "float" || type === "float32")) {
      at = stride;
    }
    stride += PLY_SIZES[type];
  }
  if (at < 0) {
    return;
  }
  const count = Math.min(Number(vertex[2]), out.length);
  const view = new DataView(input.buffer, input.byteOffset + end.index + end[0].length);
  const little = format[1] === "little";
  for (let i = 0, off = at; i < count; i++, off += stride) {
    const w = view.getFloat32(off, little);
    out[i] = !(w > 0) ? 0 : w >= 1 ? 255 : Math.round(w * 255);
  }
}
