#!/usr/bin/env node
// Visual baseline & regression diff harness for 3DView.
// Launches headless Chrome over CDP (no external npm dependencies), serves `demo/` plus
// deterministic synthetic fixtures (mesh, plain splats, COLMAP model, material splat with sss),
// renders each scene through `embed.html`'s `capture` message, and compares pixels against
// reference PNGs.
//
// Usage:
//   node scripts/capture-diff.mjs record [--out scripts/baseline] [--dist demo] [--only a,b] [--gpu webgpu-gl]
//   node scripts/capture-diff.mjs diff   [--ref scripts/baseline] [--dist demo] [--only a,b] [--max-diff 0] [--out /tmp/actual]
//   node scripts/capture-diff.mjs verify-embed          the embedding API, in the browser [--only basics|items|editing|timeline|panel|website]
//   node scripts/capture-diff.mjs verify-material       its last part alone, the Material section
//   node scripts/capture-diff.mjs verify-photography    what a camera does to a picture (blur, focus, smooth edges,
//                                                        exposure, tone mappings), for each kind of asset [--only a,b]
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { HARDWARE_WEBGPU, SOFTWARE_GL, launchChrome } from "./chrome.mjs";
import { npy, photographyFixtures } from "./photography-fixtures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VIEWPORT = { width: 512, height: 512 };
const SH_C0 = 0.28209479177387814;

// --- Synthetic deterministic fixtures ---------------------------------------

/** Build a UV sphere mesh (positions, normals, triangle indices). */
function sphereGeometry(latSegs = 20, lonSegs = 32, radius = 1) {
  const positions = [];
  const normals = [];
  const indices = [];
  for (let y = 0; y <= latSegs; y++) {
    const v = y / latSegs;
    const phi = v * Math.PI;
    for (let x = 0; x <= lonSegs; x++) {
      const u = x / lonSegs;
      const theta = u * Math.PI * 2;
      const nx = -Math.cos(theta) * Math.sin(phi);
      const ny = Math.cos(phi);
      const nz = Math.sin(theta) * Math.sin(phi);
      positions.push(nx * radius, ny * radius, nz * radius);
      normals.push(nx, ny, nz);
    }
  }
  const stride = lonSegs + 1;
  for (let y = 0; y < latSegs; y++) {
    for (let x = 0; x < lonSegs; x++) {
      const a = y * stride + x;
      const b = a + stride;
      if (y > 0) indices.push(a, b, a + 1);
      if (y < latSegs - 1) indices.push(a + 1, b, b + 1);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

// --- Pure-Node RGB PNG encoder (texture fixtures) -------------------------

/** A PNG of `size` x `size` pixels, each `pixel(x, y)` = [r, g, b] (or [r, g, b, a]). */
function encodePng(size, pixel) {
  const channels = pixel(0, 0).length;
  const raw = Buffer.alloc(size * (1 + channels * size));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) raw.set(pixel(x, y), y * (1 + channels * size) + 1 + channels * x);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, channels === 4 ? 6 : 2, 0, 0, 0], 8); // 8-bit RGB(A)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** GNM UDIM tiles: a checkered skin (its seams show where the layout is wrong), plain eyes and mouth. */
function makeHeadTiles() {
  const plain = (rgb) => encodePng(8, () => rgb);
  return {
    1001: encodePng(256, (x, y) => (((x >> 5) + (y >> 5)) % 2 ? [217, 163, 131] : [150, 96, 80])),
    1002: plain([70, 110, 170]), 1003: plain([235, 232, 225]),
    1004: plain([70, 110, 170]), 1005: plain([235, 232, 225]),
    1006: plain([240, 234, 216]), 1007: plain([196, 106, 106]),
  };
}

/** The sphere with a texture for everything a surface changes: a checkered colour, metal in its upper
 *  half alone, a glowing tile. Its factors are 1, as a glTF's that carry their textures are. `cutout`:
 *  the light tiles are holes. */
function makeTexturedGltf(cutout = false) {
  const gltf = JSON.parse(makeSphereGltf({ color: [1, 1, 1, 1], metallic: 1, roughness: 1 }).toString());
  const { positions } = sphereGeometry();
  const uv = new Float32Array((positions.length / 3) * 2);
  for (let i = 0; i < uv.length / 2; i++) uv.set([(positions[3 * i] + 1) / 2, (positions[3 * i + 1] + 1) / 2], 2 * i);
  const bytes = Buffer.from(uv.buffer);
  gltf.buffers.push({ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${bytes.toString("base64")}` });
  gltf.bufferViews.push({ buffer: 1, byteOffset: 0, byteLength: bytes.length });
  gltf.accessors.push({ bufferView: gltf.bufferViews.length - 1, componentType: 5126, count: uv.length / 2, type: "VEC2" });
  gltf.meshes[0].primitives[0].attributes.TEXCOORD_0 = gltf.accessors.length - 1;
  const tile = (x, y) => (x >> 3) + (y >> 3);
  const images = [
    (x, y) => (cutout ? [60, 110, 190, tile(x, y) % 2 ? 0 : 255] : tile(x, y) % 2 ? [230, 230, 230] : [60, 110, 190]),
    (x, y) => [0, 110, y < 32 ? 255 : 0], // green: roughness, blue: metalness
    (x, y) => (x >> 3 === 4 && y >> 3 === 5 ? [255, 140, 0] : [0, 0, 0]),
  ];
  gltf.images = images.map((pixel) => ({ uri: `data:image/png;base64,${encodePng(64, pixel).toString("base64")}` }));
  gltf.textures = images.map((_, source) => ({ source }));
  Object.assign(gltf.materials[0].pbrMetallicRoughness, { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 1 } });
  Object.assign(gltf.materials[0], { emissiveFactor: [1, 1, 1], emissiveTexture: { index: 2 }, ...(cutout && { alphaMode: "MASK" }) });
  return Buffer.from(JSON.stringify(gltf));
}

// The sphere with two node animations: "slide" (2 s along +x by 2) and "hop" (1 s, up 1 and back).
function makeAnimatedGltf() {
  const gltf = JSON.parse(makeSphereGltf({ color: [0.9, 0.4, 0.2, 1] }).toString());
  const f32 = (a) => Buffer.from(new Float32Array(a).buffer);
  const parts = [f32([0, 2]), f32([0, 0, 0, 2, 0, 0]), f32([0, 0.5, 1]), f32([0, 0, 0, 0, 1, 0, 0, 0, 0])];
  const bin = Buffer.concat(parts);
  gltf.buffers.push({ byteLength: bin.length, uri: `data:application/octet-stream;base64,${bin.toString("base64")}` });
  let offset = 0;
  const accessor = (part, type, extra = {}) => {
    gltf.bufferViews.push({ buffer: 1, byteOffset: offset, byteLength: part.length });
    offset += part.length;
    gltf.accessors.push({ bufferView: gltf.bufferViews.length - 1, componentType: 5126, count: part.length / 4 / (type === "VEC3" ? 3 : 1), type, ...extra });
    return gltf.accessors.length - 1;
  };
  const clip = (name, k) => {
    const input = accessor(parts[k], "SCALAR", { min: [0], max: [new Float32Array(parts[k].buffer, parts[k].byteOffset).at(-1)] });
    const output = accessor(parts[k + 1], "VEC3");
    return { name, samplers: [{ input, output, interpolation: "LINEAR" }], channels: [{ sampler: 0, target: { node: 0, path: "translation" } }] };
  };
  gltf.animations = [clip("slide", 0), clip("hop", 2)];
  return Buffer.from(JSON.stringify(gltf));
}

/** Minimal self-contained .gltf (embedded base64 buffer) for a PBR sphere. */
function makeSphereGltf({ color = [0.75, 0.75, 0.75, 1], metallic = 0.2, roughness = 0.45 } = {}) {
  const { positions, normals, indices } = sphereGeometry();
  const posBytes = Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength);
  const normBytes = Buffer.from(normals.buffer, normals.byteOffset, normals.byteLength);
  const idxBytes = Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength);
  const pad = (n) => (4 - (n % 4)) % 4;
  const idxPad = Buffer.alloc(pad(idxBytes.length));
  const bin = Buffer.concat([posBytes, normBytes, idxBytes, idxPad]);

  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    materials: [{
      pbrMetallicRoughness: {
        baseColorFactor: color,
        metallicFactor: metallic,
        roughnessFactor: roughness,
      },
    }],
    meshes: [{
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1 },
        indices: 2,
        material: 0,
      }],
    }],
    buffers: [{
      byteLength: bin.length,
      uri: `data:application/octet-stream;base64,${bin.toString("base64")}`,
    }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length, target: 34962 },
      { buffer: 0, byteOffset: posBytes.length, byteLength: normBytes.length, target: 34962 },
      { buffer: 0, byteOffset: posBytes.length + normBytes.length, byteLength: idxBytes.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3", min: [-1, -1, -1], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5126, count: normals.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
  };
  return Buffer.from(JSON.stringify(gltf));
}

/** Fibonacci-sphere Gaussians as a binary little-endian 3DGS PLY (plain or material+sss). */
function makeSplatPly({ count = 360, material = false, uniform = null } = {}) {
  const props = [
    "x", "y", "z", "nx", "ny", "nz",
    "f_dc_0", "f_dc_1", "f_dc_2",
    "opacity", "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
    ...(material ? ["roughness", "metallic", "sss"] : ["confidence"]),
  ];
  const header = Buffer.from(
    [
      "ply",
      "format binary_little_endian 1.0",
      `element vertex ${count}`,
      ...props.map((p) => `property float ${p}`),
      "end_header\n",
    ].join("\n"),
    "ascii"
  );
  const stride = props.length;
  const floats = new Float32Array(count * stride);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const lnScale = Math.log(uniform ? (uniform.scale ?? 0.14) : (material ? 0.13 : 0.14));

  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    const x = Math.cos(theta) * r;
    const z = Math.sin(theta) * r;

    // In COLMAP data frame (+y down), upright flips Y; pick deterministic colours & material zones.
    const cr = uniform ? uniform.color[0] : (material ? 0.85 : 0.25 + 0.65 * (x * 0.5 + 0.5));
    const cg = uniform ? uniform.color[1] : (material ? 0.80 : 0.25 + 0.65 * (y * 0.5 + 0.5));
    const cb = uniform ? uniform.color[2] : (material ? 0.72 : 0.25 + 0.65 * (z * 0.5 + 0.5));

    const o = i * stride;
    floats[o + 0] = x;
    floats[o + 1] = y;
    floats[o + 2] = z;
    floats[o + 3] = material ? x : 0;
    floats[o + 4] = material ? y : 0;
    floats[o + 5] = material ? z : 0;
    floats[o + 6] = (cr - 0.5) / SH_C0;
    floats[o + 7] = (cg - 0.5) / SH_C0;
    floats[o + 8] = (cb - 0.5) / SH_C0;
    floats[o + 9] = uniform ? 5.0 : 3.0; // high opacity for dense uniform comparison sphere
    floats[o + 10] = lnScale;
    floats[o + 11] = lnScale;
    floats[o + 12] = lnScale;
    floats[o + 13] = 1; // rot_0 (w)
    floats[o + 14] = 0;
    floats[o + 15] = 0;
    floats[o + 16] = 0;
    if (material) {
      floats[o + 17] = uniform ? uniform.roughness : (x < 0 ? 0.22 : 0.75);
      floats[o + 18] = uniform ? uniform.metallic : (y < 0 ? 0.85 : 0.0);
      floats[o + 19] = uniform ? (uniform.sss ?? 0) : (y >= 0 ? 0.65 : 0.0);
    } else floats[o + 17] = x;
  }
  return Buffer.concat([header, Buffer.from(floats.buffer)]);
}

/** Deterministic COLMAP text model: 1 PINHOLE camera, 2 images, 6x6x6 colored point cloud. */
function makeColmapFiles() {
  const cameras = [
    "# CAMERA_ID, MODEL, WIDTH, HEIGHT, PARAMS[]",
    "1 PINHOLE 640 480 500 500 320 240",
  ].join("\n");
  // Camera 1 at (0, 0, -3) looking +z; Camera 2 rotated 90° around Y at (-3, 0, 0) looking +x.
  const s = Math.SQRT1_2;
  const images = [
    "# IMAGE_ID, QW, QX, QY, QZ, TX, TY, TZ, CAMERA_ID, NAME",
    "1 1 0 0 0 0 0 3 1 img0.jpg",
    "",
    `2 ${s} 0 ${-s} 0 0 0 3 1 img1.jpg`,
    "",
  ].join("\n");
  const pts = ["# POINT3D_ID, X, Y, Z, R, G, B, ERROR, TRACK[]"];
  let id = 1;
  for (let ix = 0; ix < 6; ix++) {
    for (let iy = 0; iy < 6; iy++) {
      for (let iz = 0; iz < 6; iz++) {
        const x = (ix / 5) * 2 - 1;
        const y = (iy / 5) * 2 - 1;
        const z = (iz / 5) * 2 - 1;
        const r = Math.round((ix / 5) * 255);
        const g = Math.round((iy / 5) * 255);
        const b = Math.round((iz / 5) * 255);
        pts.push(`${id++} ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)} ${r} ${g} ${b} ${ix - 1}`); // of the first, none
      }
    }
  }
  return {
    "cameras.txt": Buffer.from(cameras),
    "images.txt": Buffer.from(images),
    "points3D.txt": Buffer.from(pts.join("\n")),
  };
}

/** A small equirectangular .hdr (flat RGBE): a sky gradient with one bright, off-centre sun. */
function environmentHdr(width = 64, height = 32) {
  const head = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`, "latin1");
  const body = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sun = Math.hypot(x - 14, y - 8) < 3;
      const up = 1 - y / height;
      body.set(sun ? [255, 220, 160, 133] : [60 + 60 * up, 90 + 60 * up, 100 + 150 * up, 128], (y * width + x) * 4);
    }
  }
  return Buffer.concat([head, body]);
}

function buildFixtures() {
  const colmap = makeColmapFiles();
  return new Map([
    ["/fixtures/sphere.gltf", { body: makeSphereGltf(), type: "model/gltf+json" }],
    ["/fixtures/lambert-sphere.gltf", { body: makeSphereGltf({ color: [1, 1, 1, 1], metallic: 0, roughness: 1 }), type: "model/gltf+json" }],
    ["/fixtures/textured.gltf", { body: makeTexturedGltf(), type: "model/gltf+json" }],
    ["/fixtures/cutout.gltf", { body: makeTexturedGltf(true), type: "model/gltf+json" }],
    ["/fixtures/animated.gltf", { body: makeAnimatedGltf(), type: "model/gltf+json" }],
    ["/fixtures/metal-sphere.gltf", { body: makeSphereGltf({ color: [0.9, 0.9, 0.9, 1], metallic: 1, roughness: 0.1 }), type: "model/gltf+json" }],
    // Two tracks, one wave over the other.
    ["/fixtures/waves.npy", { body: npy("<f4", [24, 2, 3], new Float32Array(Array.from({ length: 48 }, (_, i) => [(i >> 1) / 4 - 3, Math.sin((i >> 1) / 3) / 2 + (i & 1) / 3, 0]).flat())), type: "application/octet-stream" }],
    ["/fixtures/env.hdr", { body: environmentHdr(), type: "application/octet-stream" }],
    ["/fixtures/noise.npy", { body: npy("<f4", [216], new Float32Array(216).map((_, i) => i % 7)), type: "application/octet-stream" }],
    ["/fixtures/plain.ply", { body: makeSplatPly({ material: false }), type: "application/octet-stream" }],
    // A few faces of GNM's head model (core/test/fixtures/gnm): enough to load one, too small to look at.
    ...[["cut.png", "image/png"], ["frames.mp4", "video/mp4"]].map(([name, type]) => [`/fixtures/${name}`, { body: fs.readFileSync(path.join(ROOT, "core/test/fixtures/picture", name)), type }]),
    ...["labelled.npy", "trellis.npz"].map((name) => [`/fixtures/${name}`, { body: fs.readFileSync(path.join(ROOT, "core/test/fixtures/voxels", name)), type: "application/octet-stream" }]),
    ["/fixtures/gnm_tiny.npz", { body: fs.readFileSync(path.join(ROOT, "core/test/fixtures/gnm/gnm_tiny.npz")), type: "application/octet-stream" }],
    ["/fixtures/gnm_body_tiny.npz", { body: fs.readFileSync(path.join(ROOT, "core/test/fixtures/gnm/gnm_body_tiny.npz")), type: "application/octet-stream" }],
    ...Object.entries(makeHeadTiles()).map(([tile, body]) => [`/fixtures/head_${tile}.png`, { body, type: "image/png" }]),
    ["/fixtures/gnm_tiny_clip.npz", { body: fs.readFileSync(path.join(ROOT, "core/test/fixtures/gnm/gnm_tiny_clip.npz")), type: "application/octet-stream" }],
    ...(process.env.GNM_BODY ? [["/fixtures/gnm_body.npz", { body: fs.readFileSync(process.env.GNM_BODY), type: "application/octet-stream" }]] : []),
    ...(process.env.GNM_HEAD ? [["/fixtures/gnm_head.npz", { body: fs.readFileSync(process.env.GNM_HEAD), type: "application/octet-stream" }]] : []),
    ["/fixtures/material.ply", { body: makeSplatPly({ material: true }), type: "application/octet-stream" }],
    ["/fixtures/scene.json", {
      body: Buffer.from(JSON.stringify({
        sources: [
          { type: "configure", preset: "presentation", theme: "dark", show: { grid: false, axes: false, box: false, studio: false }, ambient: 0.25, toneMapping: "aces" },
          { type: "setView", position: [0, -0.4, -3.4], target: [0, 0, 0] },
          { type: "addAsset", id: "mat-1", label: "Relief", asset: { uri: "material.ply", name: "material.ply" } },
          { type: "setMaterial", id: "mat-1", wrap: 0.35 },
          { type: "addLight", id: "key-1", label: "Key", position: [-1.8, -1.4, -2.2], color: "#ffd8a8", intensity: 2.0 },
        ],
      })),
      type: "application/json",
    }],
    ["/fixtures/bad-manifest.json", {
      body: Buffer.from(JSON.stringify({ sources: [{ type: "notAMessage" }] })),
      type: "application/json",
    }],
    ["/fixtures/lambert-splat.ply", { body: makeSplatPly({ count: 2400, material: true, uniform: { color: [1, 1, 1], metallic: 0, roughness: 1, sss: 0, scale: 0.075 } }), type: "application/octet-stream" }],
    ["/fixtures/metal-splat.ply", { body: makeSplatPly({ count: 2400, material: true, uniform: { color: [0.9, 0.9, 0.9], metallic: 1, roughness: 0.1, sss: 0, scale: 0.075 } }), type: "application/octet-stream" }],
    ["/fixtures/colmap/cameras.txt", { body: colmap["cameras.txt"], type: "text/plain" }],
    ["/fixtures/colmap/images.txt", { body: colmap["images.txt"], type: "text/plain" }],
    ["/fixtures/colmap/points3D.txt", { body: colmap["points3D.txt"], type: "text/plain" }],
  ]);
}

const BASE_CONFIG = {
  preset: "presentation",
  theme: "dark",
  show: { grid: false, axes: false, box: false, shaded: true, studio: true }, // lighting is off by default
  ui: { panels: false, footer: false },
};

function buildScenes(baseUrl) {
  // No view given: the first content, not the environment, is what the camera is fitted to.
  const environmentScene = (environment) => ({
    waitIds: ["mesh-1", "mat-1"],
    messages: [
      { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false, skybox: true }, environment, envRotation: 120 },
      { type: "addAsset", id: "mesh-1", label: "metal.gltf", asset: { uri: `${baseUrl}/fixtures/metal-sphere.gltf`, name: "metal-sphere.gltf" } },
      { type: "addAsset", id: "mat-1", label: "metal.ply", asset: { uri: `${baseUrl}/fixtures/metal-splat.ply`, name: "metal-splat.ply" } },
      { type: "setTransform", id: "mat-1", matrix: [0.5,0,0,1.3, 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1] },
    ],
  });
  return {
    mesh: {
      waitIds: ["mesh-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [0, -0.4, -3.4], target: [0, 0, 0] },
        { type: "addAsset", id: "mesh-1", label: "sphere.gltf", asset: { uri: `${baseUrl}/fixtures/sphere.gltf`, name: "sphere.gltf" } },
      ],
    },
    splats: {
      waitIds: ["splat-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [0, -0.4, -3.4], target: [0, 0, 0] },
        { type: "addAsset", id: "splat-1", label: "plain.ply", asset: { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" } },
      ],
    },
    colmap: {
      waitIds: ["colmap-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [2.6, -1.6, -3.6], target: [0, 0, 0] },
        {
          type: "loadColmap",
          id: "colmap-1",
          label: "colmap",
          format: "txt",
          urls: {
            cameras: `${baseUrl}/fixtures/colmap/cameras.txt`,
            images: `${baseUrl}/fixtures/colmap/images.txt`,
            points3d: `${baseUrl}/fixtures/colmap/points3D.txt`,
          },
        },
      ],
    },
    "material-splat": {
      waitIds: ["mat-1", "key-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [0, -0.4, -3.4], target: [0, 0, 0] },
        { type: "addLight", id: "key-1", label: "Key", position: [-1.8, -1.4, -2.2], color: "#ffffff", intensity: 2.2 },
        { type: "addAsset", id: "mat-1", label: "material.ply", asset: { uri: `${baseUrl}/fixtures/material.ply`, name: "material.ply" } },
      ],
    },
    "sun-splat": {
      waitIds: ["mesh-1", "mat-1", "sun-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0 },
        { type: "setView", position: [0, -0.4, -4.8], target: [0, 0, 0] },
        { type: "addLight", id: "sun-1", label: "Sun", kind: "directional", position: [0, -3, -3], rotation: [-45, 0, 0], color: "#fff2d6", intensity: 1.6 },
        { type: "addAsset", id: "mesh-1", label: "sphere.gltf", asset: { uri: `${baseUrl}/fixtures/sphere.gltf`, name: "sphere.gltf" } },
        { type: "addAsset", id: "mat-1", label: "material.ply", asset: { uri: `${baseUrl}/fixtures/material.ply`, name: "material.ply" } },
        { type: "setTransform", id: "mesh-1", matrix: [1,0,0,-1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
        { type: "setTransform", id: "mat-1", matrix: [1,0,0,1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
      ],
    },
    // A sun's shadows: a plain and a material splat ball over a mesh floor, the one shading the other.
    shadows: {
      waitIds: ["floor-1", "mat-1", "splat-1", "sun-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.4 },
        { type: "setView", position: [0.5, -2.6, -4.6], target: [0.2, 0.3, 0] },
        { type: "addLight", id: "sun-1", label: "Sun", kind: "directional", position: [0, 0, 0], rotation: [-35, 75, 0], color: "#fff2d6", intensity: 0.8, castShadow: true },
        { type: "addAsset", id: "floor-1", label: "floor", asset: { uri: `${baseUrl}/fixtures/lambert-sphere.gltf`, name: "lambert-sphere.gltf" } },
        { type: "addAsset", id: "mat-1", label: "material.ply", asset: { uri: `${baseUrl}/fixtures/lambert-splat.ply`, name: "lambert-splat.ply" } },
        { type: "addAsset", id: "splat-1", label: "plain.ply", asset: { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" } },
        { type: "setTransform", id: "floor-1", matrix: [2.4,0,0,0.4, 0,0.04,0,1, 0,0,2.4,0, 0,0,0,1] },
        { type: "setTransform", id: "mat-1", matrix: [0.5,0,0,-0.9, 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1] },
        { type: "setTransform", id: "splat-1", matrix: [0.5,0,0,0.6, 0,0.5,0,0.35, 0,0,0.5,0.1, 0,0,0,1] },
      ],
    },
    // A point light's shadows: the same balls and floor, under a light standing over them.
    "point-shadows": {
      waitIds: ["floor-1", "mat-1", "splat-1", "lamp-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.4 },
        { type: "setView", position: [0.5, -2.6, -4.6], target: [0.2, 0.3, 0] },
        { type: "addLight", id: "lamp-1", label: "Lamp", kind: "point", position: [-0.2, -1.6, 0.9], color: "#fff2d6", intensity: 1.6, castShadow: true },
        { type: "addAsset", id: "floor-1", label: "floor", asset: { uri: `${baseUrl}/fixtures/lambert-sphere.gltf`, name: "lambert-sphere.gltf" } },
        { type: "addAsset", id: "mat-1", label: "material.ply", asset: { uri: `${baseUrl}/fixtures/lambert-splat.ply`, name: "lambert-splat.ply" } },
        { type: "addAsset", id: "splat-1", label: "plain.ply", asset: { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" } },
        { type: "setTransform", id: "floor-1", matrix: [2.4,0,0,0.4, 0,0.04,0,1, 0,0,2.4,0, 0,0,0,1] },
        { type: "setTransform", id: "mat-1", matrix: [0.5,0,0,-0.9, 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1] },
        { type: "setTransform", id: "splat-1", matrix: [0.5,0,0,0.6, 0,0.5,0,0.35, 0,0,0.5,0.1, 0,0,0,1] },
      ],
    },
    // A string of lights on a cone, half lit, a pattern of the timeline running along its bulbs.
    "light-string": {
      waitIds: ["tree", "lights"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.2 },
        { type: "setView", position: [0, -0.5, -2], target: [0, 0, 0] },
        { type: "addPrimitive", id: "tree", shape: "cone", color: "#1d5c34" },
        { type: "setTransform", id: "tree", matrix: [0.9,0,0,0, 0,1,0,0, 0,0,0.9,0, 0,0,0,1] },
        { type: "addLightString", id: "lights", count: 90, colors: ["#ff3b30", "#ffb02e", "#2f7bff"], reveal: 0.6 },
        { type: "setTransform", id: "lights", matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
        { type: "setTimeline", timeline: { duration: 4, tracks: [{ property: "intensity", items: ["lights"], pattern: { kind: "pulse", spread: 3, depth: 0.9 } }] } },
        { type: "timeline", time: 1.3 },
      ],
    },
    // Voxel grids, unlit: one with a class per voxel, and the same cells without, turned.
    voxels: {
      waitIds: ["classes", "plain"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, shaded: false } },
        { type: "setView", position: [3, -7, -9], target: [3, 1.5, 2.5] },
        { type: "addAsset", id: "classes", label: "labelled.npy", asset: { uri: `${baseUrl}/fixtures/labelled.npy`, name: "labelled.npy" } },
        { type: "addAsset", id: "plain", label: "trellis.npz", asset: { uri: `${baseUrl}/fixtures/trellis.npz`, name: "trellis.npz" } },
        { type: "setTransform", id: "plain", matrix: [0,0,1,5, 0,1,0,0, -1,0,0,4, 0,0,0,1] },
      ],
    },
    // Pictures, cut out, one faded and two turned to the camera, before and behind a splat; a video at a time of its own.
    pictures: {
      waitIds: ["fixed", "faded", "vertical", "camera", "clip", "splat"],
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [2, -1.5, -4.5], target: [0, 0, 0] },
        ...["fixed", "faded", "vertical", "camera"].flatMap((id, i) => [
          { type: "addAsset", id, label: id, asset: { uri: `${baseUrl}/fixtures/cut.png`, name: "cut.png" } },
          { type: "setTransform", id, matrix: [1,0,0,(i % 2) * 1.6 - 1.6, 0,1,0,i < 2 ? -0.8 : 0.5, 0,0,1,0, 0,0,0,1] },
        ]),
        { type: "setMaterial", id: "faded", opacity: 0.5 },
        { type: "setFacing", id: "vertical", facing: "vertical" },
        { type: "setFacing", id: "camera", facing: "camera" },
        { type: "addAsset", id: "clip", label: "frames.mp4", asset: { uri: `${baseUrl}/fixtures/frames.mp4`, name: "frames.mp4" } },
        { type: "setTransform", id: "clip", matrix: [1,0,0,1.6, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
        { type: "addAsset", id: "splat", label: "splat.ply", asset: { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" } },
        { type: "setTimeline", timeline: { duration: 2, tracks: [{ property: "progress", items: ["clip"], keys: [{ t: 0, value: 0, ease: "linear" }, { t: 59 / 30, value: 1 }] }] } },
        { type: "timeline", time: 1.4 },
      ],
    },
    // See-through: a box around a splat, a loaded mesh in front of a primitive, a voxel grid.
    "see-through": {
      waitIds: ["splat-1", "around", "file", "behind", "grid"],
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [0.4, -1.6, -5.2], target: [0, 0, 0] },
        { type: "addAsset", id: "splat-1", label: "plain.ply", asset: { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" } },
        { type: "setTransform", id: "splat-1", matrix: [0.5,0,0,-1.4, 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1] },
        { type: "addPrimitive", id: "around", shape: "box", color: "#3c6fc6", opacity: 0.35 },
        { type: "setTransform", id: "around", matrix: [1.3,0,0,-1.4, 0,1.3,0,0, 0,0,1.3,0, 0,0,0,1] },
        { type: "addPrimitive", id: "behind", shape: "cone", color: "#d4af37" },
        { type: "setTransform", id: "behind", matrix: [1,0,0,0.3, 0,1,0,0, 0,0,1,1.4, 0,0,0,1] },
        { type: "addAsset", id: "file", label: "sphere", asset: { uri: `${baseUrl}/fixtures/lambert-sphere.gltf`, name: "lambert-sphere.gltf" } },
        { type: "setTransform", id: "file", matrix: [0.6,0,0,0.2, 0,0.6,0,0, 0,0,0.6,0, 0,0,0,1] },
        { type: "setMaterial", id: "file", opacity: 0.5 },
        { type: "addAsset", id: "grid", label: "labelled.npy", asset: { uri: `${baseUrl}/fixtures/labelled.npy`, name: "labelled.npy" } },
        { type: "setTransform", id: "grid", matrix: [0.3,0,0,1.1, 0,0.3,0,-0.5, 0,0,0.3,-0.5, 0,0,0,1] },
        { type: "setMaterial", id: "grid", opacity: 0.6 },
      ],
    },
    // Sections: a plane takes the front of every kind of item away, shadows too; a box a hole out of one of them. In the other
    // pane, all of it is there.
    sections: {
      waitIds: ["floor", "file", "solid", "grid", "plain", "native", "scan", "front", "hole", "sun"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.6, split: 2 },
        { type: "setView", position: [1.1, -5.8, -11.6], target: [0, 0.2, 0] },
        { type: "addLight", id: "sun", label: "Sun", kind: "directional", position: [0, 0, 0], rotation: [-35, 40, 0], color: "#ffffff", intensity: 1, castShadow: true },
        { type: "addPrimitive", id: "floor", shape: "plane", color: "#9aa0a6" },
        { type: "setTransform", id: "floor", matrix: [6,0,0,0, 0,1,0,1, 0,0,4,0, 0,0,0,1] },
        ...[["file", "sphere.gltf"], ["plain", "plain.ply"], ["native", "material.ply"], ["grid", "labelled.npy"]].map(([id, name]) => (
          { type: "addAsset", id, label: id, asset: { uri: `${baseUrl}/fixtures/${name}`, name } })),
        { type: "addPrimitive", id: "solid", shape: "box", color: "#c0392b" },
        { type: "loadColmap", id: "scan", label: "scan", format: "txt", urls: Object.fromEntries(
          [["cameras", "cameras"], ["images", "images"], ["points3d", "points3D"]].map(([key, name]) => [key, `${baseUrl}/fixtures/colmap/${name}.txt`])) },
        ...[["file", 0.6, -2.4], ["solid", 1, -0.9], ["plain", 0.6, 0.5], ["native", 0.6, 1.9], ["scan", 0.4, 0]].map(([id, k, x]) => (
          { type: "setTransform", id, matrix: [k,0,0,x, 0,k,0,id === "scan" ? -1.2 : 0.3, 0,0,k,0, 0,0,0,1] })),
        { type: "setTransform", id: "grid", matrix: [0.25,0,0,1.4, 0,0.25,0,-1.5, 0,0,0.25,-0.3, 0,0,0,1] },
        // Its inside is behind it.
        { type: "addSection", id: "front", shape: "plane", panes: [1] },
        { type: "setTransform", id: "front", matrix: [1,0,0,0, 0,0,-1,0, 0,1,0,0, 0,0,0,1] },
        { type: "addSection", id: "hole", hide: "inside", items: ["solid"], panes: [1] },
        { type: "setTransform", id: "hole", matrix: [0.4,0,0,-0.9, 0,2,0,0.3, 0,0,0.4,0.25, 0,0,0,1] },
      ],
    },
    // Breakable objects, whose chunks are drawn as one: whole and lit; in pieces, one under a scale that is not even; cut, in shadows.
    breakable: {
      waitIds: ["whole", "burst", "stretched", "floor", "cut", "sun"],
      messages: [
        { type: "configure", ...BASE_CONFIG, ambient: 0.5 },
        { type: "setView", position: [1, -4, -9], target: [0, -0.8, 0] },
        { type: "addLight", id: "sun", label: "Sun", kind: "directional", position: [0, 0, 0], rotation: [-35, 40, 0], color: "#ffffff", intensity: 1, castShadow: true },
        { type: "addPrimitive", id: "floor", shape: "plane", color: "#9aa0a6" },
        { type: "setTransform", id: "floor", matrix: [9,0,0,0, 0,1,0,0, 0,0,9,0, 0,0,0,1] },
        ...[["whole", -2.6, 1], ["burst", 0, 1], ["stretched", 2.6, 1.4]].flatMap(([id, x, tall]) => [
          { type: "addAsset", id, label: id, asset: { uri: `${baseUrl}/fixtures/chunked.npz`, name: "chunked.npz" } },
          { type: "setTransform", id, matrix: [0.8,0,0.6,x, 0,tall,0,0, -0.6,0,0.8,0, 0,0,0,1] }]),
        { type: "setMaterial", id: "whole", relight: true },
        { type: "addSection", id: "cut", shape: "plane", items: ["burst"] },
        { type: "setTransform", id: "cut", matrix: [1,0,0,0, 0,0,-1,0, 0,1,0,-0.3, 0,0,0,1] },
        { type: "setTimeline", timeline: { duration: 2, tracks: [{ property: "physics", items: ["burst", "stretched"], keys: [{ t: 0.1, value: "crumble", ease: "hold" }, { t: 0.2, value: "explode", ease: "hold" }] }] } },
        { type: "timeline", action: "pause", time: 0.5 },
      ],
    },
    // Items coloured by data: depth, height, the way they face and values of their files, on every kind, under lights that are not to matter.
    data: {
      waitIds: ["file", "solid", "grid", "plain", "native", "scan", "ball", "lines", "own"],
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [1, -2.4, -7], target: [0, 0, 0] },
        ...[["file", "sphere.gltf"], ["plain", "plain.ply"], ["native", "material.ply"], ["grid", "labelled.npy"], ["lines", "waves.npy"], ["own", "waves.npy"]].map(([id, name]) => (
          { type: "addAsset", id, label: id, asset: { uri: `${baseUrl}/fixtures/${name}`, name } })),
        { type: "addPrimitive", id: "solid", shape: "box" },
        { type: "addPrimitive", id: "ball", shape: "sphere" },
        { type: "loadColmap", id: "scan", label: "scan", format: "txt", urls: Object.fromEntries(
          [["cameras", "cameras"], ["images", "images"], ["points3d", "points3D"]].map(([key, name]) => [key, `${baseUrl}/fixtures/colmap/${name}.txt`])) },
        ...[["file", 0.6, -2.2, 0.8], ["solid", 1, -0.8, 0.8], ["plain", 0.6, 0.6, 0.8], ["native", 0.6, 2, 0.8], ["scan", 0.5, -1, -0.8], ["grid", 0.25, 0.3, -1], ["ball", 1, 2, -0.7], ["lines", 1, 0, 0.6, -1], ["own", 1, 0, -0.8, -1]].map(([id, k, x, y, z = 0]) => (
          { type: "setTransform", id, matrix: [k,0,0,x, 0,k,0,y, 0,0,k,z, 0,0,0,1] })),
        { type: "setAppearance", id: "file", colorBy: "height" },
        // Faded: what is behind shows through, the page does not.
        { type: "setAppearance", id: "lines", colorBy: "height", trackOpacity: 0.4, trackLineWidth: 8 },
        { type: "setAppearance", id: "own", trackOpacity: 0.4, trackLineWidth: 8 },
        { type: "setAppearance", id: "solid", colorBy: "depth", colorMap: "inferno", colorRange: [6, 8.5] },
        { type: "setAppearance", id: "plain", colorBy: { value: "confidence" }, colorMap: "diverging" },
        { type: "setAppearance", id: "native", colorBy: "normal" },
        { type: "setAppearance", id: "scan", colorBy: { value: "error" } },
        { type: "setAppearance", id: "grid", colorBy: { value: "label" }, colorMap: "classes" },
        { type: "setAppearance", id: "ball", colorBy: "normal" },
      ],
    },
    // Texts: on an item (which is turned), in the scene, behind something, and one per pane.
    texts: {
      waitIds: ["splat-1", "ball", "name", "free", "behind", "left", "right"],
      messages: [
        { type: "configure", ...BASE_CONFIG, split: 2 },
        { type: "setView", position: [0, -0.8, -4], target: [0, 0, 0] },
        { type: "addPrimitive", id: "ball", shape: "box", color: "#3c6fc6" },
        { type: "setTransform", id: "ball", matrix: [0,-1,0,-0.5, 0.8,0,0,0, 0,0,0.8,0, 0,0,0,1] },
        { type: "addAsset", id: "splat-1", label: "plain.ply", asset: { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" } },
        { type: "setTransform", id: "splat-1", matrix: [0.5,0,0,0.6, 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1] },
        { type: "addText", id: "name", text: "On the box", item: "ball", position: [0.6, 0, 0], color: "#ffd24a" },
        { type: "addText", id: "free", text: "Over the splat\n(two lines)", position: [0.6, 0, 1.2], size: 26 },
        { type: "addText", id: "behind", text: "half hidden", position: [-0.2, 0.1, 0.9], occluded: true, color: "#c02020", size: 34 },
        { type: "addText", id: "left", text: "Pane 1", position: [0, -1.4, 0], panes: [1] },
        { type: "addText", id: "right", text: "Pane 2", position: [0, -1.4, 0], panes: [2] },
      ],
    },
    // A spot light's soft shadows: the same balls and floor, under a spot aimed down at them.
    "spot-shadows": {
      waitIds: ["floor-1", "mat-1", "splat-1", "spot-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.3 },
        { type: "setView", position: [0.5, -2.6, -4.6], target: [0.2, 0.3, 0] },
        { type: "addLight", id: "spot-1", label: "Spot", kind: "spot", position: [-0.4, -2.2, -0.6], rotation: [-70, 0, 0],
          color: "#ffffff", intensity: 1.6, angle: 35, penumbra: 0.3, castShadow: true, shadowSoftness: 0.5 },
        { type: "addAsset", id: "floor-1", label: "floor", asset: { uri: `${baseUrl}/fixtures/lambert-sphere.gltf`, name: "lambert-sphere.gltf" } },
        { type: "addAsset", id: "mat-1", label: "material.ply", asset: { uri: `${baseUrl}/fixtures/lambert-splat.ply`, name: "lambert-splat.ply" } },
        { type: "addAsset", id: "splat-1", label: "plain.ply", asset: { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" } },
        { type: "setTransform", id: "floor-1", matrix: [2.4,0,0,0.4, 0,0.04,0,1, 0,0,2.4,0, 0,0,0,1] },
        { type: "setTransform", id: "mat-1", matrix: [0.5,0,0,-0.9, 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1] },
        { type: "setTransform", id: "splat-1", matrix: [0.5,0,0,0.6, 0,0.5,0,0.35, 0,0,0.5,0.1, 0,0,0,1] },
      ],
    },
    // Primitives (API 7): the five shapes in materials of their own on a plane, under a sun's shadows.
    primitives: {
      waitIds: ["ground", "box", "ball", "can", "cone", "sun-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.4 },
        { type: "setView", position: [0.3, -2.2, -4.2], target: [0, 0.1, 0] },
        { type: "addLight", id: "sun-1", label: "Sun", kind: "directional", position: [0, 0, 0], rotation: [-35, 40, 0], color: "#fff2d6", intensity: 1.2, castShadow: true },
        { type: "addPrimitive", id: "ground", shape: "plane", color: "#9aa0a6" },
        { type: "addPrimitive", id: "box", shape: "box", color: "#c0392b", roughness: 0.9 },
        { type: "addPrimitive", id: "ball", shape: "sphere", color: "#d4af37", roughness: 0.25, metalness: 1 },
        { type: "addPrimitive", id: "can", shape: "cylinder", color: "#2e86de" },
        { type: "addPrimitive", id: "cone", shape: "cone", color: "#27ae60", roughness: 0.6 },
        { type: "setTransform", id: "ground", matrix: [4,0,0,0, 0,1,0,0.5, 0,0,4,0, 0,0,0,1] },
        { type: "setTransform", id: "box", matrix: [0.6,0,0,-1.2, 0,0.6,0,0.2, 0,0,0.6,0, 0,0,0,1] },
        { type: "setTransform", id: "ball", matrix: [0.6,0,0,-0.4, 0,0.6,0,0.2, 0,0,0.6,0, 0,0,0,1] },
        { type: "setTransform", id: "can", matrix: [0.6,0,0,0.4, 0,0.6,0,0.2, 0,0,0.6,0, 0,0,0,1] },
        { type: "setTransform", id: "cone", matrix: [0.6,0,0,1.2, 0,0.6,0,0.2, 0,0,0.6,0, 0,0,0,1] },
      ],
    },
    // A loaded mesh's material (API 9), left to right: the file's own; tinted and smoother; without its
    // textures; gold without them; and changed, then given back (the same as the first).
    materials: {
      waitIds: ["file", "tinted", "bare", "gold", "back"],
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [0, -1.2, -6.4], target: [0, 0, 0] },
        ...["file", "tinted", "bare", "gold", "back"].flatMap((id, i) => [
          { type: "addAsset", id, label: id, asset: { uri: `${baseUrl}/fixtures/textured.gltf`, name: "textured.gltf" } },
          { type: "setTransform", id, matrix: [0.5,0,0,1.1 * (i - 2), 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1] },
        ]),
        { type: "setMaterial", id: "tinted", color: "#ff8866", roughness: 0.4 },
        { type: "setMaterial", id: "bare", textures: false },
        { type: "setMaterial", id: "gold", color: "#d4a73a", roughness: 0.25, metalness: 1, textures: false },
        { type: "setMaterial", id: "back", color: "red", roughness: 0, metalness: 0, textures: false },
        { type: "setMaterial", id: "back", color: null, roughness: null, metalness: null, textures: true },
      ],
    },
    // Splats' roughness and metalness (API 9): a material PLY's scaled, a relit plain one's its own; each beside
    // one left alone, and one given its defaults back.
    "splat-materials": {
      waitIds: ["file", "scaled", "relit", "metal", "back"],
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [0, -1.2, -6.4], target: [0, 0, 0] },
        ...["file", "scaled", "relit", "metal", "back"].flatMap((id, i) => [
          { type: "addAsset", id, label: id, asset: i < 2
            ? { uri: `${baseUrl}/fixtures/metal-splat.ply`, name: "metal-splat.ply" }
            : { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" } },
          { type: "setTransform", id, matrix: [0.5,0,0,1.1 * (i - 2), 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1] },
          ...(i < 2 ? [] : [{ type: "setMaterial", id, relight: true }]),
        ]),
        { type: "setMaterial", id: "scaled", metalness: 0.2 },
        { type: "setMaterial", id: "metal", roughness: 0.25, metalness: 1 },
        { type: "setMaterial", id: "back", roughness: 0, metalness: 1 },
        { type: "setMaterial", id: "back", roughness: null, metalness: null },
      ],
    },
    // A shadow catcher (API 7): splats over a shadows-only plane, under a sun; it hides what is below it.
    "shadow-catcher": {
      waitIds: ["catcher", "mat-1", "splat-1", "under", "sun-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.4, background: "#e8e8e8" },
        { type: "setView", position: [0.5, -2.6, -4.6], target: [0.2, 0.3, 0] },
        { type: "addLight", id: "sun-1", label: "Sun", kind: "directional", position: [0, 0, 0], rotation: [-35, 75, 0], color: "#fff2d6", intensity: 0.8, castShadow: true, shadowSoftness: 0.3 },
        { type: "addAsset", id: "mat-1", label: "material.ply", asset: { uri: `${baseUrl}/fixtures/lambert-splat.ply`, name: "lambert-splat.ply" } },
        { type: "addAsset", id: "splat-1", label: "plain.ply", asset: { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" } },
        { type: "addPrimitive", id: "catcher", shape: "plane", shadowOnly: true, shadowStrength: 0.6 },
        { type: "addPrimitive", id: "under", shape: "box", color: "#ff00ff" },
        { type: "setTransform", id: "mat-1", matrix: [0.5,0,0,-0.9, 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1] },
        { type: "setTransform", id: "splat-1", matrix: [0.5,0,0,0.6, 0,0.5,0,0.35, 0,0,0.5,0.1, 0,0,0,1] },
        { type: "setTransform", id: "catcher", matrix: [12,0,0,0, 0,1,0,1, 0,0,12,0, 0,0,0,1] },
        // Under the catcher: hidden by it, as by a floor.
        { type: "setTransform", id: "under", matrix: [0.5,0,0,0, 0,0.5,0,1.5, 0,0,0.5,0, 0,0,0,1] },
      ],
    },
    // A GNM Head (GNM's 53 MB gnm_head.npz, too big for the repo: GNM_HEAD=<path> to it, else skipped):
    // stood up, shaded, under a sun, with a floor added while it loads (placed under it once it is in).
    "gnm-head": {
      needs: "GNM_HEAD",
      waitIds: ["head", "floor", "sun-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.5 },
        { type: "setView", position: [0.2, -0.3, -0.55], target: [0, -0.22, 0] },
        { type: "addLight", id: "sun-1", label: "Sun", kind: "directional", position: [0, 0, 0], rotation: [-55, -35, 0], color: "#fff2d6", intensity: 1.2, castShadow: true },
        { type: "addAsset", id: "head", label: "gnm_head.npz", asset: { uri: `${baseUrl}/fixtures/gnm_head.npz`, name: "gnm_head.npz" } },
        { type: "addPrimitive", id: "floor", shape: "plane", color: "#7d8690" },
      ],
    },
    // The same head with GNM's UDIM tiles: a checker on the skin, plain eyes, teeth and tongue.
    "gnm-head-textured": {
      needs: "GNM_HEAD",
      waitIds: ["head"],
      ready: "(state) => state.items.some((item) => item.head?.textures)",
      messages: [
        { type: "configure", ...BASE_CONFIG },
        { type: "setView", position: [0.1, -0.3, -0.3], target: [0, -0.27, 0] },
        { type: "addAsset", id: "head", label: "gnm_head.npz", asset: { uri: `${baseUrl}/fixtures/gnm_head.npz`, name: "gnm_head.npz" } },
        { type: "setHead", id: "head", expressions: { smile_wide: 0.8 },
          textures: Object.fromEntries(Object.keys(makeHeadTiles()).map((t) => [t, `${baseUrl}/fixtures/head_${t}.png`])) },
      ],
    },
    // Lights inside a large room, close to their maps' near plane: a post's soft shadows start at its foot, and
    // the floor does not shade itself.
    "room-shadows": {
      waitIds: ["floor", "post", "spot-1", "point-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.3 },
        { type: "setView", position: [0.6, -1.6, -3], target: [0.2, -0.4, 0] },
        { type: "addPrimitive", id: "floor", shape: "plane", color: "#8a8f98" },
        { type: "setTransform", id: "floor", matrix: [14, 0, 0, 0, 0, 1, 0, 0, 0, 0, 14, 0, 0, 0, 0, 1] },
        { type: "addPrimitive", id: "post", shape: "cylinder", color: "#b0713f" },
        { type: "setTransform", id: "post", matrix: [0.15, 0, 0, 0, 0, 1, 0, -0.5, 0, 0, 0.15, 0, 0, 0, 0, 1] },
        { type: "addLight", id: "spot-1", label: "Spot", kind: "spot", position: [-1.5, -2.5, -2], rotation: [-36.87, 30.97, 0], color: "#ffdcb0", intensity: 2, angle: 50, penumbra: 0.5, castShadow: true, shadowSoftness: 0.35 },
        { type: "addLight", id: "point-1", label: "Point", position: [2, -2, -1], color: "#a0c0ff", intensity: 1, castShadow: true, shadowSoftness: 0.35 },
      ],
    },
    // A GNM Body (GNM_BODY=<path> to gnm_body.npz, 79 MB, else skipped): someone else than the average, on
    // the floor, a smile and a turned head (given along its axes: its joints have frames of their own).
    "gnm-body": {
      needs: "GNM_BODY",
      waitIds: ["body", "floor", "sun-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.5 },
        { type: "setView", position: [0.7, -1.3, -2.3], target: [0, -0.85, 0] },
        { type: "addLight", id: "sun-1", label: "Sun", kind: "directional", position: [0, 0, 0], rotation: [-55, -35, 0], color: "#fff2d6", intensity: 1.2, castShadow: true },
        { type: "addAsset", id: "body", label: "gnm_body.npz", asset: { uri: `${baseUrl}/fixtures/gnm_body.npz`, name: "gnm_body.npz" } },
        { type: "setBody", id: "body", expressions: { smile_wide: 0.8 }, head: [10, 40, 0], identitySeed: 3,
          joints: { right_arm: [-31, 31, 86], right_elbow: [0, 100, 0], left_arm: [33, 0, 0] } }, // waving
        { type: "addPrimitive", id: "floor", shape: "plane", color: "#7d8690" },
      ],
    },
    // A glTF's animation on the item timeline: its second clip ("hop", 1 s up and back) at 0.5 s, its top.
    "gltf-anim": {
      waitIds: ["anim"],
      messages: [
        { type: "configure", ...BASE_CONFIG, playbackFps: 10 },
        { type: "setView", position: [0, -1, -6], target: [0, -0.5, 0] },
        { type: "addAsset", id: "anim", label: "animated.gltf", asset: { uri: `${baseUrl}/fixtures/animated.gltf`, name: "animated.gltf" } },
        { type: "setClip", id: "anim", clip: 1 },
        { type: "setFrame", id: "anim", frame: 5 },
      ],
    },
    // The environment map, set through `configure`: reflections on a metal mesh and splats, and the skybox.
    environment: environmentScene("sunset"),
    "environment-hdr": environmentScene(`${baseUrl}/fixtures/env.hdr`),
    // Four panes: a mesh and splats in some of them, a light and an environment in one each.
    // The key light casts shadows in its pane alone, also on the floor, which every pane draws.
    split: {
      waitIds: ["mesh-1", "mat-1", "splat-1", "key-1", "dusk-1", "floor-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, split: 4 },
        { type: "setView", position: [0, -0.4, -3.4], target: [0, 0, 0] },
        { type: "addLight", id: "key-1", label: "Key", position: [-1.8, -1.4, -2.2], color: "#ffffff", intensity: 2.2, castShadow: true, panes: [2] },
        { type: "addPrimitive", id: "floor-1", label: "Floor", shape: "plane", shadowOnly: true },
        { type: "setTransform", id: "floor-1", matrix: [4,0,0,0, 0,1,0,1.1, 0,0,4,0, 0,0,0,1] },
        { type: "addEnvironment", id: "dusk-1", label: "Dusk", source: "sunset", panes: [4] },
        { type: "addAsset", id: "mesh-1", label: "metal", asset: { uri: `${baseUrl}/fixtures/metal-sphere.gltf`, name: "metal-sphere.gltf" }, panes: [1, 4] },
        { type: "addAsset", id: "mat-1", label: "material.ply", asset: { uri: `${baseUrl}/fixtures/material.ply`, name: "material.ply" }, panes: [2] },
        { type: "addAsset", id: "splat-1", label: "plain.ply", asset: { uri: `${baseUrl}/fixtures/plain.ply`, name: "plain.ply" }, panes: [3] },
      ],
    },
    "pair-studio-off": {
      waitIds: ["mesh-1", "mat-1", "key-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false } },
        { type: "setView", position: [0, -0.4, -4.8], target: [0, 0, 0] },
        { type: "addLight", id: "key-1", label: "Key", position: [-2.4, -1.4, -2.4], color: "#ffd8a8", intensity: 1.8 },
        { type: "addAsset", id: "mesh-1", label: "sphere.gltf", asset: { uri: `${baseUrl}/fixtures/sphere.gltf`, name: "sphere.gltf" } },
        { type: "addAsset", id: "mat-1", label: "material.ply", asset: { uri: `${baseUrl}/fixtures/material.ply`, name: "material.ply" } },
        { type: "setTransform", id: "mesh-1", matrix: [1,0,0,-1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
        { type: "setTransform", id: "mat-1", matrix: [1,0,0,1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
      ],
    },
    "m2-wrap": {
      waitIds: ["mat-a", "mat-b", "key-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0 },
        { type: "setView", position: [0, 0, -4.8], target: [0, 0, 0] },
        { type: "addLight", id: "key-1", label: "Key", position: [0, -2.5, -2.5], color: "#ffffff", intensity: 1.6 },
        { type: "addAsset", id: "mat-a", label: "wrap0.ply", asset: { uri: `${baseUrl}/fixtures/material.ply`, name: "material.ply" } },
        { type: "addAsset", id: "mat-b", label: "wrap09.ply", asset: { uri: `${baseUrl}/fixtures/material.ply`, name: "material.ply" } },
        { type: "setMaterial", id: "mat-a", wrap: 0 },
        { type: "setMaterial", id: "mat-b", wrap: 0.9 },
        { type: "setTransform", id: "mat-a", matrix: [1,0,0,-1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
        { type: "setTransform", id: "mat-b", matrix: [1,0,0,1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
      ],
    },
    "m3-lambert-none": {
      waitIds: ["mesh-1", "mat-1", "key-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0, toneMapping: "none" },
        { type: "setView", position: [0, 0, -5.0], target: [0, 0, 0] },
        { type: "addLight", id: "key-1", label: "Key", position: [0, 0, -5.0], color: "#ffffff", intensity: 0.7 },
        { type: "addAsset", id: "mesh-1", label: "lambert.gltf", asset: { uri: `${baseUrl}/fixtures/lambert-sphere.gltf`, name: "lambert-sphere.gltf" } },
        { type: "addAsset", id: "mat-1", label: "lambert.ply", asset: { uri: `${baseUrl}/fixtures/lambert-splat.ply`, name: "lambert-splat.ply" } },
        { type: "setTransform", id: "mesh-1", matrix: [1,0,0,-1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
        { type: "setTransform", id: "mat-1", matrix: [1,0,0,1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
      ],
    },
    "m3-lambert-aces": {
      waitIds: ["mesh-1", "mat-1", "key-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0, toneMapping: "aces" },
        { type: "setView", position: [0, 0, -5.0], target: [0, 0, 0] },
        { type: "addLight", id: "key-1", label: "Key", position: [0, 0, -5.0], color: "#ffffff", intensity: 1.8 },
        { type: "addAsset", id: "mesh-1", label: "lambert.gltf", asset: { uri: `${baseUrl}/fixtures/lambert-sphere.gltf`, name: "lambert-sphere.gltf" } },
        { type: "addAsset", id: "mat-1", label: "lambert.ply", asset: { uri: `${baseUrl}/fixtures/lambert-splat.ply`, name: "lambert-splat.ply" } },
        { type: "setTransform", id: "mesh-1", matrix: [1,0,0,-1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
        { type: "setTransform", id: "mat-1", matrix: [1,0,0,1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
      ],
    },
    "m4-metal-env": {
      waitIds: ["mesh-1", "mat-1"],
      messages: [
        { type: "configure", ...BASE_CONFIG, show: { ...BASE_CONFIG.show, studio: false }, ambient: 0.6, toneMapping: "none" },
        { type: "setView", position: [0, 0, -5.0], target: [0, 0, 0] },
        { type: "addAsset", id: "mesh-1", label: "metal.gltf", asset: { uri: `${baseUrl}/fixtures/metal-sphere.gltf`, name: "metal-sphere.gltf" } },
        { type: "addAsset", id: "mat-1", label: "metal.ply", asset: { uri: `${baseUrl}/fixtures/metal-splat.ply`, name: "metal-splat.ply" } },
        { type: "setTransform", id: "mesh-1", matrix: [1,0,0,-1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
        { type: "setTransform", id: "mat-1", matrix: [1,0,0,1.3, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
      ],
    },
  };
}

// --- Static + harness HTTP server -------------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

const HARNESS_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;background:#000}</style></head>
<body>
<script>
window.runScene = (embedSrc, messages, waitIds, ready) => new Promise((resolve, reject) => {
  const isReady = ready ? eval(ready) : () => true;
  const existing = document.querySelector("iframe");
  if (existing) existing.remove();
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:${VIEWPORT.width}px;height:${VIEWPORT.height}px;border:0;display:block;";
  const pending = new Set(waitIds);
  const errors = [];
  let stage = "init";
  let reqId = 0;
  let lastData = null;
  let blanks = 0;
  let pollTimer = null;
  const timer = setTimeout(() => {
    cleanup();
    reject(new Error("timeout in stage " + stage + " (pending: " + [...pending].join(",") + "; " + reqId + " captures asked for, " + blanks + " blank) " + errors.join("; ")));
  }, 30000);

  function cleanup() {
    clearTimeout(timer);
    clearTimeout(pollTimer);
    window.removeEventListener("message", onMsg);
  }
  function askState() {
    frame.contentWindow.postMessage({ type: "getState", requestId: "ready" }, "*");
  }
  function askCapture() {
    reqId += 1;
    frame.contentWindow.postMessage({ type: "capture", requestId: reqId, scale: 1, transparent: false }, "*");
  }
  function isUniformUrl(dataUrl) {
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        const r0 = d[0], g0 = d[1], b0 = d[2], a0 = d[3];
        for (let i = 4; i < d.length; i += 4) {
          if (d[i] !== r0 || d[i + 1] !== g0 || d[i + 2] !== b0 || d[i + 3] !== a0) return res(false);
        }
        res(true);
      };
      img.src = dataUrl;
    });
  }
  function onMsg(ev) {
    if (ev.source !== frame.contentWindow) return;
    const m = ev.data;
    if (!m || typeof m.type !== "string") return;
    if (m.type === "ready") {
      stage = "loading";
      for (const msg of messages) frame.contentWindow.postMessage(msg, "*");
      return;
    }
    if (m.type === "itemFailed") {
      errors.push("itemFailed " + m.id + ": " + m.message);
      cleanup();
      reject(new Error(errors.join("; ")));
      return;
    }
    if (m.type === "itemLoaded") {
      pending.delete(m.id);
      if (pending.size === 0 && stage === "loading") {
        stage = "ready";
        askState();
      }
      return;
    }
    if (m.type === "state" && stage === "ready") {
      if (!isReady(m.state)) {
        pollTimer = setTimeout(askState, 100);
        return;
      }
      stage = "capturing";
      // Poll until non-blank and two consecutive captures match (WebGL2 worker sort settled).
      pollTimer = setTimeout(askCapture, 200);
      return;
    }
    if (m.type === "captured" && m.requestId === reqId) {
      if (m.error) { cleanup(); return reject(new Error("capture error: " + m.error)); }
      isUniformUrl(m.data).then((blank) => {
        if (!blank && lastData === m.data) {
          cleanup();
          resolve({ dataUrl: m.data, errors });
          return;
        }
        if (blank) blanks += 1;
        lastData = blank ? null : m.data;
        pollTimer = setTimeout(askCapture, 250);
      });
    }
  }
  frame.addEventListener("load", () => {
    try {
      const cw = frame.contentWindow;
      const origErr = cw.console.error.bind(cw.console);
      const origWarn = cw.console.warn.bind(cw.console);
      cw.console.error = (...a) => { errors.push("ERR: " + a.map(String).join(" ")); origErr(...a); };
      cw.console.warn = (...a) => { errors.push("WARN: " + a.map(String).join(" ")); origWarn(...a); };
      cw.addEventListener("error", (e) => errors.push("window.error: " + e.message));
      cw.addEventListener("unhandledrejection", (e) => errors.push("rejection: " + e.reason));
    } catch {}
  });
  window.addEventListener("message", onMsg);
  frame.src = embedSrc;
  document.body.appendChild(frame);
});
window.runManifest = (embedSrc, waitIds) => new Promise((resolve, reject) => {
  const existing = document.querySelector("iframe");
  if (existing) existing.remove();
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:${VIEWPORT.width}px;height:${VIEWPORT.height}px;border:0;display:block;";
  const pending = new Set(waitIds);
  const timer = setTimeout(() => { cleanup(); reject(new Error("manifest timeout (pending: " + [...pending].join(",") + ")")); }, 20000);
  function cleanup() { clearTimeout(timer); window.removeEventListener("message", onMsg); }
  function askState() { frame.contentWindow.postMessage({ type: "getState", requestId: 99 }, "*"); }
  function onMsg(ev) {
    if (ev.source !== frame.contentWindow) return;
    const m = ev.data;
    if (!m || typeof m.type !== "string") return;
    if (m.type === "itemLoaded") {
      pending.delete(m.id);
      if (pending.size === 0) setTimeout(askState, 300);
    } else if (m.type === "ready" && waitIds.length === 0) {
      // Malformed manifest test: wait briefly for error status, then read state + #status text.
      setTimeout(askState, 600);
    } else if (m.type === "state" && m.requestId === 99) {
      const statusText = frame.contentDocument?.getElementById("status")?.textContent ?? "";
      cleanup();
      resolve({ state: m.state, statusText });
    }
  }
  window.addEventListener("message", onMsg);
  frame.src = embedSrc;
  document.body.appendChild(frame);
});
window.runProgressTest = (embedSrc, slowUrl) => new Promise((resolve, reject) => {
  const existing = document.querySelector("iframe");
  if (existing) existing.remove();
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:${VIEWPORT.width}px;height:${VIEWPORT.height}px;border:0;display:block;";
  const seen = [];
  let loaded = false;
  let sampler = null;
  const timer = setTimeout(() => { cleanup(); reject(new Error("progress test timeout")); }, 20000);
  function cleanup() { clearTimeout(timer); clearInterval(sampler); window.removeEventListener("message", onMsg); }
  function sample() {
    const doc = frame.contentDocument;
    if (!doc) return;
    const st = doc.getElementById("status");
    const bar = doc.querySelector(".viewer-progress");
    const text = doc.querySelector(".viewer-status-text")?.textContent ?? "";
    if (st && st.style.display !== "none" && bar) {
      seen.push({ text, valuenow: bar.getAttribute("aria-valuenow") });
    }
  }
  function onMsg(ev) {
    if (ev.source !== frame.contentWindow) return;
    const m = ev.data;
    if (!m || typeof m.type !== "string") return;
    if (m.type === "ready") {
      sampler = setInterval(sample, 50);
      // Load slow asset AND immediately add a light (triggers onChange mid-download).
      frame.contentWindow.postMessage({ type: "addAsset", id: "slow-1", label: "slow.ply", asset: { uri: slowUrl, name: "slow.ply" } }, "*");
      setTimeout(() => {
        frame.contentWindow.postMessage({ type: "addLight", id: "key-1", position: [0, -1, -2], intensity: 2 }, "*");
      }, 120);
    } else if (m.type === "itemLoaded" && m.id === "slow-1") {
      loaded = true;
      setTimeout(() => {
        const st = frame.contentDocument?.getElementById("status");
        const hiddenAfter = !st || st.style.display === "none";
        cleanup();
        resolve({ seen, hiddenAfter, loaded });
      }, 150);
    } else if (m.type === "itemFailed") {
      cleanup();
      reject(new Error("itemFailed: " + m.message));
    }
  }
  window.addEventListener("message", onMsg);
  frame.src = embedSrc;
  document.body.appendChild(frame);
});
const loadSdk = (base) => window.ThreeDView ? Promise.resolve() : new Promise((resolve, reject) => {
  const script = Object.assign(document.createElement("script"), { src: base + "/dist/embed.js", onload: resolve, onerror: reject });
  document.head.append(script);
});
// The Inspector's Material section, driven as a person does.
window.runMaterialPanel = async (base, gpu) => {
  await loadSdk(base);
  const box = document.body.appendChild(document.createElement("div"));
  box.style.cssText = "width:900px;height:700px";
  const viewer = await ThreeDView.mount(box, { src: base + "/embed.html?gpu=" + gpu, config: { preset: "full" } });
  const doc = box.querySelector("iframe").contentDocument;
  const expect = (what, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ": " + JSON.stringify(got) + ", expected " + JSON.stringify(want));
  };
  // The Inspector's controls by name, looked up anew: a rebuild replaces them.
  const range = (name) => doc.querySelector('.viewer-inspector input[type=range][aria-label="' + name + '"]');
  const press = (name) => {
    const b = [...doc.querySelectorAll(".viewer-inspector button")].find((el) => el.textContent === name);
    if (!b) throw new Error("no button " + name);
    b.click();
  };
  const row = (name) => [...doc.querySelectorAll(".viewer-inspector .viewer-row")].find((el) => el.textContent.startsWith(name))?.querySelector("input");
  const drag = (name, ...values) => {
    const input = range(name);
    for (const v of values) {
      input.value = String(v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      if (range(name) !== input) throw new Error("the panel was rebuilt under the slider " + name);
    }
  };
  const key = (shiftKey) => doc.defaultView.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey, bubbles: true }));
  const material = async (id) => (await viewer.getState()).items.find((i) => i.id === id).material ?? null;
  const shows = () => [range("Roughness"), range("Metalness")].map((r) => Number(r.value));

  await viewer.add({ url: base + "/fixtures/textured.gltf", id: "mug" });
  viewer.selectItem("mug");
  await viewer.getState();
  expect("the file's own", [...shows(), row("Use textures").checked], [1, 1, true]);
  drag("Roughness", 0.8, 0.5, 0.3);
  expect("dragged", await material("mug"), { roughness: 0.3 });
  press("Chrome");
  expect("a preset shows", shows(), [0.05, 1]);
  row("Use textures").click();
  expect("without textures", await material("mug"), { roughness: 0.05, metalness: 1, textures: false });
  key(false);
  expect("undo: textures", [await material("mug"), row("Use textures").checked], [{ roughness: 0.05, metalness: 1 }, true]);
  key(false);
  expect("undo: preset", [await material("mug"), shows()], [{ roughness: 0.3 }, [0.3, 1]]);
  key(false);
  expect("undo: the whole drag", [await material("mug"), shows()], [null, [1, 1]]);
  key(true); key(true); key(true);
  expect("redone", await material("mug"), { roughness: 0.05, metalness: 1, textures: false });
  press("Reset material");
  expect("reset", [await material("mug"), shows(), row("Use textures").checked], [null, [1, 1], true]);
  key(false);
  expect("undo: reset", await material("mug"), { roughness: 0.05, metalness: 1, textures: false });

  await viewer.add({ url: base + "/fixtures/plain.ply", id: "splat" });
  viewer.selectItem("splat");
  await viewer.getState();
  expect("plain splats: no sliders", range("Roughness"), null);
  row("Relight").click();
  expect("relit", shows(), [1, 0]);
  press("Metal");
  expect("a relit splat's preset", await material("splat"), { wrap: 0, relight: true, roughness: 0.35, metalness: 1 });
  viewer.addPrimitive("ball", "sphere");
  viewer.selectItem("ball");
  await viewer.getState();
  press("Matte");
  expect("a primitive's preset", [(await material("ball")).roughness, shows()], [1, [1, 0]]);
  for (const id of ["mug", "splat", "ball"]) viewer.removeItem(id);

  // A GNM Body's pose: a preset, a slider on top of it (the left side's is the first of its name), undo.
  await viewer.add({ url: base + "/fixtures/gnm_body_tiny.npz", id: "body" });
  viewer.selectItem("body");
  const joints = async () => (await viewer.getState()).items.find((i) => i.id === "body").body.joints ?? null;
  await viewer.getState();
  press("T-pose");
  const tPose = { left_arm: [-45, 0, 0], right_arm: [-45, 0, 0] };
  expect("T-pose", [await joints(), Number(range("Raise arm").value)], [tPose, 45]);
  drag("Bend elbow", 30, 90);
  expect("an elbow bent", await joints(), { ...tPose, left_elbow: [0, 90, 0] });
  key(false);
  expect("undo: the elbow", [await joints(), Number(range("Bend elbow").value)], [tPose, 0]);
  key(false);
  expect("undo: T-pose", await joints(), null);
  viewer.removeItem("body");

  // A cut-out's shadow follows its textures: taken off once it is drawn, as if they had never been on.
  viewer.configure({ theme: "dark", show: { shaded: true, grid: false, axes: false, box: false }, ambient: 0.2 });
  viewer.addLight("sun", { kind: "directional", rotation: [-20, 70, 0], intensity: 0.6, castShadow: true });
  viewer.addPrimitive("floor", "plane", { color: "#888888" });
  viewer.setTransform("floor", [8,0,0,0, 0,8,0,1.2, 0,0,8,0, 0,0,0,1]);
  viewer.setView([3, -4, -6], [0, 0.6, 0]);
  await viewer.add({ url: base + "/fixtures/cutout.gltf", id: "leaf" });
  await viewer.capture();
  const cut = await viewer.capture();
  viewer.setMaterial("leaf", { textures: false });
  const later = await viewer.capture();
  viewer.removeItem("leaf");
  const whole = viewer.add({ url: base + "/fixtures/cutout.gltf", id: "leaf" });
  viewer.setMaterial("leaf", { textures: false });
  await whole;
  const start = await viewer.capture();
  if (cut === later) throw new Error("the textures switch changes nothing");
  if (start !== later) throw new Error("a cut-out keeps its old shadow without its textures");

  // The Scene panel's Save, the way a person does it: the mark goes, and the file is written where they said.
  const title = () => doc.querySelector('[data-panel="scene"] .viewer-title').textContent;
  const until = async (what, test) => {
    for (let i = 0; i < 50; i++, await new Promise((r) => setTimeout(r, 100))) if (test()) return;
    throw new Error(what + ": " + title());
  };
  const kept = await doc.defaultView.navigator.storage.getDirectory();
  doc.defaultView.showSaveFilePicker = () => kept.getFileHandle("desk.json", { create: true });
  await viewer.openScene({ version: 2, sources: [{ type: "addPrimitive", id: "box", shape: "box" }] });
  await until("opened, nothing to save", () => title() === "Scene" && doc.querySelectorAll(".viewer-scene-item").length === 1);
  await new Promise((r) => setTimeout(r, 1200));
  doc.querySelector('.viewer-scene-item [title=Hide]').click();
  await until("a change is marked", () => title() === "● Scene");
  doc.defaultView.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
  await until("saved under the file's name", () => title() === "desk");
  const saved = JSON.parse(await (await (await kept.getFileHandle("desk.json")).getFile()).text());
  if (!saved.sources.some((m) => m.type === "addPrimitive" && m.id === "box")) throw new Error("desk.json lacks the box");
  viewer.destroy();
  box.remove();
  return { cut, later };
};
// The API 3 additions through the SDK (dist/embed.js), then the same scene again from its manifest.
window.runWebsite = async (base, gpu) => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  frame.style.cssText = "width:1000px;height:700px";
  const page = () => frame.contentWindow, all = (selector) => [...page().document.querySelectorAll(selector)];
  const names = () => all(".viewer-scene-item .label").map((e) => e.textContent);
  const title = () => all('[data-panel="scene"] .viewer-title')[0].textContent; // with a dot while it is not saved
  const until = async (what, test) => {
    for (let i = 0; i < 150; i++, await new Promise((r) => setTimeout(r, 100))) if (test()) return;
    throw new Error(what + ": " + JSON.stringify([page().location.href, names(), title(), page().document.body.innerText.slice(0, 300)]));
  };
  const open = (url) => new Promise((resolve) => { frame.onload = resolve; frame.src = url; });
  const file = async (name) => new File([await (await fetch(base + "/fixtures/" + name)).blob()], name.split("/").pop());
  const menu = () => page().document.querySelector("#demo-examples").classList.contains("open");

  // Started with a scene: it is open, in its file, and no example is offered over it.
  await open(base + "/index.html?gpu=" + gpu);
  const disk = await navigator.storage.getDirectory();
  const handle = await disk.getFileHandle("desk.json", { create: true }), out = await handle.createWritable();
  await out.write(JSON.stringify({ version: 2, sources: [{ type: "addPrimitive", id: "box", label: "Desk", shape: "box" }] }));
  await out.close();
  page().launch({ files: [] });
  page().launch({ files: [handle] });
  await until("opened with the app", () => names().join() === "Desk" && title() === "desk");
  if (menu()) throw new Error("the examples are offered over the scene");
  // Another file later joins it.
  const ball = await disk.getFileHandle("ball.gltf", { create: true }), into = await ball.createWritable();
  await into.write(await file("sphere.gltf"));
  await into.close();
  page().launch({ files: [ball] });
  await until("another one joins it", () => names().join() === "Desk,ball.gltf");

  // Picked with "+": a model's files, as a phone gives them, without folders.
  page().HTMLInputElement.prototype.click = async function () {
    const given = new DataTransfer();
    for (const name of ["cameras", "images", "points3D"]) given.items.add(await file("colmap/" + name + ".txt"));
    this.files = given.files;
    this.dispatchEvent(new Event("change"));
  };
  all('[title="Add to scene"]')[0].click();
  all(".viewer-menu-item").find((e) => e.textContent === "COLMAP").click();
  await until("picked", () => names().length === 3);

  // Shared on a phone: a form that the service worker takes.
  await page().navigator.serviceWorker.ready;
  const form = page().document.createElement("form"), input = page().document.createElement("input"), given = new DataTransfer();
  given.items.add(new File([await file("sphere.gltf")], "a ball, 50%.gltf"));
  Object.assign(form, { method: "post", enctype: "multipart/form-data", action: "share" });
  Object.assign(input, { type: "file", name: "files", files: given.files });
  form.append(input);
  page().document.body.append(form);
  const shown = new Promise((resolve) => (frame.onload = resolve));
  form.submit();
  await shown;
  await until("shared", () => names().join() === "a ball, 50%.gltf");
  if (page().location.search || (await caches.has("3dview-shared")) || menu()) throw new Error("what was shared is still there, or the examples are open");
};
window.runApi3 = (base, gpu, part) => {
  let step = "start";
  return Promise.race([
    api3(base, gpu, part, (name) => (step = name)),
    new Promise((_, reject) => setTimeout(() => reject(new Error("API 3 timeout at: " + step)), 60000)),
  ]);
};
const api3 = async (base, gpu, part, at) => {
  document.querySelector("iframe")?.remove();
  await loadSdk(base);
  const box = document.body.appendChild(document.createElement("div"));
  box.style.cssText = "width:${VIEWPORT.width}px;height:${VIEWPORT.height}px";
  const src = base + "/embed.html?gpu=" + gpu;
  const expect = (what, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ": " + JSON.stringify(got) + ", expected " + JSON.stringify(want));
  };
  const fails = (what, promise, text) => promise.then(
    () => { throw new Error(what + " did not reject"); },
    (err) => { if (!err.message.includes(text)) throw new Error(what + ": " + err.message); });
  const loaded = (viewer, ids) => new Promise((resolve) => {
    const left = new Set(ids);
    viewer.on("itemLoaded", (e) => { left.delete(e.id); if (left.size === 0) resolve(); });
  });
  const item = (state, id) => state.items.find((i) => i.id === id);
  if (part === "editing") return editingPart({ src, expect, at });
  if (part === "timeline") return timelinePart({ base, src, expect, fails, loaded, item, at });

  const look = {
    adaptivePointSize: false, camera: { fov: 40, roll: 10 },
    physics: { gravity: 1.62, unit: 2, floor: false, speed: 0.5, follow: false },
  };
  const want = {
    adaptivePointSize: false,
    camera: { fov: 40, roll: 10, projection: "perspective" },
    physics: { gravity: 1.62, unit: 2, floor: false, speed: 0.5, follow: false },
  };
  const lookOf = (state) => Object.fromEntries(Object.keys(want).map((k) => [k, state.config[k]]));
  const viewer = await ThreeDView.mount(box, { src, config: look });
  expect("apiVersion", viewer.apiVersion, 25);
  expect("config at startup", lookOf(await viewer.getState()), want);

  at("load");
  // Placed and put in the physics while still loading.
  const there = loaded(viewer, ["model", "ball"]);
  const moved = [1,0,0,0.5, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  viewer.send({ type: "loadColmap", id: "model", label: "model", format: "txt", urls: {
    cameras: base + "/fixtures/colmap/cameras.txt", images: base + "/fixtures/colmap/images.txt", points3d: base + "/fixtures/colmap/points3D.txt" } });
  viewer.setTransform("model", moved);
  viewer.setItemLabel("model", "Moved");
  const data = { colorBy: "height", colorMap: "inferno", colorRange: [-1, 2] }, error = { colorBy: { value: "error" }, colorMap: "gray", colorRange: "shared" };
  viewer.setAppearance("model", { pointSize: 4, ...error, frustumScale: 0.3, frustumLineWidth: 99, frustumColor: "red", trackTrail: 5 });
  viewer.setValues("model", base + "/fixtures/noise.npy");
  viewer.send({ type: "addAsset", id: "ball", label: "ball", asset: { uri: base + "/fixtures/sphere.gltf", name: "sphere.gltf" } });
  viewer.setAppearance("ball", data);
  viewer.setPhysicsMode("ball", "dynamic");
  viewer.setPhysics("ball", { shape: true });
  await there;
  const check = (what, state) => {
    expect(what + " config", lookOf(state), want);
    expect(what + " transform", item(state, "model").matrix, moved);
    expect(what + " label", item(state, "model").label, "Moved");
    expect(what + " appearance", item(state, "model").appearance, { pointSize: 4, ...error, frustumScale: 0.3, frustumLineWidth: 20, frustumColor: "#ff0000" });
    expect(what + " values", [item(state, "model").values, item(state, "ball").values], [["error", "noise"], undefined]);
    expect(what + " values' file", item(state, "model").valuesFile, { uri: base + "/fixtures/noise.npy", name: "noise.npy" });
    expect(what + " appearance of a mesh", item(state, "ball").appearance, data);
    expect(what + " physics", [item(state, "ball").physics.mode, item(state, "ball").physics.shape], ["dynamic", true]);
  };
  const valued = async (of) => { // read after their item
    for (let i = 0; i < 50 && !item(await of.getState(), "model").values.includes("noise"); i++) await new Promise((r) => setTimeout(r, 100));
  };
  await valued(viewer);
  const first = await viewer.getState();
  check("loaded", first);

  at("manifest");

  // Environments: one in use at a time; the short form changes that one, or comes and goes by itself.
  at("environments");
  const envs = async () => {
    const { items, config } = await viewer.getState();
    return [...items.filter((i) => i.environment).map((i) => [i.id, i.visible, i.environment.rotation]), config.environment.split("/").pop(), config.envRotation];
  };
  const told = [];
  viewer.on("itemAdded", (e) => told.push(e.id));
  viewer.configure({ environment: "sunset", envRotation: 400 });
  expect("short form", await envs(), [["environment", true, 40], "sunset", 40]);
  viewer.configure({ environment: "room", envRotation: 0 });
  expect("short form taken back", await envs(), ["room", 0]);
  expect("not an item the page added", told, []);
  const sky = loaded(viewer, ["sky"]);
  viewer.addEnvironment("sky", { source: base + "/fixtures/env.hdr", rotation: 90 });
  await sky;
  viewer.addEnvironment("day", { source: "outdoor" });
  expect("the last added", await envs(), [["sky", false, 90], ["day", true, 0], "outdoor", 0]);
  viewer.setItemVisible("sky", true);
  expect("the one shown", await envs(), [["sky", true, 90], ["day", false, 0], "env.hdr", 90]);
  const bad = new Promise((resolve) => viewer.on("itemFailed", resolve));
  viewer.addEnvironment("gone", { source: base + "/fixtures/scene.json" });
  expect("a file that is no environment", (await bad).id, "gone");
  expect("after it failed", await envs(), [["sky", true, 90], ["day", false, 0], "env.hdr", 90]);
  viewer.setEnvironment("sky", { source: base + "/fixtures/scene.json" });
  expect("a bad file asked for", (await envs())[2], "scene.json");
  await new Promise((r) => setTimeout(r, 1000));
  expect("what it had is back", (await envs())[2], "env.hdr");
  viewer.configure((await viewer.getState()).config);
  expect("the state's own config", await envs(), [["sky", true, 90], ["day", false, 0], "env.hdr", 90]);

  // Primitives (API 7): in at once, under the content; their material through setMaterial.
  at("primitives");
  const shapes = loaded(viewer, ["floor", "cone"]);
  viewer.addPrimitive("floor", "plane", { label: "Floor", shadowOnly: true });
  viewer.addPrimitive("cone", "cone", { color: "red", metalness: 2 });
  await shapes;
  viewer.setMaterial("floor", { shadowStrength: 0.25 });
  const prims = (await viewer.getState()).items.filter((i) => i.primitive);
  expect("primitives", prims.map((i) => [i.id, i.label, i.type, i.primitive.shape, i.material]), [
    ["floor", "Floor", "mesh", "plane", { color: "#cccccc", shadowOnly: true, shadowStrength: 0.25 }],
    ["cone", "Cone 2", "mesh", "cone", { color: "#ff0000", metalness: 1 }],
  ]);
  const bottom = Math.max(...["model", "ball"].map((id) => item(first, id).bounds.max[1]));
  expect("the floor at the bottom", Math.abs(prims[0].matrix[7] - bottom) < 1e-6, true);
  expect("the cone on it", prims[1].matrix[7] < bottom, true);
  // Another environment is in the reflections of what did not move, too.
  viewer.configure({ show: { shaded: true } });
  viewer.addPrimitive("chrome", "sphere", { color: "white", metalness: 1, roughness: 0.2 });
  viewer.setTransform("chrome", [1,0,0,20, 0,1,0,0, 0,0,1,0, 0,0,0,1]); // clear of the rest
  viewer.addCamera("mirror", { position: [20, -1, -3], size: [64, 64], lookAt: { item: "chrome" } });
  viewer.setEnvironment("sky", { rotation: 0 }); // as the other
  const under = async (sky) => { viewer.setItemVisible(sky, true); return viewer.capture({ camera: "mirror" }); };
  const [bySky, byDay, backToSky] = [await under("sky"), await under("day"), await under("sky")];
  expect("reflected", [bySky === byDay, bySky === backToSky], [false, true]);
  viewer.setEnvironment("sky", { rotation: 90 });
  viewer.removeItem("mirror");
  viewer.removeItem("chrome");
  viewer.configure({ show: { shaded: false } });
  const saved = (await viewer.exportManifest()).sources.filter((m) => m.type === "addPrimitive").map((m) => m.id);
  expect("saved", saved, ["floor", "cone"]);
  viewer.removeItem("floor");
  viewer.removeItem("cone");

  // A loaded mesh's material (API 9): asked for while it loads, read back, saved, given back; a
  // sequence of meshes has one for all its frames.
  at("materials");
  const mug = viewer.add({ url: base + "/fixtures/textured.gltf", id: "mug" });
  viewer.setMaterial("mug", { color: "gold", roughness: 0.3 });
  await mug;
  const material = async (id) => item(await viewer.getState(), id).material ?? null;
  expect("changed while it loaded", await material("mug"), { color: "#ffd700", roughness: 0.3 });
  viewer.setMaterial("mug", { roughness: null, textures: false, wrap: 0.5 });
  const changed = { color: "#ffd700", textures: false };
  expect("merged", await material("mug"), changed);
  const savedMaterial = (await viewer.exportManifest()).sources.filter((m) => m.type === "setMaterial" && m.id === "mug");
  expect("saved", savedMaterial, [{ type: "setMaterial", id: "mug", ...changed }]);
  viewer.setMaterial("mug", { color: null, textures: true });
  expect("the file's own again", await material("mug"), null);
  viewer.removeItem("mug");
  await viewer.add({ sequence: ["sphere", "textured"].map((n) => base + "/fixtures/" + n + ".gltf"), id: "meshes" });
  viewer.setMaterial("meshes", { metalness: 0.5 });
  viewer.setFrame("meshes", 1);
  expect("one for all frames", await material("meshes"), { metalness: 0.5 });
  viewer.removeItem("meshes");
  // A splat has roughness and metalness, while it is lit; no colour or textures.
  await viewer.add({ url: base + "/fixtures/plain.ply", id: "relit" });
  viewer.setMaterial("relit", { relight: true, roughness: 0.4, metalness: 1, color: "red", textures: false });
  expect("a relit splat's", await material("relit"), { wrap: 0, relight: true, roughness: 0.4, metalness: 1 });
  viewer.setMaterial("relit", { roughness: null, metalness: null });
  expect("its defaults again", await material("relit"), { wrap: 0, relight: true });
  viewer.removeItem("relit");

  // A GNM Head (an .npz of GNM's): told apart from tracks by its arrays, stood up in the view.
  at("gnm head");
  // Placed while it loads (a manifest's setTransform comes before it is in): its placement wins.
  for (const x of [2, 0]) { // at the origin too, as a tracked head is
    const placedHead = viewer.add({ url: base + "/fixtures/gnm_tiny.npz", id: "placed-head" });
    viewer.setTransform("placed-head", [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    await placedHead;
    expect("a head placed while it loaded stays there", item(await viewer.getState(), "placed-head").matrix.map((v) => Math.round(v) + 0),
      [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    viewer.removeItem("placed-head");
  }
  expect("a head", await viewer.add({ url: base + "/fixtures/gnm_tiny.npz", id: "head" }), "head");
  const head = item(await viewer.getState(), "head");
  expect("a mesh, turned upright", [head.type, head.matrix.slice(0, 11).map((v) => Math.round(v) + 0)],
    ["head", [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1]]);
  viewer.setHead("head", { expressions: { happy: 0.5 }, head: [10, 0, 0], identitySeed: 3 });
  viewer.setHead("head", { eyes: [5, 0] });
  const shaped = { expressions: { happy: 0.5 }, identitySeed: 3, head: [10, 0, 0], eyes: [5, 0] };
  expect("shaped and posed", item(await viewer.getState(), "head").head, shaped);
  const sent = (await viewer.exportManifest()).sources.find((m) => m.type === "setHead");
  expect("saved", sent && { ...sent, type: undefined, id: undefined }, { ...shaped, type: undefined, id: undefined });
  // An animation (API 8): read, then the head has a timeline; a frame asked for meanwhile waits for it.
  viewer.setHead("head", { animation: base + "/fixtures/gnm_tiny_clip.npz" });
  viewer.setFrame("head", 2);
  const timeline = async () => { const h = item(await viewer.getState(), "head"); return [h.frameCount, h.frame, h.head.animationName]; };
  for (let i = 0; i < 100 && (await timeline())[0] === 0; i++) await new Promise((r) => setTimeout(r, 20));
  expect("animated, at the frame asked for", await timeline(), [3, 2, "gnm_tiny_clip.npz"]);
  const clipSaved = (await viewer.exportManifest()).sources.filter((m) => m.id === "head" && ["setHead", "setFrame"].includes(m.type));
  expect("saved with its frame", clipSaved.map((m) => [m.type, m.animation ?? m.frame]), [["setHead", base + "/fixtures/gnm_tiny_clip.npz"], ["setFrame", 2]]);
  viewer.configure({ playbackFps: 20 });
  viewer.setPlaying("head", true);
  // A busy computer stalls a second now and then: the best of three. Playback that is slow is slow in all.
  const rate = (n) => (n >= 17 && n <= 21 ? "about 20" : n);
  let changes = 0, last = 2;
  for (let take = 0; take < 3 && rate(changes) !== "about 20"; take++) {
    changes = 0;
    const until = performance.now() + 1000;
    while (performance.now() < until) {
      const { frame } = item(await viewer.getState(), "head");
      if (frame !== last) { changes++; last = frame; }
      await new Promise((r) => setTimeout(r, 5));
    }
  }
  viewer.setPlaying("head", false);
  expect("plays at the set rate (20 fps, a second)", rate(changes), "about 20");
  viewer.setHead("head", { animation: null });
  await new Promise((r) => setTimeout(r, 100));
  expect("taken away", (await timeline()).slice(0, 2), [0, 0]);
  // Textures (API 8): UDIM tiles, read into one atlas; one that cannot be read leaves them as they were.
  const tiles = { 1001: base + "/fixtures/head_1001.png", 1006: base + "/fixtures/head_1006.png" };
  const textures = async () => item(await viewer.getState(), "head").head.textures ?? null;
  const settle = async (done) => { for (let i = 0; i < 100 && !done(await textures()); i++) await new Promise((r) => setTimeout(r, 20)); };
  viewer.setHead("head", { textures: tiles });
  await settle((t) => t !== null);
  expect("textured", [await textures(), item(await viewer.getState(), "head").head.textureNames],
    [tiles, { 1001: "head_1001.png", 1006: "head_1006.png" }]);
  const texturesSaved = (await viewer.exportManifest()).sources.find((m) => m.type === "setHead");
  expect("saved by URL", texturesSaved?.textures, tiles);
  viewer.setHead("head", { textures: { 1001: base + "/fixtures/missing.png" } });
  await new Promise((r) => setTimeout(r, 300));
  expect("a tile that cannot be read changes nothing", await textures(), tiles);
  viewer.setHead("head", { textures: null });
  await settle((t) => t === null);
  expect("textures taken away", await textures(), null);
  viewer.removeItem("head");

  // A GNM Body (API 10): a type and a message of its own; a head's does not touch it.
  at("gnm body");
  await viewer.add({ url: base + "/fixtures/gnm_body_tiny.npz", id: "body" });
  viewer.setHead("body", { identitySeed: 9 });
  viewer.setBody("body", { expressions: { happy: 0.5 }, head: [0, 20, 0], identitySeed: 3, joints: { left_elbow: [0, 90, 0], tail: [1, 2, 3] } });
  const body = item(await viewer.getState(), "body");
  const bodyShape = { expressions: { happy: 0.5 }, identitySeed: 3, head: [0, 20, 0], joints: { left_elbow: [0, 90, 0] } };
  expect("a body, shaped and posed", [body.type, body.head ?? null, body.body], ["body", null, bodyShape]);
  const bodySent = (await viewer.exportManifest()).sources.filter((m) => m.id === "body" && /^set(Head|Body)$/.test(m.type));
  viewer.setBody("body", { joints: { hips: [0, 0, 170], left_arm: [-90, 0, 0] } });
  expect("its bounds follow the pose", JSON.stringify(item(await viewer.getState(), "body").bounds) !== JSON.stringify(body.bounds), true);
  expect("saved as setBody", bodySent, [{ type: "setBody", id: "body", ...bodyShape }]);
  viewer.removeItem("body");

  // A glTF's animations (API 8): on the item timeline, a frame each 1/fps of them.
  at("gltf animations");
  viewer.configure({ playbackFps: 10 });
  // A video's frames say their number in eight bars: a capture has the one of the timeline's time, however it got there.
  at("pictures and videos");
  await viewer.add({ url: base + "/fixtures/cut.png", id: "still" });
  await viewer.add({ url: base + "/fixtures/frames.mp4", id: "clip" });
  viewer.setFacing("still", "vertical");
  const flat = async (id) => (({ type, facing, duration }) => ({ type, facing, duration: duration && +duration.toFixed(3) }))(item(await viewer.getState(), id));
  expect("a picture", await flat("still"), { type: "image", facing: "vertical" });
  expect("a video", await flat("clip"), { type: "video", facing: "fixed", duration: 1.967 });
  viewer.removeItem("still");
  viewer.configure({ show: { grid: false, axes: false, box: false }, camera: { roll: 0 } });
  viewer.setTransform("clip", [1,0,0,50, 0,1,0,0, 0,0,1,0, 0,0,0,1]); // alone in the view
  const wasAt = (await viewer.getState()).camera;
  viewer.setView([50, 0, -4], [50, 0, 0], true);
  viewer.setTimeline({ duration: 2, tracks: [{ property: "progress", items: ["clip"], keys: [{ t: 0, value: 0, ease: "linear" }, { t: 59 / 30, value: 1 }] }] });
  const frameSeen = async () => {
    const image = await createImageBitmap(await (await fetch(await viewer.capture({ transparent: false }))).blob());
    const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
    g.drawImage(image, 0, 0);
    const unit = image.height / (2 * 4 * Math.tan(((await viewer.getState()).camera.fov * Math.PI) / 360));
    let n = 0;
    for (let b = 0; b < 8; b++) {
      const x = image.width / 2 + (-8 / 9 + ((b + 0.5) * 2) / 9) * unit;
      if (g.getImageData(x, image.height / 2, 1, 1).data[0] > 128) n |= 1 << b;
    }
    return n;
  };
  const numbers = [];
  for (const k of [0, 41, 7, 59, 30, 1]) {
    viewer.send({ type: "timeline", time: k / 30 });
    numbers.push(await frameSeen());
  }
  expect("a video's frames at times", numbers, [0, 41, 7, 59, 30, 1]);
  const facingSaved = (await viewer.exportManifest()).sources.filter((m) => m.type === "setFacing");
  expect("as it is placed: nothing to save", facingSaved, []);
  viewer.setTimeline(null);
  viewer.removeItem("clip");
  viewer.setView(wasAt.position, wasAt.target, true);
  viewer.configure({ show: { grid: true, axes: true, box: true }, camera: { roll: 10 } });

  expect("an animated glTF", await viewer.add({ url: base + "/fixtures/animated.gltf", id: "anim" }), "anim");
  const anim = async () => { const a = item(await viewer.getState(), "anim"); return [a.type, a.clips, a.clip, a.frameCount, a.frame]; };
  expect("2 s at 10 fps", await anim(), ["mesh", ["slide", "hop"], 0, 21, 0]);
  viewer.setFrame("anim", 10);
  expect("frame 10", (await anim())[4], 10);
  viewer.configure({ playbackFps: 20 });
  expect("the same time at 20 fps", (await anim()).slice(3), [41, 20]);
  viewer.setClip("anim", 1);
  expect("hop: 1 s, held at its end", (await anim()).slice(2), [1, 21, 20]);
  viewer.configure({ interpolate: true });
  const animSaved = (await viewer.exportManifest()).sources;
  expect("saved", [
    animSaved.find((m) => m.type === "configure").interpolate,
    animSaved.filter((m) => m.id === "anim" && ["setClip", "setFrame"].includes(m.type)).map((m) => m.clip ?? m.frame),
  ], [true, [1, 20]]);
  viewer.configure({ interpolate: false, playbackFps: 10 });
  viewer.removeItem("anim");
  // Asked of it while it loads, as a manifest replays it: held until its animations are in.
  const animLoading = viewer.add({ url: base + "/fixtures/animated.gltf", id: "anim2" });
  viewer.setFrame("anim2", 12);
  viewer.setPlaying("anim2", true);
  await animLoading;
  const anim2 = item(await viewer.getState(), "anim2");
  expect("frame and playback held while it loaded", [anim2.frame >= 12, anim2.playing], [true, true]);
  expect("an animated mesh can take part in the physics", anim2.physics?.modes, ["off", "static", "dynamic"]);
  viewer.removeItem("anim2");

  // A split view: an item may start in some panes; an environment there leaves the others theirs.
  at("split");
  const panesIn = (state) => state.items.filter((i) => i.visible).map((i) => [i.id, i.panes]).sort();
  const panes = async () => panesIn(await viewer.getState());
  viewer.configure({ split: 2, linkTimelines: true });
  viewer.addEnvironment("dusk", { source: "sunset", panes: [2] });
  viewer.setItemPanes("ball", [1]);
  const split = [["ball", [1]], ["dusk", [2]], ["model", [1, 2, 3, 4]], ["sky", [1, 3, 4]]];
  expect("panes", await panes(), split);
  expect("added to a pane", await viewer.add({ url: base + "/fixtures/sphere.gltf", id: "extra", panes: [2] }), "extra");
  expect("its panes", (await panes()).find(([id]) => id === "extra"), ["extra", [2]]);
  viewer.removeItem("extra");

  viewer.addEnvironment("none", { source: "outdoor", panes: [] });
  expect("an environment in no pane", await panes(), split);
  viewer.removeItem("none");
  // Slices: the lines are kept in order, and saved.
  viewer.configure({ splitMode: "slices", splitAt: [0.3] });

  // What is asked of a sequence while it loads; of two selections, the later one counts.
  const sequence = viewer.add({ sequence: [base + "/fixtures/sphere.gltf", base + "/fixtures/sphere.gltf"], id: "frames" });
  viewer.setPlaying("frames", true);
  viewer.selectItem("frames");
  viewer.selectItem("ball");
  await sequence;
  const then = await viewer.getState();
  expect("played once loaded", [item(then, "frames").playing, then.selected], [true, "ball"]);
  viewer.removeItem("frames");

  // Saved while running, and opened again.
  viewer.physics("play");
  const manifest = await viewer.exportManifest();
  const url = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: "application/json" }));
  const again = document.body.appendChild(document.createElement("div"));
  const copy = await ThreeDView.mount(again, { src, manifest: url });
  await loaded(copy, ["model", "ball", "sky"]);
  await valued(copy);
  const second = await copy.getState();
  expect("reopened environments", second.items.filter((i) => i.environment).map((i) => [i.id, i.visible]), [["sky", true], ["day", false], ["dusk", true]]);
  expect("reopened split", [second.config.split, second.config.linkTimelines, panesIn(second)], [2, true, split]);
  expect("reopened slices", [second.config.splitMode, second.config.splitAt], ["slices", [0.3]]);
  check("reopened", second);
  expect("reopened camera", second.camera.position.map((v) => v.toFixed(3)), first.camera.position.map((v) => v.toFixed(3)));
  // With its files, in place of that one, then once more beside itself (API 20).
  const packed = await viewer.exportScene(), zip = URL.createObjectURL(packed.archive);
  expect("all its files in the .zip", packed.missing, []);
  const names = (s) => s.items.map((i) => i.id).sort(), all = names(second);
  const count = async (n) => { for (let i = 0; i < 200 && (await copy.getState()).items.filter((x) => x.bounds || x.environment).length < n; i++) await new Promise((r) => setTimeout(r, 50)); };
  copy.addPrimitive("goes", "box");
  expect("opened", await copy.openScene(zip), { missing: [] });
  await count(all.length);
  const third = await copy.getState();
  expect("the same scene", [names(third), panesIn(third), third.config.splitAt], [all, split, [0.3]]);
  const shown = JSON.stringify(third.config);
  await copy.openScene(zip, { add: true });
  await count(2 * all.length);
  const twice = await copy.getState();
  expect("added to itself", names(twice), [...all, ...all.map((id) => id + "-2")].sort());
  expect("its settings stay", JSON.stringify(twice.config), shown);
  expect("not a scene", await copy.openScene(url + "no").then(() => "opened", () => "refused"), "refused");
  expect("which leaves what there is", names(await copy.getState()), names(twice));
  await copy.openScene(manifest);
  await count(all.length);
  await removeAndUndo({ copy, frame: again.querySelector("iframe"), expect, at });
  // As a file that the page has (API 25).
  expect("opened from a file", await copy.openFiles([new File([JSON.stringify(manifest)], "desk.json")], { add: false }), { missing: [] });
  await count(all.length);
  // Closed, the first pane leaves the second, and what only that one showed (API 4).
  copy.closePane(1);
  const left = await copy.getState();
  expect("a pane closed", [left.config.split, panesIn(left).map(([id]) => id)], [1, ["dusk", "model"]]);
  copy.destroy();

  at("view");
  // The view.
  viewer.setStandardView("top");
  const top = (await viewer.getState()).camera;
  const d = top.position.map((v, i) => v - top.target[i]);
  if (!(Math.abs(d[0]) < 1e-2 * Math.abs(d[1]) && Math.abs(d[2]) < 1e-2 * Math.abs(d[1]) && d[1] < 0)) throw new Error("top view: " + d);
  viewer.resetView("ball");
  const near = (await viewer.getState()).camera;
  viewer.resetView();
  const home = (await viewer.getState()).camera;
  if (JSON.stringify(near) === JSON.stringify(home)) throw new Error("resetView(id) is the home view");
  viewer.physics("restoreAll");
  viewer.setAppearance("model", { frustumScale: null });
  expect("measured frustums", item(await viewer.getState(), "model").appearance.frustumScale, null);

  at("physics");
  // Physics on one item.
  viewer.physics("drop", { id: "ball", height: 1 });
  await new Promise((r) => setTimeout(r, 1500));
  expect("dropped", (await viewer.getState()).physics, { running: true });
  viewer.physics("reset", { id: "ball" });
  viewer.physics("pause");

  at("video");
  // The video: rendered, refused, cancelled.
  let seen = 0;
  const options = { framesPerCamera: 2, scale: 0.25 };
  const video = await viewer.renderVideo("model", options, (frame) => (seen = frame));
  if (!video.data.startsWith("data:video/") || !video.extension || seen < 2) throw new Error("video: " + video.extension + ", " + seen + " frames");
  at("refused and cancelled videos");
  await fails("video of a mesh", viewer.renderVideo("ball"), "not a reconstruction");
  const stopped = viewer.renderVideo("model", { framesPerCamera: 50 }, (frame) => { if (frame === 1) viewer.cancelVideo(); });
  await fails("second video at once", viewer.renderVideo("model"), "already rendering");
  await fails("cancelled video", stopped, "cancelled");
  viewer.destroy();
  return { frames: seen, extension: video.extension, sources: manifest.sources.length };
};
// What a person does in the Scene panel and with the keys, and the scene that comes of it.
const byHand = (copy, frame, expect) => {
  const doc = frame.contentDocument, still = (ms) => new Promise((r) => setTimeout(r, ms));
  const rows = () => [...doc.querySelectorAll(".viewer-scene-item")], row = (name) => rows().find((r) => r.querySelector(".label").textContent === name);
  const cross = (r) => [...r.querySelectorAll("button")].find((b) => b.textContent === "✕");
  const key = (shiftKey) => doc.defaultView.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey, bubbles: true }));
  const scene = async () => (await copy.exportManifest()).sources.filter((m) => !["setView", "physics", "timeline"].includes(m.type));
  const same = async (what, want) => {
    let got;
    if (await until(async () => JSON.stringify(got = await scene()) === JSON.stringify(want))) return;
    const text = (m) => JSON.stringify(m), other = (all) => (m) => !all.map(text).includes(text(m));
    expect(what, got.filter(other(want)), want.filter(other(got)));
    expect(what + ", order", got.map((m) => [m.type, m.id]), want.map((m) => [m.type, m.id]));
  };
  const until = async (test) => {
    for (let i = 0; i < 100; i++) if (await test()) return true;
      else await still(50);
    return false;
  };
  const press = (k, ctrlKey) => doc.defaultView.dispatchEvent(new KeyboardEvent("keydown", { key: k, ctrlKey, bubbles: true, cancelable: true }));
  return { doc, still, until, rows, row, cross, key, press, scene, same };
};
// A person removes each item there is, and undoes it: the scene is as it was.
const removeAndUndo = async ({ copy, frame, expect, at }) => {
  at("undo of removing");
  const { rows, row, cross, key, press, scene, same } = byHand(copy, frame, expect);
  copy.addPrimitive("box", "box", { label: "Crate" });
  copy.setTransform("box", [0.36, 0.48, -0.8, 1, -0.8, 0.6, 0, 2, 0.48, 0.64, 0.6, 3, 0, 0, 0, 1]);
  copy.addText("on", "Fragile", { item: "box" });
  copy.addPrimitive("lid", "plane", { label: "Lid" });
  copy.setParent("lid", "box");
  copy.groupItems("group", ["box"], "Pallet");
  copy.addLight("lamp", { kind: "spot", label: "Lamp", position: [1, -3, 2] });
  copy.addCamera("eye", { label: "Eye", position: [0, -1, -5], lookAt: { item: "box" }, autofocus: true });
  copy.setTimeline({ duration: 4, camera: "eye", tracks: [{ property: "position", items: ["lid"], keys: [{ t: 0, value: [0, 1, 0] }, { t: 4, value: [1, 1, 0] }] }] });
  copy.selectItem("box");
  const was = await scene(), names = rows().map((r) => r.querySelector(".label").textContent);
  for (const name of names) {
    cross(row(name)).click();
    if (row(name)) throw new Error(name + " is still there");
    key(false);
    await same("back: " + name, was);
  }
  expect("in their rows", rows().map((r) => r.querySelector(".label").textContent), names);
  // All of them, one after the other; the last before the first is all there again.
  let steps = 0;
  for (; rows().length > 0; steps++) cross(rows()[0]).click();
  for (let i = 0; i < steps; i++) key(false);
  await same("all back", was);
  expect("selected again", (await copy.getState()).selected, "box");
  // A copy of the pallet, with what is on it: beside it, its keys with it, and nothing of the one it is of.
  row("Pallet").click();
  press("d", true);
  const { items, selected, timeline } = await copy.getState(), its = (id) => items.find((i) => i.id === id);
  expect("the copy", [selected, its("group-2").label, items.length - names.length], ["group-2", "Pallet 2", 4]);
  expect("what is in it", ["box-2", "lid-2", "on-2"].map((id) => [its(id).label, its(id).parent, its(id).matrix.map((v) => v.toFixed(4)).join()]),
    ["box", "lid", "on"].map((id) => [its(id).label, its(id).parent + "-2", its(id).matrix.map((v) => v.toFixed(4)).join()]));
  expect("its keys", timeline.tracks.map((t) => [t.items, t.keys]), [[["lid"], timeline.tracks[0].keys], [["lid-2"], timeline.tracks[0].keys]]);
  const [mine, copied] = ["box", "box-2"].map((id) => its(id).bounds), beside = [0, 2].map((a) => Math.min(mine.max[a], copied.max[a]) - Math.max(mine.min[a], copied.min[a]));
  if (Math.min(...beside) > 0) throw new Error("the copy is in the other: " + beside);
  press("Delete");
  expect("removed", (await copy.getState()).items.length, names.length);
  key(false);
  key(false);
  await same("no copy", was);
  copy.duplicateItem("lamp", "lamp-too"); // a page's, which is no step
  copy.duplicateItem("lamp", "box");
  expect("a page's copies", (await copy.getState()).items.filter((i) => i.type === "light").map((i) => [i.id, i.label]), [["lamp", "Lamp"], ["lamp-too", "Lamp 2"], ["lamp-2", "Lamp 3"]]);
  ["lamp-too", "lamp-2"].forEach((id) => copy.removeItem(id));
  // A page's step: what a person did before it can still be undone, also to what it removed.
  cross(row("Lid")).click();
  const less = await scene(), box = was.find((m) => m.id === "box"), names2 = () => rows().map((r) => r.querySelector(".label").textContent);
  const back = was.filter((m) => m.id === "box" || m.id === "on");
  copy.step("Tidy", [{ type: "removeItem", id: "box" }, { type: "addPrimitive", id: "marble", shape: "sphere", label: "Marble" }],
    [{ type: "removeItem", id: "marble" }, box, ...back.filter((m) => m !== box),
      ...was.filter((m) => m.id === "eye").reverse().map((m) => (m.type === "addCamera" ? { type: "setCamera", id: "eye", focus: m.focus, lookAt: m.lookAt, autofocus: m.autofocus } : m))]);
  await scene();
  expect("a step", names2(), names.filter((n) => !["Crate", "Fragile", "Lid"].includes(n)).concat("Marble"));
  key(false);
  await same("the step undone", less);
  key(false);
  await same("and what was before it", was);
  key(true);
  key(true);
  await scene();
  expect("done again", names2().includes("Marble") && !row("Crate"), true);
  key(false);
  key(false);
  await same("undone again", was);
  // A page's removal is no step, and what was done to that item is none any more.
  cross(row("Lamp")).click();
  copy.removeItem("lamp");
  await scene();
  key(false);
  if (row("Lamp")) throw new Error("undone after the page removed it");
};
// Its part that edits: several items at once, and a dropped file undone and done again. In a viewer of its own.
const editingPart = async ({ src, expect, at }) => {
  const copy = await ThreeDView.mount(document.body.appendChild(document.createElement("div")), { src }), frame = copy.iframe;
  const { doc, still, until, row, key, press, scene, same } = byHand(copy, frame, expect);
  at("several selected");
  for (const [id, x] of [["left", -1], ["right", 1], ["third", 9]]) {
    copy.addPrimitive(id, "box", { label: id });
    copy.setTransform(id, [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  copy.setTimeline({ duration: 2, tracks: [{ property: "position", items: ["right"], keys: [{ t: 0, value: [1, 0, 0] }, { t: 2, value: [1, -1, 0] }] }] });
  copy.setView([0, 0, -9], [0, 0, 0]);
  const click = (name, ctrlKey) => row(name).dispatchEvent(new doc.defaultView.MouseEvent("click", { ctrlKey, bubbles: true }));
  await scene(); // all of it has come
  click("left");
  row("third").dispatchEvent(new doc.defaultView.MouseEvent("click", { shiftKey: true, bubbles: true }));
  expect("a range", (await copy.getState()).selection, ["right", "third", "left"]);
  click("third", true);
  expect("without one of them", (await copy.getState()).selection, ["right", "left"]);
  frame.style.height = "600px";
  await still(200);
  const apart = await scene(), canvas = doc.querySelector("canvas"), { x, y, width, height } = canvas.getBoundingClientRect();
  canvas.setPointerCapture = () => {}; // there is no real pointer
  const point = async (type, by) => {
    canvas.dispatchEvent(new doc.defaultView.PointerEvent(type, { clientX: x + width / 2 + by, clientY: y + height / 2, pointerId: 1, pointerType: "mouse", button: type === "pointermove" ? -1 : 0, buttons: 1, bubbles: true }));
    await drawn();
  };
  const drawn = async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => doc.defaultView.requestAnimationFrame(r));
  };
  await copy.capture();
  await drawn(); // the gizmo is in their middle
  for (const [type, by] of [["pointermove", 0.045], ["pointerdown", 0.045], ["pointermove", 0.1], ["pointermove", 0.14], ["pointerup", 0.14]]) await point(type, by * height);
  const dragged = await copy.getState(), went = dragged.items.map((i) => i.matrix[3]), [first] = dragged.timeline.tracks[0].keys;
  if (!(went[0] > -0.95)) throw new Error("not dragged: " + went);
  expect("one by its key, one not", [went[1], went[2], Math.abs(first.value[0] - 2 - went[0]) < 1e-3], [1, 9, true]);
  key(false);
  await same("one step", apart);
  expect("its key too", (await copy.getState()).timeline.tracks[0].keys[0].value, [1, 0, 0]);
  // Their rows dragged onto the third's: attached to it, in one step, where they were.
  const grip = (type, on, share) => {
    const { left, top, height: h } = on.getBoundingClientRect();
    on.dispatchEvent(new doc.defaultView.PointerEvent(type, { clientX: left + 60, clientY: top + share * h, pointerId: 1, isPrimary: true, pointerType: "mouse", button: 0, buttons: 1, bubbles: true }));
  };
  doc.querySelector(".viewer-panel .viewer-body").setPointerCapture = () => {};
  grip("pointerdown", row("left"), 0.5);
  grip("pointermove", row("third"), 0.5);
  grip("pointerup", row("third"), 0.5);
  const tied = (await copy.getState()).items;
  expect("attached by hand", tied.map((i) => [i.id, i.parent, i.matrix[3]]), [["third", null, 9], ["left", "third", -10], ["right", "third", -8]]);
  key(false);
  await same("on their own again", apart);
  copy.addSection("open", { items: ["third"] });
  copy.selectItem("open");
  const placeOf = async () => (await copy.getState()).items.find((i) => i.id === "open").matrix, about = await placeOf();
  [...doc.querySelectorAll(".viewer-btn")].find((b) => b.textContent === "Fit").click();
  expect("a section fitted to what it cuts", await placeOf(), [1, 0, 0, 9, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  key(false);
  expect("and back", await placeOf(), about);
  copy.removeItem("open");
  copy.orderItem("third", "left");
  expect("in another order", (await copy.getState()).items.map((i) => i.id), ["third", "left", "right"]);
  copy.orderItem("third", null);
  copy.orderItem("third", "nobody"); // nothing
  await scene();
  // The page selects another in the middle of a drag: that ends it, and moves neither.
  click("left");
  await drawn();
  copy.setView([-1, 0, -9], [-1, 0, 0]);
  await copy.getState();
  await drawn();
  await point("pointermove", 0.045 * height);
  await point("pointerdown", 0.045 * height);
  await point("pointermove", 0.08 * height);
  copy.selectItem("third");
  await copy.getState();
  await point("pointermove", 0.14 * height);
  await point("pointerup", 0.14 * height);
  await same("neither moved", apart);
  copy.selectItem(["right", "left"]);
  await copy.getState();
  const told = [];
  copy.on("selected", ({ ids }) => told.push(ids));
  press("Delete");
  await copy.getState();
  expect("told once", told, [[]]);
  key(false);
  await same("both back", apart);
  expect("and selected", (await copy.getState()).selection, ["right", "left"]);

  at("undo of adding");
  await copy.openScene({ version: 2, sources: [] });
  // A file whose URL does not say what it is, removed while it loads and back; what is said of a copy waits for that.
  const bytes = await (await fetch(frame.src.split("/embed.html")[0] + "/fixtures/sphere.gltf")).blob();
  copy.send({ type: "addAsset", id: "ball", label: "Ball", asset: { uri: URL.createObjectURL(bytes), name: "ball.gltf" } });
  copy.duplicateItem("ball", "twin");
  copy.setItemLabel("twin", "Twin");
  await until(async () => (await copy.getState()).items[1]?.bounds);
  expect("the copy's name", (await copy.getState()).items.map((i) => i.label), ["Ball", "Twin"]);
  row("Ball").click();
  press("Delete");
  key(false);
  await until(async () => (await copy.getState()).items[0]?.bounds);
  expect("read again by its name", (await copy.getState()).items.map((i) => [i.id, !!i.bounds]), [["ball", true], ["twin", true]]);
  await copy.openScene({ version: 2, sources: [] });
  const drop = new doc.defaultView.DataTransfer();
  drop.items.add(new doc.defaultView.File([bytes], "sphere.gltf"));
  doc.defaultView.dispatchEvent(new doc.defaultView.DragEvent("drop", { dataTransfer: drop, bubbles: true, cancelable: true }));
  await until(() => row("sphere.gltf"));
  const id = (await copy.getState()).items[0].id, there = () => until(async () => !!(await copy.getState()).items[0]?.bounds);
  expect("dropped", await there(), true);
  const dropped = await scene();
  key(false);
  expect("not dropped", (await copy.getState()).items, []);
  key(true); // its file is still readable; and gone again before it is there
  key(false);
  key(true);
  expect("dropped again", [await there(), (await copy.getState()).items[0].id], [true, id]);
  await same("the same", dropped);
  copy.destroy();
  return {};
};
// Its part that plays: the timeline and its editor, texts, attached items, cameras. In a viewer of its own.
const timelinePart = async ({ base, src, expect, fails, loaded, item, at }) => {
  // The scene's timeline (API 12): it changes what is drawn, never the items.
  at("timeline");
  const film = await ThreeDView.mount(document.body.appendChild(document.createElement("div")), { src, config: { show: { shaded: true, grid: false, axes: false } } });
  const filmed = loaded(film, ["cube", "lamp"]);
  film.addPrimitive("cube", "box");
  film.addLight("lamp", { position: [0, -2, -2], intensity: 3 });
  await filmed;
  const still = await film.capture();
  const base0 = await film.getState();
  const tale = { duration: 8, tracks: [
    { property: "position", items: ["cube", "not-there"], keys: [{ t: 0, value: [0, 0, 0] }, { t: 4, value: [1, 0, 0] }, { t: 8, value: [0, 0, 0] }] },
    { property: "color", items: ["lamp"], keys: [{ t: 0, value: "red", ease: "hold" }, { t: 5, value: "blue" }] },
    { property: "visible", items: ["lamp"], keys: [{ t: 0, value: true }, { t: 7, value: false }] },
    { property: "cameraOrbit", keys: [{ t: 0, value: 0, ease: "linear" }, { t: 8, value: 360 }] },
  ] };
  film.setTimeline(tale);
  const shot = async (time) => (film.timeline(undefined, time), film.capture());
  const scrubber = () => film.iframe.contentDocument.querySelector("#viewer-bars .viewer-timeline input");
  film.timeline(undefined, 2);
  await film.getState();
  expect("its bar, below the view, where it is", scrubber()?.value, "2");
  film.configure({ ui: { timeline: false } });
  await film.getState();
  expect("no bar when the page wants none", scrubber(), null);
  const press = async (bar) => (film.iframe.contentDocument.querySelector('[aria-label="' + bar + ' bar"]')?.click(), (await film.getState()).config.ui);
  expect("nor a button", film.iframe.contentDocument.querySelector('[aria-label="Timeline bar"]'), null);
  film.configure({ ui: { timeline: "hidden" } });
  await film.getState();
  expect("hidden: its button alone", scrubber(), null);
  expect("which shows it", [(await press("Timeline")).timeline, scrubber()?.value], [true, "2"]);
  expect("and hides it", [(await press("Timeline")).timeline, scrubber()], ["hidden", null]);
  film.configure({ ui: { timeline: true } });
  // Unfolded, it edits: what a person changes is what the page gets, and undo takes it back.
  const doc = film.iframe.contentDocument;
  const unfold = () => doc.querySelector('[aria-label^="Edit the timeline"]');
  await film.getState();
  const folded = await film.capture();
  unfold().click();
  expect("a capture is of the whole view, not of what the editor leaves of it", await film.capture() === folded, true);
  const places = async () => (await film.getState()).timeline.tracks.find((t) => t.property === "position").keys;
  doc.querySelector('.viewer-tl-here[data-of="0"]').click();
  expect("a key at the playhead", (await places())[1], { t: 2, value: [0.5, 0, 0] });
  expect("selected", doc.querySelector(".viewer-tl-title").textContent.endsWith("Position"), true);
  doc.querySelector('.viewer-tl-eases [title^="Hold"]').click();
  expect("held", (await places())[1].ease, "hold");
  film.iframe.contentWindow.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true }));
  film.iframe.contentWindow.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true }));
  expect("undone", [(await places()), (await film.getState()).timeline.time], [tale.tracks[0].keys, 2]);
  // The Inspector shows what the timeline has it at; a change writes a key, and the item keeps its own place.
  const { matrix } = item(await film.getState(), "cube");
  film.selectItem("cube");
  await film.getState();
  const x = () => doc.querySelector('.viewer-dock .viewer-xform-num[aria-label="Position X"]');
  expect("the animated value", x().value, "0.5");
  x().value = "3";
  x().dispatchEvent(new Event("input", { bubbles: true }));
  expect("a key of the field's", [(await places())[1], item(await film.getState(), "cube").matrix], [{ t: 2, value: [3, 0, 0] }, matrix]);
  const diamond = () => doc.querySelector('.viewer-dock .viewer-key[aria-label$=": position"]');
  expect("said so", diamond().classList.contains("on"), true);
  diamond().click();
  expect("deleted at its diamond", [(await places()), x().value], [tale.tracks[0].keys, "0.5"]);
  film.selectItem(null);
  // The view goes its own way from the timeline's camera, and back; what it sees becomes the camera's keys.
  {
    const view = async () => (await film.getState()).timeline.view;
    const back = () => doc.querySelector(".viewer-tl-back");
    expect("the camera has the view", [await view(), back()], ["camera", null]);
    film.resetView();
    expect("a page's own view leaves it so", [await view(), back()], ["camera", null]);
    film.timeline(undefined, undefined, "free");
    expect("free", [await view(), !!back()], ["free", true]);
    back().click();
    expect("back to it", [await view(), back()], ["camera", null]);
    film.timeline(undefined, undefined, "free");
    await film.getState();
    [...doc.querySelectorAll(".viewer-editor button")].find((b) => b.textContent === "Key this view").click();
    const seen = (await film.getState()).timeline;
    expect("keyed", [seen.view, ...seen.tracks.slice(4).map((t) => [t.property, t.keys.map((k) => k.t)])],
      ["camera", ["cameraPosition", [2]], ["cameraTarget", [2]]]);
    film.iframe.contentWindow.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true }));
    expect("in one step", (await film.getState()).timeline.tracks.length, 4);
  }
  // The timeline's camera as an item (API 18): the view goes with it, its lens too, and comes back to its own.
  {
    film.configure({ camera: { fov: 50 } });
    film.addCamera("film", { position: [0, -1, -6], fov: 30, size: [320, 240], lookAt: [0, 0, 0] });
    const round = { duration: 8, camera: "film", tracks: [
      { property: "orbit", items: ["film"], center: [0, 0, 0], keys: [{ t: 0, value: 0, ease: "linear" }, { t: 8, value: 360 }] }] };
    film.setTimeline(round);
    film.timeline(undefined, 2); // a quarter round
    const seen = async () => {
      await film.capture();
      const { camera, timeline, config, lookingThrough } = await film.getState();
      return [timeline?.view, camera.position.map((v) => Math.round(v * 100) / 100 + 0), Math.round(camera.fov), config.camera.fov, lookingThrough];
    };
    const there = ["camera", [6, 1, 0], 30, 50, null];
    const at2 = await seen();
    expect("seen with it, its own lens kept", [at2[0], at2[1].map(Math.abs), ...at2.slice(2)], there);
    expect("kept in the state", (await film.getState()).timeline.camera, "film");
    film.configure({ camera: { fov: 55 } });
    film.setView([0, -3, -9], [0, 0, 0]);
    expect("a page's view and lens are for after", (await seen()).slice(0, 4), [...at2.slice(0, 3), 55]);
    const wide = await film.capture({ width: 200, height: 150 });
    film.timeline(undefined, undefined, "free");
    film.setView([0, -3, -9], [0, 0, 0]);
    expect("free, the view is a page's to set", (await seen()).slice(0, 2), ["free", [0, -3, -9]]);
    expect("and what a picture of the view shows", await film.capture({ width: 200, height: 150 }) !== wide, true);
    film.timeline(undefined, undefined, "camera");
    expect("back with it", (await seen()).slice(0, 3), at2.slice(0, 3));
    film.lookThrough("film");
    expect("looked through, it is framed", (await seen()).at(-1), "film");
    film.lookThrough(null);
    expect("then the timeline's again", (await seen()).slice(0, 3), at2.slice(0, 3));
    // Blurred, what the view shows is the same picture however it is asked for; one drawing alone has no blur.
    film.setCamera("film", { blur: 0.1, focus: 2, lookAt: null });
    const { innerWidth: width, innerHeight: height } = film.iframe.contentWindow;
    const [asSeen, sized, sharp] = [await film.capture(), await film.capture({ width, height }), await film.capture({ samples: 1 })];
    expect("a capture has the blur", [asSeen === sized, asSeen === sharp], [true, false]);
    film.setCamera("film", { blur: 0, lookAt: [0, 0, 0] });
    // A person turns away: the view's own is kept for after, and for the scene saved. Without the bar they cannot.
    const typed = async (key, code) => {
      await film.getState(); // after what was sent
      film.iframe.contentWindow.dispatchEvent(new KeyboardEvent("keydown", { key, code }));
      return (await seen()).slice(0, 3);
    };
    const ownView = async () => (await film.exportManifest()).sources.find((m) => m.type === "setView").position.map((v) => Math.round(v * 1e3));
    const own = await ownView();
    film.configure({ ui: { timeline: "hidden" } });
    expect("no bar: neither turned nor flattened", [await typed("1", "Digit1"), await typed("5", "Digit5")], [at2.slice(0, 3), at2.slice(0, 3)]);
    film.configure({ ui: { timeline: true } });
    expect("turned away", (await typed("1", "Digit1"))[0], "free");
    expect("the own view is saved", await ownView(), own);
    film.timeline(undefined, undefined, "camera");
    expect("and is back under the timeline's", [(await seen()).slice(0, 3), await ownView()], [at2.slice(0, 3), own]);
    const saved = (await film.exportManifest()).sources.filter((m) => m.type === "setTimeline")[0];
    expect("saved with the scene", saved.timeline.camera, "film");
    film.removeItem("film");
    expect("removed: the view stays there", (await seen()).slice(0, 3), [undefined, ...at2.slice(1, 3)]);
    film.setTimeline(tale);
    film.timeline(undefined, 2);
    film.setView(base0.camera.position, base0.camera.target, true);
    film.configure({ camera: { fov: base0.camera.fov } });
    await film.getState();
  }
  // Several keys at once, by the keyboard, wherever in the viewer it is.
  {
    const press = async (key, more = {}) => {
      film.iframe.contentWindow.dispatchEvent(new KeyboardEvent("keydown", { key, ...more }));
      return (await film.getState()).timeline;
    };
    const times = (t) => t.tracks.map((x) => x.keys.map((k) => k.t));
    const were = tale.tracks.map((x) => x.keys.map((k) => k.t));
    await press("a", { ctrlKey: true });
    const count = were.flat().length;
    expect("all keys", doc.querySelector(".viewer-tl-title").textContent, count + " keys");
    expect("those at the ends hold the rest", times(await press("ArrowRight")), were);
    await press("Escape");
    expect("to the next key", (await press("ArrowUp")).time, 4);
    expect("a key for the camera", times(await press("k"))[3], [0, 4, 8]);
    await press("c", { ctrlKey: true });
    film.timeline(undefined, 6);
    await film.getState();
    expect("pasted at the playhead", times(await press("v", { ctrlKey: true }))[3], [0, 4, 6, 8]);
    expect("moved", times(await press("ArrowLeft", { shiftKey: true }))[3], [0, 4, 5.99, 8]);
    expect("deleted", times(await press("Delete"))[3], [0, 4, 8]);
    expect("played by the space bar", [(await press(" ")).playing, (await press(" ")).playing], [true, false]);
    for (let i = 0; i < 4; i++) await press("z", { ctrlKey: true });
    expect("undone", times((await film.getState()).timeline), were);
    film.timeline(undefined, 2);
    await film.getState();
  }
  film.configure({ interaction: { edit: false } });
  await film.getState();
  expect("a page that lets nobody edit has the bar alone", [scrubber()?.value, unfold(), doc.querySelector(".viewer-editor")], ["2", null, null]);
  film.configure({ interaction: { edit: true } });
  await film.getState();
  doc.querySelector('[aria-label^="Fold the timeline"]').click();
  const simulation = () => film.iframe.contentDocument.querySelector('#viewer-bars [aria-label="Simulation"]');
  film.setPhysicsMode("cube", "static");
  film.physics(undefined, { clickMode: "shoot" });
  await film.getState();
  expect("the simulation's bar too", [!!simulation(), film.iframe.contentDocument.querySelector("canvas").style.cursor], [true, "crosshair"]);
  expect("hidden, a click selects again", [(await press("Simulation")).simulation, simulation(), film.iframe.contentDocument.querySelector("canvas").style.cursor], ["hidden", null, ""]);
  film.setPhysicsMode("cube", "off");
  const three = await shot(3), five = await shot(5), dark = await shot(7.5);
  expect("the same picture at the same time", await shot(3) === three, true);
  expect("another at another", new Set([still, three, five, dark]).size, 4);
  const base1 = await film.getState();
  expect("where it is", [base1.timeline.time, base1.timeline.playing, base1.timeline.tracks.length], [3, false, 4]);
  expect("the items and the view as they were", [base1.items, base1.camera], [base0.items, base0.camera]);
  expect("saved", (await film.exportManifest()).sources.slice(-2), [{ type: "setTimeline", timeline: tale }, { type: "timeline", time: 3 }]);
  film.setTimeline({ duration: 1, tracks: [{ property: "nothing" }] });
  expect("a wrong one changes nothing", (await film.getState()).timeline.tracks.length, 4);
  film.timeline("play");
  await new Promise((r) => setTimeout(r, 500));
  film.timeline("pause");
  const went = (await film.getState()).timeline;
  expect("played", [went.time > 3, went.playing], [true, false]);
  // The pointer acts on what is on screen: the cube out at x = 1, seen from behind (so on the left).
  film.setView([0, 0, -4], [0, 0, 0], true);
  film.setTimeline({ duration: 1, tracks: [
    { property: "position", items: ["cube"], keys: [{ t: 0, value: [1, 0, 0] }] },
    { property: "cameraOrbit", keys: [{ t: 0, value: 180 }] },
  ] });
  await film.capture();
  await new Promise((r) => setTimeout(r, 100)); // the view's own loop has had its turn
  const filmCanvas = film.iframe.contentDocument.querySelector("canvas"), { width: cw, height: ch } = filmCanvas.getBoundingClientRect();
  const aside = ch / 2 / (4 * Math.tan((base0.camera.fov * Math.PI) / 360));
  const clickAt = async (x) => {
    film.selectItem(null);
    await film.getState(); // that message arrived
    for (const type of ["pointerdown", "pointerup"]) {
      filmCanvas.dispatchEvent(new film.iframe.contentWindow.PointerEvent(type, { clientX: x, clientY: ch / 2, button: 0, pointerId: 1, bubbles: true }));
    }
    return (await film.getState()).selected;
  };
  expect("a click where the cube is drawn, and where it would be without", [await clickAt(cw / 2 - aside), await clickAt(cw / 2 + aside)], ["cube", null]);
  film.selectItem(null);
  film.setView(base0.camera.position, base0.camera.target, true);
  // The physics on the timeline (API 24): let go at 1 s, the ball falls on what its keys drive under it.
  at("timed physics");
  {
    const place = (x, y) => [0.5, 0, 0, x, 0, 0.5, 0, y, 0, 0, 0.5, 0, 0, 0, 0, 1];
    film.setTimeline(null);
    for (const [id, kind, x, y] of [["ball", "sphere", 0, -1.5], ["ram", "box", -2, 0]]) {
      film.addPrimitive(id, kind);
      film.setTransform(id, place(x, y));
      film.setPhysicsMode(id, "dynamic");
    }
    const atRest = await film.capture();
    film.physics("play");
    const push = { property: "position", items: ["ram"], keys: [{ t: 0, value: [-2, 0, 0], ease: "linear" }, { t: 2, value: [0.5, 0, 0], ease: "hold" }] };
    const fall = { duration: 3, tracks: [push, { property: "physics", items: ["ball"], keys: [{ t: 1, value: "release", ease: "hold" }] }] };
    film.setTimeline(fall);
    const [end, hangs, falls, hit] = [await shot(3), await shot(1), await shot(1.4), await shot(2)];
    expect("it hangs, falls and is hit", new Set([end, hangs, falls, hit]).size, 4);
    expect("the same again, back and forth", [await shot(1.4) === falls, await shot(3) === end, await shot(1) === hangs], [true, true, true]);
    const were = await film.getState();
    expect("the simulation has no clock then, and nothing has moved", [were.physics.running, were.items.find((i) => i.id === "ball").matrix], [false, place(0, -1.5)]);
    expect("saved", (await film.exportManifest()).sources.filter((m) => ["setTimeline", "physics"].includes(m.type)), [{ type: "setTimeline", timeline: fall }]);
    film.setTransform("ball", place(0, -2.5));
    const higher = await shot(1.4);
    film.setTransform("ball", place(0, -1.5));
    expect("another take once something moved, the first again once it is back", [higher === falls, await shot(1.4) === falls], [false, true]);
    film.timeline("play", 2.5);
    while ((await film.getState()).timeline.time >= 2.5) await new Promise((r) => setTimeout(r, 50));
    film.timeline("pause");
    expect("played round", await shot(1.4) === falls, true);
    film.setTimeline(null);
    expect("without the timeline, each is where it was put", await film.capture() === atRest, true);
    film.physics("play");
    for (let i = 0; i < 100 && !(await film.getState()).physics.running; i++) await new Promise((r) => setTimeout(r, 50));
    expect("without the timeline, the physics has its own clock again", (await film.getState()).physics.running, true);
    film.physics("pause");
    film.removeItem("ball");
    film.removeItem("ram");
  }
  // A string of lights: a pattern runs along its bulbs; what it was set to stays, and is saved.
  film.setTimeline(null);
  film.addLightString("string", { count: 40, colors: ["red", "blue"], points: [[-1, -1, -1], [1, -1, -1]], wire: null, reveal: 0.5 });
  film.setLightString("string", { reveal: 1, intensity: 2, size: 0.05 });
  const strung = { points: [[-1, -1, -1], [1, -1, -1]], count: 40, size: 0.05, colors: ["#ff0000", "#0000ff"], intensity: 2, wire: null };
  const stringNow = async () => (({ type, lightString }) => [type, lightString])((await film.getState()).items.find((i) => i.id === "string"));
  expect("a string of lights", await stringNow(), ["lightString", strung]);
  const evenly = await film.capture();
  film.setTimeline({ duration: 4, tracks: [{ property: "intensity", items: ["string"], pattern: { kind: "blink", period: 4, spread: 1 } }] });
  const chased = await shot(1), further = await shot(2);
  expect("a chase along it", new Set([evenly, chased, further]).size, 3);
  expect("as it was set", await stringNow(), ["lightString", strung]);
  expect("saved", (await film.exportManifest()).sources.filter((m) => m.type === "addLightString").map(({ label, ...m }) => m), [{ type: "addLightString", id: "string", ...strung }]);
  film.removeItem("string");

  // A text: on an item, wherever that is drawn; gone with it; saved.
  film.setTimeline(null);
  film.addPrimitive("mug", "box");
  film.setTransform("mug", [2,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  const bare = await film.capture();
  film.addText("word", "Mug", { item: "mug", size: 9999 });
  film.setText("word", { size: 30, color: "red" });
  const wordNow = async () => (({ type, label, text, matrix, bounds }) => [type, label, text, [3, 7, 11].map((k) => Math.round(matrix[k] * 100) / 100), bounds])((await film.getState()).items.find((i) => i.id === "word"));
  const word = { text: "Mug", size: 30, color: "#ff0000", item: "mug" };
  expect("a text, just above its item", await wordNow(), ["text", "Mug", word, [0, -0.55, 0], null]);
  const named = await film.capture();
  expect("it is in a capture", named !== bare, true);
  film.setTimeline({ duration: 4, tracks: [{ property: "position", items: ["mug"], keys: [{ t: 0, value: [0, 0, 0], ease: "linear" }, { t: 4, value: [0, -1, 0] }] }] });
  expect("it goes with its item", new Set([named, await shot(2), await shot(4)]).size, 3);
  film.setTimeline(null);
  film.setItemLabel("word", "Cup");
  expect("its label is what it says", (await wordNow())[2].text, "Cup");
  film.setItemVisible("mug", false);
  const none = await film.capture();
  film.setText("word", { text: " " });
  expect("hidden with its item", none === await film.capture(), true);
  expect("saved", (await film.exportManifest()).sources.filter((m) => m.type === "addText"), [{ type: "addText", id: "word", ...word, text: " ", position: [0, -0.55, 0] }]);
  film.removeItem("mug");
  expect("removed with it", (await film.getState()).items.some((i) => i.id === "word" || i.id === "mug"), false);

  // Attached items and groups (API 19): sent before what they are attached to is loaded; drawn, hidden, saved and removed with it.
  at("attached items");
  const along3 = (x) => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const attachedNow = async () => (await film.getState()).items.filter((i) => ["set", "host", "rider"].includes(i.id))
    .map((i) => [i.id, i.parent ?? null, i.matrix[3], i.sceneMatrix?.[3] ?? null, i.sceneMatrix?.[0] ?? null]);
  film.addPrimitive("rider", "box");
  film.setTransform("rider", along3(1));
  const hostIn = film.add({ url: base + "/fixtures/sphere.gltf", id: "host" });
  film.setTransform("host", along3(0.5));
  film.setParent("rider", "host");
  film.groupItems("set", ["host"]);
  film.setTransform("set", [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1]);
  await hostIn;
  const attachedAs = [["rider", "host", 0.5, 2, 2], ["host", "set", 0.5, 1, 2], ["set", null, 0, null, null]];
  expect("attached once loaded, scaled by the group", await attachedNow(), attachedAs);
  const riding = await film.capture();
  const hiding = async (...ids) => {
    ids.forEach((id) => film.setItemVisible(id, false));
    const picture = await film.capture();
    ids.forEach((id) => film.setItemVisible(id, true));
    return picture;
  };
  const noneOfIt = await hiding("host", "rider");
  expect("hidden with the group", [riding !== noneOfIt, await hiding("set") === noneOfIt], [true, true]);
  const saysOf = (await film.exportManifest()).sources.filter((m) => ["set", "host", "rider"].includes(m.id));
  film.removeItem("set", true);
  expect("removed with it all", await attachedNow(), []);
  const hostBack = film.wait("host");
  saysOf.forEach((m) => film.send(m));
  await hostBack;
  expect("saved, and the same again", [(await attachedNow()).sort(), await film.capture() === riding], [[...attachedAs].sort(), true]);
  film.removeItem("host");
  expect("what is left stays there", await attachedNow(), [["set", null, 0, null, null], ["rider", "set", 1, 2, 2]]);
  film.removeItem("set", true);

  // A camera: the view as it is, or placed; no part of the scene or of a capture; saved, and the same again.
  const plain = await film.capture(), viewBefore = (await film.getState()).camera;
  film.addCamera("asView", { label: "As the view" });
  film.addCamera("placed", { position: [0, 0, -4], target: [0, 0, 0], fov: 40, size: [300, 200] });
  film.setCamera("placed", { fov: 30, focus: -1 });
  const cameraNow = async (id) => (await film.getState()).items.find((i) => i.id === id);
  const near3 = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 1e-4);
  const asView = await cameraNow("asView"), m = asView.matrix, about = asView.camera.focus;
  expect("a camera, as the view", [asView.type, asView.camera.fov, asView.camera.size,
    near3([m[3], m[7], m[11]], viewBefore.position), near3([3, 7, 11].map((k) => m[k] + m[k - 1] * about), viewBefore.target)], ["camera", viewBefore.fov, [1920, 1080], true, true]);
  const { camera: placedAs, matrix: placedAt } = await cameraNow("placed");
  expect("one placed: it looks along its +z, y down", [placedAs, placedAt.map((v) => Math.round(v * 1e6) / 1e6 + 0)],
    [{ projection: "perspective", fov: 30, orthoHeight: placedAs.orthoHeight, size: [300, 200], focus: 4, blur: 0, lookAt: null, autofocus: false }, [1,0,0,0, 0,1,0,0, 0,0,1,-4, 0,0,0,1]]);
  expect("not in a capture", await film.capture() === plain, true);
  // A section: cuts what it is said to, without its marker in the picture; nothing is left of it once removed.
  film.addSection("open", { hide: "inside", items: ["cube"] });
  film.setTransform("open", [9,0,0,0, 0,9,0,0, 0,0,9,0, 0,0,0,1]);
  const opened = await film.capture();
  expect("cut", opened !== plain, true);
  film.setSection("open", { items: [], shape: "ball" });
  expect("a section's settings", (await cameraNow("open")).section, { shape: "box", hide: "inside", items: [] });
  expect("it cuts nothing", await film.capture() === plain, true);
  film.setSection("open", { items: null });
  const cutSaved = (await film.exportManifest()).sources.filter((s) => s.id === "open");
  film.removeItem("open");
  expect("as it was", await film.capture() === plain, true);
  cutSaved.forEach((s) => film.send(s));
  film.setSection("open", { items: ["cube"] });
  expect("saved, and back", await film.capture() === opened, true);
  film.removeItem("open");
  // A picture with it: at its own size, the same whatever the window's; and a video, where the timeline has it.
  const sized = async (data) => (({ width, height }) => [width, height])(await createImageBitmap(await (await fetch(data)).blob()));
  const own = await film.capture({ camera: "placed" });
  const [twice, narrow, square] = await Promise.all([{ camera: "placed", scale: 2 }, { camera: "placed", width: 150 }, { width: 200, height: 200 }].map((o) => film.capture(o)));
  expect("their sizes", await Promise.all([own, twice, narrow, square].map(sized)), [[300, 200], [600, 400], [150, 100], [200, 200]]);
  const { width: wasWide, height: wasTall } = film.iframe.style;
  Object.assign(film.iframe.style, { width: "333px", height: "555px" });
  await new Promise((r) => setTimeout(r, 200));
  expect("in another window", await film.capture({ camera: "placed" }) === own, true);
  Object.assign(film.iframe.style, { width: wasWide, height: wasTall });
  await new Promise((r) => setTimeout(r, 200));
  expect("not a camera", await film.capture({ camera: "cube" }).catch((e) => e.message), '"cube" is not a camera.');
  film.setTimeline({ duration: 0.2, tracks: [{ property: "position", items: ["placed"], keys: [{ t: 0, value: [0, 0, -4], ease: "linear" }, { t: 0.2, value: [0, 0, -8] }] }] });
  film.timeline(undefined, 0.2);
  expect("where the timeline has it", await film.capture({ camera: "placed" }) === own, false);
  film.timeline(undefined, 0);
  expect("and back at its start", await film.capture({ camera: "placed" }) === own, true);
  const byCamera = document.createElement("video"), itsClip = await film.renderTimeline({ camera: "placed", fps: 10 });
  await new Promise((r, no) => { byCamera.onloadedmetadata = r; byCamera.onerror = () => no(new Error("the video does not open")); byCamera.src = itsClip.data; });
  expect("a video of its size", [byCamera.videoWidth, byCamera.videoHeight], [300, 200]);
  film.setTimeline(null);
  // Blurred away from its focus: a cube at the focus keeps its picture, but for its edges' smoothness; from afar it does not.
  const differ = async (a, b) => {
    const [one, other] = await Promise.all([a, b].map(async (data) => {
      const bitmap = await createImageBitmap(await (await fetch(data)).blob());
      const context = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    }));
    return one.reduce((sum, v, i) => sum + Math.abs(v - other[i]), 0) / one.length;
  };
  // Cuts (API 23), between two kinds of camera: in the view, whose own is kept, and in a video.
  {
    film.addCamera("flat", { position: [-4, 0, 0], target: [0, 0, 0], projection: "orthographic", orthoHeight: 6, size: [100, 100] });
    const cuts = { duration: 0.4, loop: false, tracks: [{ property: "camera", keys: [{ t: 0, value: "placed" }, { t: 0.2, value: "flat" }] }] };
    film.setTimeline(cuts);
    const seenAt = async (time) => {
      film.timeline(undefined, time);
      const data = await film.capture(), { timeline, camera } = await film.getState();
      return [timeline.view, Math.round(camera.position[2]), data];
    };
    const [first, second, again] = [await seenAt(0.19), await seenAt(0.2), await seenAt(0)];
    expect("cut in the view", [first.slice(0, 2), second.slice(0, 2), again[2] === first[2], first[2] === second[2]], [["camera", -4], ["camera", 0], true, false]);
    const reel = document.createElement("video"), filmed = await film.renderTimeline({ fps: 10 });
    await new Promise((r, no) => { reel.onloadeddata = r; reel.onerror = () => no(new Error("the video does not open")); reel.src = filmed.data; });
    const frameAt = async (time) => {
      await new Promise((r) => { reel.onseeked = r; reel.currentTime = time; });
      const canvas = Object.assign(document.createElement("canvas"), { width: 300, height: 200 });
      canvas.getContext("2d").drawImage(reel, 0, 0);
      return canvas.toDataURL();
    };
    const [near, flat] = [await film.capture({ camera: "placed", transparent: false }), await film.capture({ camera: "flat", width: 300, height: 200, transparent: false })];
    for (const [time, its, other] of [[0.15, near, flat], [0.25, flat, near]]) {
      const frame = await frameAt(time), off = [await differ(frame, its), await differ(frame, other)];
      expect("cut in the video, at " + time + " s: " + off, off[0] < 4 && off[0] < off[1] / 2, true);
    }
    // A person's removal of a shot's camera is undone with the view back in it.
    film.selectItem("flat");
    const typed = async (key, more) => (await film.getState(), film.iframe.contentWindow.dispatchEvent(new KeyboardEvent("keydown", { key, ...more })), film.getState());
    await typed("Delete");
    await typed("z", { ctrlKey: true });
    expect("a camera gone, and back", (await seenAt(0.3))[2] === second[2], true);
    film.removeItem("flat");
    film.setTimeline(null);
  }
  expect("one sample is the picture as ever", await film.capture({ camera: "placed", samples: 1 }) === own, true);
  await fails("no samples", film.capture({ camera: "placed", samples: 0 }), "samples");
  const smooth = await film.capture({ camera: "placed", samples: 32 });
  film.setCamera("placed", { blur: 0.1, focus: 4 });
  const atFocus = await film.capture({ camera: "placed", samples: 32 });
  film.setCamera("placed", { focus: 1 });
  const nearer = await film.capture({ camera: "placed", samples: 32 });
  const by = [await differ(own, smooth), await differ(smooth, atFocus), await differ(smooth, nearer)];
  expect("blurred by how far it is from the focus " + by, [by[0] < 1.5, by[1] < by[2] / 2, by[2] > 3], [true, true, true]);
  film.setCamera("placed", { blur: 0, focus: 4 });
  expect("sharp again", await film.capture({ camera: "placed" }) === own, true);
  // It keeps looking at an item, while both move, and that is sharp; the camera itself stays as it was set.
  film.addPrimitive("ball", "sphere", { color: "#ff00ff" });
  film.setTransform("ball", [0.8,0,0,2, 0,0.8,0,0, 0,0,0.8,0, 0,0,0,1]);
  film.setItemVisible("cube", false); // in the way
  film.addCamera("eye", { position: [0, -1, -4], size: [300, 200], lookAt: { item: "ball" } });
  const middle = async () => {
    const bitmap = await createImageBitmap(await (await fetch(await film.capture({ camera: "eye" }))).blob());
    const context = Object.assign(document.createElement("canvas"), { width: 300, height: 200 }).getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, 300, 200);
    let n = 0, x = 0, y = 0;
    for (let i = 0; i < data.length; i += 4) if (Math.min(data[i], data[i + 2]) > data[i + 1] + 25) { n++; x += (i / 4) % 300; y += Math.floor(i / 4 / 300); }
    const off = Math.hypot(x / n - 149.5, y / n - 99.5);
    return n > 20 && off < 3 ? true : n + " pixels of it, off by " + off + " at " + data.slice(4 * (100 * 300 + 150), 4 * (100 * 300 + 150) + 4);
  };
  const eye = await cameraNow("eye");
  expect("it looks at the ball", [eye.camera.lookAt, eye.camera.autofocus, await middle()], [{ item: "ball" }, true, true]);
  film.setTimeline({ duration: 1, tracks: [
    { property: "position", items: ["ball"], keys: [{ t: 0, value: [2, 0, 0] }, { t: 1, value: [-2, -1, 1] }] },
    { property: "orbit", items: ["eye"], keys: [{ t: 0, value: 0 }, { t: 1, value: 300 }] },
  ] });
  for (const t of [0.3, 0.6, 1]) {
    film.timeline(undefined, t);
    expect("still in the middle at " + t, await middle(), true);
  }
  expect("as it was set", (await cameraNow("eye")).matrix, eye.matrix);
  const savedEye = (await film.exportManifest()).sources.find((m) => m.type === "addCamera" && m.id === "eye");
  expect("saved", [savedEye.lookAt, savedEye.autofocus], [{ item: "ball" }, true]);
  film.setTimeline(null);
  film.addPrimitive("ball", "sphere", { color: "#ff00ff" }); // in its place
  film.setTransform("ball", [0.8,0,0,-1, 0,0.8,0,0, 0,0,0.8,0, 0,0,0,1]);
  expect("another ball of that id", [(await cameraNow("eye")).camera.lookAt, await middle()], [{ item: "ball" }, true]);
  film.frameItems({ items: ["ball"], camera: "eye", from: [1, -1, -1], margin: 0 });
  const framedBy = await cameraNow("eye"), away = [3, 7, 11].map((k, i) => framedBy.matrix[k] - [-1, 0, 0][i]);
  expect("just filled by the ball, from that side", [near3(away.map((v) => v / Math.hypot(...away) * Math.sqrt(3)), [1, -1, -1]),
    Math.abs(Math.hypot(...away) * Math.sin(framedBy.camera.fov * Math.PI / 360) / 0.4 - 1) < 0.02, framedBy.camera.lookAt, framedBy.camera.autofocus, await middle()],
    [true, true, { item: "ball" }, true, true]);
  film.setItemVisible("cube", true);
  const seenLast = await film.capture({ camera: "eye", transparent: false });
  film.setCamera("eye", { lookAt: null });
  const stays = await film.capture({ camera: "eye", transparent: false });
  expect("no more, it stays as it is " + await differ(seenLast, stays), await differ(seenLast, stays) < 0.5, true);
  film.setCamera("eye", { lookAt: { item: "ball" } });
  film.removeItem("ball");
  expect("the ball is gone", (await cameraNow("eye")).camera.lookAt, null);
  film.setCamera("eye", { lookAt: [0, 0, 0] });
  film.setTimeline({ duration: 1, tracks: [
    { property: "lookAt", items: ["eye"], keys: [{ t: 0, value: [0, 0, 0] }, { t: 1, value: [5, 0, 0] }] },
    { property: "fov", items: ["eye"], keys: [{ t: 0, value: 60 }, { t: 1, value: 20 }] },
    { property: "blur", items: ["eye"], keys: [{ t: 0, value: 0 }, { t: 1, value: 0.1 }] },
  ] });
  const atStart = await film.capture({ camera: "eye" });
  film.timeline(undefined, 0.5);
  expect("its lens and its point move", await differ(atStart, await film.capture({ camera: "eye" })) > 1, true);
  film.timeline(undefined, 0);
  expect("and are back", await film.capture({ camera: "eye" }) === atStart, true);
  film.setTimeline(null);
  film.removeItem("eye");
  // Looking through it: framed, saved, over when a page sets the view or the person turns it; then the view from before.
  const through = async () => { const { lookingThrough, camera } = await film.getState(); return [lookingThrough, camera.position.map((v) => Math.round(v * 1e3) / 1e3 + 0)]; };
  const outside = await through(), doc3 = film.iframe.contentDocument;
  const frames = () => doc3.querySelectorAll(".viewer-shot-pane > div").length;
  film.lookThrough("placed");
  await new Promise((r) => setTimeout(r, 100));
  expect("the view is where it is", [await through(), frames()], [["placed", [0, 0, -4]], 1]);
  expect("saved with the scene", (await film.exportManifest()).sources.at(-1), { type: "lookThrough", camera: "placed" });
  film.configure({ split: 2 });
  expect("a frame in each pane", [(await film.getState()).config.split, frames()], [2, 2]);
  const [bothPanes, pane1, pane2] = await Promise.all([{}, { pane: 1 }, { pane: 2 }].map((o) => film.capture({ camera: "placed", ...o })));
  expect("both panes, and each", [await Promise.all([bothPanes, pane1, pane2].map(sized)), pane1 === pane2], [[[602, 200], [300, 200], [300, 200]], true]);
  film.configure({ splitMode: "slices" });
  expect("a slice, whole", await film.capture({ camera: "placed", pane: 2 }) === pane2, true);
  expect("no such pane", await film.capture({ camera: "placed", pane: 3 }).catch((e) => e.message), "No pane 3.");
  film.configure({ splitMode: "panes" });
  const smoothPanes = await Promise.all([1, 2].map((pane) => film.capture({ camera: "placed", pane, samples: 8, transparent: true })));
  expect("the same mean in each pane", await differ(...smoothPanes) < 0.5, true);
  film.configure({ split: 1, splitMode: "panes" });
  const key3 = (code) => film.iframe.contentWindow.dispatchEvent(new KeyboardEvent("keydown", { key: code.at(-1), code }));
  key3("Digit4");
  expect("turned, the frame stays", [(await through())[0], frames()], [null, 1]);
  key3("Digit0");
  expect("back in it", await through(), ["placed", [0, 0, -4]]);
  key3("Digit0");
  expect("and out: the view from before", [await through(), frames()], [outside, 0]);
  const keptCameras = async () => (await film.exportManifest()).sources.filter((s) => ["asView", "placed"].includes(s.id));
  const keptAs = await keptCameras();
  for (const id of ["asView", "placed"]) film.removeItem(id);
  for (const message of keptAs) film.send(message);
  expect("saved, and the same again", await keptCameras(), keptAs);
  for (const id of ["asView", "placed"]) film.removeItem(id);
  // As a photo was taken: the model's points where COLMAP has them in it (f 500, 640 x 480), and not its own frustum.
  film.send({ type: "loadColmap", id: "model", label: "model", format: "txt", urls: Object.fromEntries(
    [["cameras", "cameras"], ["images", "images"], ["points3d", "points3D"]].map(([k, name]) => [k, base + "/fixtures/colmap/" + name + ".txt"])) });
  film.setItemVisible("cube", false);
  const settled = (...ids) => Promise.all(ids.map((id) => new Promise((resolve) => {
    for (const type of ["itemLoaded", "itemFailed"]) film.on(type, (e) => e.id === id && resolve(e.message));
  })));
  const taken = settled("photo0", "photo1");
  for (const i of [0, 1]) film.addCamera("photo" + i, { photo: { item: "model", image: "img" + i + ".jpg" } });
  film.lookThrough("photo0"); // it waits with them
  await taken;
  expect("looked through once there", [await through(), frames()], [["photo0", [0, 0, -3]], 1]);
  // The photo itself is a camera too.
  const photo = { item: "model", image: "img1.jpg" };
  film.lookThrough(photo);
  expect("through the photo", [await through(), (await film.exportManifest()).sources.at(-1)], [[photo, [-3, 0, 0]], { type: "lookThrough", camera: photo }]);
  expect("its picture is its copy's", await film.capture({ camera: photo }) === await film.capture({ camera: "photo1" }), true);
  film.lookThrough({ item: "model", image: "no.jpg" });
  expect("no other", [(await through())[0], await film.capture({ camera: { item: "model", image: "no.jpg" } }).catch((e) => e.message)], [photo, 'No photo "no.jpg" in "model".']);
  const pixels = async (camera) => {
    const bitmap = await createImageBitmap(await (await fetch(await film.capture({ camera }))).blob());
    const context = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }).getContext("2d");
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  };
  const offBy = ({ data, width }, [px, py], rgb) => { // from the middle of the point's own colour
    let n = 0, sx = 0, sy = 0;
    for (let y = py - 15; y < py + 15; y++) for (let x = px - 15; x < px + 15; x++) {
      if (rgb.some((c, k) => Math.abs(c - data[4 * (y * width + x) + k]) > 3)) continue;
      n++; sx += x + 0.5; sy += y + 0.5;
    }
    return n > 0 && Math.hypot(sx / n - px, sy / n - py) < 1 ? "there" : [n, sx / n, sy / n];
  };
  film.configure({ show: { frustums: false } });
  const [photo0, photo1] = [await pixels("photo0"), await pixels("photo1")];
  expect("a photo's camera", [photo0.width, photo0.height, offBy(photo0, [570, 90], [255, 51, 0]), offBy(photo0, [570, 390], [255, 204, 0]),
    offBy(photo1, [70, 90], [0, 51, 255]), offBy(photo1, [70, 390], [0, 204, 255])], [640, 480, "there", "there", "there", "there"]);
  const without = await film.capture({ camera: "photo0" });
  film.configure({ show: { frustums: true } });
  expect("without its own frustum", await film.capture({ camera: "photo0" }) === without, true);
  expect("saved as it is, no longer the photo's", (await film.exportManifest()).sources.filter((s) => s.type === "addCamera").map((s) => [s.label, s.photo, s.size]),
    [["img0.jpg", undefined, [640, 480]], ["img1.jpg", undefined, [640, 480]]]);
  const refused = settled("photo2");
  film.addCamera("photo2", { photo: { item: "model", image: "no.jpg" } });
  expect("no such photo", await refused, ['No photo "no.jpg" in "model".']);
  for (const id of ["photo0", "photo1", "model"]) film.removeItem(id);
  expect("gone with its reconstruction", [await through(), frames()], [outside, 0]);
  // A sequence's photo: where each frame has it, and where it was last in one without it. Loaded anew, it is still looked through.
  const step = (x, names) => ({ format: "txt", urls: Object.fromEntries(Object.entries({
    cameras: "1 PINHOLE 320 240 250 250 160 120", points3d: "1 0 0 0 9 9 9 0",
    images: names.map((name, i) => i + 1 + " 1 0 0 0 " + -x + " 0 4 1 " + name + "\\n\\n").join(""),
  }).map(([k, text]) => [k, "data:text/plain," + encodeURIComponent(text)])) });
  const load = async () => {
    const there = settled("steps");
    film.send({ type: "addGroup", id: "steps", label: "steps", grouping: "temporal", members: [step(0, ["a.jpg"]), step(1, ["b.jpg", "a.jpg"]), step(2, ["b.jpg"])]
      .map((frame, i) => ({ type: "loadColmap", id: "step" + i, label: "step", ...frame })) });
    await there;
  };
  await load();
  const inSteps = { item: "steps", image: "a.jpg" };
  film.lookThrough(inSteps);
  const seenAt = [];
  for (const frame of [0, 1, 2, 0]) {
    film.setFrame("steps", frame);
    await new Promise((r) => setTimeout(r, 100)); // the view follows as it is drawn
    seenAt.push(await through());
  }
  expect("a sequence's photo", seenAt, [0, 1, 1, 0].map((x) => [inSteps, [x, 0, -4]]));
  await load();
  expect("after a reload", await through(), [inSteps, [0, 0, -4]]);
  film.removeItem("steps");
  expect("and gone with it", await through(), outside);
  film.setItemVisible("cube", true);

  // An item's own animation: the timeline has it, not its own playback.
  await film.add({ url: base + "/fixtures/animated.gltf", id: "anim" });
  film.setPlaying("anim", true);
  film.setTimeline({ duration: 4, tracks: [{ property: "progress", items: ["anim"], keys: [{ t: 0, value: 0, ease: "linear" }, { t: 4, value: 1 }] }] });
  const animAt = async (time) => (await shot(time), (await film.getState()).items.find((i) => i.id === "anim"));
  const half = await animAt(2), whole = await animAt(4);
  await new Promise((r) => setTimeout(r, 300));
  expect("halfway, at its end, and staying there", [half.frame, whole.frame, (await animAt(4)).frame], [Math.round((whole.frameCount - 1) / 2), whole.frameCount - 1, whole.frameCount - 1]);
  film.removeItem("anim");
  film.setTimeline({ duration: 0.5, tracks: [{ property: "cameraOrbit", keys: [{ t: 0, value: 0 }, { t: 0.5, value: 90 }] }] });
  film.timeline(undefined, 0.2);
  const steps = [];
  const filmClip = await film.renderTimeline({ width: 90, height: 161, fps: 10 }, (frame, frames) => steps.push([frame, frames]));
  expect("a video of the timeline: every frame but the last one again", steps, [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5]]);
  const watched = document.createElement("video");
  await new Promise((r, no) => { watched.onloadedmetadata = r; watched.onerror = () => no(new Error("the video does not open")); watched.src = filmClip.data; });
  expect("its size and length", [watched.videoWidth, watched.videoHeight % 2, Math.round(watched.duration * 10)], [90, 0, 5]);
  watched.currentTime = 0.25;
  await new Promise((r) => (watched.onseeked = r));
  const sheet = Object.assign(document.createElement("canvas"), { width: 90, height: 162 }).getContext("2d");
  sheet.drawImage(watched, 0, 0);
  const lit = sheet.getImageData(0, 0, 90, 162).data;
  expect("something in it", new Set(lit.filter((_, i) => i % 4 === 0)).size > 20, true);
  expect("back where it was", (await film.getState()).timeline.time, 0.2);
  film.setTimeline(null);
  await fails("a video without a timeline", film.renderTimeline(), "no timeline");
  expect("the still picture back", [await film.capture() === still, (await film.getState()).timeline], [true, null]);
  film.destroy();

  // A string of lights sent right after the content it goes with: the view still fits the content, and one
  // without a path waits to be placed under it, whatever is changed about it meanwhile.
  const fitted = async (add) => {
    const v = await ThreeDView.mount(document.body.appendChild(document.createElement("div")), { src });
    const there = loaded(v, ["mesh"]);
    v.send({ type: "addAsset", id: "mesh", asset: { uri: base + "/fixtures/animated.gltf", name: "animated.gltf" } });
    add(v);
    await there;
    const { camera, items } = await v.getState();
    v.destroy();
    return { camera, string: items.find((i) => i.id === "string")?.matrix };
  };
  const alone = await fitted(() => {});
  const along = await fitted((v) => v.addLightString("string", { points: [[-0.1, 0, 0], [0.1, 0, 0]] }));
  expect("fitted to the content", along.camera, alone.camera);
  const [asIs, edited] = [await fitted((v) => v.addLightString("string")), await fitted((v) => (v.addLightString("string"), v.setLightString("string", { count: 30 })))];
  expect("placed under it", [edited.string, asIs.string[0] !== 1], [asIs.string, true]);
};
</script>
</body>
</html>`;

async function startServer(distDir) {
  const fixtures = buildFixtures();
  for (const [name, body] of Object.entries(await photographyFixtures())) fixtures.set(`/fixtures/${name}`, { body, type: "application/octet-stream" });
  const server = http.createServer((req, res) => {
    const urlPath = new URL(req.url, "http://127.0.0.1").pathname;
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (urlPath === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (urlPath === "/harness.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(HARNESS_HTML);
      return;
    }
    if (urlPath === "/photography.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" });
      res.end(fs.readFileSync(path.join(ROOT, "scripts/photography-page.js")));
      return;
    }
    if (urlPath === "/fixtures/slow-material.ply") {
      // Stream the material PLY in 4 chunks over ~600ms with Content-Length so tests can observe
      // determinate download progress + non-hiding under concurrent onChange.
      const body = fixtures.get("/fixtures/material.ply").body;
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(body.length) });
      const step = Math.ceil(body.length / 4);
      let off = 0;
      const push = () => {
        if (off >= body.length) { res.end(); return; }
        res.write(body.subarray(off, Math.min(off + step, body.length)));
        off += step;
        setTimeout(push, 150);
      };
      push();
      return;
    }
    const fixture = fixtures.get(urlPath);
    if (fixture) {
      res.writeHead(200, { "Content-Type": fixture.type });
      res.end(fixture.body);
      return;
    }
    const safePath = path.normalize(urlPath).replace(/^(\.\.(\/|\\|$))+/, "");
    const filePath = path.join(distDir, safePath === "/" ? "index.html" : safePath);
    if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      if (urlPath !== "/favicon.ico") console.error(`[server 404] ${urlPath}`);
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, fixtures });
    });
  });
}

// --- Pure-Node RGBA PNG decoder (for exact pixel diff) ----------------------

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodePng(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error("Not a PNG");
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idats = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      colorType = data[9];
      if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
        throw new Error(`Unsupported PNG format: depth=${bitDepth} colorType=${colorType}`);
      }
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const out = new Uint8Array(width * height * bpp);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[srcOff + x];
      const a = x >= bpp ? out[dstOff + x - bpp] : 0;
      const b = y > 0 ? out[dstOff - stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[dstOff - stride + x - bpp] : 0;
      let recon = v;
      if (filter === 1) recon = (v + a) & 0xff;
      else if (filter === 2) recon = (v + b) & 0xff;
      else if (filter === 3) recon = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (v + paeth(a, b, c)) & 0xff;
      out[dstOff + x] = recon;
    }
  }
  return { width, height, bpp, pixels: out };
}

function isUniform(decoded) {
  const { pixels, bpp, width, height } = decoded;
  for (let i = 1; i < width * height; i++) {
    for (let c = 0; c < bpp; c++) {
      if (pixels[i * bpp + c] !== pixels[c]) return false;
    }
  }
  return true;
}

function diffPngs(aBuf, bBuf) {
  const a = decodePng(aBuf);
  const b = decodePng(bBuf);
  if (a.width !== b.width || a.height !== b.height || a.bpp !== b.bpp) {
    return { mismatch: `size/format ${a.width}x${a.height}x${a.bpp} vs ${b.width}x${b.height}x${b.bpp}`, maxDiff: 255, meanDiff: 255, changedPixels: a.width * a.height };
  }
  let maxDiff = 0;
  let sumDiff = 0;
  let changedPixels = 0;
  const nPixels = a.width * a.height;
  for (let i = 0; i < nPixels; i++) {
    let pxDiff = 0;
    for (let c = 0; c < a.bpp; c++) {
      const d = Math.abs(a.pixels[i * a.bpp + c] - b.pixels[i * a.bpp + c]);
      if (d > pxDiff) pxDiff = d;
      sumDiff += d;
    }
    if (pxDiff > 0) changedPixels++;
    if (pxDiff > maxDiff) maxDiff = pxDiff;
  }
  return { maxDiff, meanDiff: sumDiff / (nPixels * a.bpp), changedPixels, totalPixels: nPixels };
}

// --- CLI --------------------------------------------------------------------

function parseArgs(argv) {
  const mode = argv[0];
  if (mode !== "record" && mode !== "diff" && mode !== "verify-embed" && mode !== "verify-material" && mode !== "verify-photography") {
    console.error("Usage: node scripts/capture-diff.mjs <record|diff|verify-embed|verify-material|verify-photography> [--ref dir] [--out dir] [--dist dir] [--only a,b] [--gpu webgpu-gl] [--max-diff 0]");
    process.exit(2);
  }
  const opts = {
    mode,
    ref: path.join(ROOT, "scripts/baseline"),
    out: mode === "record" ? path.join(ROOT, "scripts/baseline") : null,
    dist: path.join(ROOT, "demo"),
    only: null,
    gpu: "webgpu-gl",
    maxDiff: 0,
  };
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[++i];
    if (k === "--ref") opts.ref = path.resolve(v);
    else if (k === "--out") opts.out = path.resolve(v);
    else if (k === "--dist") opts.dist = path.resolve(v);
    else if (k === "--only") opts.only = v.split(",").filter(Boolean);
    else if (k === "--gpu") opts.gpu = v;
    else if (k === "--max-diff") opts.maxDiff = Number(v);
    else throw new Error(`Unknown option: ${k}`);
  }
  return opts;
}

/** The parts of verify-embed, at once, each in a browser of its own. */
async function allParts() {
  const codes = await Promise.all(["basics", "items", "editing", "timeline", "panel", "website"].map((part) => new Promise((resolve) => {
    spawn(process.execPath, [...process.argv.slice(1), "--only", part], { stdio: "inherit" }).on("exit", (code) => resolve(code ?? 1));
  })));
  process.exitCode = Math.max(...codes);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === "verify-embed" && !opts.only) return allParts();
  const { server, baseUrl, fixtures } = await startServer(opts.dist);
  const chrome = await launchChrome({
    ...VIEWPORT,
    noSandbox: true,
    args: opts.gpu === "webgpu" ? HARDWARE_WEBGPU : SOFTWARE_GL,
  });
  chrome.on("Log.entryAdded", ({ entry }) => {
    if (entry.level === "error" || process.env.DEBUG_CONSOLE) console.log(`  [log.${entry.level}] ${entry.text}`);
  });
  try {
    await chrome.send("Page.navigate", { url: `${baseUrl}/harness.html` });
    await new Promise((r) => setTimeout(r, 300));

    const part = opts.only?.[0];
    if (part === "basics") {
      // 1. Valid manifest with relative URI, setMaterial, addLight, toneMapping, ambient
      const goodSrc = `${baseUrl}/embed.html?gpu=${opts.gpu}&manifest=${encodeURIComponent(`${baseUrl}/fixtures/scene.json`)}`;
      const goodRes = await chrome.send("Runtime.evaluate", {
        expression: `window.runManifest(${JSON.stringify(goodSrc)}, ["mat-1", "key-1"])`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (goodRes.exceptionDetails) throw new Error(goodRes.exceptionDetails.exception?.description || "good manifest failed");
      const { state } = goodRes.result.value;
      const mat = state.items.find((i) => i.id === "mat-1");
      const key = state.items.find((i) => i.id === "key-1");
      if (!mat || mat.material?.wrap !== 0.35) throw new Error(`Expected mat-1 wrap=0.35, got ${JSON.stringify(mat)}`);
      if (!key || key.light?.color !== "#ffd8a8" || key.light?.intensity !== 2) throw new Error(`Expected key-1 light, got ${JSON.stringify(key)}`);
      if (state.config.show.studio !== false || state.config.ambient !== 0.25 || state.config.toneMapping !== "aces") {
        throw new Error(`Unexpected config: ${JSON.stringify(state.config)}`);
      }
      console.log("PASS embed manifest + getState (light, material, config)");

      // 2. Malformed manifest shows error and adds nothing
      const badSrc = `${baseUrl}/embed.html?gpu=${opts.gpu}&manifest=${encodeURIComponent(`${baseUrl}/fixtures/bad-manifest.json`)}`;
      const badRes = await chrome.send("Runtime.evaluate", {
        expression: `window.runManifest(${JSON.stringify(badSrc)}, [])`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (badRes.exceptionDetails) throw new Error(badRes.exceptionDetails.exception?.description || "bad manifest failed");
      const bad = badRes.result.value;
      if (bad.state.items.length !== 0) throw new Error(`Expected 0 items on malformed manifest, got ${bad.state.items.length}`);
      if (!bad.statusText.includes("unsupported message type")) throw new Error(`Expected error status, got "${bad.statusText}"`);
      console.log(`PASS malformed manifest rejected cleanly ("${bad.statusText}")`);

      // 3. Throttled download progress bar stays visible across concurrent addLight onChange, reports %, and hides on done
      const progSrc = `${baseUrl}/embed.html?gpu=${opts.gpu}&preset=presentation`;
      const progRes = await chrome.send("Runtime.evaluate", {
        expression: `window.runProgressTest(${JSON.stringify(progSrc)}, ${JSON.stringify(`${baseUrl}/fixtures/slow-material.ply`)})`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (progRes.exceptionDetails) throw new Error(progRes.exceptionDetails.exception?.description || "progress test failed");
      const prog = progRes.result.value;
      const determinate = prog.seen.filter((s) => s.valuenow !== null && Number(s.valuenow) > 0 && Number(s.valuenow) <= 100);
      if (determinate.length === 0) {
        throw new Error(`Expected determinate progress bar updates, saw: ${JSON.stringify(prog.seen)}`);
      }
      if (!prog.hiddenAfter) {
        throw new Error("Expected progress bar to hide after load completed");
      }
      console.log(`PASS progress bar (${prog.seen.length} samples, e.g. "${determinate[0].text}", hidden after load)`);
      return;

    }
    if (["items", "editing", "timeline"].includes(part)) {
      // 4. API 3: settings, messages sent while items load, physics, video and manifest, through the SDK
      const apiRes = await chrome.send("Runtime.evaluate", {
        expression: `window.runApi3(${JSON.stringify(baseUrl)}, ${JSON.stringify(opts.gpu)}, "${part}")`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (apiRes.exceptionDetails) throw new Error(apiRes.exceptionDetails.exception?.description || "API 3 test failed");
      const api = apiRes.result.value;
      console.log(part === "editing" ? "PASS several items selected, moved and removed; a dropped file undone"
        : part === "timeline" ? "PASS timeline, texts, attached items and cameras through the SDK" : `PASS API 3 through the SDK, environments (${api.sources} manifest messages reopened, ${api.frames}-frame ${api.extension})`);
      return;
    }
    if (part === "website") {
      // The website (index.html): files opened with the installed app, shared to it, and picked with "+".
      // The system hands files over by `launchQueue`, which a test cannot fill: the page is given one.
      await chrome.send("Page.enable");
      await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: `if (top !== window) Object.defineProperty(window, "launchQueue", { value: { setConsumer: (c) => (window.launch = c) } })` });
      const { exceptionDetails } = await chrome.send("Runtime.evaluate", {
        expression: `window.runWebsite(${JSON.stringify(baseUrl)}, ${JSON.stringify(opts.gpu)})`, awaitPromise: true, returnByValue: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || "website test failed");
      console.log("PASS the website: files opened with it, shared to it and picked");
      return;
    }
    if (part === "panel" || opts.mode === "verify-material") {
      // 5. The Material section: sliders, presets, the textures switch, Reset, undo and redo
      const panelRes = await chrome.send("Runtime.evaluate", {
        expression: `window.runMaterialPanel(${JSON.stringify(baseUrl)}, ${JSON.stringify(opts.gpu)})`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (panelRes.exceptionDetails) throw new Error(panelRes.exceptionDetails.exception?.description || "Material panel test failed");
      if (opts.out) for (const [name, url] of Object.entries(panelRes.result.value)) fs.writeFileSync(`${opts.out}/${name}.png`, Buffer.from(url.split(",")[1], "base64"));
      console.log("PASS Inspector: Material (sliders, presets, textures, Reset, undo / redo), a body's pose; the Scene panel's Save");
      return;
    }

    if (opts.mode === "verify-photography") {
      const run = async (expression) => {
        const { result, exceptionDetails } = await chrome.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
      };
      const kinds = await run(`import("/photography.js").then((m) => (window.photography = m).start(${JSON.stringify(baseUrl)}, ${JSON.stringify(opts.gpu)}))`);
      let failures = 0;
      for (const { name: kind, needs } of kinds.filter(({ name }) => !opts.only || opts.only.includes(name))) {
        if (needs && !process.env[needs]) {
          console.log(`SKIP ${kind}: set ${needs}`);
          continue;
        }
        const { wrong, says, pictures } = await run(`photography.check(${JSON.stringify(kind)})`).catch((err) => ({ wrong: [err.message.split("\n")[0]], says: "" }));
        const errors = chrome.consoleErrors.splice(0);
        console.log(`${wrong.length + errors.length ? "FAIL" : "PASS"} ${kind}: ${[...wrong, ...errors, says].join("; ")}`);
        failures += wrong.length + errors.length;
        if (opts.out) {
          fs.mkdirSync(opts.out, { recursive: true });
          for (const [what, url] of Object.entries(pictures ?? {})) fs.writeFileSync(path.join(opts.out, `${kind}-${what}.png`), Buffer.from(url.split(",")[1], "base64"));
        }
      }
      if (failures) process.exitCode = 1;
      return;
    }

    const allScenes = buildScenes(baseUrl);
    const names = opts.only ?? Object.keys(allScenes);
    const embedSrc = `${baseUrl}/embed.html?gpu=${opts.gpu}`;
    if (opts.out) fs.mkdirSync(opts.out, { recursive: true });

    let failed = false;
    for (const name of names) {
      const scene = allScenes[name];
      if (!scene) throw new Error(`Unknown scene: ${name}`);
      if (scene.needs && !process.env[scene.needs]) {
        console.log(`SKIP ${name}: set ${scene.needs} (see the scene's comment)`);
        continue;
      }
      chrome.consoleErrors.length = 0;

      const expr = `window.runScene(${JSON.stringify(embedSrc)}, ${JSON.stringify(scene.messages)}, ${JSON.stringify(scene.waitIds)}, ${JSON.stringify(scene.ready ?? null)})`;
      const res = await chrome.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) {
        throw new Error(`Scene "${name}" failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
      }
      if (chrome.consoleErrors.length > 0) {
        console.error(`[${name}] console errors:\n  ${chrome.consoleErrors.join("\n  ")}`);
        failed = true;
      }

      const { dataUrl, errors: frameErrors } = res.result.value;
      if (frameErrors?.length) {
        console.error(`[${name}] frame errors:\n  ${frameErrors.join("\n  ")}`);
        failed = true;
      }
      const png = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64");
      const decoded = decodePng(png);
      if (isUniform(decoded)) {
        throw new Error(`Scene "${name}" rendered a completely uniform/blank image!`);
      }
      if (opts.out) {
        fs.writeFileSync(path.join(opts.out, `${name}.png`), png);
      }

      if (opts.mode === "record") {
        console.log(`recorded ${name} (${decoded.width}x${decoded.height}, ${png.length} bytes)`);
      } else {
        const refPath = path.join(opts.ref, `${name}.png`);
        if (!fs.existsSync(refPath)) {
          console.error(`FAIL ${name}: missing reference ${refPath}`);
          failed = true;
          continue;
        }
        const d = diffPngs(png, fs.readFileSync(refPath));
        const ok = !d.mismatch && d.maxDiff <= opts.maxDiff;
        const status = ok ? "PASS" : "FAIL";
        console.log(
          `${status} ${name}: maxDiff=${d.maxDiff} meanDiff=${d.meanDiff.toFixed(4)} changed=${d.changedPixels}/${d.totalPixels ?? "?"}${d.mismatch ? ` (${d.mismatch})` : ""}`
        );
        if (!ok) failed = true;
      }
    }
    if (failed) process.exitCode = 1;
  } finally {
    await chrome.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
