// 3DView as an editor of files: a click on a supported file opens it in a tab of its own, with its own
// scene. Which files do so by default is `contributes.customEditors`' `priority` in package.json (a view
// type has one, hence several): BINARY_EDITOR for formats with nothing to read as text, FILE_EDITOR, offered in
// "Reopen With...", for the rest. The user changes that per format with setDefaultViewer.
import * as vscode from "vscode";
import * as path from "node:path";
import { ASSET_EXTS } from "@3dview/core";
import type { HostToWebview } from "@3dview/core";
import { ViewerPanel, nextId } from "./panel";
import type { RecentsProvider } from "./recents";
import { assetMessage, parseScene } from "./scene";

const BINARY_EDITOR = "3dview.binary";
const FILE_EDITOR = "3dview.file";
/** A scene.json, which is edited: one editor per file, saved by VS Code's own Save. */
const SCENE_EDITOR = "3dview.scene";
const BINARY_EXTS = ["glb", "splat", "spz", "ksplat"];
/** What a click can open here: the asset extensions, and a scene by its whole name (not every .json). */
const SCENE = "scene.json";
const FORMATS = [...ASSET_EXTS, SCENE];
const globOf = (format: string) => (format === SCENE ? SCENE : `*.${format}`);

const editorOf = (format: string) => (BINARY_EXTS.includes(format) ? BINARY_EDITOR : /json$/.test(format) ? SCENE_EDITOR : FILE_EDITOR);
const extOf = (uri: vscode.Uri) => path.extname(uri.path).slice(1).toLowerCase();

/** Open a file in a tab of its own. */
export function openInTab(uri: vscode.Uri): void {
  void vscode.commands.executeCommand("vscode.openWith", uri, editorOf(extOf(uri)));
}

class FileEditor implements vscode.CustomReadonlyEditorProvider {
  constructor(private readonly context: vscode.ExtensionContext, private readonly recents: RecentsProvider) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose() {} };
  }

  async resolveCustomEditor({ uri }: vscode.CustomDocument, panel: vscode.WebviewPanel): Promise<void> {
    if (uri.scheme === "file") this.recents.add({ kind: "asset", file: uri.fsPath });
    new ViewerPanel(this.context, panel, [assetMessage(uri.toString(), nextId("asset"))]);
  }
}

/** An open scene.json: its viewer has the scene. */
class SceneFile implements vscode.CustomDocument {
  viewer: ViewerPanel | undefined;
  /** Why it could not be read, if so: what is shown is not what is in it, and must not be saved over it. */
  unread: string | undefined;
  /** `backup`: where VS Code kept its unsaved changes, over a restart. */
  constructor(readonly uri: vscode.Uri, readonly backup: vscode.Uri | undefined) {}
  dispose() {}
}

class SceneEditor implements vscode.CustomEditorProvider<SceneFile> {
  private readonly edits = new vscode.EventEmitter<vscode.CustomDocumentContentChangeEvent<SceneFile>>();
  readonly onDidChangeCustomDocument = this.edits.event;
  constructor(private readonly context: vscode.ExtensionContext, private readonly recents: RecentsProvider) {}

  openCustomDocument(uri: vscode.Uri, { backupId }: vscode.CustomDocumentOpenContext): SceneFile {
    return new SceneFile(uri, backupId ? vscode.Uri.parse(backupId) : undefined);
  }

  async resolveCustomEditor(document: SceneFile, panel: vscode.WebviewPanel): Promise<void> {
    const { uri, backup } = document;
    if (uri.scheme === "file") this.recents.add({ kind: "scene", file: uri.fsPath });
    const written = backup && (await writtenBefore(backup)); // another program may have changed the file since
    document.viewer = new ViewerPanel(this.context, panel, await readScene(document, backup), false,
      { onEdit: () => this.edits.fire({ document }), onRead: () => (document.unread = undefined), live: uri.scheme === "file" }, { file: uri.fsPath, unsaved: backup !== undefined, written });
  }

  async saveCustomDocument({ uri, viewer, unread }: SceneFile): Promise<void> {
    if (uri.scheme !== "file") throw new Error("a scene can be saved to a file on disk only");
    if (unread) throw new Error(`what is in the file could not be read (${unread}), and would be lost. Save it as another file.`);
    viewer!.isSaved(await viewer!.write(uri.fsPath));
  }

  async saveCustomDocumentAs({ viewer }: SceneFile, to: vscode.Uri): Promise<void> {
    if (to.scheme !== "file") throw new Error("a scene can be saved to a file on disk only");
    await viewer!.write(to.fsPath);
  }

  async revertCustomDocument(document: SceneFile): Promise<void> {
    document.viewer!.restart({ scene: await readScene(document), file: document.uri.fsPath });
  }

  async backupCustomDocument({ viewer, unread }: SceneFile, { destination }: vscode.CustomDocumentBackupContext): Promise<vscode.CustomDocumentBackup> {
    if (unread) throw new Error("its file could not be read"); // brought back, it would be saved over that
    await vscode.workspace.fs.writeFile(destination, Buffer.from(viewer!.backup()));
    return { id: destination.toString(), delete: () => void vscode.workspace.fs.delete(destination).then(undefined, () => undefined) };
  }
}

/** When the scene's file had been written last, as the `copy` of its unsaved changes says. */
async function writtenBefore(copy: vscode.Uri): Promise<number | undefined> {
  try {
    return (JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(copy)).toString("utf8")) as { written?: number }).written;
  } catch {
    return undefined; // readScene says so
  }
}

/** The scene in its file, or in the `copy` kept of it. */
async function readScene(document: SceneFile, copy = document.uri): Promise<HostToWebview[]> {
  const { uri } = document;
  document.unread = undefined;
  try {
    const text = Buffer.from(await vscode.workspace.fs.readFile(copy)).toString("utf8");
    return parseScene(text, uri.toString());
  } catch (err) {
    document.unread = err instanceof Error ? err.message : String(err);
    return [{ type: "error", message: `${path.basename(uri.path)}: ${document.unread}` }];
  }
}

export function registerEditors(context: vscode.ExtensionContext, recents: RecentsProvider): vscode.Disposable[] {
  const files = new FileEditor(context, recents), webviewOptions = { retainContextWhenHidden: true };
  return [
    ...[BINARY_EDITOR, FILE_EDITOR].map((viewType) =>
      vscode.window.registerCustomEditorProvider(viewType, files, { webviewOptions, supportsMultipleEditorsPerDocument: true })),
    vscode.window.registerCustomEditorProvider(SCENE_EDITOR, new SceneEditor(context, recents), { webviewOptions }),
  ];
}

/** A scene.json that opened in 3DView by default did so in FILE_EDITOR, before it had an editor of its own (2.23). */
export async function keepSceneDefault(): Promise<void> {
  const config = vscode.workspace.getConfiguration("workbench");
  const associations = config.inspect<Record<string, string>>("editorAssociations")?.globalValue;
  if (associations?.[SCENE] !== FILE_EDITOR) return;
  await config.update("editorAssociations", { ...associations, [SCENE]: SCENE_EDITOR }, vscode.ConfigurationTarget.Global);
}

/** Which of our formats open in 3DView, given the user's `workbench.editorAssociations`. */
export function defaultsIn(associations: Record<string, string>): string[] {
  return FORMATS.filter((ext) => {
    const editor = associations[globOf(ext)];
    return editor === undefined ? BINARY_EXTS.includes(ext) : editor === editorOf(ext);
  });
}

/** `associations` with exactly `chosen` of our formats opening in 3DView. One taken from 3DView goes back
 *  to what VS Code would do; one that never was 3DView's is not touched. */
export function withDefaults(associations: Record<string, string>, chosen: readonly string[]): Record<string, string> {
  const out = { ...associations };
  const before = defaultsIn(associations);
  for (const ext of FORMATS) {
    const glob = globOf(ext);
    // Said even where it is so by default: another extension may claim the format too.
    if (chosen.includes(ext)) out[glob] = editorOf(ext);
    else if (BINARY_EXTS.includes(ext) && before.includes(ext)) out[glob] = "default";
    else if (before.includes(ext)) delete out[glob];
  }
  return out;
}

const NAMES: Record<string, string> = {
  glb: "glTF mesh, binary", gltf: "glTF mesh; text otherwise", obj: "OBJ mesh; text otherwise",
  ply: "Mesh, point cloud or 3D Gaussian splats", splat: "3D Gaussian splats", spz: "3D Gaussian splats, compressed",
  ksplat: "3D Gaussian splats, compressed", npz: "NumPy archive: point tracks, GNM Head or Body, breakable object",
  npy: "NumPy array: point tracks",
  png: "Picture", jpg: "Picture", jpeg: "Picture", webp: "Picture", mp4: "Video", webm: "Video", [SCENE]: "Scene saved by 3DView; text otherwise",
};

/** The command: tick the formats a click opens in 3DView. */
export async function setDefaultViewer(): Promise<void> {
  const config = vscode.workspace.getConfiguration("workbench");
  const associations = config.inspect<Record<string, string>>("editorAssociations")?.globalValue ?? {};
  const now = defaultsIn(associations);
  const picked = await vscode.window.showQuickPick(
    FORMATS.map((ext) => {
      const other = associations[globOf(ext)];
      const taken = other && !now.includes(ext) && other !== "default" ? `now: ${other}` : undefined;
      return { label: ext === SCENE ? ext : `.${ext}`, description: NAMES[ext], detail: taken, ext, picked: now.includes(ext) };
    }),
    { canPickMany: true, title: "Open these files in 3DView", placeHolder: "Ticked formats open in 3DView when clicked" }
  );
  if (!picked) return;
  await config.update("editorAssociations", withDefaults(associations, picked.map((p) => p.ext)), vscode.ConfigurationTarget.Global);
}
