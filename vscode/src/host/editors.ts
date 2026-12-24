// 3DView as an editor of files: a click on a supported file opens it in a tab of its own, with its own
// scene. Which files do so by default is `contributes.customEditors`' `priority` in package.json (a view
// type has one, hence two): BINARY_EDITOR for formats with nothing to read as text, FILE_EDITOR, offered in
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
const BINARY_EXTS = ["glb", "splat", "spz", "ksplat"];
/** What a click can open here: the asset extensions, and a scene by its whole name (not every .json). */
const SCENE = "scene.json";
const FORMATS = [...ASSET_EXTS, SCENE];
const globOf = (format: string) => (format === SCENE ? SCENE : `*.${format}`);

const editorOf = (ext: string) => (BINARY_EXTS.includes(ext) ? BINARY_EDITOR : FILE_EDITOR);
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
    const isScene = extOf(uri) === "json";
    if (uri.scheme === "file") {
      this.recents.add({ kind: isScene ? "scene" : "asset", file: uri.fsPath });
    }
    new ViewerPanel(this.context, panel, isScene ? await readScene(uri) : [assetMessage(uri.toString(), nextId("asset"))], !isScene);
  }
}

async function readScene(uri: vscode.Uri): Promise<HostToWebview[]> {
  try {
    const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
    return parseScene(text, uri.toString());
  } catch (err) {
    return [{ type: "error", message: `${path.basename(uri.path)}: ${err instanceof Error ? err.message : String(err)}` }];
  }
}

export function registerEditors(context: vscode.ExtensionContext, recents: RecentsProvider): vscode.Disposable[] {
  const editor = new FileEditor(context, recents);
  return [BINARY_EDITOR, FILE_EDITOR].map((viewType) =>
    vscode.window.registerCustomEditorProvider(viewType, editor, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    })
  );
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
