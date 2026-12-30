// Minimal NumPy `.npy` / `.npz` reader for the browser — enough to load arrays a
// Python pipeline saved with `np.save` / `np.savez[_compressed]`, with no
// dependency: an `.npz` is a ZIP of `.npy` members, and the only compression
// NumPy uses is raw deflate, which the platform inflates via DecompressionStream.
//
// Deliberately strict: it reads little-endian arrays and throws a clear error on
// anything else (big-endian, ZIP64 payloads) rather than quietly returning wrong
// numbers. A Fortran-order array (what np.argwhere gives, and a transposed one) is put
// in C order, and half floats become float32.
//
// Each array is read once into a buffer of its own size and viewed in place, not
// copied again: a model such as GNM's head is 150 MB of float32 once inflated.

import { dataStart, directoryIn, entriesIn } from "../shared/zip";
import { inflateAll, type PackedFile } from "./inflate";

/** One decoded array: a typed view plus the shape/dtype it was stored with. */
export interface NpyArray {
  /** NumPy dtype without byte order — "f2", "f4", "f8", "i1", "i2", "i4", "i8", "u1", "u2", "u4", "b1",
   *  "U<n>" (strings of at most n characters), or "O" (a pickled object, not read). */
  dtype: string;
  shape: number[];
  /** Row-major (C-order) elements. `b1` (bool) arrives as 0/1 bytes; `U<n>` as strings. */
  data:
    | Float32Array | Float64Array | Int8Array | Int16Array | Int32Array | BigInt64Array
    | Uint8Array | Uint16Array | Uint32Array | string[];
}

/** Total element count of a shape (an empty shape is a 0-d array: one element). */
function numel(shape: number[]): number {
  return shape.reduce((n, d) => n * d, 1);
}

/** Read every member of an `.npz` archive, keyed by member name without ".npy". A pickled Python object
 *  (SMPL-X files hold some beside their arrays) is not read: its entry has dtype "O" and no data. */
export async function readNpz(bytes: Uint8Array): Promise<Map<string, NpyArray>> {
  const { at, size, count } = directoryIn(bytes);
  // np.savez writes nothing else, but be tolerant of extras.
  const entries = entriesIn(bytes.subarray(at, at + size), count).filter((entry) => entry.name.endsWith(".npy"));
  const packed: PackedFile[] = [], members = new Map<string, Uint8Array>();
  for (const entry of entries) {
    const start = dataStart(bytes.subarray(entry.at), entry), data = bytes.subarray(start, start + entry.compressedSize) as Uint8Array<ArrayBuffer>;
    if (entry.method === 0) members.set(entry.name, data);
    else packed.push({ entry, packed: new Blob([data]) });
  }
  (await inflateAll(packed)).forEach((raw, i) => members.set(packed[i].entry.name, raw));
  return new Map(entries.map(({ name }) => {
    const raw = members.get(name)!, pickled = /'descr'\s*:\s*'\|O'/.test(latin1(raw.subarray(0, 128)));
    return [name.slice(0, -".npy".length), pickled ? { dtype: "O", shape: [], data: [] } : readNpy(raw)];
  }));
}

/** Parse a single `.npy` buffer (the NumPy 1.0/2.0/3.0 header formats). */
export function readNpy(bytes: Uint8Array): NpyArray {
  const MAGIC = "\x93NUMPY";
  if (bytes.length < 10 || latin1(bytes.subarray(0, 6)) !== MAGIC) {
    throw new Error("Not a .npy file (bad magic)");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const major = bytes[6];
  // v1 stores the header length as uint16; v2+ widened it to uint32.
  const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const headerStart = major === 1 ? 10 : 12;
  const header = latin1(bytes.subarray(headerStart, headerStart + headerLength));

  const descr = /'descr'\s*:\s*'([^']+)'/.exec(header)?.[1];
  const shapeText = /'shape'\s*:\s*\(([^)]*)\)/.exec(header)?.[1];
  if (!descr || shapeText === undefined) {
    throw new Error(`Unreadable .npy header: ${header.trim()}`);
  }
  if (descr.startsWith(">")) {
    throw new Error(`Big-endian .npy arrays are not supported (dtype ${descr})`);
  }
  const shape = shapeText
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map(Number);
  if (shape.some((d) => !Number.isInteger(d) || d < 0)) {
    throw new Error(`Unreadable .npy shape: (${shapeText})`);
  }

  const dtype = descr.replace(/^[<>|=]/, "");
  // A view on the bytes, as NumPy pads its header to a multiple of 64; copied only when
  // they do not start on an element boundary (a stored member at an odd offset in the
  // archive), since e.g. a Float32Array cannot start on an offset that isn't a multiple of 4.
  let payload = bytes.subarray(headerStart + headerLength);
  if (payload.byteOffset % elementSize(dtype) !== 0) payload = payload.slice();
  const data = typedView(dtype, payload, numel(shape));
  const fortran = /'fortran_order'\s*:\s*True/.test(header) && shape.length > 1;
  return { dtype, shape, data: fortran ? toRowMajor(data, shape) : data };
}

/** Column-major elements (the first index runs fastest) in row-major order. */
function toRowMajor(data: NpyArray["data"], shape: number[]): NpyArray["data"] {
  const out = data.slice();
  const steps = shape.map((_, axis) => numel(shape.slice(0, axis)));
  const index = shape.map(() => 0);
  for (let i = 0, from = 0; i < out.length; i++) {
    out[i] = data[from];
    for (let axis = shape.length - 1; axis >= 0; axis--) {
      from += steps[axis];
      if (++index[axis] < shape[axis]) break;
      from -= steps[axis] * shape[axis];
      index[axis] = 0;
    }
  }
  return out;
}

function elementSize(dtype: string): number {
  return /^[fi]8$/.test(dtype) ? 8 : /^([fiu]4|U\d+)$/.test(dtype) ? 4 : /^[fiu]2$/.test(dtype) ? 2 : 1;
}

function typedView(dtype: string, payload: Uint8Array, count: number): NpyArray["data"] {
  const need = (bytesPerElement: number) => {
    if (payload.byteLength < count * bytesPerElement) {
      throw new Error(`Truncated .npy data (${dtype}: want ${count * bytesPerElement} bytes)`);
    }
  };
  const { buffer, byteOffset: at } = payload;
  const chars = /^U(\d+)$/.exec(dtype);
  if (chars) {
    const n = Number(chars[1]);
    need(4 * n);
    return strings(new Uint32Array(buffer, at, count * n), n);
  }
  switch (dtype) {
    case "f2":
      need(2);
      return Float32Array.from(new Uint16Array(buffer, at, count), halfToFloat);
    case "f4":
      need(4);
      return new Float32Array(buffer, at, count);
    case "f8":
      need(8);
      return new Float64Array(buffer, at, count);
    case "i1":
      need(1);
      return new Int8Array(buffer, at, count);
    case "i2":
      need(2);
      return new Int16Array(buffer, at, count);
    case "u2":
      need(2);
      return new Uint16Array(buffer, at, count);
    case "i4":
      need(4);
      return new Int32Array(buffer, at, count);
    case "u4":
      need(4);
      return new Uint32Array(buffer, at, count);
    case "i8":
      need(8);
      return new BigInt64Array(buffer, at, count);
    case "b1":
    case "u1":
      need(1);
      return new Uint8Array(buffer, at, count);
    default:
      throw new Error(`Unsupported .npy dtype "${dtype}"`);
  }
}

function halfToFloat(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1, exponent = (bits >> 10) & 31, fraction = bits & 1023;
  if (exponent === 0) return sign * fraction * 2 ** -24;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}

/** NumPy's fixed-width unicode: n UTF-32 code points per element, padded with zeros. */
function strings(codes: Uint32Array, n: number): string[] {
  const out: string[] = [];
  for (let at = 0; at < codes.length; at += n) {
    let end = at;
    while (end < at + n && codes[end] !== 0) end++;
    out.push(String.fromCodePoint(...codes.subarray(at, end)));
  }
  return out;
}

/** .npy headers are latin-1, never UTF-16. */
function latin1(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += String.fromCharCode(byte);
  }
  return out;
}
