// Several files as one: a .zip written with its files stored, as pictures, videos and splats hardly shrink, and one read
// whoever wrote it. By Blobs, whose bytes stay where they are (on disk, for a file a person picked) until they are needed.
// Without zip64: under 4 GB, and 65,535 files. Pure.

export interface ZipFile {
  name: string;
  data: Uint8Array | Blob;
}

/** A file in a .zip: what its directory says of it. */
export interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate; anything else is rejected when read. */
  method: number;
  compressedSize: number;
  size: number;
  /** Where its own header starts. */
  at: number;
}

const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50, ZIP64 = 0xffffffff, MAX_FILES = 0xffff;
/** The sizes of a file's own header, its line in the directory, and what ends that, each without its names. */
const LOCAL_SIZE = 30, CENTRAL_SIZE = 46, END_SIZE = 22;
/** What ends the directory is within so many bytes of the .zip's end: a comment may follow it. */
export const ZIP_TAIL = END_SIZE + 0xffff;

// --- Writing -----------------------------------------------------------------
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});

/** The checksum of `data`, after what `before` is the one of. */
export function crc32(data: Uint8Array, before = 0): number {
  let crc = ~before;
  for (let i = 0; i < data.length; i++) crc = CRC[(crc ^ data[i]) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

async function crcOf(data: Uint8Array | Blob): Promise<number> {
  if (data instanceof Uint8Array) return crc32(data);
  let crc = 0;
  for (const reader = data.stream().getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) return crc;
    crc = crc32(value, crc);
  }
}

/** The parts of a .zip, one after the other; `files` are asked for one at a time. */
export async function* zipParts(files: Iterable<ZipFile> | AsyncIterable<ZipFile>, date = new Date()): AsyncGenerator<Uint8Array<ArrayBuffer> | Blob> {
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const directory: Uint8Array<ArrayBuffer>[] = [];
  let at = 0, count = 0, listed = 0;
  for await (const { name, data } of files) {
    const path = new TextEncoder().encode(name), size = data instanceof Blob ? data.size : data.length;
    if (at + size + listed >= ZIP64 - 1e6 || count === MAX_FILES) throw new Error("Too large for a .zip: it takes 4 GB, and 65,535 files.");
    // What a file's own header and its line in the directory share. 0x800: the name is UTF-8.
    const about = [[20, 2], [0x800, 2], [0, 2], [time, 2], [day, 2], [await crcOf(data), 4], [size, 4], [size, 4], [path.length, 2], [0, 2]];
    // Made on Unix (3), with a plain file's permissions: unzip then takes the name as the UTF-8 it is.
    directory.push(fields([[CENTRAL, 4], [(3 << 8) | 20, 2], ...about, [0, 2], [0, 2], [0, 2], [0o100644 * 65536, 4], [at, 4]]), path);
    yield fields([[LOCAL, 4], ...about]);
    yield path;
    yield data as Uint8Array<ArrayBuffer> | Blob;
    at += LOCAL_SIZE + path.length + size;
    listed += CENTRAL_SIZE + path.length;
    count++;
  }
  yield* directory;
  yield fields([[END, 4], [0, 2], [0, 2], [count, 2], [count, 2], [listed, 4], [at, 4], [0, 2]]);
}

export async function zip(files: Iterable<ZipFile> | AsyncIterable<ZipFile>, date?: Date): Promise<Blob> {
  const parts: BlobPart[] = [];
  for await (const part of zipParts(files, date)) parts.push(part);
  return new Blob(parts, { type: "application/zip" });
}

/** Little-endian numbers, each with its size in bytes. */
function fields(values: number[][]): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  for (const [value, size] of values) for (let i = 0; i < size; i++) bytes.push((value >>> (8 * i)) & 255);
  return Uint8Array.from(bytes);
}

// --- Reading -----------------------------------------------------------------
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Where the directory of a .zip is, from its last bytes (ZIP_TAIL, or all of it). */
export function directoryIn(tail: Uint8Array): { at: number; size: number; count: number } {
  const view = viewOf(tail);
  for (let i = tail.length - END_SIZE; i >= 0; i--) {
    if (view.getUint32(i, true) !== END) continue;
    const [count, size, at] = [view.getUint16(i + 10, true), view.getUint32(i + 12, true), view.getUint32(i + 16, true)];
    if (at === ZIP64) throw new Error("ZIP64 archives are not supported (over 4 GB)");
    return { at, size, count };
  }
  throw new Error("Not a .zip file, or not all of it");
}

/** The files a directory lists. Their sizes are to be taken from here: in a file's own header they may be left out
 *  (NumPy's are, as all that write without looking back). */
export function entriesIn(directory: Uint8Array, count: number): ZipEntry[] {
  const view = viewOf(directory), entries: ZipEntry[] = [];
  for (let i = 0, at = 0; i < count; i++) {
    if (at + CENTRAL_SIZE > directory.length || view.getUint32(at, true) !== CENTRAL) throw new Error("Corrupt .zip: bad directory");
    const [compressedSize, size, start] = [view.getUint32(at + 20, true), view.getUint32(at + 24, true), view.getUint32(at + 42, true)];
    if ([compressedSize, size, start].includes(ZIP64)) throw new Error("ZIP64 archives are not supported (over 4 GB)");
    const named = view.getUint16(at + 28, true), name = at + CENTRAL_SIZE;
    entries.push({ name: nameOf(directory.subarray(name, name + named)), method: view.getUint16(at + 10, true), compressedSize, size, at: start });
    at = name + named + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

/** Where a file's bytes start, from its own header. */
export function dataStart(header: Uint8Array, { at, name }: ZipEntry): number {
  const view = viewOf(header);
  if (header.length < LOCAL_SIZE || view.getUint32(0, true) !== LOCAL) throw new Error(`Corrupt .zip: bad header of "${name}"`);
  return at + LOCAL_SIZE + view.getUint16(26, true) + view.getUint16(28, true);
}

/** `packed`, a file of a .zip, as it was: exactly `entry.size` bytes. */
export async function inflate(packed: Blob, { name, method, size }: ZipEntry): Promise<Uint8Array<ArrayBuffer>> {
  if (method !== 8) throw new Error(`"${name}" is compressed in a way not supported (${method})`);
  const out = new Uint8Array(size), reader = packed.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) throw new Error(`Corrupt .zip: "${name}" is longer than it says`);
    out.set(value, at);
    at += value.length;
  }
  if (at !== size) throw new Error(`Corrupt .zip: "${name}" is shorter than it says`);
  return out;
}

/** What is in a .zip: each file by its path, read when asked for; one stored as it is without a copy. Not its folders, nor what
 *  a system hides in it. */
export async function unzip(zip: Blob): Promise<Map<string, () => Promise<Blob>>> {
  const bytes = async (from: number, to: number) => new Uint8Array(await zip.slice(from, to).arrayBuffer());
  const { at, size, count } = directoryIn(await bytes(Math.max(0, zip.size - ZIP_TAIL), zip.size));
  const files = new Map<string, () => Promise<Blob>>();
  for (const entry of entriesIn(await bytes(at, at + size), count)) {
    const path = entry.name.replace(/\\/g, "/");
    if (path.split("/").some((part) => part === "" || part.startsWith(".") || part === "__MACOSX")) continue;
    files.set(path, async () => {
      const start = dataStart(await bytes(entry.at, entry.at + LOCAL_SIZE), entry), packed = zip.slice(start, start + entry.compressedSize);
      return entry.method === 0 ? packed : new Blob([await inflate(packed, entry)]);
    });
  }
  return files;
}

/** A file's name: UTF-8, also where that is not said; an old tool's else. */
function nameOf(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
}

// --- Names -------------------------------------------------------------------
/** `name` as every system takes it for a file or a folder; `prefix` goes before one that is no name, or a device's. */
export function safeName(name: string, prefix: string): string {
  const ext = /\.\w{1,8}$/.exec(name)?.[0] ?? "", stem = ext ? name.slice(0, -ext.length) : name;
  const plain = (stem.replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-").slice(0, 80 - ext.length) + ext).replace(/^[\s.]+|[\s.]+$/g, "");
  return /^(con|prn|aux|nul|(com|lpt)\d)?(\.|$)/i.test(plain) ? `${prefix} ${plain}`.trim() : plain;
}

/** `name`, or with a number if it is `taken`, whatever the case; it is from now on. */
export function freeName(name: string, taken: Set<string>): string {
  const [, stem, ext] = /^(.*?)((?:\.\w{1,8})?)$/su.exec(name)!;
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${stem} (${n})${ext}`;
  taken.add(free.toLowerCase());
  return free;
}

/** The names of the pictures of these cameras, all of them different. */
export function fileNames(labels: readonly string[]): string[] {
  const taken = new Set<string>();
  return labels.map((label) => freeName(safeName(label.replace(/\.(jpe?g|png|webp)$/i, ""), "camera"), taken));
}
