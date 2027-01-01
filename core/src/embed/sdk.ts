// embed.js: the JS SDK for a web page embedding 3DView. `ThreeDView.mount(element, options)` puts
// embed.html in an iframe and resolves, once the viewer is ready, to an EmbeddedViewer: promises
// over the same messages and events the IDE hosts use (messages.ts), nothing of its own. Each
// method is named after the message it sends. A plain script that defines the global `ThreeDView`.
import type {
  AddCameraMsg, AddOptions, AddSectionMsg, SectionParams, AddPrimitiveMsg, AppearanceParams, BodyParams, CameraParams, CameraRef, CaptureMsg, EnvironmentParams, Facing, FrameItemsMsg, HeadParams,
  HostToWebview, LightParams, LightStringParams, MaterialParams, PhysicsMode, PhysicsMsg, PhysicsParams,
  SceneTimeline, TimelineVideoOptions, TimelineView,
  PrimitiveShape, ItemReport, SceneManifest, SetViewMsg, StandardView, TextParams, VideoOptions, ViewerConfig, ViewerSnapshot, WebviewToHost,
} from "../shared/messages";
import { isEnvironmentPreset } from "../shared/messages";
import { itemMessage, type EmbedItem } from "./items";

/** Where this script was loaded from (<major>/dist/embed.js): embed.html is one folder up. */
const HERE = (document.currentScript as HTMLScriptElement | null)?.src ?? location.href;

export interface MountOptions {
  /** How the viewer looks and what a person may do, applied before anything is drawn. */
  config?: ViewerConfig;
  /** URL of a scene manifest JSON to load (relative URLs inside resolve against the manifest's URL). */
  manifest?: string;
  /** Items to show at once (relative URLs resolve against the page). */
  items?: EmbedItem[];
  /** The camera's starting position and the point it looks at, in the scene's frame. */
  view?: Omit<SetViewMsg, "type">;
  /** The embed.html to load; default: the one of embed.js's own major. */
  src?: string;
}

type EventOf<T extends WebviewToHost["type"]> = Extract<WebviewToHost, { type: T }>;
/** A request or add waiting for its answer. An add's ``removed`` rejects it only once the item
 *  was added or this page asked to remove it: a `removed` for an earlier item of the same id
 *  (removed, then added again) arrives after the new add was sent. */
type Waiter = { resolve: (e: WebviewToHost) => void; reject: (err: Error) => void; added?: boolean; removing?: boolean };

let mounted = 0;

/** A viewer on the page. Every method sends one message; those that return a promise resolve with
 *  the viewer's answer. */
export class EmbeddedViewer {
  /** 3DView's version and the embedding API's (messages.ts API_VERSION). */
  version = "";
  apiVersion = 0;
  private readonly listeners = new Map<string, Set<(e: WebviewToHost) => void>>();
  /** Requests and adds waiting for their answer, by requestId / item id. */
  private readonly waiting = new Map<string | number, Waiter>();
  private queue: HostToWebview[] | null = [];
  private destroyed = false;
  private nextId = 0;
  private readonly prefix = `3dview-${++mounted}`;
  private readonly whenReady: Promise<this>;
  private readonly onMessage = (event: MessageEvent) => {
    if (event.source === this.iframe.contentWindow) this.receive(event.data as WebviewToHost);
  };

  constructor(readonly iframe: HTMLIFrameElement, private readonly base: string) {
    window.addEventListener("message", this.onMessage);
    this.whenReady = this.wait(`${this.prefix}-ready`).then(() => this);
  }

  /** Resolves once the viewer is ready (`mount` already waits for it). */
  ready(): Promise<this> {
    return this.whenReady;
  }

  /** Listen for an event (or a reply); returns the function that stops listening. */
  on<T extends WebviewToHost["type"]>(type: T, listener: (event: EventOf<T>) => void): () => void {
    const set = this.listeners.get(type) ?? new Set();
    this.listeners.set(type, set);
    const fn = listener as (e: WebviewToHost) => void;
    set.add(fn);
    return () => set.delete(fn);
  }

  /** Send any message of the protocol as it is. Held until the viewer is ready. */
  send(msg: HostToWebview): void {
    if (this.queue) this.queue.push(msg);
    else this.iframe.contentWindow?.postMessage(msg, "*");
  }

  /** Add an item; resolves with its id once it is drawn, rejects if it cannot be loaded or is
   *  removed first. */
  add(item: EmbedItem): Promise<string> {
    const msg = itemMessage(item, `${this.prefix}-item-${++this.nextId}`, this.base);
    const done = this.wait(msg.id).then(() => msg.id);
    this.send(msg);
    return done;
  }

  removeItem(id: string, withChildren = false): void {
    const w = this.waiting.get(id);
    if (w) w.removing = true;
    this.send({ type: "removeItem", id, withChildren });
  }
  /** Send `messages` as one step that a person can undo (Ctrl+Z): by `undo`, what puts back what they change. */
  step(label: string, messages: HostToWebview[], undo: HostToWebview[]): void {
    this.send({ type: "step", label, messages, undo });
  }
  /** Change the configuration: the fields given merge into the current one. */
  configure(config: ViewerConfig): void {
    this.send({ type: "configure", ...config });
  }
  /** Move the camera and make that the scene's home view (scene frame); with `once` (API 11), only move it. */
  setView(position: SetViewMsg["position"], target: SetViewMsg["target"], once = false): void {
    this.send({ type: "setView", position, target, ...(once && { once }) });
  }
  /** Look along an axis ("front", "top", ...), at the point the camera looks at now. */
  setStandardView(view: StandardView): void {
    this.send({ type: "setStandardView", view });
  }
  /** Place a camera item, or the view, so that items (default: all) just fill its picture. */
  frameItems(options: Omit<FrameItemsMsg, "type"> = {}): void {
    this.send({ type: "frameItems", ...options });
  }
  /** Go back to the home view, or frame one item. */
  resetView(id?: string): void {
    this.send({ type: "resetView", id });
  }
  /** Place an item, or a named node in it, by a 4x4 matrix, row-major (scene frame). */
  setTransform(id: string, matrix: number[], node?: string): void {
    this.send({ type: "setTransform", id, matrix, node });
  }
  /** Attach an item to another (null: to none), to move, show and hide with it. It stays where it is, unless `keepPlace`
   *  is false: its placement is then in the other's frame, by the same numbers. */
  setParent(id: string, parent: string | null, keepPlace = true): void {
    this.send({ type: "setParent", id, parent, keepPlace });
  }
  /** Add a group at the scene's origin, with these items in it. */
  groupItems(id: string, items: string[] = [], label?: string): void {
    this.send({ type: "groupItems", id, items, label });
  }
  /** Put an item right before another in the Scene list; null: last (API 21). */
  orderItem(id: string, before: string | null): void {
    this.send({ type: "orderItem", id, before });
  }
  /** Add a copy of an item beside it, with what is attached to it and its timeline keys; `as`: its id (API 21). */
  duplicateItem(id: string, as?: string): void {
    this.send({ type: "duplicateItem", id, as });
  }
  setItemVisible(id: string, visible: boolean): void {
    this.send({ type: "setItemVisible", id, visible });
  }
  /** Close a pane of a split view, by number; those after it move up. */
  closePane(pane: number): void {
    this.send({ type: "closePane", pane });
  }
  /** Put an item in these panes (1 to 4) of a split view. */
  setItemPanes(id: string, panes: number[]): void {
    this.send({ type: "setItemPanes", id, panes });
  }
  setItemLabel(id: string, label: string): void {
    this.send({ type: "setItemLabel", id, label });
  }
  /** Add a light (an item); `position` and `rotation` in the scene frame, else above the scene. */
  addLight(
    id: string,
    light: LightParams & AddOptions & { label?: string; position?: [number, number, number]; rotation?: [number, number, number] } = {}
  ): void {
    this.send({ type: "addLight", id, ...light });
  }
  /** Change a light's parameters (the fields given). */
  setLight(id: string, params: LightParams): void {
    this.send({ type: "setLight", id, ...params });
  }
  /** Add a geometric primitive (an item, API 7), one unit in size: `setTransform` sizes and places it. */
  addPrimitive(id: string, shape: PrimitiveShape, primitive: Omit<AddPrimitiveMsg, "type" | "id" | "shape"> = {}): void {
    this.send({ type: "addPrimitive", id, shape, ...primitive });
  }
  /** Add a string of lights (an item; API 12, experimental). */
  addLightString(id: string, string: LightStringParams & AddOptions & { label?: string } = {}): void {
    this.send({ type: "addLightString", id, ...string });
  }
  /** Change a string of lights (the fields given; API 12, experimental). */
  setLightString(id: string, params: LightStringParams): void {
    this.send({ type: "setLightString", id, ...params });
  }
  /** Add a text (an item, API 14), at `position` in the scene's frame, or in that of the `item` it belongs to. */
  addText(id: string, text: string, params: Omit<TextParams, "text"> & AddOptions & { position?: [number, number, number] } = {}): void {
    this.send({ type: "addText", id, text, ...params });
  }
  /** Change a text (the fields given; API 14). */
  setText(id: string, params: TextParams): void {
    this.send({ type: "setText", id, ...params });
  }
  /** Add a camera (an item, API 17), at `position` looking at `target` in the scene's frame, or as the view is now. */
  addCamera(id: string, camera: Omit<AddCameraMsg, "type" | "id"> = {}): void {
    this.send({ type: "addCamera", id, ...camera });
  }
  /** Change a camera (the fields given; API 17). */
  setCamera(id: string, params: CameraParams): void {
    this.send({ type: "setCamera", id, ...params });
  }
  /** Add a section (an item, API 23): a box or a plane outside or inside which nothing is drawn. Place it with `setTransform`. */
  addSection(id: string, section: Omit<AddSectionMsg, "type" | "id"> = {}): void {
    this.send({ type: "addSection", id, ...section });
  }
  /** Change a section (the fields given; API 23). */
  setSection(id: string, params: SectionParams): void {
    this.send({ type: "setSection", id, ...params });
  }
  /** Look through a camera, an item or a reconstruction's photo, whose picture is then framed; null: no longer (API 17). */
  lookThrough(camera: CameraRef | null): void {
    this.send({ type: "lookThrough", camera });
  }
  /** Add an environment map (an item), and put it in use; a relative URL resolves against the page. */
  addEnvironment(id: string, environment: EnvironmentParams & AddOptions & { label?: string } = {}): void {
    this.send({ type: "addEnvironment", id, ...this.resolved(environment) });
  }
  /** Change an environment map (the fields given). */
  setEnvironment(id: string, params: EnvironmentParams): void {
    this.send({ type: "setEnvironment", id, ...this.resolved(params) });
  }
  private resolved<T extends EnvironmentParams>(params: T): T {
    const { source } = params;
    return source && !isEnvironmentPreset(source) ? { ...params, source: new URL(source, this.base).href } : params;
  }
  /** Change an item's material: a splat's (translucency, relighting), a mesh's or a primitive's. */
  setMaterial(id: string, params: MaterialParams): void {
    this.send({ type: "setMaterial", id, ...params });
  }
  /** Reshape a GNM Head (API 8): the fields given merge in (named expressions, identity, pose). */
  setHead(id: string, params: HeadParams): void {
    this.send({ type: "setHead", id, ...params });
  }

  /** Shape and pose a GNM body (API 10). */
  setBody(id: string, params: BodyParams): void {
    this.send({ type: "setBody", id, ...params });
  }

  /** Put another of a glTF's animations on its timeline (an index into getState's `clips`). */
  setClip(id: string, clip: number): void {
    this.send({ type: "setClip", id, clip });
  }

  /** Have a picture or a video face the camera (setFacing, API 16). */
  setFacing(id: string, facing: Facing): void {
    this.send({ type: "setFacing", id, facing });
  }

  /** Change how an item is drawn (the fields given): points, frustums, tracks. */
  setAppearance(id: string, params: AppearanceParams): void {
    this.send({ type: "setAppearance", id, ...params });
  }
  /** Give an item values to be coloured by from an .npy or .npz (API 23); null takes them away. */
  setValues(id: string, uri: string | null, name?: string): void {
    this.send({ type: "setValues", id, uri: uri && new URL(uri, location.href).href, name });
  }
  selectItem(id: string | string[] | null): void {
    this.send({ type: "selectItem", ...(Array.isArray(id) ? { id: id.at(-1) ?? null, ids: id } : { id }) });
  }
  setFrame(id: string, frame: number): void {
    this.send({ type: "setFrame", id, frame });
  }
  setPlaying(id: string, playing: boolean): void {
    this.send({ type: "setPlaying", id, playing });
  }
  /** Give the scene a timeline, or (null) none (API 12, experimental). */
  setTimeline(timeline: SceneTimeline | null): void {
    this.send({ type: "setTimeline", timeline });
  }
  /** Play or pause the scene's timeline, or go to a time in it, in seconds (API 12, experimental); `view`: see with
   *  the camera it moves, or freely (API 13). */
  timeline(action?: "play" | "pause", time?: number, view?: TimelineView): void {
    this.send({ type: "timeline", action, time, view });
  }
  setPhysicsMode(id: string, mode: PhysicsMode): void {
    this.send({ type: "setPhysicsMode", id, mode });
  }
  /** Change how an item behaves in the physics (the fields given). */
  setPhysics(id: string, params: PhysicsParams): void {
    this.send({ type: "setPhysics", id, ...params });
  }
  /** Run the simulation, stop it, put every object back where it started; or act on one item
   *  (`options.id`): "reset", "drop", "shatter", "explode", "volley", "crumble". */
  physics(action?: PhysicsMsg["action"], options: Omit<PhysicsMsg, "type" | "action"> = {}): void {
    this.send({ type: "physics", action, ...options });
  }

  getState(): Promise<ViewerSnapshot> {
    return this.request({ type: "getState" }).then((r) => (r as EventOf<"state">).state);
  }
  /** What is in the scene's items, or in those of `ids`, and what is wrong with them. */
  getReport(ids?: string[]): Promise<ItemReport[]> {
    return this.request({ type: "getReport", ids }).then((r) => (r as EventOf<"report">).items);
  }
  /** A PNG data URL of the current view (see messages.ts CaptureMsg). */
  capture(options: Omit<CaptureMsg, "type" | "requestId"> = {}): Promise<string> {
    return this.request({ type: "capture", ...options }).then((r) => {
      const { data, error } = r as EventOf<"captured">;
      if (data === undefined) throw new Error(error ?? "capture failed");
      return data;
    });
  }

  /** A video flying through a reconstruction's cameras. Rejects when it cannot be rendered, or is
   *  cancelled (cancelVideo). */
  renderVideo(
    id: string,
    options: VideoOptions = {},
    onProgress?: (frame: number, frames: number) => void
  ): Promise<{ data: string; extension: string }> {
    return this.video({ type: "renderVideo", id, ...options }, onProgress);
  }
  /** The scene's timeline as a video, once from start to end (API 12, experimental). */
  renderTimeline(
    options: TimelineVideoOptions = {},
    onProgress?: (frame: number, frames: number) => void
  ): Promise<{ data: string; extension: string }> {
    return this.video({ type: "renderTimeline", ...options }, onProgress);
  }
  private video(
    msg: HostToWebview & { requestId?: string | number },
    onProgress?: (frame: number, frames: number) => void
  ): Promise<{ data: string; extension: string }> {
    const done = this.request(msg);
    const off = this.on("videoProgress", (e) => {
      if (e.requestId === msg.requestId) onProgress?.(e.frame, e.frames);
    });
    return done.finally(off).then((r) => {
      const { data, extension, error } = r as EventOf<"videoRendered">;
      if (data === undefined || extension === undefined) throw new Error(error ?? "the video failed");
      return { data, extension };
    });
  }
  cancelVideo(): void {
    this.send({ type: "cancelVideo" });
  }
  /** The scene as a manifest: save it as JSON, and `mount`'s `manifest` option opens it again. */
  exportManifest(): Promise<SceneManifest> {
    return this.request({ type: "exportManifest" }).then((r) => (r as EventOf<"manifest">).manifest);
  }

  /** The scene with a copy of its files, as a .zip; `missing`: what could not be read for it, such as a file on a site that
   *  does not allow it. */
  exportScene(): Promise<{ archive: Blob; missing: string[] }> {
    return this.request({ type: "exportManifest", files: true }).then((r) => {
      const { archive, missing = [], error } = r as EventOf<"manifest">;
      if (!archive) throw new Error(error ?? "the scene could not be exported");
      return { archive, missing };
    });
  }
  /** Open a scene in place of the one there: the URL of a scene.json or a .zip, or a manifest (an empty one gives an empty
   *  scene). `add`: add its items instead. Settles once they are on their way in; `missing`: the files that it lacks. */
  openScene(scene: string | URL | SceneManifest, options: { name?: string; add?: boolean } = {}): Promise<{ missing: string[] }> {
    const from = typeof scene === "string" || scene instanceof URL ? { url: new URL(scene, this.base).href } : { manifest: scene, url: this.base };
    return this.opened({ type: "openScene", ...from, ...options });
  }
  /** Open files that the page has (a file input's, say) as if a person had dropped them on the viewer. `add`: a scene among them
   *  joins the one there (true) or takes its place (false); not given, the person is asked. Settles as `openScene` does. */
  openFiles(files: Iterable<File>, options: { add?: boolean } = {}): Promise<{ missing: string[] }> {
    return this.opened({ type: "openFiles", files: Array.from(files, (file) => ({ path: file.webkitRelativePath || file.name, file })), ...options });
  }

  private async opened(msg: HostToWebview & { requestId?: string | number }): Promise<{ missing: string[] }> {
    const { missing, error } = (await this.request(msg)) as EventOf<"sceneOpened">;
    if (error !== undefined) throw new Error(error);
    return { missing };
  }

  /** Take the viewer off the page; whatever is still waiting rejects, and so does anything asked
   *  later. */
  destroy(): void {
    this.destroyed = true;
    window.removeEventListener("message", this.onMessage);
    this.iframe.remove();
    this.waiting.forEach((w) => w.reject(new Error("the viewer was destroyed")));
    this.waiting.clear();
    this.listeners.clear();
  }

  private request(msg: HostToWebview & { requestId?: string | number }): Promise<WebviewToHost> {
    msg.requestId = `${this.prefix}-req-${++this.nextId}`;
    const done = this.wait(msg.requestId);
    this.send(msg);
    return done;
  }

  private wait(key: string | number): Promise<WebviewToHost> {
    if (this.destroyed) return Promise.reject(new Error("the viewer was destroyed"));
    this.waiting.get(key)?.reject(new Error(`another add took the id ${key}`));
    return new Promise((resolve, reject) => this.waiting.set(key, { resolve, reject }));
  }

  private settle(key: string | number | undefined, event: WebviewToHost, error?: string): void {
    const w = key === undefined ? undefined : this.waiting.get(key);
    if (!w) return;
    this.waiting.delete(key!);
    if (error === undefined) w.resolve(event);
    else w.reject(new Error(error));
  }

  private receive(event: WebviewToHost): void {
    switch (event.type) {
      case "ready":
        this.version = event.version;
        this.apiVersion = event.apiVersion;
        this.queue?.forEach((m) => this.iframe.contentWindow?.postMessage(m, "*"));
        this.queue = null;
        this.settle(`${this.prefix}-ready`, event);
        break;
      case "itemAdded": {
        const w = this.waiting.get(event.id);
        if (w) w.added = true;
        break;
      }
      case "itemLoaded":
        this.settle(event.id, event);
        break;
      case "itemFailed":
        this.settle(event.id, event, event.message);
        break;
      case "removed": {
        const w = this.waiting.get(event.id);
        if (w && (w.added || w.removing)) this.settle(event.id, event, "removed before it was loaded");
        break;
      }
      case "state":
      case "captured":
      case "videoRendered":
      case "manifest":
      case "sceneOpened":
        this.settle(event.requestId, event);
        break;
    }
    this.listeners.get(event.type)?.forEach((fn) => fn(event));
  }
}

/**
 * Put a viewer in ``target`` (an element, or a CSS selector): an iframe filling it. Resolves once
 * the viewer is ready; the `items` are then added (wait for them with `on("itemLoaded")`, or add
 * them with `add()` to get a promise each).
 */
export async function mount(target: HTMLElement | string, options: MountOptions = {}): Promise<EmbeddedViewer> {
  const el = typeof target === "string" ? document.querySelector<HTMLElement>(target) : target;
  if (!el) throw new Error(`ThreeDView.mount: no element ${String(target)}`);
  const src = new URL(options.src ?? "../embed.html", HERE);
  if (options.config) src.searchParams.set("config", JSON.stringify(options.config));
  if (options.manifest) src.searchParams.set("manifest", new URL(options.manifest, document.baseURI).href);
  const iframe = document.createElement("iframe");
  iframe.src = src.href;
  iframe.title = "3DView";
  iframe.style.cssText = "width:100%;height:100%;border:0;display:block";
  const viewer = new EmbeddedViewer(iframe, document.baseURI);
  el.append(iframe);
  if (options.view) viewer.setView(options.view.position, options.view.target);
  options.items?.forEach((item) => void viewer.add(item).catch(() => undefined)); // failures: on("itemFailed")
  return viewer.ready();
}

(globalThis as { ThreeDView?: unknown }).ThreeDView = { mount };
