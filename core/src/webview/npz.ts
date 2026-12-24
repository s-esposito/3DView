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
  const out = new Map<string, NpyArray>();
  for (const entry of listZipEntries(bytes)) {
    if (!entry.name.endsWith(".npy")) {
      continue; // np.savez writes nothing else, but be tolerant of extras
    }
    const raw = await inflateEntry(bytes, entry);
    const pickled = /'descr'\s*:\s*'\|O'/.test(latin1(raw.subarray(0, 128)));
    out.set(entry.name.slice(0, -".npy".length), pickled ? { dtype: "O", shape: [], data: [] } : readNpy(raw));
  }
  return out;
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

// --- ZIP (the subset np.savez writes) ---------------------------------------
interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate; anything else is rejected when read. */
  method: number;
  compressedSize: number;
  /** Inflated size, when the central directory gives it (ZIP64 escapes it). */
  size?: number;
  localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const ZIP64_SENTINEL = 0xffffffff;

/**
 * Entries from the central directory — the authoritative copy. Sizes in the *local*
 * headers may be zeroed or ZIP64-escaped (NumPy writes members with
 * `force_zip64=True`), so only the name/extra lengths are read from there.
 */
function listZipEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(view);
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  if (offset === ZIP64_SENTINEL) {
    throw new Error("ZIP64 .npz archives are not supported (file too large)");
  }

  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      throw new Error("Corrupt .npz: bad central directory entry");
    }
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    if (compressedSize === ZIP64_SENTINEL || localHeaderOffset === ZIP64_SENTINEL) {
      throw new Error("ZIP64 .npz archives are not supported (member too large)");
    }
    entries.push({
      name: latin1(bytes.subarray(offset + 46, offset + 46 + nameLength)),
      method: view.getUint16(offset + 10, true),
      compressedSize,
      size: size === ZIP64_SENTINEL ? undefined : size,
      localHeaderOffset,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** The end-of-central-directory record, scanning back over its optional comment. */
function findEocd(view: DataView): number {
  const limit = Math.max(0, view.byteLength - 0xffff - 22);
  for (let i = view.byteLength - 22; i >= limit; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      return i;
    }
  }
  throw new Error("Not a .npz file (no ZIP end-of-central-directory record)");
}

async function inflateEntry(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const local = entry.localHeaderOffset;
  if (view.getUint32(local, true) !== LOCAL_SIGNATURE) {
    throw new Error(`Corrupt .npz: bad local header for "${entry.name}"`);
  }
  const start =
    local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  const payload = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) {
    return payload;
  }
  if (entry.method !== 8) {
    throw new Error(`Unsupported .npz compression (method ${entry.method}) for "${entry.name}"`);
  }
  return inflateRaw(payload, entry.size);
}

/** np.savez_compressed writes raw deflate; the platform has an inflater built in. With the
 *  inflated size known, the pieces go straight into a buffer of that size. */
async function inflateRaw(payload: Uint8Array, size?: number): Promise<Uint8Array> {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  // Not awaited: the writer only drains as the reader below pulls.
  void writer.write(payload as Uint8Array<ArrayBuffer>).then(() => writer.close()); // read, not copied

  const reader = stream.readable.getReader();
  if (size !== undefined) {
    const out = new Uint8Array(size);
    let at = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > size) throw new Error("Corrupt .npz: a member inflates past its size");
      out.set(value, at);
      at += value.length;
    }
    if (at !== size) throw new Error("Corrupt .npz: a member inflates short of its size");
    return out;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** ZIP names and .npy headers are ASCII/latin-1, never UTF-16. */
function latin1(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += String.fromCharCode(byte);
  }
  return out;
}
