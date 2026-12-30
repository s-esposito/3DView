import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import { contentKey, mapManifestUris } from "@3dview/core";
import type { AddEnvironmentMsg, AddItem, AddKind, HostToWebview, ModelData, ReadFile, SceneAction, WebviewToHost } from "@3dview/core";
import { buildModelData } from "./modelData";
import { addsIn, colmapDirs, filesIn, localize, parseScene, restorable, sourceOf, urlsIn, type AddMessage } from "./scene";
import { sceneText, writeArchive, writeScene } from "./saving";
import { clashes, inOrder, sceneChanges, taking, type SceneChanges } from "./sceneChanges";

/** How long a file must have been left alone before it is read again: it may still be being written. */
const SETTLE_MS = 1000;

/** What only looking at a scene changes: whoever wrote it last has it. */
const VIEWING = new Set([":setView", ":lookThrough", ":timeline", ":physics"]);

let idCounter = 0;
export const nextId = (kind: string) => `${kind}-${++idCounter}`;
/** The ids in `messages` are not given again. */
const spend = (messages: readonly HostToWebview[]) =>
  addsIn(messages).forEach(({ id }) => (idCounter = Math.max(idCounter, Number(/-(\d+)$/.exec(id)?.[1] ?? 0))));

const writtenAt = (file: string | undefined) => (file === undefined ? undefined : fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs);

/** What a tab keeps across a reload of the window (the webview's own state). */
export interface Kept {
  scene: HostToWebview[];
  /** The scene.json that it is in, and whether it changed since. */
  file?: string;
  unsaved?: boolean;
  /** When that file was last written, as far as this viewer knows. */
  written?: number;
}

/** What a scene.json's own editor (editors.ts) is to its viewer: VS Code saves and asks there. */
export interface Tab {
  onEdit(): void;
  /** Its file could be read again, after it could not. */
  onRead(): void;
  /** Whether it is the file on the disk, not one of its past (a diff's). */
  live: boolean;
}

/**
 * One viewer: a webview panel and the scene in it. There is the shared one, which the commands, the
 * Explorer's "Open in 3DView" and Recents add to, and one per file opened in an editor tab (editors.ts).
 *
 * The scene is kept in the form scene.ts describes. The webview reports it as it changes (`syncScene`),
 * and whenever the webview starts over (a reloaded window, a tab moved to another window, a root it was
 * not allowed yet) the scene is sent to it again.
 */
export class ViewerPanel {
  static readonly viewType = "3dview.viewer";
  /** The shared viewer, while it is open. */
  static shared: ViewerPanel | undefined;
  static readonly all = new Set<ViewerPanel>();
  /** Set by activate(): what opens a picker, and what opens resources by URI, for the viewer that asks. */
  static onRequestAdd: ((viewer: ViewerPanel, kind: AddKind) => void) | undefined;
  static onOpenUris: ((viewer: ViewerPanel, uris: string[]) => void) | undefined;
  /** Set by activate(): what lets a person pick a scene to open, and what is told of one that was saved. */
  static onOpenScene: (() => void) | undefined;
  static onSaved: ((file: string) => void) | undefined;

  private readonly disposables: vscode.Disposable[] = [];
  private readonly roots = new Map<string, vscode.Uri>();
  /** The scene as the webview last reported it, or as it is to start: what of it can be read again. */
  scene: HostToWebview[];
  /** All of it: files dropped into the viewer too, which only that has (`blob:`). */
  private whole: HostToWebview[];
  /** The scene.json that it is in, if any, and whether it changed since (without one, since it was opened). */
  file: string | undefined;
  unsaved = false;
  private written: number | undefined;
  /** What that file had in it then; and the scene here when there last was nothing in it to save. */
  private inFile: HostToWebview[] | undefined;
  private clean: HostToWebview[] | undefined;
  /** What both a person and the file (`next`) changed, by `keys`, till they say whose it is to be. */
  private conflict: { next: HostToWebview[]; keys: string[]; names: string[] } | undefined;
  private following: Promise<void> = Promise.resolve();
  /** How many scenes it has had: whether one being saved is still the one there. */
  private scenes = 0;
  /** Who waits for the scene as it is now, and for files that only the webview has. */
  private readonly asked: (() => void)[] = [];
  private readonly reading = new Map<string, (data?: ArrayBuffer) => void>();
  /** Where files dropped into the viewer were saved, and the items they were as they are there. */
  private readonly saved = new Map<string, string>();
  private readonly savedItems = new Map<string, HostToWebview>();
  /** What was added since, by id: not in `scene` yet. */
  private readonly unsynced = new Map<string, AddMessage>();
  /** Every message that added something, by the id of what it added (a group's members too); a model by its folder also. */
  private readonly added = new Map<string, AddMessage>();
  /** The webview listens. What is posted goes through `queue`, one after another. */
  private up = false;
  private started = false;
  private queue: Promise<void> = Promise.resolve();
  /** The last of what was put in it: the webview is asked for the scene with this after it, and says it with each. */
  private mark = 0;
  private readonly watchers = new Map<string, vscode.FileSystemWatcher>();
  private readonly touched = new Set<string>();
  private settling: ReturnType<typeof setTimeout> | undefined;
  /** The messages about each item last read again, first the one that adds it; and which of those items
   *  could not be: they are out of the scene until their file changes once more. */
  private readonly about = new Map<string, HostToWebview[]>();
  private readonly failed = new Set<string>();
  /** Files read again, by how often: a new address each time, or the webview would use its cache. */
  private readonly reads = new Map<string, number>();

  /** The shared viewer, brought up if there is none. */
  static open(context: vscode.ExtensionContext): ViewerPanel {
    if (ViewerPanel.shared) {
      ViewerPanel.shared.panel.reveal();
      return ViewerPanel.shared;
    }
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.window.tabGroups.activeTabGroup.viewColumn;
    const panel = vscode.window.createWebviewPanel(ViewerPanel.viewType, "3DView", column, { retainContextWhenHidden: true });
    return ViewerPanel.share(context, panel, { scene: [] });
  }

  /** Make `panel` the shared viewer: a new one, or the one VS Code brings back after a reload. */
  static share(context: vscode.ExtensionContext, panel: vscode.WebviewPanel, { scene, ...from }: Kept): ViewerPanel {
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, "media", "icon.png");
    const viewer = new ViewerPanel(context, panel, scene, true, undefined, from);
    ViewerPanel.shared = viewer;
    return viewer;
  }

  /** The viewer whose tab is in front. */
  static get active(): ViewerPanel | undefined {
    return [...ViewerPanel.all].find((v) => v.panel.active);
  }

  /** `keeps`: whether the scene comes back as it was left, rather than as its file says (a `scene.json`, whose editor
   *  is `tab`). */
  constructor(
    private readonly context: vscode.ExtensionContext, readonly panel: vscode.WebviewPanel, scene: HostToWebview[],
    private readonly keeps = true, private readonly tab?: Tab, { file, unsaved = false, written = writtenAt(file) }: Omit<Kept, "scene"> = {}
  ) {
    this.scene = this.whole = scene;
    this.file = file;
    this.unsaved = unsaved;
    this.written = written;
    this.note(scene);
    this.watchScene();
    ViewerPanel.all.add(this);
    panel.onDidDispose(() => this.dispose(), null, this.disposables);
    panel.webview.onDidReceiveMessage((msg: WebviewToHost & { kept?: Kept }) => this.onMessage(msg), null, this.disposables);
    this.start();
  }

  /** (Re)load the webview; its "ready" brings the scene. */
  private start(): void {
    this.up = false;
    this.mark++; // what it still says is of before
    // What it had is gone with it.
    for (const tell of this.reading.values()) tell();
    this.reading.clear();
    this.panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "out"), ...this.roots.values()],
    };
    this.panel.webview.html = this.getHtml(this.context.extensionUri);
  }

  /** Add to the scene. */
  add(messages: AddMessage[]): void {
    const allowed = this.note(messages);
    for (const m of messages) this.unsynced.set(m.id, m);
    if (!allowed) this.start();
    else if (this.up) this.send(messages);
  }

  /** The item read from the same files as `message`, if there is one. */
  find(message: AddMessage): string | undefined {
    const files = String(filesIn(message));
    return this.current().find((m): m is AddMessage => addsIn([m]).length > 0 && String(filesIn(m)) === files)?.id;
  }

  select(id: string): void {
    this.post({ type: "selectItem", id });
  }

  private current(): HostToWebview[] {
    return [...this.scene, ...this.unsynced.values()];
  }

  /** Remember what `messages` add, watch their files, and allow the webview the drives they are on: the
   *  drive's root, not the folder, as a root more reloads the webview. Safe: only what is opened gets a
   *  URL. False if a root is new. */
  private note(messages: readonly HostToWebview[]): boolean {
    spend(messages);
    for (const m of addsIn(messages).flatMap((m) => (m.type === "addGroup" ? [m, ...(m.members as AddMessage[])] : [m]))) {
      this.added.set(m.id, m);
      if (m.type === "loadColmap") this.added.set(colmapDirs(m).modelDir, m);
    }
    let known = true;
    for (const uri of [...messages.flatMap(urlsIn).filter((u) => u.includes(":")).map((u) => vscode.Uri.parse(u)), ...(this.file ? [vscode.Uri.file(this.file)] : [])]) {
      const root = uri.scheme === "file"
        ? vscode.Uri.file(path.parse(uri.fsPath).root)
        : uri.with({ path: "/", query: "", fragment: "" });
      if (this.roots.has(root.toString())) continue;
      this.roots.set(root.toString(), root);
      known = false;
    }
    for (const file of messages.flatMap(filesIn)) this.watch(path.dirname(file));
    return known;
  }

  private onMessage(msg: WebviewToHost & { kept?: Kept }): void {
    switch (msg.type) {
      case "ready": {
        // The first time, a tab VS Code brought back says what was in it.
        const first = !this.started;
        this.started = true;
        if (first && this.keeps && msg.kept) {
          ({ scene: this.scene, file: this.file, unsaved: this.unsaved = false, written: this.written = writtenAt(msg.kept.file) } = msg.kept);
          this.whole = this.scene;
          this.watchScene();
          if (!this.note(this.scene)) return this.start();
        }
        this.up = true;
        this.send(this.current(), true);
        this.enqueue(async () => this.post({ type: "sceneFile", path: this.file ?? "", state: this.unsaved ? "changed" : "opened" }));
        break;
      }
      case "syncScene":
        // One from before all that was sent was there is part of a scene: another follows.
        if (msg.mark !== this.mark) break;
        this.keep(msg.manifest.sources, msg.unsaved === true);
        this.asked.splice(0).forEach((tell) => tell());
        break;
      case "sceneAction":
        if (msg.action !== "opened") {
          void this.act(msg.action);
          break;
        }
        this.scenes++;
        if (this.tab) this.post({ type: "sceneFile", path: this.file!, state: "changed" }); // it is in that file from now on
        else this.file = undefined;
        break;
      case "fileRead":
        this.reading.get(String(msg.requestId))?.(msg.data);
        this.reading.delete(String(msg.requestId));
        break;
      case "itemFailed":
        this.hasFailed(msg.id);
        break;
      case "itemLoaded":
        this.failed.delete(msg.id);
        break;
      case "requestAdd":
        ViewerPanel.onRequestAdd?.(this, msg.kind);
        break;
      case "openUris":
        ViewerPanel.onOpenUris?.(this, msg.uris);
        break;
      case "saveFile":
        void this.saveFile(msg.data, msg.suggestedName);
        break;
    }
  }

  /** Run `work` after what is queued. What goes wrong is told, and does not stop what comes after. */
  private enqueue(work: () => Promise<void>): void {
    const mark = ++this.mark;
    this.queue = this.queue.then(work).catch((err) => this.reportError(err)).then(() => {
      if (mark === this.mark) this.post({ type: "askScene", mark });
    });
  }

  /** An item could not be read. One that its file has stays in the scene, for when it can be. */
  private hasFailed(id: string): void {
    const of = (this.about.get(id) ?? this.inFile ?? []).filter((m) => "id" in m && m.id === id);
    if (addsIn(of).length === 0) return;
    this.about.set(id, of);
    this.failed.add(id);
  }

  private keep(sources: HostToWebview[], unsaved: boolean): void {
    this.whole = localize(sources, this.added, (url) => this.saved.get(url) ?? fileOf(url), this.savedItems);
    for (const id of this.failed) if (!this.whole.some((m) => "id" in m && m.id === id)) this.whole.push(...this.about.get(id)!);
    spend(this.whole);
    this.scene = restorable(this.whole);
    this.unsaved = unsaved;
    if (!unsaved) this.clean = this.whole;
    this.unsynced.clear();
    if (this.keeps) void this.panel.webview.postMessage({ type: "3dview.keep", kept: { scene: this.scene, file: this.file, unsaved, written: this.written } satisfies Kept });
    if (unsaved) this.tab?.onEdit();
    if (this === ViewerPanel.shared) {
      const items = addsIn(this.whole).filter((m) => m.type !== "addEnvironment");
      const name = this.file ? path.basename(this.file) : items.length === 0 ? "3DView" : items.length === 1 ? items[0].label! : `3DView (${items.length} items)`;
      this.panel.title = `${unsaved ? "● " : ""}${name}`;
    }
  }

  // --- New, Open, Save ----------------------------------------------------------

  /** Do what the Scene panel's menu or a command says. */
  async act(action: SceneAction): Promise<void> {
    try {
      if (action === "open") ViewerPanel.onOpenScene?.();
      else if (action === "save") await this.save();
      else if (action === "saveFiles") await this.saveFiles();
      else await (this === ViewerPanel.shared ? this : ViewerPanel.open(this.context)).clear();
    } catch (err) {
      this.reportError(err);
    }
  }

  /** The scene as it is now, not as it last was reported; once what is loading is there. */
  private now(): Promise<void> {
    return new Promise((resolve) => {
      this.asked.push(resolve);
      if (this.up) this.post({ type: "askScene" }); // else once it is
    });
  }

  private async clear(): Promise<void> {
    if (await this.mayLeave()) this.restart({ scene: [] });
  }

  /** Show another scene from here on. */
  restart({ scene, file, unsaved = false, written = writtenAt(file) }: Kept): void {
    this.scenes++;
    this.written = written;
    this.scene = this.whole = scene;
    this.file = file;
    this.unsaved = unsaved;
    this.conflict = undefined;
    for (const seen of [this.unsynced, this.about, this.failed]) seen.clear();
    this.note(scene);
    this.watchScene();
    this.start();
  }

  /** Whether the scene may go: a person is asked about changes that are not saved. */
  private async mayLeave(): Promise<boolean> {
    if (this.up) await this.now();
    if (!this.unsaved) return true;
    const answer = await vscode.window.showWarningMessage(`Save the changes to ${this.file ? path.basename(this.file) : "this scene"}?`,
      { modal: true, detail: "They are lost if you don't." }, "Save", "Don't Save");
    return answer === "Save" ? this.save() : answer === "Don't Save";
  }

  /** Save the scene to its file, picked the first time. Whether it was saved. */
  async save(): Promise<boolean> {
    await this.now();
    if (this.tab) {
      await vscode.commands.executeCommand("workbench.action.files.save"); // VS Code's own, which comes back to `write`
      return true;
    }
    const file = this.file ?? (await vscode.window.showSaveDialog({
      title: "Save Scene", saveLabel: "Save Scene", defaultUri: this.beside("scene.json"), filters: { "3DView scene": ["json"] },
    }))?.fsPath;
    if (!file) return false;
    const before = this.whole, state = await this.write(file);
    if (file !== this.file) {
      this.file = file;
      this.written = writtenAt(file);
      this.watchScene(before);
    }
    this.post({ type: "sceneFile", path: file, state });
    ViewerPanel.onSaved?.(file);
    return true;
  }

  /** Save the scene as last reported to `file`: its files as links, those that only the viewer has in a folder there.
   *  Gives whether it changed meanwhile. */
  async write(file: string): Promise<"saved" | "changed"> {
    await this.mayReplace(file);
    const before = this.whole, there = writtenAt(file), sameScene = this.sameScene();
    const { scene, written, missing } = await writeScene(before, file, this.readDropped, () => {
      sameScene();
      if (file === this.file && writtenAt(file) !== there) throw new Error(`${path.basename(file)} was changed by something else while it was saved: save it again`);
    });
    if (file === this.file) {
      this.written = writtenAt(file);
      this.watchScene(before);
    }
    const state = contentKey(this.whole) === contentKey(before) ? "saved" : "changed";
    const urls = (m: HostToWebview) => urlsIn(m).filter((u) => u !== "");
    const items = (m: HostToWebview) => (m.type === "addGroup" ? m.members : [m]);
    before.forEach((m, i) => {
      if (m.type === "addGroup" || sourceOf(m) !== undefined) items(m).forEach((x, k) => {
        const source = sourceOf(x), now = items(scene[i])[k];
        if (source?.startsWith("blob:") && sourceOf(now) !== source) this.savedItems.set(source, now);
      });
      else urls(m).forEach((url, k) => url.startsWith("blob:") && this.saved.set(url, urls(scene[i])[k]));
    });
    const name = path.basename(file);
    if (missing.length > 0) void vscode.window.showWarningMessage(`3DView: saved ${name}, without ${missing.length} dropped file(s) that could not be read.`);
    else if (written > 0) void vscode.window.showInformationMessage(`3DView: saved ${name}, and the ${written} file(s) dropped into the viewer to the folder "files" beside it.`);
    else vscode.window.setStatusBarMessage(`3DView: saved ${name}`, 4000);
    return state;
  }

  /** Its own file may have been written by something else since. That comes in first; where it cannot, a person is asked
   *  before it is lost. */
  private async mayReplace(file: string): Promise<void> {
    if (file === this.file && autoReload()) {
      await this.follow().catch(() => {}); // it cannot be read: asked about below
      if (this.conflict && !(await this.settle(true))) throw new Error("the scene is not saved");
    }
    const now = writtenAt(file);
    if (file !== this.file || now === undefined || now === this.written) return;
    const answer = await vscode.window.showWarningMessage(`${path.basename(file)} was changed by something else since it was opened here.`,
      { modal: true, detail: "Saving replaces those changes with the scene as it is here." }, "Overwrite");
    if (!answer) throw new Error(`${path.basename(file)} changed on the disk: the scene is not saved`);
  }

  /** What throws once another scene is in the place of this one. */
  private sameScene(): () => void {
    const { scenes } = this;
    return () => {
      if (this.scenes !== scenes) throw new Error("another scene was opened meanwhile: the one before was not saved");
    };
  }

  /** The tab's file has the scene, as it is now or as it was when it was asked for. */
  isSaved(state: "saved" | "changed"): void {
    this.post({ type: "sceneFile", path: this.file!, state });
    if (state === "changed") setTimeout(() => this.tab?.onEdit(), 100); // after VS Code has taken it for saved
  }

  /** The text of its scene.json, to be brought back after a crash or a restart. */
  backup(): string {
    if (this.whole.length !== this.scene.length) throw new Error("the scene has files that were dropped into the viewer: save it to keep them");
    return JSON.stringify({ ...JSON.parse(sceneText(this.scene, path.dirname(this.file!))), written: this.written });
  }

  /** Save the scene with every file it needs, as a .zip. */
  private async saveFiles(): Promise<void> {
    await this.now();
    const name = this.file ? path.basename(this.file).replace(/(\.scene)?\.json$/i, "") : "scene";
    const uri = await vscode.window.showSaveDialog({
      title: "Save Scene with Its Files", saveLabel: "Save", defaultUri: this.beside(`${name === "scene" && this.file ? path.basename(path.dirname(this.file)) : name}.zip`), filters: { "Scene with its files": ["zip"] },
    });
    if (uri) await this.writeZip(uri.fsPath);
  }

  async writeZip(file: string): Promise<void> {
    const left = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Saving ${path.basename(file)}` },
      (progress) => writeArchive(this.whole, file, this.readDropped, (message) => progress.report({ message }), this.sameScene()));
    const saved = `3DView: saved ${path.basename(file)}`, uri = vscode.Uri.file(file);
    const choice = left.length > 0
      ? await vscode.window.showWarningMessage(`${saved}, but could not read ${left.slice(0, 3).join(", ")}${left.length > 3 ? ` and ${left.length - 3} more` : ""}.`, "Reveal")
      : await vscode.window.showInformationMessage(saved, "Reveal");
    if (choice) void reveal(uri);
  }

  /** Where a file of this name is offered to go: beside the scene's, else in the workspace, else beside its first item's. */
  private beside(name: string): vscode.Uri {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath, [first] = this.scene.flatMap(filesIn);
    const dir = this.file ? path.dirname(this.file) : folder ?? (first && path.dirname(first));
    return vscode.Uri.file(dir ? path.join(dir, name) : name);
  }

  /** The bytes of a file that only the webview has. */
  private readonly readDropped: ReadFile = async (url, beside) => {
    const requestId = `file-${++idCounter}`;
    const data = await new Promise<ArrayBuffer | undefined>((resolve) => {
      this.reading.set(requestId, resolve);
      this.post({ type: "readFile", requestId, url, ...(beside !== undefined && { beside }) });
    });
    if (!data) throw new Error(`${url} could not be read`);
    return new Blob([data]);
  };

  /** Post `messages` in their order, each made ready for the webview; `starting`: they are the whole scene. */
  private send(messages: HostToWebview[], starting = false): void {
    this.enqueue(async () => {
      for (const m of messages) for (const ready of await this.ready([m], false, starting)) this.post(ready);
    });
  }

  private async ready(messages: readonly HostToWebview[], undo = false, starting = false): Promise<HostToWebview[]> {
    const all: HostToWebview[] = [];
    for (const m of messages) {
      const one = await this.prepare(m, starting, undo);
      if (one) all.push(one);
      else if (undo) all.push({ type: "error", message: `${(m as AddMessage).label} could not be read when it was changed: it does not come back` });
    }
    return all;
  }

  /** A message of the scene as the webview takes it, or undefined for a model that could not be read. `undo`: only to be
   *  had back, and nothing is said meanwhile. */
  private async prepare(m: HostToWebview, starting = false, undo = false): Promise<HostToWebview | undefined> {
    switch (m.type) {
      case "loadColmap":
        return this.readModel(m, undo);
      case "addGroup": {
        // One after another: a model is parsed into memory here.
        const members: AddItem[] = [];
        for (const member of m.members) {
          const ready = await this.prepare(member, false, undo);
          if (ready) members.push(ready as AddItem);
        }
        return members.length > 0 ? { ...m, members } : undefined;
      }
      case "setView":
        // Where it was left, not where Home goes; a scene file's view is both.
        return starting && this.keeps ? { ...m, once: true } : m;
      default:
        return this.addressed(m);
    }
  }

  /** `m` with its files at addresses the webview can load. */
  private addressed(m: HostToWebview): HostToWebview {
    return mapManifestUris(m, (url) => {
      const reads = this.reads.get(url);
      return this.panel.webview.asWebviewUri(vscode.Uri.parse(url)).with(reads ? { query: `v=${reads}` } : {}).toString();
    });
  }

  private async readModel(m: Extract<HostToWebview, { type: "loadColmap" }>, undo: boolean): Promise<HostToWebview | undefined> {
    const { modelDir, imagesDir } = colmapDirs(m);
    if (!undo) this.post({ type: "loading", message: `Loading ${m.label}…` });
    await new Promise((resolve) => setTimeout(resolve)); // the message first: parsing blocks
    try {
      const data = buildModelData(modelDir);
      if (imagesDir) this.attachImageUris(data, imagesDir);
      return { type: "addReconstruction", id: m.id, label: m.label, data, source: modelDir, ...(m.panes && { panes: m.panes }) };
    } catch (err) {
      if (undo) return undefined;
      this.hasFailed(m.id);
      this.unsynced.delete(m.id);
      this.reportError(err);
      return undefined;
    }
  }

  /**
   * Resolve each camera's source image to a webview URI, when the file exists
   * under `imagesRoot`. Leaves `imageUri` undefined otherwise.
   */
  private attachImageUris(data: ModelData, imagesRoot: string) {
    for (const cam of data.cameras) {
      const file = path.join(imagesRoot, cam.name);
      // Guard against `name` escaping the images root (e.g. "../secret").
      const rel = path.relative(imagesRoot, file);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        continue;
      }
      if (fs.existsSync(file)) {
        cam.imageUri = this.panel.webview.asWebviewUri(vscode.Uri.file(file)).toString();
      }
    }
  }

  // --- Files that change ------------------------------------------------------

  /** Watch the files directly in `dir`: a watcher per folder, as a sequence has hundreds in one. */
  private watch(dir: string): void {
    if (this.watchers.has(dir)) return;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), "*"));
    const touch = (uri: vscode.Uri) => {
      if (!autoReload()) return;
      this.touched.add(uri.fsPath);
      clearTimeout(this.settling);
      this.settling = setTimeout(() => {
        const files = new Set(this.touched);
        this.touched.clear();
        this.reload((m) => filesIn(m).some((f) => files.has(f)));
        if (this.file && files.has(this.file)) this.follow().then(() => this.settle()).catch((err) => this.reportError(err));
      }, SETTLE_MS);
    };
    watcher.onDidChange(touch);
    watcher.onDidCreate(touch); // written elsewhere and moved into place
    this.watchers.set(dir, watcher);
  }

  /** Follow what is written to its scene.json from here on. */
  private watchScene(saved?: HostToWebview[]): void {
    [this.inFile, this.clean] = [undefined, saved];
    if (!this.file || this.tab?.live === false) return;
    this.watch(path.dirname(this.file));
    if (writtenAt(this.file) !== this.written) return; // not as it was read
    try {
      this.inFile = this.readScene();
    } catch { /* its editor says so */ }
  }

  private readScene = (): HostToWebview[] => parseScene(fs.readFileSync(this.file!, "utf8"), vscode.Uri.file(this.file!).toString());

  /** Its scene.json was written by something else: what changed in it changes here, and the rest stays as it is, with what is
   *  not saved yet. What both changed is a `conflict`. One after another: a save waits for it too. */
  private follow(): Promise<void> {
    const run = this.following.then(() => this.merge());
    this.following = run.catch(() => {});
    return run;
  }

  private async merge(): Promise<void> {
    const { file, scenes } = this;
    if (!this.up || !file || this.tab?.live === false || [undefined, this.written].includes(writtenAt(file))) return;
    await this.now();
    const written = writtenAt(file), next = this.readScene(), was = this.inFile;
    if (this.scenes !== scenes || written === this.written) return;
    if (!was) { // nothing to tell the difference from
      if (this.unsaved) return; // saving asks
      this.restart({ scene: next, file });
      return this.tab?.onRead();
    }
    const changes = sceneChanges(was, next), mine: SceneChanges = this.unsaved ? sceneChanges(this.clean ?? was, this.whole) : new Map();
    const clash = clashes(changes, mine, this.whole, next).filter((key) => !VIEWING.has(key));
    const reframed = same(framing(was), framing(next)); // a camera is only to fit items again: one that the person moved stays
    if (reframed && clash.includes(":frameItems")) {
      clash.splice(clash.indexOf(":frameItems"), 1);
      changes.delete(":frameItems");
    }
    // One not answered yet is still one, unless the file has it as it is here by now.
    const open = this.conflict ? sceneChanges(this.whole, next) : new Map<string, unknown>();
    const both = [...new Set([...changes.keys(), ...(this.conflict?.keys ?? [])])]
      .filter((key) => clash.includes(key) || (this.conflict?.keys.includes(key) && open.has(key)));
    [this.inFile, this.written] = [next, written];
    const label = (id: string) => ([...this.whole, ...next].find((m) => "id" in m && m.id === id && "label" in m) as { label?: string } | undefined)?.label ?? id;
    const names = both.map((key) => (key.startsWith(":") ? key.replace(/^:(configure\.|set)?/, "").toLowerCase() : label(key)));
    this.conflict = both.length > 0 ? { next, keys: both, names } : undefined;
    await this.take(was, next, (key) => !both.includes(key) && changes.has(key));
  }

  /** Change here what `which` picks of what differs between two scenes, as one step that a person can undo. */
  private async take(from: HostToWebview[], to: HostToWebview[], which: (key: string) => boolean): Promise<void> {
    const pick = (changes: SceneChanges) => new Map([...changes].filter(([key]) => which(key)));
    const changes = pick(sceneChanges(from, to)), keys = new Set(changes.keys());
    if (keys.size === 0) return;
    // Changed here, or saved over it since: there is something to save after it.
    const { unsaved, file, written } = this, state = unsaved || this.inFile !== to ? "changed" : "opened";
    const tell = () => this.post({ type: "sceneFile", path: file!, state });
    for (const key of keys) for (const seen of [this.about, this.failed]) seen.delete(key);
    const messages = inOrder(changes.values()), back = [...pick(sceneChanges(to, from))].filter(([key]) => !VIEWING.has(key) && key !== ":frameItems").map(([, m]) => m);
    // Cameras that are placed anew go back to where they are now.
    const placed = new Set(messages.flatMap((m) => (m.type === "frameItems" && m.camera && !keys.has(m.camera) ? [m.camera] : [])));
    const undo = inOrder([...back, this.whole.filter((m) => "id" in m && placed.has(m.id!)).map((m) => (m.type === "addCamera" ? { ...m, type: "setCamera" } : m) as HostToWebview)]);
    if (state === "opened") tell(); // before it, too: what of it is reported early is no change to save
    if (this.note(messages)) {
      this.enqueue(async () => {
        const ready = await this.ready(messages);
        if (undo.length === 0) ready.forEach((m) => this.post(m)); // only looked at in another way
        else this.post({ type: "step", label: `Changes to ${path.basename(file!)}`, messages: ready, undo: await this.ready(undo, true) });
        tell();
      });
    } else {
      const { conflict } = this;
      this.restart({ scene: taking(this.whole, to, keys), file, unsaved: state === "changed", written }); // the webview starts over
      this.conflict = conflict;
    }
    await this.queue;
    await this.now();
    if (unsaved && this.inFile === to && this.clean) this.clean = taking(this.clean, this.whole, keys); // that is no change of the person's
  }

  /** Have a person say whose is to be what both changed, if anything is; `saving`: before that goes on. False: they did not say. */
  private async settle(saving = false): Promise<boolean> {
    const { conflict, scenes } = this;
    if (!conflict) return true;
    const theirs = await this.wantsTheirs(conflict.names, saving);
    if (theirs === undefined) return false; // saving asks again
    if (this.conflict !== conflict || this.scenes !== scenes) return !this.conflict; // answered elsewhere, or there is more by now
    this.conflict = undefined;
    if (!theirs) return true;
    await this.now();
    await this.take(this.whole, conflict.next, (key) => conflict.keys.includes(key));
    return true;
  }

  /** Whether what both a person and the file changed is to be as the file has it; undefined: they did not say. */
  private async wantsTheirs(names: string[], modal: boolean): Promise<boolean | undefined> {
    const text = `${path.basename(this.file!)} was changed by something else, where you changed it too: ${names.join(", ")}.`;
    const answer = await vscode.window.showWarningMessage(text, { modal }, "Keep Mine", "Use the File's");
    return answer && answer === "Use the File's";
  }

  /** Read again the items `which` picks (default: all), each keeping its place, look and the view. */
  reload(which: (m: HostToWebview) => boolean = () => true): void {
    if (!this.up) return;
    this.enqueue(async () => {
      const scene = this.current();
      const view = scene.find((m) => m.type === "setView");
      const inScene = new Set(addsIn(scene).map((m) => m.id).filter((id) => !this.failed.has(id)));
      for (const m of addsIn(scene)) {
        const about = scene.filter((x) => "id" in x && x.id === m.id); // some name files too: its values, its animation
        if (urlsIn(m).length === 0 || !about.some(which)) continue;
        this.about.set(m.id, about);
        for (const url of about.flatMap(urlsIn)) this.reads.set(url, (this.reads.get(url) ?? 0) + 1);
        if (m.type === "addEnvironment" && inScene.has(m.id)) { // added again it would take every pane
          const { source, name } = this.addressed(m) as AddEnvironmentMsg;
          this.post({ type: "setEnvironment", id: m.id, source, name });
          continue;
        }
        const messages: HostToWebview[] = [];
        for (const x of about) {
          const ready = await this.prepare(x);
          if (!ready && x === m) break; // unreadable: what is shown stays
          if (ready) messages.push(ready);
        }
        if (messages.length === 0) continue;
        // It takes the place of the one there, and the view stays; the only content, back after it could not
        // be read, would have the view fitted to it.
        if (m.type !== "addEnvironment" && view && addsIn(scene).every((x) => x.type === "addEnvironment")) this.post({ ...view, once: true } as HostToWebview);
        messages.forEach((x) => this.post(x));
      }
    });
  }

  /** Save a file the viewer made (a data URL: a picture, a video) where the user says. */
  private async saveFile(data: string, suggestedName: string): Promise<void> {
    const bytes = Buffer.from(data.slice(data.indexOf(",") + 1), "base64");
    const ext = path.extname(suggestedName).slice(1);
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uri = await vscode.window.showSaveDialog({
      defaultUri: folder ? vscode.Uri.joinPath(folder, suggestedName) : vscode.Uri.file(suggestedName),
      filters: { [({ png: "Images", zip: "Archives" } as Record<string, string>)[ext] ?? "Videos"]: [ext] },
    });
    if (!uri) return;
    try {
      await vscode.workspace.fs.writeFile(uri, bytes);
    } catch (err) {
      this.reportError(err);
      return;
    }
    const choice = await vscode.window.showInformationMessage(`3DView: saved ${path.basename(uri.fsPath)}`, "Open", "Reveal");
    if (choice === "Open") void vscode.commands.executeCommand("vscode.open", uri);
    else if (choice === "Reveal") void reveal(uri);
  }

  /** VS Code asks about unsaved changes only where a file's own editor closes: this one is to be had back. */
  private async offerBack(): Promise<void> {
    const { scene, file, written } = this;
    if (scene.length === 0 || !(await vscode.window.showWarningMessage("3DView: the scene was closed with changes that are not saved.", "Open Again"))) return;
    const viewer = ViewerPanel.open(this.context);
    if (await viewer.mayLeave()) viewer.restart({ scene, file, unsaved: true, written });
  }

  private reportError(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.post({ type: "error", message });
    void vscode.window.showErrorMessage(`3DView: ${message}`);
  }

  post(msg: HostToWebview): void {
    void this.panel.webview.postMessage(msg);
  }

  private dispose(): void {
    if (ViewerPanel.shared === this) ViewerPanel.shared = undefined;
    ViewerPanel.all.delete(this);
    clearTimeout(this.settling);
    for (const d of [...this.disposables, ...this.watchers.values()]) d.dispose();
    if (this.unsaved && !this.tab) void this.offerBack();
  }

  private getHtml(extensionUri: vscode.Uri): string {
    const webview = this.panel.webview;
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(extensionUri, "out", "webview.js")
    );
    const nonce = getNonce();
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} blob: data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      // 'wasm-unsafe-eval' lets the Spark splat decoder compile its WebAssembly;
      // it runs inside a blob: Web Worker (worker-src), which inherits this policy.
      `script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`,
      `worker-src blob:`,
      // Asset loaders (glTF/OBJ/PLY) fetch the file and its sibling assets as
      // webview resources (our resource origin). `blob:` is required because
      // GLTFLoader decodes a GLB's embedded (bufferView) textures — e.g. the
      // WebP images in this repo's GLBs — by wrapping their bytes in a `blob:`
      // URL that its `ImageBitmapLoader` then `fetch`es (img-src's `blob:` does
      // not cover this — it's a fetch, not an `<img>`). `data:` is required
      // because the Spark splat worker loads its WebAssembly from an inlined
      // `data:application/wasm;base64,…` URL.
      `connect-src ${webview.cspSource} blob: data:`,
    ].join("; ");

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>3DView</title>
  <style>
    html, body { margin: 0; height: 100%; overflow: hidden; background: var(--vscode-editor-background); }
    canvas { display: block; position: fixed; top: 0; left: 0; }
    #status {
      position: fixed; inset: 0; z-index: 20;
      display: flex; align-items: center; justify-content: center;
      font-family: var(--vscode-font-family);
      color: var(--vscode-descriptionForeground);
      pointer-events: none;
    }
  </style>
</head>
<body>
  <div id="status" style="display: none"></div>
  <!-- Till the viewer's own cover takes its place: the script takes a moment to arrive. -->
  <div id="viewer-starting" style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;color:#8a8a8a">Loading 3DView…</div>
  <!-- VS Code host adapter: expose the neutral bridge the host-agnostic bundle
       expects (window.__viewerHost), wrapping VS Code's acquireVsCodeApi(). This
       is the ONLY place acquireVsCodeApi is named; the bundle never references it. -->
  <script nonce="${nonce}">
    const api = acquireVsCodeApi();
    window.__viewerHost = {
      // What this tab was last told to keep comes back with "ready": VS Code gives it to the same tab
      // after a reload.
      postMessage: (msg) => api.postMessage(msg.type === "ready" ? { ...msg, kept: api.getState() } : msg),
      opensUris: true, savesFiles: true, syncsScene: true, savesScenes: true, config: ${JSON.stringify({ theme: viewerTheme() })},
    };
    addEventListener("message", ({ data }) => { if (data?.type === "3dview.keep") api.setState(data.kept); });
  </script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const framing = (scene: readonly HostToWebview[]) => scene.filter((m) => m.type === "frameItems");

/** Whether what is written to the files of a scene, or to it, is to show. */
const autoReload = () => vscode.workspace.getConfiguration("3dview").get("autoReload", true);

/** The viewer's theme closest to VS Code's: what it starts in, its own switcher changes it from there. */
export function viewerTheme(): "light" | "dark" {
  const { kind } = vscode.window.activeColorTheme;
  return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight ? "light" : "dark";
}

/** Show `uri` where files are looked for: the Explorer for one of the workspace's (over a remote connection
 *  there is no other), else the system's file manager. */
export function reveal(uri: vscode.Uri): Thenable<unknown> {
  const inWorkspace = vscode.workspace.getWorkspaceFolder(uri) !== undefined;
  return vscode.commands.executeCommand(inWorkspace ? "revealInExplorer" : "revealFileInOS", uri);
}

/** The file URL behind an address `asWebviewUri` made, undefined for anything else. */
function fileOf(address: string): string | undefined {
  if (address.startsWith("file:")) return address;
  return /^https:\/\/[^/]*\.vscode-resource\./.test(address) ? vscode.Uri.file(vscode.Uri.parse(address).path).toString() : undefined;
}

function getNonce(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}
