#!/usr/bin/env node
// SPIKE (exp/shadows, TODO.md v2.5.0): frame times with shadows off / live / cached, on the real
// GPU, over generated scenes. Saves a screenshot per scene and mode.
//
//   node scripts/shadow-probe.mjs [--gpu webgpu,webgpu-gl] [--only mesh,ellipsoids,material,plain]
//                                 [--count 1000000] [--sizes 2048] [--frames 300] [--out dir]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome, SH_C0, startServer } from "./capture-diff.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIDTH = 1280;
const HEIGHT = 720;

// All fixtures are in the scene's data frame: +y down, so up is -y and the ground is at y = 1.

/** Boxes [center, half extents, colour] as one .gltf, a node each. */
function makeBoxesGltf(boxes) {
  const pos = [], nor = [], idx = [];
  for (const [axis, u, v] of [[0, 1, 2], [1, 2, 0], [2, 0, 1]]) {
    for (const s of [-1, 1]) {
      const base = pos.length / 3;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = [0, 0, 0], n = [0, 0, 0];
        p[axis] = s; p[u] = a; p[v] = b; n[axis] = s;
        pos.push(...p); nor.push(...n);
      }
      const quad = s > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
      idx.push(...quad.map((i) => base + i));
    }
  }
  const bin = Buffer.concat([Buffer.from(new Float32Array(pos).buffer), Buffer.from(new Float32Array(nor).buffer), Buffer.from(new Uint16Array(idx).buffer)]);
  const bytes = pos.length * 4;
  return Buffer.from(JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: boxes.map((_, i) => i) }],
    nodes: boxes.map(([translation, scale], mesh) => ({ mesh, translation, scale })),
    materials: boxes.map(([, , c]) => ({ pbrMetallicRoughness: { baseColorFactor: [...c, 1], metallicFactor: 0, roughnessFactor: 0.8 } })),
    meshes: boxes.map((_, material) => ({ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material }] })),
    buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${bin.toString("base64")}` }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bytes }, { buffer: 0, byteOffset: bytes, byteLength: bytes }, { buffer: 0, byteOffset: 2 * bytes, byteLength: idx.length * 2 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: "VEC3", min: [-1, -1, -1], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5126, count: nor.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: idx.length, type: "SCALAR" },
    ],
  }));
}

/** `count` splats: a sphere's surface (radius 0.6, at the origin), and half of them a ground slab at y = 1. */
function makeScenePly(count, material, ground = true, shift = 0) {
  const props = ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3", ...(material ? ["roughness", "metallic", "sss"] : [])];
  const header = Buffer.from(["ply", "format binary_little_endian 1.0", `element vertex ${count}`,
    ...props.map((p) => `property float ${p}`), "end_header\n"].join("\n"), "ascii");
  const rows = new Float32Array(count * props.length);
  const ball = ground ? count >> 1 : count;
  const slab = count - ball;
  const side = Math.ceil(Math.sqrt(slab));
  const R = 0.6, HALF = 2, golden = Math.PI * (3 - Math.sqrt(5));
  const ballScale = Math.log(R * Math.sqrt((4 * Math.PI) / ball));
  const slabScale = Math.log((2 * HALF) / side);
  for (let i = 0; i < count; i++) {
    let p, n, c, s;
    if (i < ball) {
      const y = 1 - (2 * (i + 0.5)) / ball, r = Math.sqrt(1 - y * y), t = golden * i;
      n = [Math.cos(t) * r, y, Math.sin(t) * r];
      p = n.map((x) => x * R);
      p[0] += shift;
      c = [0.85, 0.45, 0.3];
      s = [ballScale, ballScale, ballScale];
    } else {
      const k = i - ball;
      n = [0, -1, 0];
      p = [(((k % side) + 0.5) / side * 2 - 1) * HALF, 1, ((Math.floor(k / side) + 0.5) / side * 2 - 1) * HALF];
      c = [0.75, 0.75, 0.75];
      s = [slabScale, slabScale - 2, slabScale]; // flat, thinnest along its normal
    }
    rows.set([...p, ...n, ...c.map((x) => (x - 0.5) / SH_C0), 4, ...s, 1, 0, 0, 0, ...(material ? [0.8, 0, 0] : [])], i * props.length);
  }
  return Buffer.concat([header, Buffer.from(rows.buffer)]);
}

function scenes(baseUrl) {
  const asset = (file) => ({ type: "addAsset", id: file, label: file, asset: { uri: `${baseUrl}/fixtures/${file}`, name: file } });
  const setup = [
    { type: "configure", preset: "presentation", theme: "dark", show: { grid: false, axes: false, box: false, studio: false }, ui: { panels: false, footer: false }, ambient: 0.3 },
    { type: "setView", position: [2.6, -2.2, -3.4], target: [0, 0.3, 0] },
    // Deliberately inside the content: a sun's place must not matter, only its direction.
    { type: "addLight", id: "sun", label: "Sun", kind: "directional", position: [0, 0.5, 0], rotation: [-50, 35, 0], color: "#ffffff", intensity: 1.4 },
  ];
  const of = (...files) => ({ ids: files, messages: [...setup, ...files.map(asset)] });
  const ellipsoids = of("plain-small.ply", "box.gltf");
  ellipsoids.messages.unshift({ type: "configure", splatMode: "ellipsoids" });
  // The same ball, squashed and turned, as splats and as ellipsoids: their shadows must agree.
  const placed = (splatMode) => {
    const scene = of("ball-small.ply", "floor.gltf");
    scene.messages.unshift({ type: "configure", splatMode });
    scene.messages.push({ type: "setTransform", id: "ball-small.ply", matrix: [1.06, -0.5, 0, 0.3, 0.75, 0.35, 0, 0.1, 0, 0, 0.8, -0.4, 0, 0, 0, 1] });
    return scene;
  };
  // Content that changes after it loaded: `steps` are played with live shadows, each captured.
  const dynamic = of("floor.gltf");
  dynamic.ids.push("seq");
  dynamic.messages.push({ type: "addGroup", id: "seq", label: "seq", grouping: "temporal",
    members: [0, 1, 2].map((i) => ({ ...asset(`frame${i}.ply`) })) });
  dynamic.steps = {
    frame0: { type: "setFrame", id: "seq", frame: 0 },
    frame2: { type: "setFrame", id: "seq", frame: 2 },
    hidden: { type: "setItemVisible", id: "seq", visible: false },
    shown: { type: "setItemVisible", id: "seq", visible: true },
    removed: { type: "removeItem", id: "seq" },
  };
  const relit = of("plain-big.ply", "box.gltf");
  relit.messages.push({ type: "setMaterial", id: "plain-big.ply", relight: true });
  return { dynamic, ellipsoids, relit, "splats-only": of("material-big.ply"), "cast-plain": of("ball-plain.ply", "floor.gltf"), "cast-material": of("ball-material.ply", "floor.gltf"),
    "placed-splats": placed("splatting"), "placed-ellipsoids": placed("ellipsoids"), mesh: of("room.gltf"), material: of("material-big.ply", "box.gltf"), plain: of("plain-big.ply", "box.gltf") };
}

/** The public demos (demo/src/examples.ts), their own lights replaced by one sun. */
const BUCKET = "https://storage.googleapis.com/3dview-examples-public";
const DEMOS = {
  bust: { sun: [-40, 40, 0] },
  helmet: { sun: [35, 215, 0] },
  sloth: { sun: [-50, 35, 0], floor: 0 },
  basketball: { sun: [-50, 35, 0], floor: 0.03, relight: true },
};
async function demoScene(name, baseUrl) {
  const { sun, floor, relight } = DEMOS[name];
  const manifest = `${BUCKET}/${name}/scene.json`;
  const at = (uri) => new URL(uri, manifest).href;
  const messages = (await (await fetch(manifest)).json()).sources
    .filter((m) => m.type !== "addLight" && m.type !== "physics" && m.type !== "setPlaying")
    .map((m) => JSON.parse(JSON.stringify(m), (key, value) => (key === "uri" || (key === "environment" && /\./.test(value)) ? at(value) : value)));
  const ids = messages.filter((m) => /^add/.test(m.type)).map((m) => m.id);
  messages.unshift({ type: "configure", preset: "presentation", ui: { panels: false, footer: false } });
  messages.push({ type: "configure", show: { studio: false, grid: false, lightMarkers: false }, ambient: 0.4 });
  messages.push({ type: "addLight", id: "sun", label: "Sun", kind: "directional", position: [0, 0, 0], rotation: sun, intensity: 2 });
  // A sequence joins the scene once fetched, and ignores what is sent before.
  const after = relight ? [{ type: "setMaterial", id: ids[0], relight: true }] : [];
  if (floor !== undefined) {
    ids.push("floor");
    messages.push({ type: "addAsset", id: "floor", label: "floor", asset: { uri: `${baseUrl}/fixtures/floor.gltf`, name: "floor.gltf" } });
    messages.push({ type: "setTransform", id: "floor", matrix: [1, 0, 0, 0, 0, 1, 0, floor - 1, 0, 0, 1, 0, 0, 0, 0, 1] });
  }
  return { ids, messages, after };
}

/** Runs in the page: the scene in an iframe, resolved once its items are loaded. */
const LOAD = `(src, messages, ids) => new Promise((resolve, reject) => {
  document.body.replaceChildren();
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:${WIDTH}px;height:${HEIGHT}px;border:0;display:block";
  const pending = new Set(ids);
  setTimeout(() => reject(new Error("load timeout: " + [...pending])), 120000);
  addEventListener("message", (e) => {
    if (e.source !== frame.contentWindow) return;
    if (e.data.type === "ready") messages.forEach((m) => frame.contentWindow.postMessage(m, "*"));
    if (e.data.type === "itemFailed") reject(new Error(e.data.message));
    if (e.data.type === "itemLoaded" && pending.delete(e.data.id) && !pending.size) {
      const up = () => frame.contentWindow.__shadowProbe ? resolve() : setTimeout(up, 50); // the GPU device
      up();
    }
  });
  frame.src = src;
  document.body.append(frame);
})`;

/** Runs in the page: the viewer's own capture (headless Chrome's screenshots miss a WebGPU canvas). */
const CAPTURE = `new Promise((resolve, reject) => {
  const frame = document.querySelector("iframe").contentWindow;
  const requestId = Math.random();
  addEventListener("message", (e) => {
    if (e.data.type === "captured" && e.data.requestId === requestId) e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.data);
  });
  frame.postMessage({ type: "capture", requestId, scale: 1, transparent: false }, "*");
})`;

const quantile = (xs, q) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length * q)];

const opts = { gpu: "webgpu,webgpu-gl", only: "mesh,ellipsoids,material,plain", count: "1000000", sizes: "2048", frames: "300", query: "", out: path.join(os.tmpdir(), "3dview-shadow-probe") };
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i].replace(/^--/, "");
  if (!(key in opts)) throw new Error(`Unknown option: ${process.argv[i]}`);
  opts[key] = process.argv[i + 1];
}
fs.mkdirSync(opts.out, { recursive: true });

const FLOOR = [[0, 1.05, 0], [2, 0.05, 2], [0.75, 0.75, 0.75]];
const only = opts.only.split(",");
const gltf = (boxes) => ({ body: makeBoxesGltf(boxes), type: "model/gltf+json" });
const ply = (material, count = Number(opts.count), ground = true, shift = 0) => ({ body: makeScenePly(count, material, ground, shift), type: "application/octet-stream" });
const fixtures = [
  ["/fixtures/room.gltf", gltf([FLOOR, [[0, 0.6, 0], [0.4, 0.4, 0.4], [0.85, 0.45, 0.3]], [[0, -0.3, 0], [0.15, 0.15, 0.8], [0.3, 0.5, 0.85]]])],
  ["/fixtures/box.gltf", gltf([[[1.1, 0.6, 0], [0.25, 0.4, 0.25], [0.3, 0.5, 0.85]]])],
  ["/fixtures/plain-small.ply", ply(false, 20000)],
  ["/fixtures/ball-small.ply", ply(false, 20000, false)],
  ...[0, -0.5, -1].map((shift, i) => [`/fixtures/frame${i}.ply`, ply(false, 20000, false, shift)]),
  ["/fixtures/floor.gltf", gltf([FLOOR])],
  ...(only.includes("cast-plain") ? [["/fixtures/ball-plain.ply", ply(false, Number(opts.count), false)]] : []),
  ...(only.includes("cast-material") ? [["/fixtures/ball-material.ply", ply(true, Number(opts.count), false)]] : []),
  ...(only.includes("material") || only.includes("splats-only") ? [["/fixtures/material-big.ply", ply(true)]] : []),
  ...(only.includes("plain") || only.includes("relit") ? [["/fixtures/plain-big.ply", ply(false)]] : []),
];

const { server, baseUrl } = await startServer(path.join(ROOT, "demo"), fixtures);
let failed = false;
try {
  for (const gpu of opts.gpu.split(",")) {
    const chrome = await launchChrome(gpu, ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=vulkan", "--ignore-gpu-blocklist"]);
    const evaluate = async (expression) => {
      const r = await chrome.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    try {
      await chrome.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
      await chrome.send("Page.navigate", { url: `${baseUrl}/harness.html` });
      await new Promise((r) => setTimeout(r, 300));
      for (const name of only) {
        const { ids, messages, steps, after = [] } = name in DEMOS ? await demoScene(name, baseUrl) : scenes(baseUrl)[name];
        await evaluate(`(${LOAD})(${JSON.stringify(`${baseUrl}/embed.html?gpu=${gpu}&shadows=0&${opts.query}`)}, ${JSON.stringify(messages)}, ${JSON.stringify(ids)})`);
        for (const m of after) await evaluate(`document.querySelector("iframe").contentWindow.postMessage(${JSON.stringify(m)}, "*")`);
        if (steps) {
          await evaluate(`document.querySelector("iframe").contentWindow.__shadowProbe("live", 2048, 1)`);
          for (const [step, message] of Object.entries(steps)) {
            await evaluate(`document.querySelector("iframe").contentWindow.postMessage(${JSON.stringify(message)}, "*")`);
            await new Promise((r) => setTimeout(r, 500));
            const png = await evaluate(CAPTURE);
            fs.writeFileSync(path.join(opts.out, `${name}-${step}-${gpu}.png`), Buffer.from(png.split(",")[1], "base64"));
          }
          continue;
        }
        const runs = [["off", 2048], ...opts.sizes.split(",").flatMap((s) => [["live", Number(s)], ["cached", Number(s)]])];
        // Round-robin: the GPU's clocks drift by more than a shadow costs, so modes timed one
        // after another are not comparable. The spread of the rounds' medians is the noise.
        const ROUNDS = 6;
        const rounds = runs.map(() => []);
        let info;
        for (let round = 0; round < ROUNDS; round++) {
          for (const [i, [mode, size]] of runs.entries()) {
            info = await evaluate(`document.querySelector("iframe").contentWindow.__shadowProbe("${mode}", ${size}, ${Math.ceil(Number(opts.frames) / ROUNDS)})`);
            rounds[i].push(info.times);
            if (round === 0) {
              const png = await evaluate(CAPTURE);
              fs.writeFileSync(path.join(opts.out, `${name}-${info.backend}-${mode}-${size}.png`), Buffer.from(png.split(",")[1], "base64"));
            }
          }
        }
        console.log(`\n${name} — ${info.backend}, ${info.adapter}`);
        const base = quantile(rounds[0].flat(), 0.5);
        for (const [i, [mode, size]] of runs.entries()) {
          const median = quantile(rounds[i].flat(), 0.5);
          const medians = rounds[i].map((t) => quantile(t, 0.5));
          console.log(`  ${mode.padEnd(6)} ${i ? size : "    "}  median ${median.toFixed(2)} ms  rounds ${Math.min(...medians).toFixed(2)}-${Math.max(...medians).toFixed(2)}  ${i ? `${(median - base).toFixed(2)} vs off` : ""}`);
        }
      }
      if (chrome.consoleErrors.length) {
        failed = true;
        console.error(`console errors (${gpu}):\n  ${[...new Set(chrome.consoleErrors)].join("\n  ")}`);
      }
    } finally {
      await chrome.close();
    }
  }
} finally {
  server.close();
}
console.log(`\nscreenshots: ${opts.out}`);
process.exit(failed ? 1 : 0);
