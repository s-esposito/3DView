// out = Σ_r c[r] · row r: the sum behind a parametric model (its bind pose is linear in its coefficients),
// in WebAssembly SIMD, four floats and four rows at a time. A head's 673 rows of 53k floats are 144 MB
// read per sum: 2 ms here, 18 ms as a plain JavaScript loop. The rows live in the module's memory.
// Pure: no DOM, so it runs under node too.

/** Rows of `n` floats, summed by `run` with `coefficients`. */
export class RowSum {
  /** Row r (n floats), to be filled in by the caller. */
  readonly row: (r: number) => Float32Array;
  /** One per row; rows past those asked for stay 0. */
  readonly coefficients: Float32Array;
  private readonly out: Float32Array;
  private readonly sum: () => void;

  constructor(count: number, readonly n: number) {
    const stride = Math.ceil(n / 4) * 4; // whole f32x4s
    const rows = Math.ceil(count / 4) * 4; // whole passes of four
    const floats = stride * (1 + rows) + rows;
    const memory = new WebAssembly.Memory({ initial: Math.ceil((4 * floats) / 65536) });
    const module = new WebAssembly.Module(KERNEL);
    const { sum } = new WebAssembly.Instance(module, { m: { memory } }).exports as {
      sum: (out: number, rows: number, coefficients: number, count: number, rowBytes: number) => void;
    };
    const f = new Float32Array(memory.buffer);
    this.out = f.subarray(0, stride);
    this.row = (r) => f.subarray(stride * (1 + r), stride * (1 + r) + n);
    this.coefficients = f.subarray(stride * (1 + rows), stride * (1 + rows) + count);
    this.sum = () => sum(0, 4 * stride, 4 * stride * (1 + rows), rows, 4 * stride);
  }

  /** Σ_r coefficients[r] · row r (n floats; a view, rewritten by the next run). */
  run(): Float32Array {
    this.out.fill(0);
    this.sum();
    return this.out.subarray(0, this.n);
  }
}

// The kernel, assembled here rather than shipped as bytes. In the text format:
//
//   (func (export "sum") (param $out $rows $coefficients $count $rowBytes i32)
//     (local $r $k $p i32) (local $c0 $c1 $c2 $c3 v128)
//     (loop $pass (br_if $done (r >= count))             ;; four rows a pass
//       c0..c3 = f32x4.splat(coefficients[r..r+3]); p = rows + r * rowBytes
//       (loop $floats (br_if $next (k >= rowBytes))      ;; four floats a step
//         out[k] += c0 * p[k] + c1 * p[k + rowBytes] + c2 * p[k + 2 rowBytes] + c3 * p[k + 3 rowBytes]
//         k += 16)
//       r += 4))
const KERNEL = (() => {
  const leb = (n: number) => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x); } while (n); return b; };
  const [out, rows, coefficients, count, rowBytes, r, k, p, c0] = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const get = (i: number) => [0x20, i], set = (i: number) => [0x21, i];
  const i32 = (v: number) => [0x41, ...leb(v)]; // v < 64
  const add = [0x6a], mul = [0x6c], geU = [0x4f];
  const simd = (op: number) => [0xfd, ...leb(op)];
  const load = [...simd(0x00), 4, 0], store = [...simd(0x0b), 4, 0];
  const fma = [...simd(0xe6), ...simd(0xe4)]; // f32x4.mul, f32x4.add
  const loop = (exit: number[], body: number[]) => [0x02, 0x40, 0x03, 0x40, ...exit, 0x0d, 1, ...body, 0x0c, 0, 0x0b, 0x0b];
  // p + k + i * rowBytes
  const at = (i: number) => [...get(p), ...get(k), ...add, ...(i ? [...get(rowBytes), ...i32(i), ...mul, ...add] : [])];
  const body = loop([...get(r), ...get(count), ...geU], [
    ...[0, 1, 2, 3].flatMap((i) => [
      ...get(coefficients), ...get(r), ...i32(4), ...mul, ...add, 0x2a, 2, ...leb(4 * i), ...simd(0x13), ...set(c0 + i),
    ]),
    ...get(rows), ...get(r), ...get(rowBytes), ...mul, ...add, ...set(p),
    ...i32(0), ...set(k),
    ...loop([...get(k), ...get(rowBytes), ...geU], [
      ...get(out), ...get(k), ...add,
      ...get(out), ...get(k), ...add, ...load,
      ...[0, 1, 2, 3].flatMap((i) => [...at(i), ...load, ...get(c0 + i), ...fma]),
      ...store,
      ...get(k), ...i32(16), ...add, ...set(k),
    ]),
    ...get(r), ...i32(4), ...add, ...set(r),
  ]);
  const func = [2, 3, 0x7f, 4, 0x7b, ...body, 0x0b]; // locals: 3 i32, 4 v128
  const section = (id: number, bytes: number[]) => [id, ...leb(bytes.length), ...bytes];
  const name = (s: string) => [s.length, ...Array.from(s, (ch) => ch.charCodeAt(0))];
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 5, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0]), // (i32 x5) -> ()
    ...section(2, [1, ...name("m"), ...name("memory"), 0x02, 0, 1]), // imported memory
    ...section(3, [1, 0]),
    ...section(7, [1, ...name("sum"), 0, 0]),
    ...section(10, [1, ...leb(func.length), ...func]),
  ]);
})();
