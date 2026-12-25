import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import { assetsAmong, ASSET_EXTS, ASSET_KIND_EXTS, ASSET_KIND_LABELS, type AssetKind } from "@3dview/core";
import { keepSceneDefault, openInTab, registerEditors, setDefaultViewer } from "./editors";
import { ViewerPanel, nextId, reveal, viewerTheme, type Kept } from "./panel";
import { addMessage, group, isEnvironmentFile, isSceneFile, labelOf, pathOf, type AddMessage, type OpenTarget } from "./scene";
import { findModelDirs, findImagesDir } from "./colmapLoad";
import { extract, readArchive } from "./saving";
import { RecentsProvider } from "./recents";

/** The asset kind a picker was opened for, or undefined for "any asset" (the
 *  Command Palette entry). Guards against a menu passing an unrelated argument. */
function assetKindOf(value: unknown): AssetKind | undefined {
  return typeof value === "string" && value in ASSET_KIND_EXTS ? (value as AssetKind) : undefined;
}

export function activate(context: vscode.ExtensionContext) {
  // The Activity Bar "3DView" view is a recents launcher (drag-drop + click to
  // re-open). The 3D scene itself opens in an editor tab.
  const recents = new RecentsProvider(context, (uris) => void openUris(uris));
  /** The viewer things are added to unless another one asked: the shared one. */
  const shared = () => ViewerPanel.open(context);
  const openUris = (uris: vscode.Uri[], viewer = shared) => openDropped(recents, uris, viewer);
  const command = (name: string, run: (...args: any[]) => unknown) => vscode.commands.registerCommand(`3dview.${name}`, run);

  context.subscriptions.push(
    vscode.window.createTreeView("3dview.welcome", { treeDataProvider: recents, dragAndDropController: recents }),
    ...registerEditors(context, recents),
    vscode.window.registerWebviewPanelSerializer(ViewerPanel.viewType, {
      async deserializeWebviewPanel(panel, state?: Kept) {
        ViewerPanel.share(context, panel, state ?? { scene: [] });
      },
    }),
    vscode.window.onDidChangeActiveColorTheme(() => ViewerPanel.all.forEach((v) => v.post({ type: "configure", theme: viewerTheme() }))),
    command("openReconstruction", () => openReconstruction(recents, shared)),
    command("openAsset", () => openAsset(recents, shared)),
    command("openAssetFolder", () => openAssetFolder(recents, shared)),
    command("openScene", openScene),
    command("newScene", () => shared().act("new")),
    command("saveScene", () => ViewerPanel.active?.act("save")),
    command("saveSceneFiles", () => ViewerPanel.active?.act("saveFiles")),
    command("openViewer", shared),
    // Explorer right-click. VS Code passes the clicked resource plus the whole selection, so a
    // multi-select opens as one action.
    command("openFromExplorer", (uri: vscode.Uri, uris?: vscode.Uri[]) => openUris(uris?.length ? uris : [uri])),
    command("reload", () => ViewerPanel.active?.reload()),
    command("setDefaultViewer", setDefaultViewer),
    command("openRecent", (t: OpenTarget) => openRecent(recents, shared, t)),
    command("removeRecent", (t: OpenTarget) => recents.remove(t)),
    command("clearRecents", () => recents.clear()),
    command("revealRecent", (t: OpenTarget) => reveal(vscode.Uri.file(pathOf(t))))
  );

  // "+" in a viewer, and a drop it could only read as URIs, add to that viewer. Asset kinds ride along so
  // the dialog opens filtered to what was asked for.
  ViewerPanel.onRequestAdd = (viewer, kind) => {
    if (kind === "colmap") void openReconstruction(recents, () => viewer);
    else if (kind === "assetFolder") void openAssetFolder(recents, () => viewer);
    else void openAsset(recents, () => viewer, assetKindOf(kind));
  };
  ViewerPanel.onOpenUris = (viewer, uris) => void openUris(uris.map((u) => vscode.Uri.parse(u)), () => viewer);

  void keepSceneDefault();
  ViewerPanel.onOpenScene = () => void openScene();
  ViewerPanel.onSaved = (file) => recents.add({ kind: "scene", file });

  // What the integration test (scripts/verify-vscode.mjs) looks at.
  return context.extensionMode === vscode.ExtensionMode.Production ? undefined : { ViewerPanel, recents, openSceneFile };
}

/** The viewer to add to, brought up when it is needed: not before a picker was answered. */
type Into = () => ViewerPanel;

async function openScene() {
  const picked = await vscode.window.showOpenDialog({
    openLabel: "Open Scene", title: "Select a scene saved by 3DView: a scene.json, or a .zip with its files", filters: { "3DView scene": ["json", "zip"] },
  });
  if (picked) await openSceneFile(picked[0].fsPath);
}

/** Open a scene in a tab of its own. One in a .zip is unpacked beside it first, once a person agreed: it then saves in place. */
export async function openSceneFile(file: string, unpack?: boolean) {
  if (!/\.zip$/i.test(file)) return openInTab(vscode.Uri.file(file));
  const name = path.basename(file), dir = file.replace(/\.zip$/i, "");
  try {
    const { files, scene } = await readArchive(file);
    if (scene === undefined) throw new Error("there is no 3DView scene in it (a scene.json)");
    const there = path.join(dir, scene), open = () => openInTab(vscode.Uri.file(there));
    if (fs.existsSync(dir)) {
      const again = fs.existsSync(there) && (await vscode.window.showInformationMessage(`${name} is unpacked already.`,
        { modal: true, detail: `Its scene is in the folder "${path.basename(dir)}" beside it.` }, "Open That One"));
      if (again) return open();
      if (fs.existsSync(there)) return;
      throw new Error(`there is something else called "${path.basename(dir)}" beside it, where it would be unpacked`);
    }
    unpack ??= (await vscode.window.showInformationMessage(`Unpack ${name} to open its scene?`,
      { modal: true, detail: `Its ${files.size} files go to a new folder "${path.basename(dir)}" beside it, where the scene can be changed and saved.` }, "Unpack")) !== undefined;
    if (!unpack) return;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Unpacking ${name}` },
      (progress) => extract(files, dir, (message) => progress.report({ message })));
    open();
  } catch (err) {
    void vscode.window.showErrorMessage(`3DView: ${name} could not be opened: ${(err as Error).message}`);
  }
}

/** Open again what Recents lists; what the shared viewer already has is selected there. */
async function openRecent(recents: RecentsProvider, into: Into, t: OpenTarget) {
  const uri = vscode.Uri.file(t.kind === "sequence" ? t.files[0] : pathOf(t));
  if (!(await statOf(uri))) {
    const choice = await vscode.window.showWarningMessage(`3DView: ${labelOf(t)} is no longer there.`, "Remove from Recents");
    if (choice) recents.remove(t);
    return;
  }
  recents.add(t); // bump to front
  if (t.kind === "scene") {
    openInTab(uri);
    return;
  }
  const viewer = into();
  const message = addMessage(t, nextId(t.kind));
  const there = viewer.find(message);
  if (there) viewer.select(there);
  else viewer.add([message]);
}

async function openReconstruction(recents: RecentsProvider, into: Into) {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: "Open COLMAP Reconstruction",
    title: "Select a COLMAP reconstruction folder",
  });
  if (!picked || picked.length === 0) {
    return;
  }
  await openReconstructionFromRoot(recents, into, picked[0].fsPath);
}

/** Discover the model(s) under `root` (prompting on ambiguity) and open one. */
async function openReconstructionFromRoot(
  recents: RecentsProvider,
  into: Into,
  root: string
) {
  const dirs = findModelDirs(root);
  if (dirs.length === 0) {
    void vscode.window.showErrorMessage(
      "3DView: no COLMAP model found here (need cameras/images/points3D as .bin or .txt, e.g. under sparse/0)."
    );
    return;
  }

  let selected = dirs;
  if (dirs.length > 1) {
    // `dir: null` is the "load all" entry; a specific entry carries its dir.
    const items: Array<{ label: string; description?: string; dir: string | null }> = [
      { label: `$(layers) All ${dirs.length} models`, dir: null },
      ...dirs.map((dir) => ({
        label: path.relative(root, dir) || path.basename(dir),
        description: dir,
        dir,
      })),
    ];
    const choice = await vscode.window.showQuickPick(items, {
      placeHolder: "Multiple COLMAP models found — select one, or load all",
    });
    if (!choice) {
      return;
    }
    selected = choice.dir ? [choice.dir] : dirs;
  }

  // Opened as one action: the webview asks whether several models are one
  // capture's timesteps. Each still gets its own Recents entry.
  const targets = selected.map((modelDir) => ({
    kind: "colmap" as const,
    modelDir,
    imagesDir: findImagesDir(root, modelDir),
  }));
  targets.forEach((target) => recents.add(target));
  into().add([targets.length > 1 ? group(targets, nextId("group")) : addMessage(targets[0], nextId("colmap"))]);
}

async function openAsset(
  recents: RecentsProvider,
  into: Into,
  kind?: AssetKind
) {
  // The requested kind leads the filter list (so the dialog opens on it), with the
  // others still reachable from the dropdown — a .ply is a mesh or a splat by
  // header, not by which menu entry was used, so nothing here is a dead end.
  const kinds = Object.keys(ASSET_KIND_EXTS) as AssetKind[];
  const filters: Record<string, string[]> = {};
  if (kind) {
    filters[ASSET_KIND_LABELS[kind]] = [...ASSET_KIND_EXTS[kind]];
  }
  filters["All 3D assets"] = [...ASSET_EXTS];
  for (const other of kinds.filter((k) => k !== kind)) {
    filters[ASSET_KIND_LABELS[other]] = [...ASSET_KIND_EXTS[other]];
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: false,
    canSelectFiles: true,
    // Several at once: a dynamic capture is a folder of per-frame meshes or splats,
    // and the webview offers to load such a pick as one temporal item.
    canSelectMany: true,
    openLabel: "Open Asset",
    title: kind
      ? `Select file(s) — ${ASSET_KIND_LABELS[kind]} (${ASSET_KIND_EXTS[kind].map((e) => `.${e}`).join(" / ")})`
      : "Select asset file(s) — mesh, 3DGS splat, or 3D point tracks",
    filters,
  });
  if (!picked || picked.length === 0) {
    return;
  }
  openAssetFiles(recents, into, picked.map((p) => p.fsPath));
}

/**
 * Open every asset file directly inside a chosen folder, as one action — so a
 * per-frame capture can be loaded in one go and offered as a single temporal item.
 *
 * This is not just a convenience: over a remote connection VS Code substitutes its
 * own file dialog, which cannot select several files at once, so a folder is the
 * only way in there. It stays a separate command rather than letting the asset
 * dialog take folders too, because a native dialog on Windows/Linux cannot offer
 * files and folders at the same time — asking for both would silently turn the
 * file picker into a folder-only one.
 */
async function openAssetFolder(recents: RecentsProvider, into: Into) {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: "Open Assets",
    title: `Select a folder of asset files (${ASSET_EXTS.map((e) => `.${e}`).join(" / ")})`,
  });
  if (!picked || picked.length === 0) {
    return;
  }
  const dir = picked[0].fsPath;
  const files = assetFilesIn(dir);
  if (files.length === 0) {
    void vscode.window.showErrorMessage(
      `3DView: no asset files directly inside "${path.basename(dir)}" — looked for ${ASSET_EXTS.map((e) => `.${e}`).join(" / ")}.`
    );
    return;
  }
  openAssetFiles(recents, into, files);
}

/** The asset files directly inside `dir`. Not recursive: the folder you pick is the
 *  sequence. Left unsorted — the webview orders frames naturally when it builds the
 *  item, so sorting here would only be a second opinion. */
function assetFilesIn(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return assetsAmong(entries.filter((e) => e.isFile()), (e) => e.name, () => true)
    .map((e) => path.join(dir, e.name));
}

function openAssetFiles(recents: RecentsProvider, into: Into, files: string[]) {
  const target: OpenTarget = files.length === 1 ? { kind: "asset", file: files[0] } : { kind: "sequence", files };
  recents.add(target);
  into().add([addMessage(target, nextId(files.length === 1 ? "asset" : "group"))]);
}

/**
 * The extension host's own view of a dragged/right-clicked resource. In a remote
 * window the workbench addresses files as `vscode-remote://<authority>/<path>`,
 * and that is what a webview drop hands us verbatim — but on this side of the
 * connection the very same file is a plain local path. Anything else (untitled,
 * a virtual filesystem, an http link) is not ours to open.
 */
function localUri(uri: vscode.Uri): vscode.Uri | undefined {
  if (uri.scheme === "file") {
    return uri;
  }
  return uri.scheme === "vscode-remote" ? vscode.Uri.file(uri.path) : undefined;
}

/** Open dropped resources: a folder → reconstruction, an asset file → asset, an .hdr / .exr → environment,
 *  a `scene.json` → a tab of its own. Asset files open as ONE action, so a multi-select arrives as a single
 *  group and gets the temporal question, exactly like a multi-file pick. */
async function openDropped(recents: RecentsProvider, uris: vscode.Uri[], into: Into) {
  const locals = uris.map(localUri);
  // One round-trip each over a remote connection, and an Explorer selection can be
  // a whole per-frame capture — so ask about them together, not one after another.
  const stats = await Promise.all(locals.map(statOf));
  const found = locals.flatMap((uri, i) => (uri && stats[i] ? [{ file: uri.fsPath, dir: !!(stats[i]!.type & vscode.FileType.Directory) }] : []));
  const files = found.filter((f) => !f.dir).map((f) => f.file);
  const dirs = found.filter((f) => f.dir).map((f) => f.file);
  const assets = assetsAmong(files, (f) => f, () => false);
  const environments = files.filter(isEnvironmentFile);
  const scenes = files.filter((f) => isSceneFile(f) || /\.zip$/i.test(f));
  if (assets.length + environments.length + scenes.length + dirs.length === 0) {
    // Nothing here was ours: an unreadable path, a resource with no file behind it
    // (an untitled tab, a diff, a link), or a file of a kind we don't load. The
    // webview stays quiet about a drop it handed over, so say so here.
    void vscode.window.showErrorMessage(
      `3DView: nothing to open there — a folder (a COLMAP reconstruction), an asset file (${ASSET_EXTS.map((e) => `.${e}`).join(" / ")}), an environment (.hdr / .exr) or a scene (scene.json / .zip).`
    );
    return;
  }
  if (assets.length > 0) {
    openAssetFiles(recents, into, assets);
  }
  if (environments.length > 0) {
    const targets = environments.map((file) => ({ kind: "environment" as const, file }));
    targets.forEach((t) => recents.add(t));
    into().add(targets.map((t): AddMessage => addMessage(t, nextId("env"))));
  }
  for (const file of scenes) await openSceneFile(file);
  for (const dir of dirs) {
    await openReconstructionFromRoot(recents, into, dir);
  }
}

/** `stat` if the resource is there, undefined if it isn't ours to see. */
async function statOf(uri: vscode.Uri | undefined): Promise<vscode.FileStat | undefined> {
  if (!uri) {
    return undefined;
  }
  try {
    return await vscode.workspace.fs.stat(uri);
  } catch {
    return undefined;
  }
}

export function deactivate() {}
