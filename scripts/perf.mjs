#!/usr/bin/env node
// How fast the gallery's examples open and are drawn, on the machine's GPU, with a processor made slower: what a release is not
// to make worse. Needs the build, a Chrome with WebGPU, and the network once per example's files, which are then kept.
//
//   node scripts/perf.mjs [--only sloth,bust] [--slow 4]     measure, and compare with what was recorded on this machine
//   node scripts/perf.mjs --record                           measure, and record it
//
// Times depend on the machine, so what is recorded stays on it, in ~/.cache/3dview-perf. The numbers compared are the
// processor's (a frame's work, not frames a second), but anything else that uses the machine makes them worse: nothing should.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { HARDWARE_WEBGPU, launchChrome } from "./chrome.mjs";

const DEMO = path.resolve(import.meta.dirname, "../demo");
const CACHE = path.join(os.homedir(), ".cache/3dview-perf");
const BUCKET = "https://storage.googleapis.com/3dview-examples-public/";
const TYPES = { ".js": "text/javascript", ".html": "text/html", ".json": "application/json" };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What is compared: worse is more than `times` as much, and at least `more` more. */
const COMPARED = { opens: { times: 1.4, more: 300 }, longest: { times: 1.5, more: 300 }, playing: { times: 1.4, more: 1 }, turning: { times: 1.4, more: 1 }, still: { times: 2, more: 1 } };

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const slow = Number(option("--slow") ?? 4);

const examples = new Map([...fs.readFileSync(path.join(DEMO, "src/examples.ts"), "utf8")
  .matchAll(/id: "(\w+)"[\s\S]*?manifest: `\$\{BUCKET\}\/([^`]+)`/g)].map((m) => [m[1], m[2]]));
const only = option("--only")?.split(",") ?? [...examples.keys()];
for (const id of only) if (!examples.has(id)) throw new Error(`No example "${id}": ${[...examples.keys()].join(", ")}`);

/** The page that has embed.html in a frame, as embed.html tells only a parent what it does; and notes that, and each long task. */
const PAGE = `<!DOCTYPE html><style>*{margin:0;border:0}iframe{width:100vw;height:100vh;display:block}</style><iframe></iframe>
<script>document.querySelector("iframe").src = location.hash.slice(1)</script>`;
const NOTES = `
  window.events = [];
  window.longest = window.drawn = 0;
  addEventListener("message", (e) => e.data?.type && events.push([e.data.type, performance.now(), e.data.id]));
  new PerformanceObserver((list) => list.getEntries().forEach((e) => (longest = Math.max(longest, e.duration)))).observe({ type: "longtask", buffered: true });
  requestAnimationFrame(function next() { drawn++; requestAnimationFrame(next); });`;

const server = http.createServer(async (request, response) => {
  const name = path.posix.normalize(decodeURIComponent(new URL(request.url, "http://x").pathname));
  const send = (body, type) => response.writeHead(200, { "content-type": type ?? "application/octet-stream", "content-length": body.length }).end(body);
  if (name === "/page") return send(Buffer.from(PAGE), "text/html");
  let file = [path.join(DEMO, name), path.join(DEMO, "dist", name)].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  if (name.startsWith("/files/")) {
    file = path.join(CACHE, name);
    if (!fs.existsSync(file)) {
      const answer = await fetch(BUCKET + name.slice("/files/".length)).catch(() => undefined);
      if (!answer?.ok) return response.writeHead(404).end();
      const body = Buffer.from(await answer.arrayBuffer());
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    }
  }
  if (!file) return response.writeHead(404).end();
  send(fs.readFileSync(file), TYPES[path.extname(file)]);
}).listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function measure(id) {
  const chrome = await launchChrome({ width: 1920, height: 1080, args: [...HARDWARE_WEBGPU, "--disable-gpu-vsync", "--disable-frame-rate-limit"] });
  try {
    const run = async (expression) => (await chrome.send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
    const mouse = (type, x, buttons) => chrome.send("Input.dispatchMouseEvent", { type, x, y: 400, button: "left", buttons, clickCount: 1 });
    await chrome.send("Performance.enable");
    await chrome.send("Page.enable");
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: NOTES });
    await chrome.send("Emulation.setCPUThrottlingRate", { rate: slow });
    await chrome.send("Page.navigate", { url: `${base}/page#/embed.html?manifest=${base}/files/${examples.get(id)}` });

    // Open once every item that the scene names is in: a group is told of only when all its files are read.
    const { sources } = await (await fetch(`${base}/files/${examples.get(id)}`)).json();
    const named = sources.filter((m) => /^(add|loadColmap)/.test(m.type)).map((m) => m.id);
    const deadline = Date.now() + 60_000;
    let events = [];
    const loaded = () => events.filter(([type]) => type === "itemLoaded");
    while (!named.every((item) => loaded().some(([, , of]) => of === item))) {
      if (events.some(([type]) => type === "itemFailed")) throw new Error(`${id}: an item failed to load`);
      if (Date.now() > deadline) throw new Error(`${id}: not open after a minute`);
      await sleep(100);
      events = (await run("window.events")) ?? [];
    }
    await sleep(500 * slow); // its first pictures, and the shaders for them

    /** The processor's time per frame, in ms, and frames a second, while `doing`. */
    const during = async (doing) => {
      const read = async () => {
        const { metrics } = await chrome.send("Performance.getMetrics");
        return { busy: metrics.find((m) => m.name === "TaskDuration").value, drawn: await run("drawn"), at: performance.now() };
      };
      const before = await read();
      await doing();
      const after = await read(), drawn = Math.max(after.drawn - before.drawn, 1);
      return { ms: (1000 * (after.busy - before.busy)) / drawn, fps: (1000 * drawn) / (after.at - before.at) };
    };
    const playing = await during(() => sleep(2500));
    for (const type of ["timeline", "physics"]) await run(`frames[0].postMessage({ type: "${type}", action: "pause" }, "*")`);
    await sleep(500);
    const still = await during(() => sleep(800));
    const turning = await during(async () => {
      await mouse("mousePressed", 700, 1);
      for (let i = 1; i <= 50; i++) {
        await mouse("mouseMoved", 700 + 5 * i, 1);
        await sleep(35);
      }
      await mouse("mouseReleased", 950, 0);
    });
    // What the GPU refuses is only told of: a part of the picture is then missing.
    if (chrome.consoleErrors.length > 0) throw new Error(`${id}: ${chrome.consoleErrors[0]}`);
    return {
      opens: Math.max(...loaded().map(([, at]) => at)), longest: await run("Math.max(longest, frames[0].longest)"),
      playing: playing.ms, turning: turning.ms, still: still.ms, fps: [playing.fps, turning.fps],
    };
  } finally {
    await chrome.close();
  }
}

/** How busy the GPU is with something else, in percent, where nvidia-smi can say. */
function gpuLoad() {
  try {
    return Number(execFileSync("nvidia-smi", ["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"], { stdio: ["ignore", "pipe", "ignore"] }).toString().split("\n")[0]);
  } catch {
    return 0;
  }
}

const recordFile = path.join(CACHE, `recorded-${slow}x.json`);
const recorded = fs.existsSync(recordFile) ? JSON.parse(fs.readFileSync(recordFile, "utf8")) : {};
if (gpuLoad() > 20) console.log(`The GPU is ${gpuLoad()}% busy with something else: these numbers are not to be trusted.`);
const ms = (value) => (value < 10 ? value.toFixed(1) : String(Math.round(value)));
console.log(`processor ${slow}x slower; ms: until open, longest pause, per frame playing / turning / still`);
let worse = 0;
try {
  for (const id of only) {
    const now = await measure(id), was = recorded[id];
    const cells = Object.entries(COMPARED).map(([key, { times, more }]) => {
      const bad = was && now[key] > times * was[key] && now[key] > was[key] + more;
      if (bad) worse++;
      return `${key} ${ms(now[key])}${was ? ` (${ms(was[key])})${bad ? " WORSE" : ""}` : ""}`;
    });
    console.log(`${id}: ${cells.join(", ")}; fps ${now.fps.map(Math.round).join(" / ")}`);
    if (args.includes("--record")) recorded[id] = now;
  }
} finally {
  server.close();
}
if (args.includes("--record")) {
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(recordFile, JSON.stringify(recorded, null, 1));
  console.log(`recorded in ${recordFile}`);
} else if (worse > 0) {
  console.log(`${worse} worse than recorded (in brackets)`);
  process.exitCode = 1;
}
