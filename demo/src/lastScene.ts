// The last scene the visitor changed, kept in this browser (IndexedDB) with the files they dropped, to go on with it another
// time. Nothing is uploaded. What the scene has from the web stays a link.
import { encodePath, mapManifestUris, packScene, zip } from "@3dview/core";
import type { AddItem, HostToWebview, ReadFile, SceneManifest } from "@3dview/core";

/** How long after a change it is kept: dragging something is many. */
const SETTLE_MS = 2000;
const STORE = "last-scene", SCENE_FILE = "scene.json";

export interface About {
  name: string;
  /** When it was changed, in ms. */
  at: number;
  items: number;
}

/** Run `work` on the store; what it asked for, once all is written. */
async function store<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open("3dview", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const doing = db.transaction(STORE, mode), asked = work(doing.objectStore(STORE));
      doing.oncomplete = () => resolve(asked?.result);
      doing.onabort = doing.onerror = () => reject(doing.error);
    });
  } finally {
    db.close();
  }
}

export class LastScene {
  /** The one that is kept, if any. */
  about: About | null = null;
  private next: { manifest: SceneManifest; name: string } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private work: Promise<void> = Promise.resolve();
  /** The dropped files that are in the store, and how the scene names them there. */
  private stored = { id: "", urls: "", paths: new Map<string, string>() as ReadonlyMap<string, string>, sources: [] as HostToWebview[] };

  /** `read`: a file that the viewer has; `changed`: `about` did. */
  constructor(private readonly read: ReadFile, private readonly changed: () => void) {
    document.addEventListener("visibilitychange", () => document.hidden && this.flush());
  }

  async find(): Promise<void> {
    this.about = (await store("readonly", (s) => s.get("about") as IDBRequest<About | undefined>).catch(() => undefined)) ?? null;
    this.changed();
  }

  /** Keep `manifest`, whose files are named by the URLs they were read from, instead of what is there. */
  keep(manifest: SceneManifest, name: string): void {
    this.next = { manifest, name };
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), SETTLE_MS);
  }

  /** The kept scene as a .zip. */
  async open(): Promise<Blob> {
    const scene = await store("readonly", (s) => s.get("scene") as IDBRequest<string>), files = await store("readonly", (s) => s.get("files") as IDBRequest<Map<string, Blob>>);
    if (!scene || !files) throw new Error("it is no longer there");
    return zip([...[...files].map(([name, data]) => ({ name, data })), { name: SCENE_FILE, data: new Blob([scene]) }]);
  }

  async forget(): Promise<void> {
    clearTimeout(this.timer);
    this.next = this.about = null;
    this.stored = { id: "", urls: "", paths: new Map(), sources: [] };
    this.changed();
    await this.work;
    await store("readwrite", (s) => void s.clear());
  }

  /** What was changed is kept from here on, also when its files go. */
  async settle(): Promise<void> {
    this.flush();
    await this.work;
  }

  private flush(): void {
    clearTimeout(this.timer);
    const { next } = this;
    this.next = null;
    // Too large for what the browser gives: what was kept before stays.
    if (next) this.work = this.work.then(() => this.write(next.manifest, next.name)).catch((err) => console.warn("[demo] the scene is not kept:", err));
  }

  private async write(manifest: SceneManifest, name: string): Promise<void> {
    const dropped = new Set<string>();
    for (const m of manifest.sources) mapManifestUris(m, (url) => (url.startsWith("blob:") && dropped.add(url), url));
    const urls = [...dropped].sort().join();
    let files: Map<string, Blob> | undefined, { stored } = this;
    // Another tab may have put its own there since.
    if (urls !== stored.urls || (await store("readonly", (s) => s.get("id") as IDBRequest<string | undefined>)) !== stored.id) {
      files = new Map();
      let gone = false;
      const packed = packScene(manifest, (url, beside) => (dropped.has(url) || beside !== undefined ? this.read(url, beside).catch((err) => {
        gone ||= dropped.has(url);
        throw err;
      }) : Promise.reject(new Error("it stays a link"))));
      let sources: HostToWebview[] = [];
      for await (const { name: path, data } of packed.files) {
        if (path !== SCENE_FILE) files.set(path, data as Blob);
        else sources = (JSON.parse(await (data as Blob).text()) as SceneManifest).sources;
      }
      if (gone) throw new Error("another scene took its place first"); // what was kept before is worth more than this one without its files
      stored = { id: crypto.randomUUID(), urls, paths: packed.paths, sources };
    }
    const about: About = { name, at: Date.now(), items: manifest.sources.filter((m) => m.type.startsWith("add") || m.type === "loadColmap").length };
    const scene = JSON.stringify({ ...manifest, sources: manifest.sources.map((m) => asStored(m, stored)) });
    await store("readwrite", (s) => {
      if (files) {
        s.put(files, "files");
        s.put(stored.id, "id");
      }
      s.put(scene, "scene");
      s.put(about, "about");
    });
    this.stored = stored;
    this.about = about;
    this.changed();
  }
}

/** `m` with its files as they are named in the store. */
function asStored(m: HostToWebview, { sources, paths }: { sources: HostToWebview[]; paths: ReadonlyMap<string, string> }): HostToWebview {
  const same = sources.find((x) => x.type === m.type && "id" in x && "id" in m && x.id === m.id);
  if (m.type === "loadColmap" && same?.type === "loadColmap") return { ...same, label: m.label };
  if (m.type === "addGroup" && same?.type === "addGroup") return { ...m, members: same.members as AddItem[] };
  return mapManifestUris(m, (url) => (paths.has(url) ? encodePath(paths.get(url)!) : url));
}
