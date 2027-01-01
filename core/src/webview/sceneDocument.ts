// The scene as something with a name that is opened, changed and saved: which it is, whether it has changes that are not saved,
// and the ways in and out of it. The viewer knows none of this.
import type { HostToWebview, OpenSceneMsg, SceneFileState, SceneManifest } from "../shared/messages";
import { SCENE_DEFAULTS } from "../shared/configDefaults";
import { mapManifestUris } from "../shared/manifest";
import { contentKey, joining, openScene, packScene, sceneIn, type Files, type ReadFile } from "../shared/sceneFiles";
import { zip } from "../shared/zip";
import { parseManifest } from "../embed/items";
import { contentOf, unpacked } from "./intake";
import { fetchBytesWithProgress, type ProgressUpdate } from "./loadingTracker";
import { setSideFiles, sideFileUrl } from "./sideFiles";
import type { Viewer } from "./viewer";

/** What a scene's file calls it: its own name, or its folder's when it is only "scene". */
export function sceneName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean), name = (parts.pop() ?? "").replace(/(\.scene)?\.(json|zip)$/i, "");
  return /^scene$/i.test(name) ? parts.pop() ?? "" : name;
}

/** The bytes of a file by the URL it was read from. */
export const readFile: ReadFile = async (url, beside) => {
  const at = beside === undefined ? url : sideFileUrl(beside, url);
  if (beside !== undefined && at === url) throw new Error(`${url} did not come with it`);
  const res = await fetch(at);
  if (!res.ok) throw new Error(`${at}: ${res.status}`);
  return res.blob();
};

export interface SceneWays {
  /** Takes messages as from a host; `person`: what they add is a person's doing. */
  send(messages: HostToWebview[], person: boolean): void;
  progress(label: string, update: ProgressUpdate | null): void;
  /** A person's scene is about to be replaced by, or joined with, another. */
  ask(name: string): Promise<"open" | "add" | "cancel">;
  changed(): void;
  /** Another scene is in its place, by a person's drop or a page's message. */
  replaced(): void;
  /** Whether the page's own addresses are this window's only (PyCharm's). */
  localPage: boolean;
}

export class SceneDocument {
  /** "" while it has none. */
  name = "";
  unsaved = false;
  /** The file it is in, where it can be saved over it. */
  file: FileSystemFileHandle | null = null;
  private key: string;
  /** What it was when last looked at. */
  private last: string;
  /** Whether it is in a file: whatever changes it then is to be saved. */
  private inFile = false;
  /** How many scenes have been opened. */
  private opened = 0;
  /** What it is once all is loaded is what was opened. */
  private settling = false;
  /** How many edits a person had made (`Viewer.edits`) when there last was nothing to save. */
  private edits = 0;
  /** The settings of the scene when it was opened, or as its host set them since: no edits, but a person's to change. */
  private settings = "";

  constructor(private readonly viewer: Viewer, private readonly ways: SceneWays) {
    this.key = this.last = contentKey(viewer.manifest().sources);
  }

  get empty(): boolean {
    return this.viewer.itemIds().size === 0;
  }

  /** A page or a host is about to change the scene: that is nothing for a person to save, unless they already have something. */
  notMine(): void {
    if (!this.unsaved && !this.inFile) this.settling = true;
  }

  /** The host has it in the file at `path` ("": in none): `opened` from there, or `saved` as it last heard of it. */
  isIn(path: string, state: SceneFileState): void {
    if (state === "opened" && this.edited) state = "changed"; // a person was quicker
    this.name = sceneName(path);
    this.inFile = path !== "";
    this.settling = state === "opened";
    if (this.settling) this.configured();
    this.key = state === "changed" ? "" : this.last;
    this.unsaved = state !== "opened" && contentKey(this.viewer.manifest().sources) !== this.key;
    this.ways.changed();
  }

  /** The scene is `manifest` now, with nothing loading. */
  is(manifest: SceneManifest): void {
    const key = (this.last = contentKey(manifest.sources));
    if (this.settling) this.key = this.edited || (this.inFile && this.settings !== this.shownSettings()) ? "" : key;
    this.settling = false;
    this.mark(key !== this.key);
    if (!this.unsaved) this.edits = this.viewer.edits;
  }

  /** The host set the scene's settings. */
  configured(): void {
    this.settings = this.shownSettings();
  }

  private shownSettings(): string {
    const { environment, envRotation, camera, ui, interaction, theme, ...settings } = this.viewer.snapshot().config as Record<string, unknown>;
    return JSON.stringify(settings);
  }

  /** Whether a person changed it since there last was nothing to save. */
  private get edited(): boolean {
    return this.inFile && this.viewer.edits !== this.edits;
  }

  /** It is being saved as it is now: `done` once it is, with the file it is in then. `check` throws if another was opened meanwhile. */
  saving(): { check(): void; done(file: FileSystemFileHandle | null): void } {
    const key = (this.last = contentKey(this.viewer.manifest().sources));
    const { opened } = this, check = () => {
      if (this.opened !== opened) throw new Error("another scene was opened meanwhile: the one before was not saved");
    };
    const done = (file: FileSystemFileHandle | null) => {
      this.key = key;
      this.settling = false;
      this.file = file;
      this.inFile = file !== null;
      this.name = (file && sceneName(file.name)) || this.name;
      this.unsaved = contentKey(this.viewer.manifest().sources) !== key;
      this.ways.changed();
    };
    return { check, done };
  }

  /** The files no link leads to: dropped or picked ones, and those this window alone is served (`localPage`). */
  ownFiles(): string[] {
    const own = new Set<string>();
    for (const m of this.viewer.manifest(true).sources) mapManifestUris(m, (url, name) => {
      if (url.startsWith("blob:") || (this.ways.localPage && url.startsWith(`${location.origin}/`))) own.add(name);
      return url;
    });
    return [...own];
  }

  /** A scene.json: its files as links. */
  json(): Blob {
    return new Blob([JSON.stringify(this.viewer.manifest(), null, 2) + "\n"], { type: "application/json" });
  }

  private mark(unsaved: boolean): void {
    if (unsaved === this.unsaved) return;
    this.unsaved = unsaved;
    this.ways.changed();
  }

  /** Files a person gives: a scene, by itself or in a .zip, or anything else there is to add. `file`: where it can be saved again. */
  async take(files: Files, add?: boolean, file: FileSystemFileHandle | null = null, person = add === undefined): Promise<string[]> {
    if (files.size === 0) throw new Error("There is no file here that 3DView can open.");
    const [first] = files.keys();
    files = await unpacked(files);
    const path = sceneIn(files);
    if (path === undefined) {
      // One number for each point of what is selected: its values, not an item of their own.
      const { selected } = this.viewer.getState();
      if (add === undefined && selected && files.size === 1 && /\.np[yz]$/i.test(first)) {
        const file = await files.get(first)!();
        if (await this.viewer.fitsValues(selected, first, file)) {
          await this.viewer.setValues(selected, URL.createObjectURL(file), first.split("/").pop());
          return [];
        }
      }
      if (this.empty) this.notMine(); // opened to look at
      const { messages, environment } = await contentOf(files);
      if (environment) this.viewer.placeEnvironment(environment.file, environment.name);
      this.ways.send(messages, person);
      return [];
    }
    const name = sceneName(path) || sceneName(first);
    if (add === undefined) {
      const answer = this.empty ? "open" : await this.ways.ask(name);
      if (answer === "cancel") return [];
      add = answer === "add";
    }
    const { messages, missing } = await openScene(path, files, (file) => URL.createObjectURL(file), setSideFiles);
    this.put(messages.map((m) => (m.type === "configure" ? { ...m, theme: undefined } : m)), name, add, person && add); // the theme is the person's
    if (!add && missing.length === 0) this.inFile = (this.file = file) !== null; // else saving there would lose what it lacks now
    return missing;
  }

  /** `openScene`; gives what it lacks. */
  async open({ url, manifest, name, add = false }: OpenSceneMsg, person = false): Promise<string[]> {
    const at = new URL(url ?? "", location.href).href;
    if (manifest) {
      this.put(parseManifest(manifest, at), name ?? "", add, person);
      return [];
    }
    if (url === undefined) throw new Error("openScene needs a url or a manifest");
    const file = decodeURIComponent(new URL(at).pathname), label = name ?? sceneName(file);
    try {
      const bytes = await fetchBytesWithProgress(at, (u) => this.ways.progress(label, u));
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) { // PK: a .zip
        const missing = await this.take(new Map([[file.replace(/(\.zip)?$/i, ".zip"), async () => new Blob([bytes])]]), add, null, person);
        if (!add) this.name = label;
        return missing;
      }
      this.put(parseManifest(JSON.parse(new TextDecoder().decode(bytes)), at), label, add, person);
      return [];
    } finally {
      this.ways.progress(label, null);
    }
  }

  private put(messages: HostToWebview[], name: string, add: boolean, person = false): void {
    if (add) messages = joining(messages, this.viewer.takenIds(), {
      timeline: this.viewer.sceneTimeline !== null, environment: this.viewer.getState().items.some((i) => i.environment),
    });
    else {
      this.opened++;
      this.viewer.clear();
      this.viewer.configure(SCENE_DEFAULTS);
      this.configured(); // it may have no settings of its own
      this.name = name;
      this.file = null;
      this.inFile = false;
      this.unsaved = false;
      this.settling = true;
      this.edits = this.viewer.edits;
    }
    this.ways.send(messages, person);
    if (!add) this.ways.replaced();
    this.ways.changed();
  }

  /** The scene with its files as a .zip, and what could not be read for it. */
  async pack(): Promise<{ archive: Blob; missing: string[] }> {
    let n = 0;
    const label = "Collecting files";
    try {
      const { files, left } = packScene(this.viewer.manifest(true), readFile, (name) => this.ways.progress(label, { phase: `${++n}: ${name}`, fraction: null }));
      return { archive: await zip(files), missing: left };
    } finally {
      this.ways.progress(label, null);
    }
  }
}
