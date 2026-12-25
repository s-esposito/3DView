// Several files as one: a .zip with its files stored, as pictures and videos do not shrink. Pure.

export interface ZipFile {
  name: string;
  data: Uint8Array;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});

export function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (let i = 0; i < data.length; i++) crc = CRC[(crc ^ data[i]) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

/** The parts of the .zip, one after the other. Without zip64: under 4 GB, and 65,535 files. */
export function zip(files: readonly ZipFile[], date = new Date()): Uint8Array<ArrayBuffer>[] {
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const parts: Uint8Array<ArrayBuffer>[] = [], directory: Uint8Array<ArrayBuffer>[] = [];
  const size = (list: Uint8Array[]) => list.reduce((sum, part) => sum + part.length, 0);
  let at = 0;
  for (const { name, data } of files) {
    const path = new TextEncoder().encode(name);
    // What a file's own header and its line in the directory share. 0x800: the name is UTF-8.
    const about = [[20, 2], [0x800, 2], [0, 2], [time, 2], [day, 2], [crc32(data), 4], [data.length, 4], [data.length, 4], [path.length, 2], [0, 2]];
    // Made on Unix (3), with a plain file's permissions: unzip then takes the name as the UTF-8 it is.
    directory.push(fields([[0x02014b50, 4], [(3 << 8) | 20, 2], ...about, [0, 2], [0, 2], [0, 2], [0o100644 * 65536, 4], [at, 4]]), path);
    const file = [fields([[0x04034b50, 4], ...about]), path, data as Uint8Array<ArrayBuffer>];
    at += size(file);
    parts.push(...file);
  }
  const end = fields([[0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size(directory), 4], [at, 4], [0, 2]]);
  return [...parts, ...directory, end];
}

/** Little-endian numbers, each with its size in bytes. */
function fields(values: number[][]): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  for (const [value, size] of values) for (let i = 0; i < size; i++) bytes.push((value >>> (8 * i)) & 255);
  return Uint8Array.from(bytes);
}

/** Names that every system takes as a file's, and all of them different, whatever the case. */
export function fileNames(labels: readonly string[]): string[] {
  const taken = new Set<string>();
  return labels.map((label) => {
    const plain = label.replace(/\.(jpe?g|png|webp)$/i, "").replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-").slice(0, 80).replace(/^[\s.]+|[\s.]+$/g, "");
    const name = /^(con|prn|aux|nul|(com|lpt)\d)?(\.|$)/i.test(plain) ? `camera ${plain}`.trim() : plain;
    let free = name;
    for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${name} (${n})`;
    taken.add(free.toLowerCase());
    return free;
  });
}
