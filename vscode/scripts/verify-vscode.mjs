#!/usr/bin/env node
// The extension in a real VS Code: its editors, menus' commands, scene files, reload on change, and what
// comes back after a restart. A VS Code of its own (temporary settings and extensions folders, a virtual
// display), so nothing of the user's is touched. Needs VS Code ($VSCODE, its program) and `xvfb-run`; run `npm run build` first.
//
//   node vscode/scripts/verify-vscode.mjs [--shots <folder>] [--only <regexp>]   # pictures of the window; only the checks
//   of these names (most go on from what those before them left: name these too)
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : undefined;
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "3dview-verify-"));
const dir = path.join(temp, "workspace");
fs.mkdirSync(path.join(dir, "model"), { recursive: true });

/** A cube of side `s` as a .glb. */
function cube(s) {
  const h = s / 2;
  const p = [];
  for (const x of [-h, h]) for (const y of [-h, h]) for (const z of [-h, h]) p.push(x, y, z);
  const idx = [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3];
  const bin = Buffer.concat([Buffer.from(new Float32Array(p).buffer), Buffer.from(new Uint16Array(idx).buffer)]);
  let json = JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: "VEC3", min: [-h, -h, -h], max: [h, h, h] },
      { bufferView: 1, componentType: 5123, count: 36, type: "SCALAR" },
    ],
    bufferViews: [{ buffer: 0, byteLength: 96 }, { buffer: 0, byteOffset: 96, byteLength: 72 }], buffers: [{ byteLength: 168 }],
  });
  json += " ".repeat((4 - (json.length % 4)) % 4);
  const u32 = (...v) => Buffer.from(new Uint32Array(v).buffer);
  return Buffer.concat([
    u32(0x46546c67, 2, 12 + 8 + json.length + 8 + bin.length), u32(json.length, 0x4e4f534a), Buffer.from(json), u32(bin.length, 0x004e4942), bin,
  ]);
}
const write = (name, data) => fs.writeFileSync(path.join(dir, name), data);
write("cube.glb", cube(1));
write("clip.mp4", fs.readFileSync(path.join(HERE, "../../core/test/fixtures/picture/frames.mp4")));
write("big.glb", cube(4));
write("mesh.ply", "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n");
write("model/cameras.txt", "1 PINHOLE 64 48 50 50 32 24\n");
write("model/images.txt", "1 1 0 0 0 0 0 4 1 a.png\n\n");
write("model/points3D.txt", [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]].map((p, i) => `${i + 1} ${p.join(" ")} 200 80 40 0.5 1 0`).join("\n") + "\n");
write("sky.hdr", Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n"), Buffer.alloc(32, 128)]));
const git = (...args) => execFileSync("git", ["-c", "user.name=verify", "-c", "user.email=verify@localhost", ...args], { cwd: dir });
git("init", "-q");
git("add", ".");
git("commit", "-q", "-m", "files");

const user = path.join(temp, "user");
fs.mkdirSync(path.join(user, "User"), { recursive: true });
fs.writeFileSync(path.join(user, "User", "settings.json"), JSON.stringify({
  "window.restoreWindows": "all", "window.dialogStyle": "custom", "workbench.startupEditor": "none", "telemetry.telemetryLevel": "off", "update.mode": "none",
  "security.workspace.trust.enabled": false, "extensions.autoCheckUpdates": false, "chat.disableAIFeatures": true,
}));

/** With --shots, a picture of the window. */
async function shoot(window, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from((await window("Page.captureScreenshot", { format: "png" })).data, "base64"));
}

/** One run of VS Code: the driver's results. */
async function run(phase) {
  const out = path.join(temp, `${phase}.txt`);
  const port = 9300 + Math.floor(Math.random() * 500);
  // Not as a child of the VS Code this may be running in.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VSCODE_|ELECTRON_|CHROME_)/.test(k)));
  const child = spawn("xvfb-run", ["-a", "-s", "-screen 0 1400x900x24", process.env.VSCODE ?? "/usr/share/code/code", dir,
    "--user-data-dir", user, "--extensions-dir", path.join(temp, "extensions"), "--no-sandbox", "--disable-gpu-sandbox",
    "--enable-unsafe-swiftshader", "--skip-welcome", "--disable-updates", `--remote-debugging-port=${port}`,
    `--extensionDevelopmentPath=${path.resolve(HERE, "..")}`, `--extensionDevelopmentPath=${path.join(HERE, "driver")}`,
  ], { env: { ...env, VERIFY_PHASE: phase, VERIFY_OUT: out, VERIFY_DIR: dir, VERIFY_ONLY: only }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const end = Date.now() + 160000;
  while (!fs.existsSync(out) && Date.now() < end && child.exitCode === null) {
    await new Promise((r) => setTimeout(r, 200));
    for (const what of ["key", "press", "shot", "within"]) { // what the driver asks for
      const file = `${out}.${what}`;
      const arg = fs.existsSync(file) && fs.readFileSync(file, "utf8");
      if (!arg) continue;
      const window = await workbench(port);
      if (what === "key") {
        const event = { modifiers: 2, key: arg, code: /\d/.test(arg) ? `Digit${arg}` : `Key${arg.toUpperCase()}`, windowsVirtualKeyCode: arg.toUpperCase().charCodeAt(0) };
        await window("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
        await window("Input.dispatchKeyEvent", { type: "keyUp", ...event });
      } else if (what === "press") {
        for (const type of ["rawKeyDown", "keyUp"]) await window("Input.dispatchKeyEvent", { type, key: arg, code: arg, windowsVirtualKeyCode: 27 });
      } else if (what === "within") {
        if (!(await within(port, arg))) continue; // tried again
      } else {
        await shoot(window, arg);
      }
      fs.unlinkSync(file);
    }
  }
  const result = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : `${fs.existsSync(`${out}.partial`) ? fs.readFileSync(`${out}.partial`, "utf8") : log.slice(-2000)}\nFAIL ${phase}: not done in time\n`;
  const cdp = await workbench(port).catch(() => undefined);
  if (cdp) await shoot(cdp, phase);
  // Closed as a person closes it: it saves what it brings back.
  const gone = new Promise((r) => child.once("exit", r));
  await cdp?.("Browser.close").catch(() => undefined);
  await Promise.race([gone, new Promise((r) => setTimeout(r, 8000))]);
  if (child.exitCode === null) process.kill(-child.pid, "SIGKILL"); // its own process group
  return result;
}

/** Do the function `text` in a viewer, given its document: the first where it says true. Whether one did. */
async function within(port, text) {
  for (const target of (await targetsOf(port)).filter((t) => t.url.startsWith("vscode-webview:"))) {
    const send = await connect(target);
    const { result } = await send("Runtime.evaluate", { returnByValue: true, expression:
      `(() => { const doc = document.getElementById("active-frame")?.contentDocument; return !!doc && (${text})(doc) === true; })()` });
    if (result.value) return true;
  }
  return false;
}

const targetsOf = async (port) => (await fetch(`http://127.0.0.1:${port}/json`)).json();
/** Send commands to the workbench window over Chrome's debugging protocol. */
const workbench = async (port) => connect((await targetsOf(port)).find((t) => t.type === "page"));

async function connect({ webSocketDebuggerUrl }) {
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r, no) => { ws.onopen = r; ws.onerror = no; });
  let id = 0;
  return (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    ws.addEventListener("message", ({ data }) => {
      const m = JSON.parse(data);
      if (m.id === n) m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    });
    ws.addEventListener("close", () => reject(new Error("closed")));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
}

const results = (await run("first")) + (await run("after"));
console.log(results.trim());
fs.rmSync(temp, { recursive: true, force: true }); // made above
process.exit(/^FAIL/m.test(results) ? 1 : 0);
