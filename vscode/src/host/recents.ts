import * as vscode from "vscode";
import * as path from "node:path";
import { parseUriList, URI_LIST_MIME } from "@3dview/core";
import { labelOf, pathOf, type OpenTarget } from "./scene";

const KEY = "3dview.recents";
const CAP = 10;

const ICONS: Record<OpenTarget["kind"], string> = {
  colmap: "layers", asset: "package", sequence: "history", environment: "globe", scene: "symbol-structure",
};

/** Whether two entries are the same thing: a sequence and a file of the same folder are not. */
const same = (a: OpenTarget, b: OpenTarget) => a.kind === b.kind && pathOf(a) === pathOf(b);

/**
 * The Activity Bar "3DView" view: a recents launcher. Backed by per-workspace
 * `workspaceState`, it lists recently opened reconstructions/assets (click to
 * re-open) and accepts dropped folders/asset files via the drag-and-drop
 * controller. The host records entries through `add()` whenever something opens.
 */
export class RecentsProvider
  implements vscode.TreeDataProvider<OpenTarget>, vscode.TreeDragAndDropController<OpenTarget>
{
  readonly dropMimeTypes = [URI_LIST_MIME];
  readonly dragMimeTypes: string[] = [];

  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    /** Called with dropped resource URIs; the host resolves folder vs. asset. */
    private readonly onDrop: (uris: vscode.Uri[]) => void
  ) {}

  private list(): OpenTarget[] {
    return this.context.workspaceState.get<OpenTarget[]>(KEY, []);
  }

  private async persist(list: OpenTarget[]): Promise<void> {
    await this.context.workspaceState.update(KEY, list);
    this.changed.fire();
  }

  /** Record (or bump to front) a freshly opened item. */
  add(t: OpenTarget): void {
    const next = [t, ...this.list().filter((x) => !same(x, t))].slice(0, CAP);
    void this.persist(next);
  }

  remove(t: OpenTarget): void {
    void this.persist(this.list().filter((x) => !same(x, t)));
  }

  clear(): void {
    void this.persist([]);
  }

  // --- TreeDataProvider ----------------------------------------------------
  getChildren(element?: OpenTarget): OpenTarget[] {
    return element ? [] : this.list();
  }

  async getTreeItem(t: OpenTarget): Promise<vscode.TreeItem> {
    const item = new vscode.TreeItem(labelOf(t), vscode.TreeItemCollapsibleState.None);
    item.description = vscode.workspace.asRelativePath(t.kind === "sequence" ? pathOf(t) : path.dirname(pathOf(t)));
    item.tooltip = pathOf(t);
    item.iconPath = new vscode.ThemeIcon(ICONS[t.kind]);
    try {
      await vscode.workspace.fs.stat(vscode.Uri.file(t.kind === "sequence" ? t.files[0] : pathOf(t)));
    } catch {
      item.description = "no longer there";
      item.iconPath = new vscode.ThemeIcon("warning");
    }
    item.contextValue = "recent";
    item.command = { command: "3dview.openRecent", title: "Open", arguments: [t] };
    return item;
  }

  // --- TreeDragAndDropController -------------------------------------------
  async handleDrop(
    _target: OpenTarget | undefined,
    dataTransfer: vscode.DataTransfer,
    _token: vscode.CancellationToken
  ): Promise<void> {
    const item = dataTransfer.get(URI_LIST_MIME);
    if (!item) {
      return;
    }
    // Decoded by the same reader the webview's drop zone uses — same payload, same
    // producer, so they must not drift apart.
    const uris = parseUriList(await item.asString()).map((line) => vscode.Uri.parse(line));
    if (uris.length > 0) {
      this.onDrop(uris);
    }
  }
}
