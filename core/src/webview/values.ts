// The numbers that a file has beside its shape and colours (an error, a confidence, a class): one for each vertex, point or
// splat, in the file's order, by name. What is drawn gets the one that it is coloured by from carry.ts. Pure.

import type { ColorBy } from "../shared/messages";
import type { NpyArray } from "./npz";

export type Values = ReadonlyMap<string, Float32Array>;

export const NO_VALUES: Values = new Map();

/** The values that something can be coloured by, for each of its frames: its file's own, and those given beside it: of the
 *  same name, the given one counts. */
export class ItemValues {
  private all: Values[];
  constructor(private readonly own: Values[] = [NO_VALUES]) {
    this.all = own;
  }
  give(given: Values[] | null): void {
    this.all = given ? this.own.map((own, i) => new Map([...own, ...given[i]])) : this.own;
  }
  at(frame: number): Values {
    return this.all[frame] ?? NO_VALUES;
  }
  /** One of them, in each of the frames that have it. */
  of(name: string): Float32Array[] {
    return this.all.flatMap((values) => values.get(name) ?? []);
  }
}

/** The arrays of a file as values, for each of the frames that need `counts` numbers: one for each, or (frames, numbers).
 *  Those that are something else are left out; an error if all are. */
export function givenValues(arrays: ReadonlyMap<string, NpyArray>, counts: number[]): Values[] {
  const out = counts.map(() => new Map<string, Float32Array>()), same = counts.every((n) => n === counts[0]), sizes: string[] = [];
  for (const [name, { shape, data, dtype }] of arrays) {
    const [rows, ...rest] = shape, each = rest.reduce((n, d) => n * d, 1), flat = shape.filter((d) => d !== 1).length <= 1;
    sizes.push(`${name} (${shape.join(", ")})`);
    if (!same || dtype === "O" || dtype.startsWith("U")) continue;
    if (flat && data.length === counts[0]) {
      const values = clean(numbersOf(data));
      out.forEach((frame) => frame.set(name, values));
    } else if (rows === counts.length && each === counts[0] && rest.filter((d) => d !== 1).length <= 1) {
      const values = clean(numbersOf(data));
      out.forEach((frame, i) => frame.set(name, values.subarray(i * each, (i + 1) * each)));
    }
  }
  if (out[0]?.size) return out;
  const wanted = same ? `one number for each of its ${counts[0]} vertices, points or splats${counts.length > 1 ? `, or (${counts.length}, ${counts[0]}) for its frames` : ""}` : "frames of one size";
  throw new Error(`these are not the item's values: it needs ${wanted}; the file has ${sizes.join(", ") || "no array"}`);
}

const numbersOf = (data: NpyArray["data"]) => (data instanceof BigInt64Array ? Float64Array.from(data, Number) : (data as Float32Array));

/** The value of its file that something is coloured by. */
export const valueOf = (by: ColorBy | null) => (by && typeof by === "object" ? by.value : undefined);

/** What stands for no number (NaN, infinite) on the GPU, where a comparison with those is not sure. */
export const MISSING = Math.fround(-3e38);

/** Whether a value is a kind of thing rather than an amount: by its name, and as it is whole. */
export const areClasses = (name: string, values: Float32Array) =>
  /(label|class|semantic|segment|instance|cluster|categor|(^|_)id$)/i.test(name) && isWhole(values);

const whole = new WeakMap<Float32Array, boolean>();

function isWhole(values: Float32Array): boolean {
  let is = whole.get(values);
  if (is === undefined) whole.set(values, (is = values.every((v) => v === MISSING || Number.isInteger(v))));
  return is;
}

/** Numbers as they are carried. */
export function clean(values: ArrayLike<number>): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < out.length; i++) out[i] = Number.isFinite(values[i]) ? values[i] : MISSING; // millions: no call for each
  return out;
}

/** The middle of `values`, without the strays at either end, and at least `width` wide: what is flat has one colour, not
 *  the GPU's rounding of it. Null where there are none. */
export function rangeOf(values: number[], width: number): [number, number] | null {
  if (values.length === 0) return null;
  values.sort((a, b) => a - b);
  const at = (share: number) => values[Math.round(share * (values.length - 1))];
  const [min, max] = values.length > 50 ? [at(0.02), at(0.98)] : [at(0), at(1)];
  const middle = (min + max) / 2;
  return max - min >= width ? [min, max] : [middle - width / 2, middle + width / 2];
}

/** What the ends of a map stand for, for these values (of each frame): of a share of them, as they may be millions. Null
 *  where there is no number. */
export function rangeOfValues(frames: Float32Array[]): [number, number] | null {
  const step = Math.max(1, Math.floor(frames.reduce((sum, { length }) => sum + length, 0) / 20000)), some: number[] = [];
  for (const values of frames) for (let i = 0; i < values.length; i += step) if (values[i] !== MISSING) some.push(values[i]);
  const range = rangeOf(some, 0);
  return range && range[0] === range[1] ? [range[0] - 0.5, range[1] + 0.5] : range;
}

const known = new WeakMap<Float32Array, { named: number[]; more: number }>();

/** The `count` most frequent classes among these values, in their order, and how many more there are. */
export function classesIn(values: Float32Array | undefined, count: number): { named: number[]; more: number } {
  if (!values) return { named: [], more: 0 };
  let found = known.get(values);
  if (!found) {
    const counts = new Map<number, number>();
    for (const v of values) if (v !== MISSING) counts.set(Math.round(v), (counts.get(Math.round(v)) ?? 0) + 1);
    const named = [...counts].sort((a, b) => b[1] - a[1]).slice(0, count).map(([label]) => label).sort((a, b) => a - b);
    found = { named, more: counts.size - named.length };
    known.set(values, found);
  }
  return found;
}

const TYPES: Record<string, [bytes: number, read: "getInt8" | "getUint8" | "getInt16" | "getUint16" | "getInt32" | "getUint32" | "getFloat32" | "getFloat64"]> = {
  char: [1, "getInt8"], int8: [1, "getInt8"], uchar: [1, "getUint8"], uint8: [1, "getUint8"],
  short: [2, "getInt16"], int16: [2, "getInt16"], ushort: [2, "getUint16"], uint16: [2, "getUint16"],
  int: [4, "getInt32"], int32: [4, "getInt32"], uint: [4, "getUint32"], uint32: [4, "getUint32"],
  float: [4, "getFloat32"], float32: [4, "getFloat32"], double: [8, "getFloat64"], float64: [8, "getFloat64"],
};

/** What a PLY's vertices have that is shown as it is: their places, colours, texture coordinates, and what makes a splat. */
const SHOWN = /^(n?[xyz]|(diffuse_)?(red|green|blue|alpha)|[rgbastuv]|texture_[uvst]|f_(dc|rest)_\d+|opacity|scale_\d|rot_\d|packed_\w+|roughness|metallic|metalness|sss)$/;

/** A PLY's other properties of its vertices. */
export const plyValues = (bytes: Uint8Array) => plyNumbers(bytes, (name) => !SHOWN.test(name));

/** The properties of a PLY's vertices that are `asked` for. */
export function plyNumbers(bytes: Uint8Array, asked: (name: string) => boolean): Values {
  const out = new Map<string, Float32Array>();
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 65536));
  const end = /end_header\r?\n/.exec(head);
  if (!head.startsWith("ply") || !end) return out;
  const lines = head.slice(0, end.index).split(/\r?\n/).map((l) => l.trim().split(/\s+/));
  const format = lines.find(([word]) => word === "format")?.[1];
  let start = end.index + end[0].length, rows = 0; // rows of text before the vertices
  const elements: { name: string; count: number; properties: string[][] }[] = [];
  for (const [word, ...rest] of lines) {
    if (word === "element") elements.push({ name: rest[0], count: Number(rest[1]), properties: [] });
    if (word === "property") elements.at(-1)?.properties.push(rest);
  }
  const at = elements.findIndex(({ name }) => name === "vertex");
  // A list has no fixed length: what comes after it cannot be found without reading it all.
  if (at < 0 || elements.slice(0, at + 1).some(({ properties }) => properties.some(([type]) => !TYPES[type]))) return out;
  const strideOf = (properties: string[][]) => properties.reduce((sum, [type]) => sum + TYPES[type][0], 0);
  for (const { count, properties } of elements.slice(0, at)) {
    start += count * strideOf(properties);
    rows += count;
  }
  const { count, properties } = elements[at], stride = strideOf(properties);
  const wanted = properties.map(([type, name], column) => ({ type, name, column, offset: strideOf(properties.slice(0, column)) })).filter(({ name }) => asked(name));
  if (wanted.length === 0) return out;
  if (format === "ascii") {
    const body = new TextDecoder("latin1").decode(bytes.subarray(end.index + end[0].length)).split("\n", rows + count).slice(rows).map((line) => line.trim().split(/\s+/));
    for (const { name, column } of wanted) out.set(name, clean(body.map((tokens) => Number(tokens[column] ?? NaN))));
    return out;
  }
  if (start + count * stride > bytes.length) return out; // cut short: whoever reads the rest says so
  const view = new DataView(bytes.buffer, bytes.byteOffset), little = format !== "binary_big_endian";
  for (const { type, name, offset } of wanted) {
    const read = TYPES[type][1];
    const values = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const v = view[read](start + i * stride + offset, little);
      values[i] = Number.isFinite(v) ? v : MISSING;
    }
    out.set(name, values);
  }
  return out;
}
