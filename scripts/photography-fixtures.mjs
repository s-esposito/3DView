// Files of the kinds of asset that capture-diff.mjs has no scene of its own for, for `verify-photography`: a ball or a
// block of about two units each.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../core/src/webview");

/** The points of a ball, evenly. */
const ball = (count) => Array.from({ length: count }, (_, i) => {
  const y = 1 - (2 * i) / (count - 1), r = Math.sqrt(1 - y * y), turn = i * Math.PI * (3 - Math.sqrt(5));
  return [r * Math.cos(turn), y, r * Math.sin(turn)];
});
const colorAt = (p) => p.map((v) => Math.round(127 + 100 * v));

export function npy(dtype, shape, data) {
  const head = `{'descr': '${dtype}', 'fortran_order': False, 'shape': (${shape.join(", ")},), }`;
  const text = head.padEnd(Math.ceil((head.length + 11) / 64) * 64 - 11) + "\n";
  const size = Buffer.alloc(2);
  size.writeUInt16LE(text.length);
  return Buffer.concat([Buffer.from("\x93NUMPY\x01\x00", "latin1"), size, Buffer.from(text, "latin1"), Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
}

/** The faces of a ball of rings, by its vertices. */
function mesh() {
  const rows = 16, columns = 24, points = [], faces = [];
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x < columns; x++) {
      const up = (y / rows) * Math.PI, turn = (x / columns) * 2 * Math.PI;
      points.push([Math.sin(up) * Math.cos(turn), Math.cos(up), Math.sin(up) * Math.sin(turn)]);
      const a = y * columns + x, b = y * columns + ((x + 1) % columns);
      if (y < rows) faces.push([a, b, a + columns], [b, b + columns, a + columns]);
    }
  }
  return { points, faces };
}

function ply(points, faces = []) {
  return Buffer.from([
    "ply", "format ascii 1.0", `element vertex ${points.length}`, ...["x", "y", "z"].map((p) => `property float ${p}`),
    ...["red", "green", "blue"].map((p) => `property uchar ${p}`),
    ...(faces.length ? [`element face ${faces.length}`, "property list uchar int vertex_indices"] : []), "end_header",
    ...points.map((p) => [...p, ...colorAt(p)].join(" ")), ...faces.map((f) => [3, ...f].join(" ")), "",
  ].join("\n"));
}

/** A .splat: 32 bytes each. */
function splat(points) {
  const out = Buffer.alloc(32 * points.length);
  points.forEach((p, i) => {
    [...p, 0.1, 0.1, 0.1].forEach((v, k) => out.writeFloatLE(v, 32 * i + 4 * k));
    out.set([...colorAt(p), 255, 255, 128, 128, 128], 32 * i + 24);
  });
  return out;
}

/** Name → bytes. */
export async function photographyFixtures() {
  const { points, faces } = mesh();
  const { presetScene, zip } = await fromCore(`export { presetScene } from "./physics/voxelScene"; export { zip } from "../shared/zip";`);

  const scene = presetScene({ shape: "blob", radius: 6, chunks: 12, height: 2 }), rows = [];
  for (const chunk of scene.chunks) {
    chunk.splats = [rows.length / 14, chunk.voxels.length];
    for (const v of chunk.voxels) rows.push(...v, 0.5 * scene.voxelSize, 0.5 * scene.voxelSize, 0.5 * scene.voxelSize, 0, 0, 0, 1, 0.9, 0.5, 0.4, 0.3);
  }
  const json = new Uint8Array(Buffer.from(JSON.stringify(scene)));
  const chunked = await zip([
    { name: "physics_scene.npy", data: npy("|u1", [json.length], json) },
    { name: "physics_splats.npy", data: npy("<f4", [rows.length / 14, 14], new Float32Array(rows)) },
  ]);

  const steps = 12, from = ball(200);
  const tracks = new Float32Array(Array.from({ length: steps }, (_, t) => from.map(([x, y, z]) => [x * (0.7 + 0.03 * t), y, z + 0.02 * t])).flat(2));
  return {
    "ball.obj": Buffer.from([...points.map((p) => `v ${p.join(" ")}`), ...faces.map((f) => `f ${f.map((i) => i + 1).join(" ")}`)].join("\n")),
    "mesh.ply": ply(points, faces),
    "cloud.ply": ply(ball(3000)),
    "ball.splat": splat(ball(1500)),
    "tracks.npy": npy("<f4", [steps, from.length, 3], tracks),
    "chunked.npz": Buffer.from(await chunked.arrayBuffer()),
  };
}

async function fromCore(contents) {
  const { outputFiles } = await build({ stdin: { contents, resolveDir: CORE, loader: "ts" }, bundle: true, write: false, format: "esm", platform: "node" });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
}
