// New, Open and Save, as a person does them: the menu in the Scene panel's head and its keys. A host with files of its own
// (VS Code) does them itself; in a browser a scene is saved over its file where that is allowed, else downloaded.
import type { PanelName, SceneAction } from "../../shared/messages";
import type { SceneDocument } from "../sceneDocument";
import { filePicker, type MenuEntry } from "./components";
import { ask } from "./overlays";

/** What browsers have beyond TypeScript's own types (Chromium's, and not inside another site's page). */
interface FilePickers {
  showOpenFilePicker(options: object): Promise<FileSystemFileHandle[]>;
  showSaveFilePicker(options: object): Promise<FileSystemFileHandle>;
}
type Writable = FileSystemFileHandle & { requestPermission?(options: { mode: "readwrite" }): Promise<PermissionState> };

const JSON_TYPE = { description: "Scene", accept: { "application/json": [".json"] } };
const ZIP_TYPE = { description: "Scene with its files", accept: { "application/zip": [".zip"] } };

/** The file a person picks; null: none. Undefined: this page may not ask that way. */
async function pick(ask: (from: FilePickers) => Promise<FileSystemFileHandle>): Promise<FileSystemFileHandle | null | undefined> {
  if (!("showSaveFilePicker" in window)) return undefined;
  try {
    return await ask(window as unknown as FilePickers);
  } catch (err) {
    return (err as Error).name === "AbortError" ? null : undefined;
  }
}

export class SceneMenu {
  private busy = false;
  /** Files that are only here, and that a person chose to save without. */
  private leftOut = new Set<string>();

  constructor(
    readonly scene: SceneDocument,
    private readonly ways: {
      /** The host does it itself. */
      host?: (action: SceneAction) => void;
      /** Gives a person a file; whether they have it: false where only the host will know, and say so (`sceneFile`). */
      give(file: Blob, name: string): Promise<boolean>;
      /** Whether some of the scene is still on its way in. */
      isPartial(): boolean;
      /** What went wrong, or is to be known. */
      say(message: string): void;
      /** What the page lets a person do. */
      may(): { edit: boolean; panels: PanelName[] };
    }
  ) {}

  /** To save is to edit or to capture: a page that offers neither has no menu, nor its keys. */
  get offered(): boolean {
    const { edit, panels } = this.ways.may();
    return panels.includes("scene") && (edit || panels.includes("capture"));
  }

  entries(): MenuEntry[] {
    const entry = (action: SceneAction, label: string, title: string, key?: string) => ({ label, title, key, onClick: () => this.run(action) });
    return [
      ...(this.ways.may().edit ? [
        entry("new", "New", "An empty scene"),
        entry("open", "Open…", "A scene saved before: a scene.json, or a .zip with its files", this.ways.host ? undefined : "Ctrl+O"),
      ] : []),
      entry("save", "Save", "Everything in the scene, its files as links to where they are", "Ctrl+S"),
      entry("saveFiles", "Save with its files…", "One .zip with a copy of every file: to share it, move it, or keep it"),
    ];
  }

  /** The keys, whatever has the focus; whether it was one of them. Not where the host has them. */
  onKey(e: KeyboardEvent): boolean {
    const action = !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey ? undefined : ({ s: "save", o: "open" } as const)[e.key.toLowerCase()];
    if (!action || this.ways.host || !this.offered || (action === "open" && !this.ways.may().edit)) return false;
    e.preventDefault();
    this.run(action);
    return true;
  }

  private run(action: SceneAction): void {
    if (this.ways.host) return this.ways.host(action);
    if (this.busy) return;
    this.busy = true;
    const does: Record<SceneAction, () => Promise<unknown>> = {
      new: () => this.clear(), open: () => this.open(), save: () => this.save(), saveFiles: () => this.save(true),
    };
    does[action]().catch((err: Error) => this.ways.say(err.message)).finally(() => (this.busy = false));
  }

  /** Whether the scene there may go: changes that are not saved are asked about. */
  private async leave(): Promise<boolean> {
    if (!this.scene.unsaved) return true;
    const answer = await ask(this.scene.name || "This scene", "Its changes are not saved.", [
      { value: "save", label: "Save", title: "Save it first" },
      { value: "leave", label: "Don't save", title: "The changes are lost" },
    ]);
    return answer === "save" ? this.save() : answer === "leave";
  }

  private async clear(): Promise<void> {
    if (await this.leave()) await this.scene.open({ type: "openScene", manifest: { version: 2, sources: [] } });
  }

  private async open(): Promise<void> {
    const handle = await pick(async (from) => (await from.showOpenFilePicker({ types: [{ description: "Scenes", accept: { ...JSON_TYPE.accept, ...ZIP_TYPE.accept } }] }))[0]);
    if (handle === null) return;
    if (handle) return this.take(await handle.getFile(), handle);
    filePicker(".json,.zip", ([file]) => void this.take(file).catch((err: Error) => this.ways.say(err.message))).click();
  }

  /** Asks about unsaved changes only now: a browser opens one file dialog per click, and saving them may need its own. */
  private async take(file: File, handle?: FileSystemFileHandle): Promise<void> {
    if (!(await this.leave())) return;
    const missing = await this.scene.take(new Map([[file.name, async () => file]]), false, handle);
    if (missing.length > 0) this.ways.say(lacks(missing));
  }

  /** `files`: with a copy of them. Not said: as it was saved last, but asked when there are new ones that are only here.
   *  Whether it was saved. */
  private async save(files?: boolean): Promise<boolean> {
    if (this.ways.isPartial()) throw new Error("the scene is still loading: save it once it is all there");
    const { scene } = this, zipped = (file: FileSystemFileHandle) => /\.zip$/i.test(file.name);
    if (files === undefined && scene.file && zipped(scene.file)) files = true;
    if (files === undefined) {
      const own = scene.ownFiles();
      const answer = own.every((name) => this.leftOut.has(name)) ? "links" : await ask(`Save ${scene.name || "the scene"}`,
        `${some(own)} ${own.length > 1 ? "are" : "is"} on this computer only: a link cannot find ${own.length > 1 ? "them" : "it"} again. Save a copy with the scene?`, [
          { value: "files", label: "Save with its files", title: "One .zip that opens anywhere" },
          { value: "links", label: "Without them", title: "A scene.json, to be opened with these files beside it" },
        ]);
      if (answer === "cancel") return false;
      files = answer === "files";
      if (!files) this.leftOut = new Set(own);
    }
    let handle: FileSystemFileHandle | null | undefined = scene.file && zipped(scene.file) === files ? scene.file : undefined;
    // Asked for now, on the click: collecting the files may take longer than it counts.
    if (handle && ((await (handle as Writable).requestPermission?.({ mode: "readwrite" })) ?? "granted") !== "granted") handle = undefined;
    const suggestedName = `${scene.name || "scene"}.${files ? "zip" : "json"}`;
    handle ??= await pick((from) => from.showSaveFilePicker({ suggestedName, types: [files ? ZIP_TYPE : JSON_TYPE] }));
    if (handle === null) return false;
    const { check, done } = scene.saving();
    const { archive: file, missing } = files ? await scene.pack() : { archive: scene.json(), missing: [] };
    check();
    if (handle) {
      const out = await handle.createWritable();
      await out.write(file);
      await out.close();
    } else if (!(await this.ways.give(file, suggestedName))) return false;
    done(handle ?? null);
    if (missing.length > 0) this.ways.say(`Saved, but ${some(missing)} could not be read, and ${missing.length > 1 ? "stay links" : "stays a link"}.`);
    return true;
  }
}

/** The first few of these names. */
const some = (names: string[]) => `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;

/** What to say when some of a scene's files did not come with it. */
export const lacks = (missing: string[]) =>
  `Not found: ${some(missing)}. The scene is without ${missing.length > 1 ? "them" : "it"}: open it with its files beside it, as a folder or a .zip.`;
