#!/usr/bin/env node
// Render a scene to a picture or a video from the command line, without a window, so that figures can be made again
// when their data changes. Its guide is docs/render.md.
//
// What draws is the viewer that web pages embed (demo/embed.html: `npm run build` first), in a headless Chrome, spoken
// to by its public messages (docs/embedding.md).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SOFTWARE_GL, launchChrome } from "./chrome.mjs";

const HELP = `Render a scene to a picture or a video.

  node scripts/render.mjs <scene.json | files… | folder> -o <out.png | out.mp4 | out.webm>
  node scripts/render.mjs <scene.json | files… | folder> --report

  --report               no picture: say what is in each item, where it is, and what is wrong with it: nothing in it,
                         NaN, inside out, far off, not to be loaded. With -o <out.json>: all of it, photos too

  -o, --output <file>    .png: a picture. .mp4, .webm: a video of the scene's timeline, or with --turntable or --cameras
      --camera <id>      the camera of the scene that it is taken or filmed with; the view.
                         <reconstruction>/<image's name>: the camera of that photo
      --camera all       a picture with each of them: -o is then a folder, and they are its <id>.png
      --size <WxH>       in pixels; the camera's, or 1280x720, a video 1920x1080
      --scale <n>        a picture at n times --size, with all in it as large as before; 1
      --samples <n>      a picture, or each frame of the timeline, as the mean of n drawings: smoother; 1, or with a
                         camera that blurs 64, a video 16
      --transparent      a picture without its background
      --background <css> the background's color
      --view <px,py,pz,tx,ty,tz>  the camera's position and the point it looks at, in the scene's frame
      --frame <ids>      place the view, or --camera, so that these items (a,b; or all) just fill the picture
      --from <x,y,z>     and from which side: the direction from them to it. 0,0,-1: the front; 0,-1,0: above
      --time <s>         where in the timeline a picture is taken, in seconds; 0
      --fps <n>          a video's frames per second; 30
      --turntable <s>    a video, this long, of one turn about the scene, or the items of --frame
      --cameras <id>     a video flying through the cameras of this COLMAP reconstruction, at --scale times their images
      --y-up             the files have y up, as most .glb and .obj do; else they are taken as COLMAP's: y down
      --root <folder>    the folder the scene may read files from; its own
      --gpu              draw on the GPU: faster, but not the same to the last bit on every machine
      --timeout <s>      give up after this long without a sign of progress; 300

Files that are no scene.json are one scene together, each an item called as its file. A folder is a COLMAP
reconstruction, with its images if they are there. If anything cannot be loaded, it says what, writes nothing and
exits with 1.`;

/** What is wrong with the command or the scene: said without a stack trace. */
class Problem extends Error {}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VIEWER = path.join(ROOT, "demo");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };

function readArguments() {
  // A value that starts with a minus is an option to parseArgs, unless it is joined to its own.
  const args = process.argv.slice(2);
  for (const name of ["--view", "--from"]) {
    const at = args.indexOf(name);
    if (at >= 0 && at + 1 < args.length) args.splice(at, 2, `${name}=${args[at + 1]}`);
  }
  const text = { type: "string" }, flag = { type: "boolean" };
  let parsed;
  try {
    parsed = parseArgs({
      args, allowPositionals: true,
      options: {
        output: { type: "string", short: "o" }, size: text, scale: text, samples: text, transparent: flag, background: text, view: text,
        time: text, fps: text, camera: text, cameras: text, frame: text, from: text, turntable: text, "y-up": flag, root: text, gpu: flag, report: flag, timeout: text, help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    throw new Problem(err.message);
  }
  const { values, positionals: inputs } = parsed;
  if (values.help) return null;
  if (inputs.length === 0) throw new Problem("Which scene? (--help)");
  if (values.report) {
    if (values.output && !/\.json$/i.test(values.output)) throw new Problem(`--report goes to a .json, not ${values.output}`);
    const { root, gpu, output, timeout = "300", "y-up": yUp } = values; // the rest is of pictures
    return { report: true, inputs, root, gpu, output, yUp, timeout: Number(timeout) || 300 };
  }
  if (!values.output) throw new Problem("Where to? (-o out.png)");
  const extension = path.extname(values.output).toLowerCase().slice(1);
  const all = values.camera === "all" && !["png", "mp4", "webm"].includes(extension), kind = all ? "png" : extension;
  if (!["png", "mp4", "webm"].includes(kind)) throw new Problem(`-o is a .png, .mp4 or .webm, not ${values.output}`);
  const video = kind !== "png";
  const numbers = (name, pattern, like) => {
    if (values[name] === undefined) return undefined;
    const all = values[name].split(/[x,]/).map(Number);
    if (!pattern.test(values[name]) || !all.every(Number.isFinite)) throw new Problem(`--${name} is like ${like}, not ${values[name]}`);
    return all;
  };
  const positive = (name, like) => {
    const value = numbers(name, /^[\d.]+$/, like)?.[0];
    if (value === 0) throw new Problem(`--${name} is more than 0`);
    return value;
  };
  const options = {
    ...values, inputs, kind, video, all,
    size: numbers("size", /^[1-9]\d*x[1-9]\d*$/, "1280x720") ?? (values.camera !== undefined ? undefined : video ? [1920, 1080] : [1280, 720]),
    view: numbers("view", /^[^,]+(,[^,]+){5}$/, "0,-1,-4,0,0,0"),
    from: numbers("from", /^[^,]+(,[^,]+){2}$/, "0,0,-1"), turntable: positive("turntable", "6"), yUp: values["y-up"],
    time: numbers("time", /^[\d.]+$/, "2.5")?.[0],
    scale: positive("scale", "2"), samples: positive("samples", "64"), fps: positive("fps", "30"), timeout: positive("timeout", "300") ?? 300,
  };
  const pictures = ["transparent", "time"], videos = ["fps", "cameras", "turntable"];
  for (const name of video ? pictures : videos) {
    if (values[name] !== undefined) throw new Problem(`--${name} is for a ${video ? "picture" : "video"}`);
  }
  for (const name of ["view", "cameras"]) {
    if (values.camera !== undefined && values[name] !== undefined) throw new Problem(`--camera or --${name}, not both`);
  }
  for (const [a, ...others] of [["view", "frame", "from", "turntable"], ["cameras", "frame", "from", "turntable"], ["turntable", "camera"]]) {
    const b = values[a] !== undefined && others.find((name) => values[name] !== undefined);
    if (b) throw new Problem(`--${a} or --${b}, not both`);
  }
  if (all && (values.frame ?? values.from) !== undefined) throw new Problem("--frame is for one camera, not --camera all");
  if (video && values.cameras !== undefined && values.size) throw new Problem("--cameras has the size of their images: --scale, not --size");
  if (values.cameras !== undefined && values.samples) throw new Problem("--samples is for a picture or the timeline's video");
  if (video && values.cameras === undefined && values.scale) throw new Problem("A timeline's video has --size, not --scale");
  return options;
}

/** The scene as manifest messages, the folder its files may come from, and the file its paths are relative to. */
function readScene({ inputs, root, view, background, yUp }) {
  const files = inputs.map((file) => path.resolve(file));
  const folders = files.filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isDirectory());
  if (folders.length > 0 && files.length > 1) throw new Problem("One folder, by itself");
  for (const [i, file] of folders.length > 0 ? [] : files.entries()) {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Problem(`No such file: ${inputs[i]}`);
  }
  let base = files[0], sources;
  if (folders.length > 0) [base, sources] = [path.join(base, "scene.json"), [NO_HELPERS, colmapIn(base)]];
  else if (/\.zip$/i.test(base)) throw new Problem(`Unzip ${inputs[0]} first, and give the scene.json in it`);
  else if (base.toLowerCase().endsWith(".json")) {
    if (yUp) throw new Problem('--y-up is for files; in a scene.json it is { "type": "configure", "upright": false }');
    if (files.length > 1) throw new Problem("One scene.json at a time");
    try {
      ({ sources } = JSON.parse(fs.readFileSync(base, "utf8")));
    } catch (err) {
      throw new Problem(`${inputs[0]} is not valid JSON: ${err.message}`);
    }
    if (!Array.isArray(sources)) throw new Problem(`${inputs[0]} is no scene: it has no "sources"`);
  } else {
    let folder = path.dirname(files[0]);
    while (!files.every((file) => isIn(file, folder))) folder = path.dirname(folder);
    base = path.join(folder, "scene.json");
    const names = files.map((file) => path.parse(file).name), ids = [];
    names.forEach((name, i) => {
      let id = name;
      for (let n = i + 1; ids.includes(id) || (id !== name && names.includes(id)); n++) id = `${name}-${n}`;
      ids.push(id);
    });
    sources = [NO_HELPERS, ...files.map((file, i) => ({
      type: "addAsset", id: ids[i], label: path.basename(file),
      asset: { uri: toUrl(path.relative(folder, file)), name: path.basename(file) },
    }))];
  }
  if (yUp) sources.push({ type: "configure", upright: false });
  root = root ? path.resolve(root) : path.dirname(base);
  if (!isIn(base, root)) throw new Problem(`${base} is not in --root ${root}`);
  if (background) sources.push({ type: "configure", background });
  if (view) sources.push({ type: "setView", position: view.slice(0, 3), target: view.slice(3) });
  return { sources, root, base };
}

const NO_HELPERS = { type: "configure", show: { grid: false, axes: false, box: false } };

/** The COLMAP reconstruction in a folder, as a message whose paths are relative to it. */
function colmapIn(folder) {
  const inside = (dir) => (fs.existsSync(path.join(folder, dir)) ? fs.readdirSync(path.join(folder, dir), { withFileTypes: true }) : [])
    .filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  const has = (dir, format) => ["cameras", "images", "points3D"].every((stem) => fs.existsSync(path.join(folder, dir, `${stem}.${format}`)));
  const models = [...new Set([".", ...inside("."), ...inside("sparse")])].filter((dir) => has(dir, "bin") || has(dir, "txt"));
  if (models.length === 0) throw new Problem(`No COLMAP reconstruction in ${folder}: cameras, images and points3D, .bin or .txt, there or in sparse/0`);
  if (models.length > 1) throw new Problem(`Several reconstructions in ${folder}: name one of ${models.join(", ")}`);
  const [model] = models, format = has(model, "bin") ? "bin" : "txt", file = (stem) => toUrl(path.join(model, `${stem}.${format}`));
  const images = ["images", path.join(model, "images")].find((dir) => fs.existsSync(path.join(folder, dir)));
  const name = path.basename(folder);
  return {
    type: "loadColmap", id: name, label: name, format, urls: { cameras: file("cameras"), images: file("images"), points3d: file("points3D") },
    ...(images && { imageBaseUrl: `${toUrl(images)}/` }),
  };
}

const isIn = (file, folder) => file === folder || !/^\.\.([/\\]|$)/.test(path.relative(folder, file)) && !path.isAbsolute(path.relative(folder, file));
const toUrl = (relative) => relative.split(path.sep).map(encodeURIComponent).join("/");

/** A URL's path as a file's; one with a bare % is taken as it is. */
const decode = (url) => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};

/** Serve the viewer at /, and under /files/ the scene (as `sources` have it) and its folder; and take what was rendered
 *  at /result. `missing` collects the files asked for that are not there. */
async function serve({ sources, root, base }, missing) {
  const results = [];
  const scene = `/files/${toUrl(path.relative(root, base))}`;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost").pathname;
    const send = (type, body) => res.writeHead(200, { "Content-Type": type }).end(body);
    if (req.method === "POST" && url === "/result") {
      const parts = [];
      req.on("data", (part) => parts.push(part)).on("end", () => {
        results.push(Buffer.concat(parts));
        res.end();
      });
      return;
    }
    if (url === "/page.html") return send("text/html; charset=utf-8", PAGE);
    if (url === scene) return send("application/json", JSON.stringify({ version: 2, sources }));
    let folder = VIEWER, name = decode(url);
    if (name.startsWith("/files/")) [folder, name] = [root, name.slice("/files".length)];
    const file = path.join(folder, name);
    if (!isIn(file, folder) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      if (folder === root) missing.push(name.slice(1));
      return res.writeHead(404).end();
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Content-Length": fs.statSync(file).size });
    fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, results, url: `http://127.0.0.1:${server.address().port}`, scene };
}

/** The page around the viewer. `say` sends it a message, `ask` waits for the reply, `events` are what it said. */
const PAGE = `<!doctype html><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block;overflow:hidden}</style>
<script>
const events = [], waiting = new Map();
let asked = 0, error = "", progress = null;
addEventListener("message", ({ data }) => {
  if (data.type === "videoProgress") return void (progress = data);
  if (data.type === "told") return void (error ||= data.text);
  if (waiting.has(data.requestId)) waiting.get(data.requestId)(data);
  else events.push(data);
});
const viewer = () => document.querySelector("iframe").contentWindow;
const say = (message) => viewer().postMessage(message, "*");
const ask = (message) => new Promise((resolve) => {
  waiting.set(++asked, resolve);
  say({ ...message, requestId: asked });
});
const start = (scene) => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  frame.src = "/embed.html?gpu=webgpu-gl&manifest=" + encodeURIComponent(scene);
  // What fails and is no item (the scene itself, a head's texture) is only told to the person looking.
  const look = () => {
    const text = frame.contentDocument.querySelector("#status")?.textContent ?? "";
    // By a message, so that it comes after the itemFailed that it may be of.
    if (/^Error: /.test(text)) postMessage({ type: "told", text: text.replace(/^Error: (embed\\.html: )?|✕$/g, "") }, "*");
  };
  frame.onload = () => {
    look();
    new MutationObserver(look).observe(frame.contentDocument.body, { subtree: true, childList: true, characterData: true });
  };
};
const still = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pixels = async (data) => {
  const image = await createImageBitmap(await (await fetch(data)).blob());
  const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height).data;
};
/** Whether two pictures are the same; on a GPU but for the last bit of a pixel, which may never keep still. */
const same = async (a, b, gpu) => {
  if (a === b || !a || !gpu) return a === b;
  const [p, q] = await Promise.all([pixels(a), pixels(b)]);
  return p.every((v, i) => Math.abs(v - q[i]) <= 1);
};
/** The picture, once two in a row are the same: splats are sorted, and images come in, after an item has loaded. */
const picture = async (capture, gpu) => {
  for (let last; ; await still(150)) {
    const reply = await ask({ type: "capture", ...capture });
    if (reply.error || await same(last, reply.data, gpu)) return reply;
    last = reply.data;
  }
};
const deliver = async ({ data, error, extension }) => {
  if (!error) await fetch("/result", { method: "POST", body: await (await fetch(data)).blob() });
  return { error, extension };
};
</script><body>`;

/** What to stop, however it ends. */
let stop = async () => {};

const ADDS = /^(add[A-Z]|loadColmap$)/;

async function render(options) {
  const scene = readScene(options);
  if (!fs.existsSync(path.join(VIEWER, "dist/webview.js"))) throw new Problem("The viewer is not built: npm install && npm run build");
  const missing = [];
  const { server, results, url, scene: sceneUrl } = await serve(scene, missing);
  const [width, height] = options.size ?? [1280, 720]; // the window's
  const starting = launchChrome({
    width, height, noSandbox: process.getuid?.() === 0 || !!process.env.CI,
    args: options.gpu ? ["--use-gl=angle", "--ignore-gpu-blocklist"] : SOFTWARE_GL,
  });
  stop = async () => {
    await (await starting.catch(() => undefined))?.close();
    server.close();
  };
  const chrome = await starting;
  const run = async (expression) => {
    const { result: value, exceptionDetails: wrong } = await chrome.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (wrong) throw new Error(wrong.exception?.description ?? wrong.text);
    return value.value;
  };
  const call = (name, ...values) => run(`${name}(${values.map((v) => JSON.stringify(v)).join(",")})`);

  const requests = new Set(); // of files under way; not a worker's own script (blob:), whose end is never told
  chrome.on("Network.requestWillBeSent", ({ requestId, request }) => void (request.url.startsWith("blob:") || requests.add(requestId)));
  for (const end of ["Network.loadingFinished", "Network.loadingFailed"]) chrome.on(end, ({ requestId }) => void requests.delete(requestId));
  await chrome.send("Network.enable");
  await chrome.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await chrome.send("Page.navigate", { url: `${url}/page.html` });
  while (!(await run("document.readyState === 'complete' && typeof start === 'function'"))) await sleep(50);
  await call("start", url + sceneUrl);

  const plain = (text) => text.replaceAll(`${url}/files/`, "").replaceAll(`${url}/`, "../");
  const hint = `(Files are read from ${scene.root}; --root changes that.)`;
  const failed = await loaded(run, scene.sources.filter((m) => ADDS.test(m.type)).map((m) => m.id), () => requests.size, options.report).catch((err) => {
    if (!(err instanceof Problem)) throw err;
    const text = plain(err.message);
    throw new Problem(missing.length > 0 || text !== err.message ? `${text}\n${hint}` : text);
  });
  if (missing.length > 0 && failed.length === 0) console.error(`Not found, so left out: ${missing.join(", ")}\n${hint}`); // no item failed for want of them

  const { items } = await call("ask", { type: "getReport" });
  if (options.report) return report(items, failed.map((e) => ({ ...e, message: plain(e.message) })), options);
  for (const { id, label, problems } of items) {
    for (const { kind, message } of problems) if (["empty", "notFinite"].includes(kind)) console.error(`${id} (${label}): ${message}`);
  }
  const { frame, from, turntable, camera: placed } = options;
  if (turntable) {
    const keys = [{ t: 0, value: 0, ease: "linear" }, { t: turntable, value: 360 }];
    await call("say", { type: "setTimeline", timeline: { duration: turntable, tracks: [{ property: "cameraOrbit", keys }] } });
  }
  if (frame ?? from ?? turntable) {
    const known = items.map((i) => i.id), ids = !frame || frame === "all" ? undefined : frame.split(",").map((id) => id.trim());
    const unknown = ids?.find((id) => !known.includes(id));
    if (unknown !== undefined) throw new Problem(`--frame: no item "${unknown}" (${known.join(", ")})`);
    if (placed !== undefined && items.find((i) => i.id === placed)?.type !== "camera") throw new Problem(`--frame: "${placed}" is no camera of the scene that can be moved`);
    await call("say", { type: "frameItems", items: ids, camera: placed, from, turn: !!turntable });
  }
  const state = (await call("ask", { type: "getState" })).state;
  if (options.view && state.timeline?.view === "camera") { // which is where that camera is, with its lens
    await call("say", { type: "timeline", view: "free" });
    await call("say", { type: "configure", camera: state.config.camera });
    await call("say", scene.sources.findLast((m) => m.type === "setView"));
  }
  await toStart(call, state, scene.sources, options);
  const take = async (expression) => {
    const { error, extension } = await run(`(async () => deliver(await ${expression}))()`);
    if (error) throw new Problem(error);
    return { data: results.pop(), extension };
  };
  const { output, kind } = options;
  if (options.all) {
    const ids = camerasOf(state);
    if (ids.length === 0) throw new Problem("--camera all: the scene has no camera");
    const files = ids.map((id) => `${id.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^\.+/, "") || "camera"}.png`);
    const twice = files.find((file, i) => files.findIndex((f) => f.toLowerCase() === file.toLowerCase()) !== i);
    if (twice) throw new Problem(`Two cameras would both be ${twice}: give them other ids`);
    fs.mkdirSync(path.resolve(output), { recursive: true });
    for (const [i, camera] of ids.entries()) {
      const file = path.join(output, files[i]);
      fs.writeFileSync(file, (await take(picture({ ...options, camera }, state))).data);
      console.log(file);
    }
    return;
  }
  const watching = options.video && setInterval(() => run("progress && [progress.frame, progress.frames]").then(tellProgress, () => {}), 1000);
  const { data, extension } = await take(options.video ? video(options, state) : picture(options, state));
  clearInterval(watching);
  const file = extension && extension !== kind ? output.replace(/\.\w+$/, `.${extension}`) : output;
  if (file !== output) console.error(`This Chrome makes no .${kind}, so it is a .${extension}`);
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, data);
  console.log(file);
}

/** When there last was progress, how far the video was then, and when that was last said. */
let alive = Date.now(), made = 0, told = Date.now();
function tellProgress(progress) {
  if (!progress || progress[0] === made) return;
  [made, alive] = [progress[0], Date.now()];
  if (alive - told < 10_000) return;
  told = alive;
  console.error(`frame ${made} of ${progress[1]}`);
}

/** Say what is in the scene, or write it to `file`; `failed`: what could not be loaded, as events. */
function report(items, failed, { output: file, yUp }) {
  if (file) {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ items, failed: failed.map(({ id, message }) => ({ id, message })) }, null, 1));
    return console.log(file);
  }
  const at = (v) => `(${v.map((x) => Number(x.toPrecision(4))).join(", ")})`;
  console.log(`Boxes are in the scene's frame, where ${yUp ? "+y" : "-y"} is up.`);
  for (const { id, label, type, visible, parent, bounds, contents, problems } of items) {
    const counts = Object.entries(contents).map(([what, n]) => `${n} ${what}`);
    const box = bounds && `from ${at(bounds.min)} to ${at(bounds.max)}, size ${at(bounds.max.map((x, i) => x - bounds.min[i]))}`;
    console.log([`${id}${label === id ? "" : ` "${label}"`}: ${type}`, ...counts, parent && `attached to ${parent}`, !visible && "hidden", box].filter(Boolean).join(", "));
    for (const { kind, message } of problems) console.log(`  ! ${kind}: ${message}`);
  }
  for (const { id, message } of failed) console.log(`${id}\n  ! not loaded: ${message}`);
}

/** Wait for every item, and for the files that no item waits for (a camera's image); a Problem if one fails, but when
 *  they are `reported`: then it gives those that did. */
async function loaded(run, ids, requests, reported) {
  for (let quiet = 0; ; await sleep(100)) {
    const { events, error } = JSON.parse(await run("JSON.stringify({ events, error })"));
    const failed = events.filter((e) => e.type === "itemFailed");
    if (failed.length > 0 && !reported) throw new Problem(failed.map((e) => `${e.id}: ${e.message}`).join("\n"));
    if (error && !failed.length) throw new Problem(error);
    const done = new Set(events.filter((e) => e.type === "itemLoaded" || e.type === "itemFailed").map((e) => e.id));
    quiet = events.some((e) => e.type === "ready") && ids.every((id) => done.has(id)) && requests() <= 0 ? quiet + 1 : 0;
    if (quiet === 3) return failed;
  }
}

/** All that moves by itself where the scene has it start, and in a picture still, so that a scene gives the same each time. */
async function toStart(call, state, sources, { video, time }) {
  if (time !== undefined && !state.timeline) throw new Problem("--time: the scene has no timeline");
  if (state.timeline) await call("say", { type: "timeline", action: "pause", time: time ?? sources.findLast((m) => m.type === "timeline" && m.time !== undefined)?.time ?? 0 });
  if (state.physics?.running) {
    await call("say", { type: "physics", action: "restoreAll" });
    await call("say", { type: "physics", action: "pause" });
  }
  for (const { id } of state.items.filter((item) => item.playing)) {
    await call("say", { type: "setPlaying", id, playing: false });
    await call("say", { type: "setFrame", id, frame: sources.findLast((m) => m.type === "setFrame" && m.id === id)?.frame ?? 0 });
    if (video) await call("say", { type: "setPlaying", id, playing: true });
  }
}

function picture({ camera, size, scale = 1, samples, transparent = false, gpu = false }, state) {
  if (camera === undefined) return `picture(${JSON.stringify({ scale, samples, transparent })}, ${gpu})`;
  return `picture(${JSON.stringify({ camera: knownCamera(camera, state), width: size?.[0], height: size?.[1], scale, samples, transparent })}, ${gpu})`;
}

const camerasOf = (state) => state.items.filter((i) => i.type === "camera").map((i) => i.id);

/** A camera as the viewer's messages name it: an item's id, or a photo of a reconstruction. */
function knownCamera(id, state) {
  const ids = camerasOf(state);
  if (ids.includes(id)) return id;
  const models = state.items.filter((i) => ["reconstruction", "sequence"].includes(i.type) && id.startsWith(`${i.id}/`));
  const model = models.sort((a, b) => b.id.length - a.id.length)[0]; // ids may hold a / too
  if (model) return { item: model.id, image: id.slice(model.id.length + 1) };
  throw new Problem(`--camera: no camera "${id}" (${ids.join(", ") || "the scene has none"})`);
}

function video({ camera, cameras, scale = 1, fps = 30, samples, size: [width, height] = [] }, state) {
  if (cameras !== undefined) {
    const ids = state.items.filter((i) => i.type === "reconstruction").map((i) => i.id);
    if (!ids.includes(cameras)) throw new Problem(`--cameras: no reconstruction "${cameras}" (${ids.join(", ") || "the scene has none"})`);
    return `ask(${JSON.stringify({ type: "renderVideo", id: cameras, fps, scale })})`;
  }
  if (!state.timeline) throw new Problem("The scene has no timeline to make a video of (--cameras flies through a reconstruction's)");
  if (camera !== undefined) camera = knownCamera(camera, state);
  return `ask(${JSON.stringify({ type: "renderTimeline", camera, width, height, fps, samples })})`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  const options = readArguments();
  if (!options) console.log(HELP);
  else {
    const late = new Promise((_, reject) => setInterval(() => {
      if (Date.now() - alive > options.timeout * 1000) reject(new Problem(`No progress for ${options.timeout} s (--timeout)`));
    }, 500).unref());
    const interrupted = new Promise((_, reject) => process.once("SIGINT", () => reject(new Problem("Stopped"))));
    await Promise.race([render(options), late, interrupted]);
  }
} catch (err) {
  console.error(err instanceof Problem ? err.message : err);
  process.exitCode = 1;
}
await stop();
process.exit();
