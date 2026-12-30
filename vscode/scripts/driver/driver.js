// Runs inside the VS Code that ../verify-vscode.mjs starts: uses the extension as a person would, through
// commands and files, and writes what it found to $VERIFY_OUT.
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const TIMELINE = { duration: 4, tracks: [{ property: "rotation", keys: [{ t: 0, value: [0, 0, 0], ease: [0.2, 0, 0.4, 1.3] }, { t: 4, value: [0, 90, 0] }] }] };
let V;

async function until(what, test, ms = 20000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await test();
      if (last) return last;
    } catch (err) {
      last = err.message;
    }
    await sleep(150);
  }
  if (/loaded|mark/.test(what)) for (const v of V.all) results.push(`  ${v.panel.title}: ${JSON.stringify(await state(v).then((s) => s.items.map((i) => [i.id, i.type, i.loaded, !!i.bounds]), (e) => e.message))} heard ${JSON.stringify(hear(v).filter((m) => /Failed|error/.test(m.type)).slice(-3))}`);
  throw new Error(`${what}: not within ${ms / 1000} s (last: ${JSON.stringify(last)})`);
}
async function check(name, run) {
  if (process.env.VERIFY_ONLY && !new RegExp(process.env.VERIFY_ONLY).test(name)) return;
  const start = Date.now();
  try {
    await run();
    results.push(`PASS ${name} (${Math.round((Date.now() - start) / 1000)} s)`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err.stack.split("\n").slice(0, 3).join(" ")}`);
  }
  fs.writeFileSync(`${process.env.VERIFY_OUT}.partial`, results.join("\n"));
}
const equal = (a, b) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
};
/** Have verify-vscode.mjs do what only the window's outside can: press Ctrl+`arg` ("key") or Escape ("press"), take a picture
 *  called `arg` ("shot", with --shots), or do the function `arg` in a viewer ("within"). */
async function outside(what, arg) {
  const file = `${process.env.VERIFY_OUT}.${what}`;
  fs.writeFileSync(file, arg);
  await until(`${what} ${arg}`, () => !fs.existsSync(file));
  await sleep(700);
}
/** What a viewer answers, or tells of itself. */
const heard = new WeakMap();
function hear(viewer) {
  if (!heard.has(viewer)) {
    const log = [];
    heard.set(viewer, log);
    viewer.panel.webview.onDidReceiveMessage((m) => log.push(m));
  }
  return heard.get(viewer);
}
let requests = 0;
async function ask(viewer, type) {
  const log = hear(viewer);
  const requestId = `verify-${++requests}`;
  viewer.post({ type, requestId });
  return until(`${type} answered`, () => log.find((m) => m.requestId === requestId), 4000);
}
const state = async (viewer) => (await ask(viewer, "getState")).state;
/** The viewer once it shows `n` items, all loaded (they have bounds). */
const loaded = (viewer, n) => until(`${n} items loaded`, async () => {
  const s = await state(viewer);
  const items = s.items.filter((i) => i.type !== "environment");
  return items.length === n && items.every((i) => i.bounds) && s;
});
const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs);
const viewerOf = (name) => until(`a viewer of ${name}`, () =>
  [...V.all].find((v) => v !== V.shared && v.scene.some((m) => JSON.stringify(m).includes(name))));
const synced = (viewer, test) => until("the scene kept", () => test(viewer.scene));

async function first(dir) {
  await vscode.commands.executeCommand("workbench.view.extension.3dview");
  await sleep(700);
  await outside("shot", "welcome");
  const uri = (f) => vscode.Uri.file(path.join(dir, f));
  await check("a click on a .glb opens it in its own tab", async () => {
    await vscode.commands.executeCommand("vscode.open", uri("cube.glb"));
    const v = await viewerOf("cube.glb");
    equal((await loaded(v, 1)).items[0].type, "mesh");
    equal(tabs().map((t) => t.input.viewType), ["3dview.binary"]);
  });
  await check("a .ply opens as text until 3DView is its default, then in 3DView", async () => {
    await vscode.commands.executeCommand("vscode.open", uri("mesh.ply"));
    await until("a text tab", () => tabs().some((t) => t.input instanceof vscode.TabInputText && t.input.uri.fsPath.endsWith("mesh.ply")));
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    // The command's own list, all accepted as ticked, after ticking .ply as the picker would.
    const config = vscode.workspace.getConfiguration("workbench");
    await config.update("editorAssociations", { "*.ply": "3dview.file" }, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("vscode.open", uri("mesh.ply"));
    await loaded(await viewerOf("mesh.ply"), 1);
  });
  await check("the command ticks what is default and keeps it, and what others claim", async () => {
    const run = vscode.commands.executeCommand("3dview.setDefaultViewer");
    await sleep(800);
    await outside("shot", "default-viewer");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    await run;
    const now = vscode.workspace.getConfiguration("workbench").inspect("editorAssociations").globalValue;
    equal(now, { "*.ply": "3dview.file", "*.glb": "3dview.binary", "*.splat": "3dview.binary", "*.spz": "3dview.binary", "*.ksplat": "3dview.binary" });
  });
  await check("Open in 3DView adds to one shared scene: files, a COLMAP folder, an environment", async () => {
    await vscode.commands.executeCommand("3dview.openFromExplorer", uri("cube.glb"));
    await vscode.commands.executeCommand("3dview.openFromExplorer", uri("model"));
    await vscode.commands.executeCommand("3dview.openFromExplorer", uri("sky.hdr"));
    const s = await loaded(V.shared, 2);
    equal(s.items.map((i) => i.type).sort(), ["environment", "mesh", "reconstruction"]);
    equal(tabs().filter((t) => t.input.viewType?.endsWith("3dview.viewer")).length, 1);
  });
  await check("a reloaded file keeps its place and the view", async () => {
    const v = V.shared;
    const mesh = (await state(v)).items.find((i) => i.type === "mesh");
    const matrix = [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    v.post({ type: "setTransform", id: mesh.id, matrix });
    v.post({ type: "setView", position: [1, -2, -9], target: [0, 0, 0], once: true });
    await synced(v, (s) => s.some((m) => m.type === "setTransform" && m.id === mesh.id) && s.some((m) => m.type === "setView" && Math.abs(m.position[2] + 9) < 0.01));
    fs.copyFileSync(path.join(dir, "big.glb"), path.join(dir, "cube.glb"));
    const s = await until("the bigger cube", async () => {
      const now = await state(v);
      const it = now.items.find((i) => i.id === mesh.id);
      return it?.bounds && it.bounds.max[1] - it.bounds.min[1] > 3 && now;
    });
    equal(s.items.find((i) => i.id === mesh.id).matrix.map(Math.round), matrix);
    equal(s.camera.position.map(Math.round), [1, -2, -9]);
  });
  await check("a file caught half-written comes back once it is whole", async () => {
    const v = V.shared;
    const whole = fs.readFileSync(path.join(dir, "big.glb"));
    const mesh = async () => (await state(v)).items.find((i) => i.type === "mesh");
    fs.writeFileSync(path.join(dir, "cube.glb"), whole.subarray(0, 200));
    await until("the broken file refused", async () => !(await mesh()));
    await sleep(1500);
    fs.writeFileSync(path.join(dir, "cube.glb"), whole);
    const back = await until("the mesh back", async () => { const m = await mesh(); return m?.bounds && m; });
    equal(Math.round(back.matrix[3]), 5);
    await synced(v, (s) => s.some((m) => m.type === "addAsset"));
  });
  await check("Ctrl+1 is the viewer's while it is in front, VS Code's in a text editor", async () => {
    const group = () => vscode.window.tabGroups.activeTabGroup.viewColumn;
    await vscode.commands.executeCommand("workbench.action.splitEditorRight").then(undefined, () => undefined);
    await vscode.window.showTextDocument(uri("model/cameras.txt"), { viewColumn: vscode.ViewColumn.Two });
    await sleep(500);
    await outside("key", "1");
    equal(group(), 1);
    V.shared.panel.reveal(vscode.ViewColumn.Two);
    await until("the viewer in group 2", () => V.shared.panel.active && group() === 2);
    await vscode.commands.executeCommand("workbench.action.keepEditor"); // moved so, it is a preview
    await sleep(1500);
    await outside("key", "1");
    equal(group(), 2);
    await vscode.commands.executeCommand("workbench.action.joinAllGroups");
  });
  const sceneTab = () => tabs().find((t) => t.input.viewType === "3dview.scene");
  await check("a saved scene names its files by relative paths, and opens again in a tab", async () => {
    const v = V.shared;
    fs.mkdirSync(path.join(dir, "saved"));
    v.file = path.join(dir, "saved", "scene.json"); // as picked in the dialog
    await v.act("save");
    const text = fs.readFileSync(v.file, "utf8");
    if (/vscode|file:/.test(text)) throw new Error(text);
    await until("its title", () => v.panel.title === "scene.json");
    await vscode.commands.executeCommand("3dview.openFromExplorer", uri("saved/scene.json"));
    const opened = await until("the scene's viewer", () => [...V.all].find((x) => x.panel.viewType === "3dview.scene"));
    const s = await loaded(opened, 2);
    equal(s.items.map((i) => i.type).sort(), ["environment", "mesh", "reconstruction"]);
    equal(Math.round(s.items.find((i) => i.type === "mesh").matrix[3]), 5);
    await sleep(1500);
    equal(sceneTab().isDirty, false);
    v.file = undefined; // else it follows what the tab saves
  });
  await check("a change marks its tab, Ctrl+S saves it there, and Revert goes back to the file", async () => {
    const file = path.join(dir, "saved", "scene.json"), saved = () => JSON.parse(fs.readFileSync(file, "utf8")).sources;
    const v = [...V.all].find((x) => x.panel.viewType === "3dview.scene");
    v.post({ type: "addPrimitive", id: "crate", shape: "box" });
    await until("the mark", () => sceneTab().isDirty);
    await outside("shot", "scene-changed");
    await outside("key", "s");
    await until("saved", () => saved().some((m) => m.type === "addPrimitive" && m.id === "crate"));
    await until("the mark gone", () => !sceneTab().isDirty);
    v.post({ type: "removeItem", id: "crate" });
    await until("the mark again", () => sceneTab().isDirty);
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await until("the crate back", async () => (await state(v)).items.some((i) => i.id === "crate"));
    await until("the mark gone with it", () => !sceneTab().isDirty);
    equal(saved().some((m) => m.id === "crate"), true);
  });
  await check("a person's removal of a reconstruction is undone by Ctrl+Z, though the viewer never saw its files", async () => {
    const v = [...V.all].find((x) => x.panel.viewType === "3dview.scene");
    await sleep(1500); // what comes with the scene is there
    const was = JSON.stringify(v.scene);
    await outside("within", ((doc) => {
      const rows = [...doc.querySelectorAll(".viewer-scene-item")], row = rows.find((r) => r.querySelector(".kind").title === "COLMAP reconstruction");
      if (!row || rows.length < 4) return false; // the other viewer
      row.querySelector(".label").focus();
      [...row.querySelectorAll("button")].find((b) => b.textContent === "✕").click();
      return true;
    }).toString());
    const has = async () => (await state(v)).items.some((i) => i.type === "reconstruction");
    equal(await has(), false);
    await outside("key", "z");
    equal(await has(), true);
    await until("the same scene kept", () => JSON.stringify(v.scene) === was).catch(() => equal(JSON.stringify(v.scene), was));
    await outside("key", "s"); // edited and undone, VS Code still marks it
    await until("the mark gone", () => !sceneTab().isDirty);
  });
  await check("saving never loses what it does not know of: a change made meanwhile, another program's, a file that cannot be read", async () => {
    const file = path.join(dir, "saved", "scene.json"), v = [...V.all].find((x) => x.panel.viewType === "3dview.scene"), { sameScene } = v, first = fs.readFileSync(file, "utf8");
    await sleep(1500); // what comes with the scene is no change
    v.post({ type: "addPrimitive", id: "one", shape: "box" });
    await until("the mark", () => sceneTab().isDirty);
    v.sameScene = () => { // the save has begun
      v.whole = [...v.whole, { type: "addPrimitive", id: "two", shape: "box" }];
      return () => {};
    };
    await outside("key", "s");
    v.sameScene = sameScene;
    await sleep(1500);
    equal(sceneTab().isDirty, true);
    await outside("key", "s");
    await until("the mark gone", () => !sceneTab().isDirty);

    v.post({ type: "removeItem", id: "one" });
    await until("the mark again", () => sceneTab().isDirty);
    const changed = JSON.parse(fs.readFileSync(file, "utf8")); // what is gone here is somewhere else there
    changed.sources.push({ type: "setTransform", id: "one", matrix: [1, 0, 0, 3, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] });
    const theirs = JSON.stringify(changed);
    fs.writeFileSync(file, theirs);
    await outside("key", "s");
    await outside("shot", "scene-overwrite");
    await outside("press", "Escape");
    equal([fs.readFileSync(file, "utf8") === theirs, sceneTab().isDirty], [true, true]);
    fs.writeFileSync(file, "{ broken");
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await sleep(1500);
    await until("the viewer again", () => v.up);
    v.post({ type: "addPrimitive", id: "three", shape: "box" });
    await until("the mark on what is broken", () => sceneTab().isDirty);
    await outside("key", "s");
    equal([fs.readFileSync(file, "utf8"), sceneTab().isDirty], ["{ broken", true]);
    fs.writeFileSync(file, first);
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await until("the first scene back", async () => { const { items } = await state(v); return items.some((i) => i.id === "crate") && !items.some((i) => i.id === "three"); });
    equal(sceneTab().isDirty, false);
  });
  await check("a scene.json written by something else changes only what differs: the view, and what is not saved yet, stay", async () => {
    const file = path.join(dir, "saved", "scene.json"), v = [...V.all].find((x) => x.panel.viewType === "3dview.scene");
    const edit = (change) => { const scene = JSON.parse(fs.readFileSync(file, "utf8")); change(scene.sources); fs.writeFileSync(file, JSON.stringify(scene)); };
    const moved = (x) => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const at = async (id) => Math.round((await state(v)).items.find((i) => i.id === id)?.matrix[3]);
    await sleep(1500); // what comes with the scene is no change
    v.post({ type: "setView", position: [3, -4, -12], target: [0, 0, 0], once: true });
    await synced(v, (s) => s.some((m) => m.type === "setView" && Math.abs(m.position[2] + 12) < 0.01));
    edit((sources) => sources.push({ type: "addPrimitive", id: "ball", shape: "sphere", label: "Ball" }, { type: "setTransform", id: "ball", matrix: moved(2) }));
    await until("the ball", async () => (await at("ball")) === 2);
    await sleep(2000);
    equal([sceneTab().isDirty, (await state(v)).camera.position.map(Math.round)], [false, [3, -4, -12]]);

    v.post({ type: "setTransform", id: "crate", matrix: moved(7) });
    await until("the mark", () => sceneTab().isDirty);
    edit((sources) => (sources.find((m) => m.id === "ball" && m.type === "setTransform").matrix = moved(4)));
    await until("the ball moved", async () => (await at("ball")) === 4);
    await sleep(2500);
    equal([await at("crate"), sceneTab().isDirty], [7, true]);
    // It is a step that a person can undo.
    const focus = ((doc) => {
      const row = [...doc.querySelectorAll(".viewer-scene-item")].find((r) => r.querySelector(".label").textContent === "Ball");
      row?.querySelector(".label").focus();
      return !!row;
    }).toString();
    await outside("within", focus);
    await outside("key", "z");
    await until("the ball back", async () => (await at("ball")) === 2);
    equal(await at("crate"), 7);
    await outside("within", focus);
    await outside("key", "y");
    await until("the ball there again", async () => (await at("ball")) === 4);

    // Both changed the crate: a person says whose it is to be.
    const asked = [];
    v.wantsTheirs = async (names) => (asked.push(...names), true);
    edit((sources) => sources.push({ type: "setTransform", id: "crate", matrix: moved(5) }));
    await until("the file's crate", async () => (await at("crate")) === 5);
    equal([asked.length, await at("ball")], [1, 4]);
    await sleep(1500);
    await outside("key", "s"); // the file is known: nothing to overwrite
    await until("the mark gone", () => !sceneTab().isDirty);

    // An item before its file is there: it is kept, and shows once that is.
    edit((sources) => sources.push({ type: "addAsset", id: "late", label: "Late", asset: { uri: "late.glb", name: "late.glb" } }));
    await until("the item kept", () => v.failed.has("late"));
    await outside("key", "s");
    await sleep(500);
    equal(JSON.parse(fs.readFileSync(file, "utf8")).sources.some((m) => m.id === "late"), true);
    fs.copyFileSync(path.join(dir, "cube.glb"), path.join(dir, "saved", "late.glb"));
    await until("the late item", async () => (await state(v)).items.some((i) => i.id === "late" && i.bounds));
    edit((sources) => sources.splice(sources.findIndex((m) => m.id === "late"), 1));
    await until("it gone", async () => !(await state(v)).items.some((i) => i.id === "late"));

    // Both at once: what is saved has both.
    v.post({ type: "setTransform", id: "crate", matrix: moved(8) });
    await until("the mark of the crate", () => sceneTab().isDirty);
    edit((sources) => (sources.find((m) => m.id === "ball" && m.type === "setTransform").matrix = moved(3)));
    await outside("key", "s");
    await until("the mark gone with both", () => !sceneTab().isDirty);
    const placed = (id) => JSON.parse(fs.readFileSync(file, "utf8")).sources.find((m) => m.type === "setTransform" && m.id === id).matrix[3];
    equal([placed("crate"), placed("ball"), await at("ball")], [8, 3, 3]);

    // A person who is quick after it: theirs is still to be saved.
    edit((sources) => (sources.find((m) => m.id === "ball" && m.type === "setTransform").matrix = moved(6)));
    await until("the ball moved again", async () => (await at("ball")) === 6);
    await outside("within", ((doc) => {
      const row = [...doc.querySelectorAll(".viewer-scene-item")].find((r) => r.querySelector(".label").textContent === "Ball");
      if (!row) return false;
      row.querySelector(".label").focus();
      [...row.querySelectorAll("button")].find((b) => b.textContent === "✕").click();
      return true;
    }).toString());
    await until("the mark of a quick edit", () => sceneTab().isDirty);
    await sleep(1500);
    await outside("key", "s");
    await until("the mark gone again", () => !sceneTab().isDirty);
    equal(JSON.parse(fs.readFileSync(file, "utf8")).sources.some((m) => m.id === "ball"), false);
  });
  await check("a scene saved with its files unpacks into a folder of its own, and opens there", async () => {
    void V.shared.writeZip(path.join(dir, "street.zip"));
    await until("the .zip", () => fs.existsSync(path.join(dir, "street.zip")));
    await vscode.extensions.getExtension("sesposito.3dview").exports.openSceneFile(path.join(dir, "street.zip"), true);
    const v = await until("its viewer", () => [...V.all].find((x) => x.file === path.join(dir, "street", "scene.json")));
    equal((await loaded(v, 2)).items.length, 3);
    if (!v.scene.some((m) => m.type === "addAsset" && m.asset.uri.includes("/street/files/"))) throw new Error(JSON.stringify(v.scene));
    v.panel.dispose();
  });
  await check("both sides of a changed .glb show in a diff", async () => {
    const ext = vscode.extensions.getExtension("vscode.git");
    const api = (await ext.activate()).getAPI(1);
    await until("the repository", async () => api.repositories[0] ?? (await api.openRepository(vscode.Uri.file(dir)), api.repositories[0]));
    const before = new Set(V.all);
    await vscode.commands.executeCommand("vscode.diff", api.toGitUri(uri("cube.glb"), "HEAD"), uri("cube.glb"), "diff");
    const two = await until("two viewers", () => { const n = [...V.all].filter((v) => !before.has(v)); return n.length === 2 && n; });
    const heights = [];
    for (const v of two) { const s = await loaded(v, 1); heights.push(Math.round(s.items[0].bounds.max[1] - s.items[0].bounds.min[1])); }
    equal(heights.sort(), [1, 4]);
    two.forEach((v) => v.panel.dispose());
    await until("the diff closed", () => two.every((v) => !V.all.has(v)));
    equal(!!V.shared, true);
  });
  await check("Recents lists each thing once", async () => {
    const recents = vscode.extensions.getExtension("sesposito.3dview").exports.recents;
    equal(recents.getChildren().map((t) => `${t.kind} ${path.basename(t.file ?? t.modelDir)}`).sort(),
      ["asset cube.glb", "asset mesh.ply", "colmap model", "environment sky.hdr", "scene scene.json", "scene scene.json"]);
    const n = (await state(V.shared)).items.length;
    await vscode.commands.executeCommand("3dview.openRecent", recents.getChildren().find((t) => t.kind === "colmap"));
    await sleep(1000);
    const s = await state(V.shared);
    equal([s.items.length, s.items.find((i) => i.id === s.selected)?.type], [n, "reconstruction"]);
  });
  await check("the viewer follows VS Code's theme", async () => {
    await vscode.workspace.getConfiguration("workbench").update("colorTheme", "Default Light Modern", vscode.ConfigurationTarget.Global);
    await until("light", async () => (await state(V.shared)).config.theme === "light");
  });
  await check("a timeline is part of the scene kept, and of its scene file", async () => {
    const v = V.shared;
    const { id } = (await state(v)).items.find((i) => i.type === "mesh");
    v.post({ type: "setTimeline", timeline: { ...TIMELINE, tracks: [{ ...TIMELINE.tracks[0], items: [id] }] } });
    v.post({ type: "timeline", time: 1.5 });
    await synced(v, (s) => s.some((m) => m.type === "setTimeline") && s.some((m) => m.type === "timeline" && m.time === 1.5));
    v.file = path.join(dir, "timeline.json");
    await v.act("save");
    const file = JSON.parse(fs.readFileSync(v.file, "utf8"));
    equal(file.sources.find((m) => m.type === "setTimeline").timeline.tracks[0].keys, TIMELINE.tracks[0].keys);
  });
  await vscode.commands.executeCommand("vscode.openWith", uri("mesh.ply"), "3dview.file", { preview: false });
  await loaded(await viewerOf("mesh.ply"), 1);
  await check("an item removed stays removed when its file changes", async () => {
    await vscode.commands.executeCommand("vscode.openWith", uri("cube.glb"), "3dview.binary", { preview: false });
    const v = await until("its viewer", () => [...V.all].find((x) => x.panel.active && x !== V.shared));
    const [{ id }] = (await loaded(v, 1)).items;
    const touch = () => fs.writeFileSync(path.join(dir, "cube.glb"), fs.readFileSync(path.join(dir, "big.glb")));
    touch();
    await until("read again", () => hear(v).some((m) => m.type === "removed"));
    await loaded(v, 1);
    v.post({ type: "removeItem", id });
    await synced(v, (s) => !s.some((m) => m.type === "addAsset"));
    touch();
    await sleep(2500);
    equal((await state(v)).items.length, 0);
    v.panel.dispose();
  });
  await check("a video plays", async () => {
    await vscode.commands.executeCommand("vscode.openWith", uri("clip.mp4"), "3dview.file", { preview: false });
    const v = await viewerOf("clip.mp4");
    const [{ type, duration }] = (await loaded(v, 1)).items;
    equal([type, Math.round(duration * 30)], ["video", 59]);
    v.panel.dispose();
  });
  V.shared.panel.reveal();
  await vscode.commands.executeCommand("workbench.view.extension.3dview");
  await sleep(1500);
  fs.writeFileSync(path.join(dir, "camera.txt"), JSON.stringify((await state(V.shared)).camera.position.map(Math.round)));
}

async function after(dir) {
  await check("after a restart the shared scene is back, placed and seen as it was", async () => {
    await until("the shared viewer", () => V.shared);
    const s = await loaded(V.shared, 2);
    equal(s.items.map((i) => i.type).sort(), ["environment", "mesh", "reconstruction"]);
    equal(Math.round(s.items.find((i) => i.type === "mesh").matrix[3]), 5);
    equal(s.camera.position.map(Math.round), JSON.parse(fs.readFileSync(path.join(dir, "camera.txt"), "utf8")));
  });
  await check("with its timeline, where it was, for the same item", async () => {
    const s = await state(V.shared);
    const { time, playing, tracks } = s.timeline;
    equal([time, playing, tracks[0].keys], [1.5, false, TIMELINE.tracks[0].keys]);
    equal(tracks[0].items, [s.items.find((i) => i.type === "mesh").id]);
  });
  await check("so are the file tabs", async () => {
    equal(tabs().filter((t) => t.input instanceof vscode.TabInputCustom).length >= 1, true);
    const tab = tabs().find((t) => t.input instanceof vscode.TabInputCustom);
    await vscode.commands.executeCommand("vscode.openWith", tab.input.uri, tab.input.viewType);
    await until("its viewer", () => [...V.all].some((v) => v !== V.shared));
    const v = [...V.all].find((x) => x !== V.shared);
    await loaded(v, tab.input.uri.path.endsWith("scene.json") ? 3 : 1);
  });
}

exports.activate = async () => {
  const { VERIFY_PHASE, VERIFY_OUT, VERIFY_DIR } = process.env;
  try {
    V = (await vscode.extensions.getExtension("sesposito.3dview").activate()).ViewerPanel;
    await (VERIFY_PHASE === "first" ? first(VERIFY_DIR) : after(VERIFY_DIR));
  } catch (err) {
    results.push(`FAIL ${VERIFY_PHASE}: ${err.stack}`);
  }
  fs.writeFileSync(VERIFY_OUT, results.join("\n") + "\n");
};
