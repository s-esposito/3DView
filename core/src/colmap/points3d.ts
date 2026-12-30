// Parsers for COLMAP `points3D.{bin,txt}`. Pure functions, no I/O.
// Output is flat typed arrays (render-ready); of a point's track only its length is kept.
import { BinaryReader } from "./reader";
import { PointCloud } from "./types";

// Bytes per track element in the binary format: uint32 image_id, uint32 point2D_idx.
const TRACK_ELEM_BYTES = 4 + 4;

/** COLMAP writes -1 where it has none. */
const errorOf = (value: number) => (value < 0 ? NaN : value);

/** What a cloud has of its points beside colours; a file may have been written without its tracks. */
const valuesOf = (error: Float32Array, seen: Float32Array): PointCloud["values"] => ({ error, ...(seen.some((n) => n > 0) && { "track length": seen }) });

/**
 * Parse `points3D.bin`:
 *   uint64 num, then per point:
 *   uint64 point3D_id, float64x3 xyz, uint8x3 rgb, float64 error,
 *   uint64 track_len, then track_len x (uint32 image_id, uint32 point2D_idx).
 */
export function parsePoints3DBin(data: Uint8Array): PointCloud {
  const r = new BinaryReader(data);
  const count = r.readUint64();
  const positions = new Float32Array(count * 3);
  const colors = new Uint8Array(count * 3);
  const error = new Float32Array(count), seen = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    r.skip(8); // point3D_id (uint64, unused) — skip avoids a per-point BigInt
    positions[i * 3] = r.readFloat64();
    positions[i * 3 + 1] = r.readFloat64();
    positions[i * 3 + 2] = r.readFloat64();
    colors[i * 3] = r.readUint8();
    colors[i * 3 + 1] = r.readUint8();
    colors[i * 3 + 2] = r.readUint8();
    error[i] = errorOf(r.readFloat64());
    const trackLen = r.readUint64();
    seen[i] = trackLen;
    r.skip(trackLen * TRACK_ELEM_BYTES);
  }
  return { count, positions, colors, values: valuesOf(error, seen) };
}

/**
 * Parse `points3D.txt`. Lines (ignoring `#` comments):
 *   POINT3D_ID X Y Z R G B ERROR TRACK[]...
 */
export function parsePoints3DText(text: string): PointCloud {
  const xs: number[] = [];
  const rgb: number[] = [];
  const error: number[] = [], seen: number[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    const tok = trimmed.split(/\s+/);
    xs.push(Number(tok[1]), Number(tok[2]), Number(tok[3]));
    rgb.push(Number(tok[4]), Number(tok[5]), Number(tok[6]));
    error.push(errorOf(Number(tok[7] ?? NaN)));
    seen.push(Math.max(0, tok.length - 8) / 2);
  }
  return {
    count: xs.length / 3,
    positions: Float32Array.from(xs),
    colors: Uint8Array.from(rgb),
    values: valuesOf(Float32Array.from(error), Float32Array.from(seen)),
  };
}
