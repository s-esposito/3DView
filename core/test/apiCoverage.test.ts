// Whatever a person can do in the panel or with a key, a page can do through the embedding API
// (CLAUDE.md, "Embedding API rules"). Read from the sources: every Viewer method the panel and
// main.ts call must be listed here with its configuration field or message, or with the reason it
// has none. A method added without either fails here, and so does an entry nothing uses any more.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..", "..", "src"); // out/test -> core/src
const read = (p: string) => readFileSync(resolve(SRC, p), "utf8");
const MESSAGES = read("shared/messages.ts");

/** Viewer method -> the `configure` field ("configure.x") or the message that does the same. */
const API: Record<string, string> = {
  setTheme: "configure.theme",
  setGlobal: "configure.show",
  toggleGlobal: "configure.show",
  setAmbient: "configure.ambient",
  setToneMapping: "configure.toneMapping",
  setExposure: "configure.exposure",
  setOrientation: "configure.upright",
  toggleOrientation: "configure.upright",
  setSplatMode: "configure.splatMode",
  cycleSplatMode: "configure.splatMode",
  setPlaybackFps: "configure.playbackFps",
  setPlaybackMode: "configure.playbackMode",
  setLinkTimelines: "configure.linkTimelines",
  setInterpolate: "configure.interpolate",
  setAdaptivePointSize: "configure.adaptivePointSize",
  setFov: "configure.camera",
  setRoll: "configure.camera",
  stepRoll: "configure.camera",
  setProjection: "configure.camera",
  toggleProjection: "configure.camera",
  resetCamera: "configure.camera",
  setPhysicsGravity: "configure.physics",
  setPhysicsUnit: "configure.physics",
  setPhysicsFloor: "configure.physics",
  setPhysicsSpeed: "configure.physics",
  setPhysicsFollow: "configure.physics",
  configure: "configure",

  addAsset: "addAsset",
  addReconstruction: "addReconstruction",
  addTemporal: "addGroup",
  addLight: "addLight",
  addPrimitive: "addPrimitive",
  addText: "addText",
  setText: "setText",
  addCamera: "addCamera",
  setCamera: "setCamera",
  addSection: "addSection",
  setSection: "setSection",
  fitSection: "setTransform",
  keepPhoto: "addCamera",
  lookThrough: "lookThrough",
  openPhoto: "lookThrough",
  toggleLook: "lookThrough",
  setShotToView: "setTransform", // and setCamera
  startInPanes: "setItemPanes", // `panes` on the add messages
  removeItem: "removeItem",
  makeWay: "removeItem", // replaced
  step: "step",
  discardItems: "removeItem", // and the home view with the last one: a page sets its own again with setView
  removeTree: "removeItem", // withChildren
  ungroup: "removeItem",
  orderItems: "orderItem",
  stepItems: "orderItem",
  placeInList: "orderItem", // and setParent
  duplicateItems: "duplicateItem",
  setParent: "setParent",
  addEmptyGroup: "groupItems",
  groupItems: "groupItems",
  renameItem: "setItemLabel",
  setItemVisible: "setItemVisible",
  showItems: "setItemVisible",
  setSplit: "configure.split",
  setSplitMode: "configure.splitMode",
  setSplitLines: "configure.splitAt",
  setItemPanes: "setItemPanes",
  closePane: "closePane",
  setItemMatrix: "setTransform",
  setItemTransform: "setTransform",
  resetItemTransform: "setTransform",
  setLight: "setLight",
  addEnvironment: "addEnvironment",
  setEnvironment: "setEnvironment",
  placeEnvironment: "setEnvironment", // a dropped file; a page gives its URL
  setMaterial: "setMaterial",
  setFigure: "setHead", // and "setBody"
  setClip: "setClip",
  setFacing: "setFacing",
  setAppearance: "setAppearance",
  setValues: "setValues",
  selectItem: "selectItem",
  select: "selectItem", // ids
  toggleItem: "selectItem",
  clearSelection: "selectItem",
  setItemFrame: "setFrame",
  setItemPlaying: "setPlaying",

  setHomeView: "setView",
  flipView: "setView",
  stepOrbit: "setView",
  stepZoom: "setView",
  setStandardView: "setStandardView",
  resetView: "resetView",
  frameItem: "resetView",
  frameSelected: "resetView",
  frame: "frameItems",

  setPhysicsMode: "setPhysicsMode",
  setPhysicsParams: "setPhysics",
  setPhysicsStrength: "setPhysics",
  setPhysicsShatterSpeed: "setPhysics",
  setPhysicsShape: "setPhysics",
  playPhysics: "physics",
  resetPhysics: "physics",
  runPhysics: "physics",
  physicsPreset: "physics",
  setClickMode: "physics",

  snapshot: "getState",
  report: "getReport",
  picture: "capture",
  saveViewpoint: "capture",
  renderCameras: "capture",
  encodeCameraPath: "renderVideo",
  encodeTimeline: "renderTimeline",
  renderCameraPath: "renderVideo",
  renderTimeline: "renderTimeline",
  cancelVideo: "cancelVideo",
  clear: "openScene",
  manifest: "exportManifest",
  setTimeline: "setTimeline",
  editTimeline: "setTimeline",
  writeKeys: "setTimeline",
  toggleKey: "setTimeline",
  addPhysicsKey: "setTimeline",
  keyView: "setTimeline",
  cutToCamera: "setTimeline",
  itemCamera: "setTimeline",
  freeView: "timeline",
  backToCamera: "timeline",
  changePlace: "setTimeline",
  previewTimeline: "setTimeline",
  addLightString: "addLightString",
  setLightString: "setLightString",
  playTimeline: "timeline",
  seekTimeline: "timeline",
};

/** What a person has and a page does not, and why. */
const PANEL_ONLY: Record<string, string> = {
  rangeShown: "what a measured colorRange is at the moment, for the panel to fix it there; a page gives its own",
  fitsValues: "whether a dropped file is values for the selected item; a page says so with setValues",
  legends: "what the colors stand for, for the panel to draw them (configure: ui.legend)",
  undo: "a person's editing history; a page knows what it changed",
  redo: "as undo",
  adding: "what a person adds, to undo it",
  setGizmoMode: "which handles the pointer drags; a page places items with setTransform",
  setPlacingLight: "aiming a light with the pointer; a page gives its position and rotation",
  pickFocus: "a click on what is to be sharp; a page gives setCamera the focus",
  enterWalkMode: "takes the pointer and keyboard, which only a person's key press may",
  exitCamera: "Escape out of a camera the person entered; a page calls resetView",
  requestAdd: "asks the host for its file picker; a page adds items itself",
};

/** Plumbing between the modules: nothing a person does. */
const INTERNAL = new Set([
  "panelWaits", "opens", "byItself", "edits",
  "getState", "settings", "isReading", "isRenderingVideo", "isWalking", "projectionMode", "pointerScreen", "rendererUp",
  "pointAtFocus", "photosOf", "hostsFor", "canPlace", "frameFor", "animatable", "animated", "hasKeys", "pauseForKey", "sceneCenter", "orbitCenter", "tracksCamera", "canItemCamera", "liveCamera", "sceneTimeline", "cover", "shotFrames", "shotPanes", "showTimelinePaths", "expectItem", "whenLoaded", "framingWaitsFor", "noteSent", "willJoin", "picturesTaken", "rememberFiles", "itemIds", "takenIds", "fail", "figureKind", "savedLights", "savedEnvironment", "savedSplit", "savedPrimitives",
]);

const used = new Set(
  ["main.ts", "sceneDocument.ts", ...readdirSync(resolve(SRC, "webview/ui")).map((f) => `ui/${f}`)]
    .flatMap((f) => [...read(`webview/${f}`).matchAll(/\bviewer\.(\w+)/g)].map((m) => m[1]))
    .filter((name) => !/^on[A-Z]/.test(name)) // callbacks the Viewer makes, not calls into it
);

test("everything the panel and the keys do is in the embedding API, or says why not", () => {
  assert.ok(used.size > 60, `only ${used.size} viewer calls read`);
  const listed = (n: string) => n in API || n in PANEL_ONLY || INTERNAL.has(n);
  assert.deepEqual([...used].filter((n) => !listed(n)), [], "add its configure field or message");
  const stale = [...Object.keys(API), ...Object.keys(PANEL_ONLY), ...INTERNAL].filter((n) => !used.has(n));
  assert.deepEqual(stale, [], "listed, but nothing calls it");
});

test("every field and message the list names exists", () => {
  const config = MESSAGES.slice(MESSAGES.indexOf("export interface ViewerConfig {"));
  const fields = new Set([...config.slice(0, config.indexOf("\n}\n")).matchAll(/^ {2}(\w+)\?:/gm)].map((m) => m[1]));
  const types = new Set([...MESSAGES.matchAll(/type: "(\w+)"/g)].map((m) => m[1]));
  const unknown = Object.values(API).filter((a) => {
    const [message, field] = a.split(".");
    return !types.has(message) || (field !== undefined && !fields.has(field));
  });
  assert.deepEqual(unknown, []);
});
