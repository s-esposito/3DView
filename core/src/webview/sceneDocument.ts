// The scene as something with a name that is opened, changed and saved: which it is, whether it has changes that are not saved,
// and the ways in and out of it. The viewer knows none of this.
import type { HostToWebview, OpenSceneMsg, SceneFileState, SceneManifest } from "../shared/messages";
import { SCENE_DEFAULTS } from "../shared/configDefaults";
import { mapManifestUris } from "../shared/manifest";
import { joining, openScene, packScene, sceneIn, type Files, type ReadFile } from "../shared/sceneFiles";
import { zip } from "../shared/zip";
import { parseManifest } from "../embed/items";
import { contentOf, unpacked } from "./intake";
import { fetchBytesWithProgress, type ProgressUpdate } from "./loadingTracker";
import { setSideFiles, sideFileUrl } from "./sideFiles";
import type { Viewer } from "./viewer";

/** What looking at a scene changes, and what plays by itself: saved with it, but no change to save. */
const PASSING = new Set<HostToWebview["type"]>(["setView", "lookThrough", "setFrame", "setPlaying", "timeline", "physics"]);

/** What a scene is, for telling whether it changed: without what only looking at it does, and the theme, which is the person's. */
export function contentKey({ sources }: SceneManifest): string {
  return JSON.stringify(sources.filter((m) => !PASSING.has(m.type)).map((m) => (m.type === "configure" ? { ...m, theme: undefined } : m)));
}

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
  /** Takes a message as from a host. */
  send(msg: HostToWebview): void;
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
  /** What it is once all is loaded is what was opened. */
  private settling = false;

  constructor(private readonly viewer: Viewer, private readonly ways: SceneWays) {
    this.key = this.last = contentKey(viewer.manifest());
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
    this.name = sceneName(path);
    this.inFile = path !== "";
    this.settling = state === "opened";
    this.key = state === "changed" ? "" : this.last;
    this.unsaved = state !== "opened" && contentKey(this.viewer.manifest()) !== this.key;
    this.ways.changed();
  }

  /** The scene is `manifest` now, with nothing loading. */
  is(manifest: SceneManifest): void {
    const key = (this.last = contentKey(manifest));
    if (this.settling) this.key = key;
    this.settling = false;
    this.mark(key !== this.key);
  }

  /** It is being saved as it is now. Gives what to call once it is, with the file it is in then. */
  saving(): (file: FileSystemFileHandle | null) => void {
    const key = (this.last = contentKey(this.viewer.manifest()));
    return (file) => {
      this.key = key;
      this.settling = false;
      this.file = file;
      this.inFile = file !== null;
      this.name = (file && sceneName(file.name)) || this.name;
      this.unsaved = contentKey(this.viewer.manifest()) !== key;
      this.ways.changed();
    };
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
  async take(files: Files, add?: boolean, file: FileSystemFileHandle | null = null): Promise<string[]> {
    const [first] = files.keys();
    files = await unpacked(files);
    const path = sceneIn(files);
    if (path === undefined) {
      if (this.empty) this.notMine(); // opened to look at
      const { messages, environment } = await contentOf(files);
      if (environment) this.viewer.placeEnvironment(environment.file, environment.name);
      messages.forEach(this.ways.send);
      return [];
    }
    const name = sceneName(path) || sceneName(first);
    if (add === undefined) {
      const answer = this.empty ? "open" : await this.ways.ask(name);
      if (answer === "cancel") return [];
      add = answer === "add";
    }
    const { messages, missing } = await openScene(path, files, (file) => URL.createObjectURL(file), setSideFiles);
    this.put(messages.map((m) => (m.type === "configure" ? { ...m, theme: undefined } : m)), name, add); // the theme is the person's
    if (!add) this.inFile = (this.file = file) !== null;
    return missing;
  }

  /** `openScene`; gives what it lacks. */
  async open({ url, manifest, name, add = false }: OpenSceneMsg): Promise<string[]> {
    const at = new URL(url ?? "", location.href).href;
    if (manifest) {
      this.put(parseManifest(manifest, at), name ?? "", add);
      return [];
    }
    if (url === undefined) throw new Error("openScene needs a url or a manifest");
    const file = decodeURIComponent(new URL(at).pathname), label = name ?? sceneName(file);
    try {
      const bytes = await fetchBytesWithProgress(at, (u) => this.ways.progress(label, u));
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) { // PK: a .zip
        const missing = await this.take(new Map([[file.replace(/(\.zip)?$/i, ".zip"), async () => new Blob([bytes])]]), add);
        if (!add) this.name = label;
        return missing;
      }
      this.put(parseManifest(JSON.parse(new TextDecoder().decode(bytes)), at), label, add);
      return [];
    } finally {
      this.ways.progress(label, null);
    }
  }

  private put(messages: HostToWebview[], name: string, add: boolean): void {
    if (add) messages = joining(messages, this.viewer.itemIds(), {
      timeline: this.viewer.sceneTimeline !== null, environment: this.viewer.getState().items.some((i) => i.environment),
    });
    else {
      this.viewer.clear();
      this.viewer.configure(SCENE_DEFAULTS);
      this.name = name;
      this.file = null;
      this.inFile = false;
      this.unsaved = false;
      this.settling = true;
    }
    messages.forEach(this.ways.send);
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
