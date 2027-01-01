// Webview entry point. Wires the host message channel, keyboard shortcuts, and
// status text to the Viewer and its UI. All real work lives in the modules. This
// bundle is host-agnostic: it talks to the embedding IDE only through the
// `window.__viewerHost` bridge (see shared/hostBridge), never a host-specific API.
import type {
  AddItem,
  HostToWebview,
  ColmapModelRef,
  GroupingChoice,
  RenderVideoMsg,
} from "../shared/messages";
import { API_VERSION, isVideo, MAX_PANES } from "../shared/messages";
import { VIDEO_DEFAULTS } from "../shared/configDefaults";
import { toDataUrl, type EncodedVideo } from "./videoEncoder";
import { getHostBridge } from "../shared/hostBridge";
import { Viewer, GlobalToggle } from "./viewer";
import type { TemporalFrame } from "./viewer";
import { compareNatural, sharedFolderName } from "../shared/naming";
import { ControlPanel } from "./ui/controlPanel";
import { InfoPopup, dismissViewPieMenu, showClickMark, showColmapChooser, ask, askTemporalGrouping, showShortcuts, showStarting, showViewPieMenu } from "./ui/overlays";
import { lacks, SceneMenu } from "./ui/sceneMenu";
import { ensureStyles } from "./ui/styles";
import { iconButton, isTouchOnly, isTyping, showCutText } from "./ui/components";
import { loadColmapFromUrls } from "./colmapLoader";
import { installDropZone } from "./dropZone";
import { readFile, SceneDocument } from "./sceneDocument";
import { LoadingTracker, type ProgressCallback } from "./loadingTracker";

// The host (VS Code or PyCharm/JCEF) installs `window.__viewerHost` before this
// bundle runs; we never reference a host-specific API directly.
const host = getHostBridge();
const status = document.getElementById("status")!;
/** Whether the overlay shows an error: an empty scene keeps it rather than its hint. */
let errorShown = false;
/** Until when a change of the scene leaves it up, so that it can be read (a moment of performance.now). */
let errorUntil = 0;
const ERROR_MS = 4000;
/** An error to show again: the progress of what was loading beside it takes it off the screen. */
let missedError: string | undefined;
/** Whether the empty scene's hint was closed: it does not come back. */
let hintClosed = false;
/** Concurrent loading tracker: keeps the progress bar up until every in-flight load finishes. */
const loading = new LoadingTracker();

ensureStyles();
showCutText();
const viewer = new Viewer();
const panel = new ControlPanel(viewer, { archives: host.opensArchives });
viewer.onOpenPanel = (name) => panel.openPanel(name);
viewer.onClickMark = showClickMark;
viewer.onShown = showStarting(host.config?.background);
// The host's configuration (messages.ts ViewerConfig), before anything is drawn.
if (host.config) {
  viewer.configure(host.config);
}
const popup = new InfoPopup();

// Clicking a photo's frustum looks through its camera and shows its popup; the two end together.
viewer.onSelect = (cam) => {
  if (cam) {
    popup.show(cam, () => viewer.clearSelection(), viewer.settings.interaction.edit ? () => viewer.keepPhoto() : undefined);
  } else {
    popup.hide();
  }
};

// Content changes re-render the panel, refresh the status line, and sync lights to hosts
// that replay them across panel recreates (VS Code).
let lastSyncedLights = "";
function syncLightsToHost() {
  if (!host.syncsLights) return;
  const saved = {
    lights: viewer.savedLights(), environment: viewer.savedEnvironment(), primitives: viewer.savedPrimitives(), split: viewer.savedSplit(),
  };
  const key = JSON.stringify(saved);
  if (key !== lastSyncedLights) {
    lastSyncedLights = key;
    host.postMessage({ type: "syncLights", ...saved });
  }
}
let lastSyncedScene = "";
/** What the host last asked for the scene with. */
let sceneMark: number | undefined;
let sceneSync: ReturnType<typeof setTimeout> | undefined;
/** Whether some of the scene is still on its way in. */
const isPartial = () => loading.summary() !== null || viewer.isReading;
/** Tell the document, and a host that keeps the scene (syncsScene), what it is now, at most once a second. */
function syncScene(wait = 1000) {
  if (sceneSync !== undefined || !(host.syncsScene || viewer.settings.ui.panels.includes("scene"))) return;
  sceneSync = setTimeout(() => {
    sceneSync = undefined;
    // Half a scene would replace the whole one the host has: what is in flight changes it when it lands.
    if (isPartial() || viewer.isRenderingVideo) {
      syncScene();
      return;
    }
    const manifest = viewer.manifest();
    scene.is(manifest);
    if (!host.syncsScene) return;
    const msg = { type: "syncScene", manifest: viewer.manifest(true), name: scene.name, unsaved: scene.unsaved, mark: sceneMark } as const, key = JSON.stringify(msg);
    if (key === lastSyncedScene) return;
    lastSyncedScene = key;
    host.postMessage(msg);
  }, wait);
}
viewer.onDrawn = () => {
  syncScene();
  panel.showLegends();
};
viewer.onChange = () => {
  panel.render();
  updateStatus();
  syncLightsToHost();
  syncScene();
};
viewer.onLightsChange = syncLightsToHost;
viewer.onError = (message) => showError(message);
// Async loaders report structured progress (phase + optional 0..1 fraction + byte detail).
viewer.onProgress = (id, label, update) => {
  if (update) {
    loading.update(id, update, label);
  } else if (!loading.done(id)) {
    return; // nothing to take away, and an error may be up
  }
  updateStatus();
};

// Playback moves a temporal item's playhead; the panel updates that one slider in
// place (a re-render would rebuild it several times a second, losing any drag).
viewer.onFrame = (id, frame, frameCount) => panel.setPlayhead(id, frame, frameCount);
viewer.onTimeline = (time, playing) => {
  panel.setTimelineTime(time, playing);
  if (!playing) syncScene(); // where it stands is of the scene
};
viewer.onPhysics = (id, status) => panel.setPhysicsStatus(id, status);
viewer.onFps = (fps) => panel.setFps(fps);
viewer.onFrames = () => panel.placeShotFrame();

// The Scene "+" asks the host to open a picker; what happens to the items (added, loaded,
// failed, removed, selected) is the host's to hear.
viewer.onRequestAdd = (kind) => {
  asked = !scene.empty;
  host.postMessage({ type: "requestAdd", kind });
};
viewer.onEvent = (event) => host.postMessage(event);
// A host with a save dialog of its own is handed the file; anywhere else (the demo,
// a page embedding the bundle) a synthetic <a download> saves it, as a browser can
// download a data URL directly. `suggestedName` is serialized before the multi-MB
// `data` so the PyCharm host's regex parser matches the short field without
// scanning the whole base64 payload.
viewer.onSaveFile = host.savesFiles
  ? (data, suggestedName) => host.postMessage({ type: "saveFile", suggestedName, data })
  : (data, suggestedName) => void saveInBrowser(data, suggestedName);

/** Save a capture from the page. On a phone the share sheet is where "Save to
 *  Photos / Files" lives (and an installed iOS web app has no download UI at all),
 *  so offer the file there first; a desktop browser, or a share that can't happen
 *  (no support, the tap's user activation expired during a long render), falls back
 *  to a synthetic <a download>, as a browser can download a data URL directly. */
async function saveInBrowser(data: string, suggestedName: string): Promise<void> {
  if (isTouchOnly() && typeof navigator.canShare === "function") {
    try {
      const blob = await (await fetch(data)).blob();
      const file = new File([blob], suggestedName, { type: blob.type });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return; // the user closed the share sheet: they chose not to save
      }
    }
  }
  const a = document.createElement("a");
  a.href = data;
  a.download = suggestedName;
  a.click();
}

/** What an empty scene says, in the status overlay — the one wording for "there is
 *  nothing here yet", matching the Scene list's own empty row. */
/** The largest file a host is handed, as one message. */
const MAX_MESSAGE = 300e6;
const EMPTY_HINT = isTouchOnly()
  ? "Open a reconstruction or asset — tap + in the Scene panel."
  : "Open a reconstruction or asset — drag & drop, or use + in the Scene panel.";

const scene: SceneDocument = new SceneDocument(viewer, {
  send: (messages, person) => asPerson(() => messages.forEach(handleHostMessage), person),
  progress: (label, update) => {
    if (update) loading.update("scene", update, label);
    else loading.done("scene");
    updateStatus();
  },
  ask: (name) => ask(`Open ${name || "this scene"}`, `Open it in place of the scene that is here${scene.unsaved ? ", whose changes are not saved" : ""}, or add what is in it?`, [
    { value: "open", label: "Open", title: "The scene that is here goes" },
    { value: "add", label: "Add to this scene", title: "Its items join those here; the view and the settings stay" },
  ]),
  changed: () => panel.render(),
  replaced: () => {
    if (host.savesScenes) host.postMessage({ type: "sceneAction", action: "opened" });
  },
  localPage: !!host.savesFiles,
});
const sceneMenu = new SceneMenu(scene, {
  host: host.savesScenes ? (action) => host.postMessage({ type: "sceneAction", action }) : undefined,
  give: async (file, name) => {
    if (!host.savesFiles) {
      const url = URL.createObjectURL(file);
      await saveInBrowser(url, name);
      setTimeout(() => URL.revokeObjectURL(url), 60_000); // the browser reads it after the click
      return true;
    }
    if (file.size > MAX_MESSAGE) throw new Error(`the scene is over ${MAX_MESSAGE / 1e6} MB with its files, more than can be saved from here: save it without them`);
    host.postMessage({ type: "saveFile", what: "scene", suggestedName: name, data: await toDataUrl([file], file.type) });
    return false;
  },
  say: showError,
  isPartial,
  may: () => ({ edit: viewer.settings.interaction.edit, panels: viewer.settings.ui.panels }),
});
panel.sceneMenu = sceneMenu;

// Show the empty scene and its controls immediately, before any content loads.
panel.render();
updateStatus();

// Keyboard shortcuts map to the same Viewer API the panel uses.
const TOGGLE_KEYS: Record<string, GlobalToggle> = {
  p: "points",
  f: "frustums",
  i: "images",
  b: "box",
  g: "grid",
  a: "axes",
  w: "wireframe",
  s: "shaded",
};
window.addEventListener("keydown", (e) => {
  // Before the rest: they are for the scene whatever has the focus, a text field too.
  if (viewer.settings.ui.keyboard && !viewer.isRenderingVideo && !document.getElementById("viewer-modal") && sceneMenu.onKey(e)) return;
  if (
    isTyping(e.target) ||
    !viewer.settings.ui.keyboard ||
    viewer.isWalking ||
    document.getElementById("viewer-modal")
  ) {
    return; // don't hijack keys while a control/modal is up, walking, or when the host turned them off
  }
  const key = e.key.toLowerCase();
  if (viewer.isRenderingVideo) {
    // Esc cancels; the rest would change the scene under a render in progress.
    if (key === "escape") {
      viewer.cancelVideo();
    }
    return;
  }
  if (e.key === "Home") {
    dismissViewPieMenu();
    viewer.resetView();
    return;
  }
  // Blender camera views: Numpad AND top-row digits, plus `~` View Pie Menu and `Shift+~` Walk mode.
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && !e.altKey && (key === "z" || key === "y")) {
    if (!viewer.settings.interaction.edit) return;
    e.preventDefault();
    if (key === "y" || e.shiftKey) viewer.redo();
    else viewer.undo();
    return;
  }
  if (panel.timelineKey(e)) {
    e.preventDefault();
    return;
  }
  const removes = key === "delete" || key === "backspace";
  if (!e.altKey && !e.shiftKey && (ctrl ? key === "d" : removes) && viewer.settings.interaction.edit) {
    e.preventDefault(); // the browser's bookmark
    if (e.repeat) return;
    const { selection } = viewer.getState();
    if (removes) viewer.discardItems(selection);
    else viewer.duplicateItems(selection);
    return;
  }
  if (e.altKey && !ctrl && !e.shiftKey && (key === "arrowup" || key === "arrowdown") && viewer.settings.interaction.edit) {
    e.preventDefault();
    viewer.stepItems(key === "arrowdown");
    return;
  }
  switch (e.code) {
    case "Backquote":
      e.preventDefault();
      if (e.shiftKey) {
        dismissViewPieMenu();
        viewer.enterWalkMode();
      } else {
        const { x, y } = viewer.pointerScreen;
        showViewPieMenu(x, y, viewer.projectionMode, (action) => {
          if (action === "frameSelected") viewer.frameSelected();
          else if (action === "toggleProjection") viewer.toggleProjection();
          else viewer.setStandardView(action);
        });
      }
      return;
    case "Numpad1":
    case "Digit1":
      if (!e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.setStandardView(ctrl ? "back" : "front");
        return;
      }
      break;
    case "Numpad3":
    case "Digit3":
      if (!e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.setStandardView(ctrl ? "left" : "right");
        return;
      }
      break;
    case "Numpad7":
    case "Digit7":
      if (!e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.setStandardView(ctrl ? "bottom" : "top");
        return;
      }
      break;
    case "Numpad9":
    case "Digit9":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.flipView();
        return;
      }
      break;
    case "Numpad0":
    case "Digit0":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.toggleLook();
        return;
      }
      break;
    case "Numpad5":
    case "Digit5":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.toggleProjection();
        return;
      }
      break;
    case "Numpad2":
    case "Digit2":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.stepOrbit(0, 1);
        return;
      }
      break;
    case "Numpad8":
    case "Digit8":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.stepOrbit(0, -1);
        return;
      }
      break;
    case "Numpad4":
    case "Digit4":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        if (e.shiftKey) viewer.stepRoll(-15);
        else viewer.stepOrbit(-1, 0);
        return;
      }
      break;
    case "Numpad6":
    case "Digit6":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        if (e.shiftKey) viewer.stepRoll(15);
        else viewer.stepOrbit(1, 0);
        return;
      }
      break;
    case "NumpadDecimal":
    case "Period":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.frameSelected();
        return;
      }
      break;
    case "NumpadAdd":
    case "Equal":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.stepZoom(1);
        return;
      }
      break;
    case "NumpadSubtract":
    case "Minus":
      if (!ctrl && !e.altKey) {
        e.preventDefault();
        dismissViewPieMenu();
        viewer.stepZoom(-1);
        return;
      }
      break;
  }
  if (ctrl || e.altKey) {
    return; // don't hijack browser/IDE shortcuts (Ctrl+C, Ctrl+R, etc.)
  }
  // Blender's G / R / S: the gizmo on the selected item (nothing without one). Shift+G / Shift+S
  // keep the grid and the mesh shading.
  const gizmo: Record<string, "translate" | "rotate" | "scale"> = { g: "translate", r: "rotate", s: "scale" };
  if (gizmo[key] && !e.shiftKey) {
    if (viewer.getState().selected) viewer.setGizmoMode(gizmo[key]);
    return;
  }
  if (key === "?") {
    if (viewer.settings.ui.help) showShortcuts();
    return;
  }
  if (key === "escape") {
    // Out of picking a focus and Shoot / Blast first; then out of a camera's view.
    if (viewer.getState().focusing) viewer.pickFocus(null);
    else if (viewer.getState().clickMode !== "select") viewer.setClickMode("select");
    else viewer.exitCamera();
    return;
  }
  if (key === "u") {
    viewer.toggleOrientation();
    panel.render();
    return;
  }
  if (key === "e") {
    viewer.cycleSplatMode(); // 3DGS: splatting -> ellipsoids -> points
    panel.render();
    return;
  }
  if (key === "v") {
    viewer.setSplit((viewer.getState().split % MAX_PANES) + 1); // off -> 2 -> 3 -> 4 panes
    return;
  }
  // Held, L moves a light (the selected one, else the first) to the pointer.
  if (key === "l") {
    if (!e.repeat) viewer.setPlacingLight(true);
    return;
  }
  const toggle = TOGGLE_KEYS[key];
  if (toggle) {
    viewer.toggleGlobal(toggle);
    panel.render();
  }
});

window.addEventListener("keyup", (e) => {
  if (e.key.toLowerCase() === "l") viewer.setPlacingLight(false);
});
window.addEventListener("blur", () => viewer.setPlacingLight(false)); // a keyup it never sees

/** The overlay's message + progress-bar nodes, and the shape (busy? Cancel?) it was built for.
 *  Updated in place while the shape holds so progress ticks animate smoothly without rebuilding
 *  the Cancel button out from under a pointer. */
let statusText: HTMLSpanElement | undefined;
let statusFill: HTMLSpanElement | undefined;
let statusShape = "";

/** Show the status overlay. When `busy`, renders a sleek glass card with a spinner, phase text,
 *  and a progress bar (determinate when `fraction` is 0..1, animated indeterminate when null). */
function showStatus(message: string, busy = false, fraction: number | null = null) {
  errorShown = false;
  status.style.display = "flex";
  const cancellable = viewer.isRenderingVideo;
  const shape = `${busy}|${cancellable}`;
  if (!statusText || shape !== statusShape) {
    statusShape = shape;
    status.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = busy ? "viewer-status busy" : "viewer-status";
    const row = document.createElement("div");
    row.className = "viewer-status-row";
    if (busy) {
      const spinner = document.createElement("span");
      spinner.className = "viewer-spinner";
      row.append(spinner);
    }
    statusText = document.createElement("span");
    statusText.className = "viewer-status-text";
    row.append(statusText);
    if (cancellable) {
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "viewer-status-cancel";
      cancel.textContent = isTouchOnly() ? "Cancel" : "Cancel (Esc)";
      cancel.addEventListener("click", () => viewer.cancelVideo());
      row.append(cancel);
    }
    if (!busy) {
      const close = iconButton("✕", "Close", () => {
        if (!errorShown) hintClosed = true;
        errorShown = false;
        missedError = undefined;
        updateStatus(); // after an error, an empty scene's hint
      });
      close.setAttribute("aria-label", "Close this message");
      row.append(close);
    }
    wrap.append(row);
    if (busy) {
      const track = document.createElement("div");
      track.className = "viewer-progress";
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", "100");
      statusFill = document.createElement("span");
      statusFill.className = "viewer-progress-fill";
      track.append(statusFill);
      wrap.append(track);
    } else {
      statusFill = undefined;
    }
    status.append(wrap);
  }
  statusText.textContent = message;
  if (statusFill) {
    const track = statusFill.parentElement!;
    if (fraction === null) {
      statusFill.classList.add("indeterminate");
      statusFill.style.width = "";
      track.removeAttribute("aria-valuenow");
    } else {
      const pct = Math.round(fraction * 1000) / 10;
      statusFill.classList.remove("indeterminate");
      statusFill.style.width = `${pct}%`;
      track.setAttribute("aria-valuenow", String(Math.round(pct)));
    }
  }
}

function showError(message: string) {
  loading.done("host");
  const text = `Error: ${message}`;
  putError(text);
  missedError = loading.summary() ? text : undefined;
}

function putError(text: string) {
  showStatus(text);
  errorShown = true;
  errorUntil = performance.now() + ERROR_MS;
}

/** Keep the progress bar visible whenever any load is in flight; otherwise hide once the scene
 *  has content, or show the empty-scene hint (unless an error says why it is empty). */
function updateStatus() {
  const active = loading.summary();
  if (active) {
    showStatus(active.text, true, active.fraction);
    return;
  }
  if (missedError) {
    putError(missedError);
    missedError = undefined;
    return;
  }
  const empty = viewer.getState().items.every((item) => item.kind === "environment");
  if (errorShown && (empty || performance.now() < errorUntil)) {
    return;
  }
  if (empty && !hintClosed && viewer.settings.interaction.edit) {
    showStatus(EMPTY_HINT);
  } else {
    status.style.display = "none";
  }
}

/** Messages about one item: sent while a model or a sequence is still being fetched (as a scene
 *  manifest does), they are held until it is in the scene. */
const ITEM_MESSAGES = new Set<HostToWebview["type"]>([
  "setTransform", "setItemVisible", "setItemPanes", "setItemLabel", "setText", "setCamera", "setSection", "setMaterial", "setHead", "setBody", "setClip", "setFacing", "setAppearance", "setValues", "selectItem", "setFrame",
  "setPhysicsMode", "setPhysics", "physics", "resetView", "setPlaying", "setParent", "duplicateItem",
]);
/** Those of them that need the item's content: a listed asset may still be loading its own. */
const CONTENT_MESSAGES = new Set<HostToWebview["type"]>([
  "setPhysicsMode", "setPhysics", "physics", "resetView", "setValues", "setHead", "setBody", "setClip", "setFacing", "setFrame", "setPlaying", "setParent", "duplicateItem",
]);

/** The physics modes asked for so far, applied: building a large item's body takes a moment, and
 *  what acts on the body comes after it. */
let physicsSettled: Promise<void> = Promise.resolve();

/** Of those that set one thing of the whole scene, only the last one sent counts: a held one is
 *  dropped when a newer one came. */
const LAST_COUNTS: Partial<Record<HostToWebview["type"], "selection" | "view">> = {
  selectItem: "selection", resetView: "view", setView: "view", setStandardView: "view", lookThrough: "view",
};
const lastSent: { selection?: HostToWebview; view?: HostToWebview } = {};

/** Items that something else is waited for: a camera whose photo's reconstruction is not there yet, one to be attached
 *  to an item still loading. What is about them waits with them. */
const waitsWith = new Map<string, string>();

function waitsForItem(msg: HostToWebview): boolean {
  if (msg.type === "frameItems") return viewer.framingWaitsFor(msg).some((id) => viewer.whenLoaded(id, true, () => handleHostMessage(msg), true));
  const sets = LAST_COUNTS[msg.type];
  if (sets) lastSent[sets] = msg;
  const camera = msg.type === "lookThrough" ? msg.camera : msg.type === "addCamera" ? msg.photo : undefined;
  const about = camera ? (typeof camera === "string" ? camera : camera.item) : ITEM_MESSAGES.has(msg.type) && "id" in msg && msg.id;
  if (!about) return false;
  // A photo may be of any frame of a sequence: all of them are to be there.
  const content = CONTENT_MESSAGES.has(msg.type) || (!!camera && typeof camera !== "string");
  const run = () => {
    if (!sets || lastSent[sets] === msg) handleHostMessage(msg);
  };
  if (msg.type === "selectItem" && msg.ids) return [about, ...msg.ids].some((id) => viewer.whenLoaded(id, false, run, true)); // till all are there
  const other = waitsWith.get(about), item = msg.type === "addCamera" ? msg.id : about;
  if (msg.type === "setParent" && msg.parent !== null && other === undefined) {
    if (viewer.whenLoaded(msg.parent, true, run, true)) {
      waitsWith.set(item, msg.parent);
      return true;
    }
    // It joins the other as that is now, wherever that goes until it is loaded itself.
    const at = viewer.frameFor(msg.parent);
    return viewer.whenLoaded(item, true, () => viewer.setParent(msg.id, msg.parent, { keepPlace: msg.keepPlace, record: false, at }));
  }
  const waits = viewer.whenLoaded(other ?? about, content, run, other !== undefined);
  if (waits && msg.type === "addCamera") waitsWith.set(item, about);
  if (waits && msg.type === "duplicateItem" && msg.as && !viewer.takenIds().has(msg.as)) waitsWith.set(msg.as, about); // what is about the copy
  if (!waits) {
    waitsWith.delete(item);
    waitsWith.delete(about);
    if (other !== undefined) return waitsForItem(msg); // it may be on its way itself, or what it is attached to next
  }
  if (waits && msg.type === "setPhysicsMode" && msg.mode !== "off") viewer.willJoin(msg.id);
  return waits;
}

// Handle a content message, whether it arrives from the embedding host (the
// message channel below) or from an in-webview drag-and-drop (dropZone produces
// the same host-shaped messages from dropped files). Both converge here.
function handleHostMessage(msg: HostToWebview) {
  if (!waitsForItem(msg)) act(msg);
  viewer.noteSent(msg);
}
viewer.onMessages = (messages) => messages.forEach(handleHostMessage);

/** Whether what is being handled is a person's doing: what it adds can be undone. */
let byPerson = false;
/** Do what a person asked for, or go on with it (`person`: whether they did). */
function asPerson(run: () => void, person = true): void {
  if (!person) return viewer.byItself(run);
  byPerson = true;
  try {
    viewer.adding(run);
  } finally {
    byPerson = false;
  }
}

function act(msg: HostToWebview) {
  if ("panes" in msg && msg.type !== "setItemPanes") viewer.startInPanes(msg.id, msg.panes);
  else if (msg.type === "addAsset" || msg.type === "addGroup" || msg.type === "loadColmap") viewer.startInPanes(msg.id);
  switch (msg.type) {
    case "loading":
      loading.start("host", "", msg.message, null);
      updateStatus();
      break;
    case "addReconstruction":
      loading.done("host");
      viewer.addReconstruction(msg.id, msg.label, msg.data, msg.source); // fires onChange
      break;
    case "addAsset":
      loading.done("host");
      viewer.addAsset(msg.id, msg.label ?? msg.asset.name, msg.asset.uri, msg.asset.name); // async; onProgress/onChange/onError
      break;
    case "loadColmap":
      loading.done("host");
      // The host hands us URLs (not parsed data); fetch + parse in-browser, then
      // converge on the same addReconstruction path the inline `data` case uses.
      loadColmapModel({ ...msg, label: msg.label ?? msg.id });
      break;
    case "addGroup":
      loading.done("host");
      // Several items from one user action — ask once what they are.
      void addItems(msg.id, msg.label, msg.members.map((m) => ({ panes: msg.panes, ...m })), msg.grouping);
      break;
    case "chooseColmap": {
      loading.done("host");
      const person = byPerson;
      updateStatus();
      // Several models found (e.g. sparse/0, sparse/1); let the user pick which to
      // load. Unselected models' trio URLs are freed so dropped/demo blobs aren't
      // left pinned. (imageUrls are shared across models + needed lazily — see below.)
      showColmapChooser(
        msg.models, // ColmapModelRef has the label/source ChooserModel reads
        (selected) => {
          msg.models.forEach((m, i) => {
            if (!selected.includes(i)) {
              revokeColmapTrio(m.urls);
            }
          });
          const picked = msg.models.filter((_, i) => selected.includes(i));
          // Picking several chains into the same grouping question every other
          // multi-item path asks — one question per modal, one code path.
          const label = sharedFolderName(picked.map((m) => m.source ?? m.label));
          const members: AddItem[] = picked.map((m) => ({ type: "loadColmap", ...m }));
          asPerson(() => void addItems(nextGroupId(), label ?? picked[0].label, members), person);
        },
        () => {
          msg.models.forEach((m) => revokeColmapTrio(m.urls));
          updateStatus(); // drop a host's "loading" message: nothing is coming
        }
      );
      break;
    }
    case "setView":
      viewer.setHomeView(msg.position, msg.target, msg.once);
      break;
    case "setTransform":
      viewer.setItemMatrix(msg.id, msg.matrix, msg.node);
      break;
    case "configure":
      viewer.configure(msg);
      scene.configured();
      updateStatus(); // the empty-scene hint follows interaction.edit
      break;
    // The item and physics messages are the panel's own actions; the panel follows where the
    // viewer call does not re-render it (onChange) itself.
    case "removeItem":
      if (msg.replaced) viewer.itemIds().has(msg.id) && viewer.makeWay(msg.id);
      else if (msg.withChildren) viewer.removeTree(msg.id);
      else viewer.removeItem(msg.id);
      break;
    case "step":
      viewer.step(msg.label ?? "Changes", msg.messages, msg.undo);
      break;
    case "setParent":
      viewer.setParent(msg.id, msg.parent, { keepPlace: msg.keepPlace, record: false });
      break;
    case "groupItems":
      loading.done("host");
      viewer.addEmptyGroup({ id: msg.id, label: msg.label });
      for (const id of msg.items ?? []) handleHostMessage({ type: "setParent", id, parent: msg.id });
      break;
    case "orderItem":
      viewer.orderItems([msg.id], msg.before, false);
      break;
    case "duplicateItem":
      viewer.duplicateItems([msg.id], { as: msg.as, person: false });
      break;
    case "setItemVisible":
      viewer.setItemVisible(msg.id, msg.visible);
      panel.render();
      break;
    case "closePane":
      viewer.closePane(msg.pane, false);
      break;
    case "setItemPanes":
      viewer.setItemPanes(msg.id, msg.panes, false);
      panel.render();
      break;
    case "setItemLabel":
      viewer.renameItem(msg.id, msg.label);
      break;
    case "addLight": {
      loading.done("host");
      const { type: _type, panes: _panes, ...light } = msg;
      viewer.addLight(light);
      break;
    }
    case "addPrimitive": {
      loading.done("host");
      const { type: _type, panes: _panes, ...primitive } = msg;
      viewer.addPrimitive(primitive);
      break;
    }
    case "addLightString": {
      loading.done("host");
      const { type: _type, panes: _panes, ...string } = msg;
      viewer.addLightString(string);
      break;
    }
    case "setLightString": {
      const { type: _type, id, ...params } = msg;
      viewer.setLightString(id, params, false, true);
      break;
    }
    case "addText": {
      loading.done("host");
      const { type: _type, panes: _panes, ...text } = msg;
      viewer.addText(text);
      break;
    }
    case "setText": {
      const { type: _type, id, ...params } = msg;
      viewer.setText(id, params, false);
      panel.render();
      break;
    }
    case "addCamera": {
      loading.done("host");
      const { type: _type, panes: _panes, ...camera } = msg;
      viewer.addCamera(camera);
      break;
    }
    case "addSection": {
      loading.done("host");
      const { type: _type, panes: _panes, ...section } = msg;
      viewer.addSection(section);
      break;
    }
    case "setSection": {
      const { type: _type, id, ...params } = msg;
      viewer.setSection(id, params, false);
      panel.render();
      break;
    }
    case "setCamera": {
      const { type: _type, id, ...params } = msg;
      viewer.setCamera(id, params, false);
      panel.render();
      break;
    }
    case "lookThrough":
      viewer.lookThrough(msg.camera);
      break;
    case "setLight": {
      const { type: _type, id, ...params } = msg;
      viewer.setLight(id, params, false);
      panel.render();
      break;
    }
    case "addEnvironment": {
      loading.done("host");
      const { type: _type, panes: _panes, ...environment } = msg;
      viewer.addEnvironment(environment);
      break;
    }
    case "setEnvironment": {
      const { type: _type, id, ...params } = msg;
      viewer.setEnvironment(id, params, false);
      panel.render();
      break;
    }
    case "setMaterial": {
      const { type: _type, id, ...params } = msg;
      viewer.setMaterial(id, params, false);
      panel.render();
      break;
    }
    case "setFacing":
      viewer.setFacing(msg.id, msg.facing, false);
      break;
    case "setClip":
      viewer.setClip(msg.id, msg.clip);
      break;
    case "setHead":
    case "setBody": {
      const { type, id, ...params } = msg;
      if (viewer.figureKind(id) !== (type === "setHead" ? "head" : "body")) break;
      viewer.setFigure(id, params, false);
      panel.render();
      break;
    }
    case "setValues":
      void viewer.setValues(msg.id, msg.uri, msg.name, false);
      break;
    case "setAppearance": {
      const { type: _type, id, ...params } = msg;
      viewer.setAppearance(id, params, false);
      panel.render();
      break;
    }
    case "selectItem":
      viewer.select(msg.id === null ? [] : [...(msg.ids ?? []).filter((id) => id !== msg.id), msg.id]);
      break;
    case "setFrame": {
      const shown = viewer.setItemFrame(msg.id, msg.frame);
      if (shown !== undefined) panel.setPlayhead(msg.id, shown);
      break;
    }
    case "setPlaying":
      viewer.setItemPlaying(msg.id, msg.playing);
      panel.render();
      break;
    case "setTimeline":
      try {
        viewer.setTimeline(msg.timeline);
      } catch (err) {
        showError((err as Error).message);
      }
      break;
    case "timeline":
      if (msg.time !== undefined) viewer.seekTimeline(msg.time);
      if (msg.action) viewer.playTimeline(msg.action === "play");
      if (msg.view === "free") viewer.freeView();
      else if (msg.view === "camera") viewer.backToCamera();
      break;
    case "setPhysicsMode":
      physicsSettled = Promise.all([viewer.setPhysicsMode(msg.id, msg.mode), physicsSettled])
        .then(() => undefined, (err: unknown) => console.error(err));
      break;
    case "getState":
      host.postMessage({ type: "state", requestId: msg.requestId, state: viewer.snapshot() });
      break;
    case "getReport":
      host.postMessage({ type: "report", requestId: msg.requestId, items: viewer.report(msg.ids) });
      break;
    case "capture":
      // `ready` comes before the renderer is up: a capture asked at once waits for it. One at a time.
      captures = Promise.all([captures, viewer.rendererUp]).then(async () => {
        try {
          await viewer.picturesTaken;
          host.postMessage({ type: "captured", requestId: msg.requestId, data: await viewer.picture(msg) });
        } catch (err) {
          host.postMessage({ type: "captured", requestId: msg.requestId, error: (err as Error).message });
        }
      });
      break;
    case "renderVideo":
      void renderVideo(msg);
      break;
    case "renderTimeline":
      void answerVideo(msg.requestId, (onFrame) => viewer.encodeTimeline(msg, onFrame));
      break;
    case "cancelVideo":
      viewer.cancelVideo();
      break;
    case "exportManifest": {
      const reply = { type: "manifest", requestId: msg.requestId, manifest: viewer.manifest() } as const;
      if (!msg.files) host.postMessage(reply);
      else scene.pack().then((packed) => host.postMessage({ ...reply, ...packed }), (err: Error) => host.postMessage({ ...reply, error: err.message }));
      break;
    }
    case "askScene":
      clearTimeout(sceneSync);
      sceneSync = undefined;
      lastSyncedScene = "";
      sceneMark = msg.mark ?? sceneMark;
      syncScene(0);
      break;
    case "sceneFile":
      scene.isIn(msg.path, msg.state);
      syncScene();
      break;
    case "readFile": {
      const { requestId, url, beside } = msg;
      void readFile(url, beside).then((file) => file.arrayBuffer()).catch(() => undefined)
        .then((data) => host.postMessage({ type: "fileRead", requestId, data }));
      break;
    }
    case "openScene":
    case "openFiles": {
      loading.done("host");
      waiting = [];
      const files = msg.type === "openFiles";
      const opening = files ? scene.take(new Map(msg.files.map(({ path, file }) => [path, async () => file])), msg.add, msg.handle, byPerson) : scene.open(msg, byPerson);
      opening.then(
        (missing) => {
          if (missing.length > 0) showError(lacks(missing));
          host.postMessage({ type: "sceneOpened", requestId: msg.requestId, missing });
        },
        (err: Error) => {
          showError(files ? err.message : `the scene could not be opened: ${err.message}`);
          host.postMessage({ type: "sceneOpened", requestId: msg.requestId, missing: [], error: err.message });
        }
      ).finally(() => {
        const held = waiting ?? [];
        waiting = null;
        held.forEach(receive);
      });
      break;
    }
    case "setStandardView":
      viewer.setStandardView(msg.view, false);
      break;
    case "frameItems":
      viewer.frame(msg);
      break;
    case "resetView":
      if (msg.id) viewer.frameItem(msg.id, false);
      else viewer.resetView(false);
      break;
    case "setPhysics": {
      const { type: _type, id, ...params } = msg;
      void physicsSettled.then(() => {
        viewer.setPhysicsParams(id, params);
        panel.render();
      });
      break;
    }
    case "physics":
      if (msg.action === "restoreAll") viewer.resetPhysics();
      else if (msg.action === "play" || msg.action === "pause") viewer.playPhysics(msg.action === "play", false);
      else if (msg.action && msg.id) {
        const { action, id, height } = msg;
        void physicsSettled.then(() => {
          if (action === "reset" || action === "drop") viewer.runPhysics(id, action, height);
          else viewer.physicsPreset(id, action);
        });
      }
      if (msg.clickMode) viewer.setClickMode(msg.clickMode);
      break;
    case "error":
      showError(msg.message);
      break;
  }
}

/** Settled once the captures asked for are drawn. */
let captures: Promise<unknown> = Promise.resolve();

/** Render a camera-path video for the host, reporting as it goes. */
const renderVideo = ({ requestId, id, framesPerCamera, fps, loop, scale, fov }: RenderVideoMsg) =>
  answerVideo(requestId, (onFrame) => viewer.encodeCameraPath({
    itemId: id,
    framesPerCamera: Math.max(1, Math.round(framesPerCamera ?? VIDEO_DEFAULTS.framesPerCamera)),
    fps: fps ?? VIDEO_DEFAULTS.fps,
    loop: loop ?? VIDEO_DEFAULTS.loop,
    scale: scale ?? VIDEO_DEFAULTS.scale,
    fov,
  }, onFrame));

/** Render a video for the host, and tell it how it goes and how it went. */
async function answerVideo(
  requestId: string | number | undefined,
  encode: (onFrame: (frame: number, frames: number) => void) => Promise<EncodedVideo | null>
) {
  await Promise.all([captures, viewer.rendererUp]);
  await viewer.picturesTaken;
  try {
    const video = await encode((frame, frames) => host.postMessage({ type: "videoProgress", requestId, frame, frames }));
    if (!video) throw new Error("The video was cancelled.");
    host.postMessage({ type: "videoRendered", requestId, data: video.dataUrl, extension: video.extension });
  } catch (err) {
    host.postMessage({ type: "videoRendered", requestId, error: (err as Error).message });
  }
}

/**
 * Several items that arrived from ONE user action. Ask once whether they are a
 * capture's timesteps, then either build one temporal item or replay each member
 * through the very handler it would have taken alone — so nothing about the
 * single-item paths changes, in any host.
 */
async function addItems(
  groupId: string,
  label: string,
  members: AddItem[],
  grouping?: GroupingChoice
) {
  if (members.length < 2) {
    members.forEach(handleHostMessage);
    return;
  }
  // Loads finish out of order and pickers return their own order; the timeline
  // reads labels the way a person does.
  const ordered = [...members].sort((a, b) => compareNatural(a.label, b.label));
  // A video has frames of its own: it is not one of a sequence's.
  const video = (m: AddItem) => m.type === "addAsset" && isVideo(m.asset.name);
  if (!grouping && !ordered.some(video)) {
    const person = byPerson, answer = await askTemporalGrouping(ordered.length, label);
    asPerson(() => void addTogether(groupId, label, ordered, answer), person);
  } else await addTogether(groupId, label, ordered, ordered.some(video) ? "separate" : grouping!);
}

async function addTogether(groupId: string, label: string, ordered: AddItem[], answer: GroupingChoice | "cancel") {
  if (answer === "separate") {
    ordered.forEach(handleHostMessage);
    return;
  }
  if (answer === "cancel") {
    ordered.forEach(release);
    updateStatus(); // drop a host's "loading" message: nothing is coming
    return;
  }
  const signal = viewer.expectItem(groupId); // removable while its members are fetched
  for (const m of ordered) { // theirs from now on: they go with the item, or with the last step that could bring it back
    if (m.type === "addAsset") viewer.rememberFiles(m.id, m.asset.uri, groupId, m.asset.name);
    else if (m.type === "loadColmap") viewer.rememberFiles(m.id, m, groupId);
  }
  viewer.noteSent({ type: "addGroup", id: groupId, label, members: ordered, grouping: "temporal" });
  const frames: TemporalFrame[] = [], problems: string[] = [];
  for (const m of ordered) {
    const frame = await toFrame(m, signal, problems);
    if (signal.aborted) return;
    if (frame) frames.push(frame);
  }
  await viewer.addTemporal(groupId, label, frames, signal, problems);
}

/** One group member as a frame the Viewer can build, fetching the model first for
 *  the URL-served kind. Undefined when that fetch failed — the sequence goes on
 *  without it, as it does for a frame the Viewer itself can't build. */
async function toFrame(m: AddItem, signal: AbortSignal, problems: string[]): Promise<TemporalFrame | undefined> {
  const { id, label } = m;
  if (m.type === "addAsset") {
    return { kind: "asset", id, label, uri: m.asset.uri, name: m.asset.name };
  }
  if (m.type === "addReconstruction") {
    return { kind: "reconstruction", id, label, data: m.data, source: m.source };
  }
  loading.start(id, label, "Loading", null);
  updateStatus();
  try {
    return {
      kind: "reconstruction",
      id,
      label,
      data: await loadColmapData(m, (u) => {
        loading.update(id, u, label);
        updateStatus();
      }, signal),
      source: m.source,
    };
  } catch (err) {
    problems.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  } finally {
    loading.done(id);
    updateStatus();
  }
}

/** Free the bytes behind an item the user decided not to load. */
function release(m: AddItem) {
  if (m.type === "addAsset") {
    URL.revokeObjectURL(m.asset.uri);
  } else if (m.type === "loadColmap") {
    revokeColmapTrio(m.urls);
  }
}

/** Group ids for content the webview groups itself (a chooser pick), mirroring the
 *  `dnd-` ids drag-and-drop mints — the host never sees these and never replays them. */
let groupCounter = 0;
function nextGroupId(): string {
  return `web-group-${++groupCounter}`;
}

/** Fetch + parse a URL-served COLMAP model. */
function loadColmapData(m: ColmapModelRef, onProgress: ProgressCallback, signal: AbortSignal) {
  return loadColmapFromUrls(m.urls, m.format, m.imageBaseUrl, m.imageUrls, onProgress, signal);
}

/** Fetch + parse a URL-served COLMAP model and add it to the scene. */
function loadColmapModel(m: ColmapModelRef) {
  const signal = viewer.expectItem(m.id); // removable while it is fetched
  viewer.rememberFiles(m.id, m);
  loading.start(m.id, m.label, "Loading", null);
  updateStatus();
  loadColmapData(m, (u) => {
    loading.update(m.id, u, m.label);
    updateStatus();
  }, signal)
    .then(
      (data) => viewer.addReconstruction(m.id, m.label, data, m.source, signal),
      (err) => viewer.fail(m.id, err instanceof Error ? err.message : String(err), signal)
    )
    .finally(() => {
      if (signal.aborted) return; // removed: one of the same name may be loading by now
      if (loading.done(m.id)) updateStatus(); // else it failed, and says why
    });
}

function revokeColmapTrio(urls: { cameras: string; images: string; points3d: string }) {
  URL.revokeObjectURL(urls.cameras);
  URL.revokeObjectURL(urls.images);
  URL.revokeObjectURL(urls.points3d);
}

/** What came while a scene is being read: it is about that one. */
let waiting: HostToWebview[] | null = null;
/** Whether the next thing a host adds is what a person asked for with "+". */
let asked = false;

/** The messages that change nothing in the scene. */
const ASKS = /^(get|ask|read|export|capture|render|cancel|loading|error|sceneFile)/;

function receive(msg: HostToWebview): void {
  if (waiting) return void waiting.push(msg);
  const person = msg.type === "openFiles" ? asked || msg.add === undefined
    : asked && (/^(add|load|choose)/.test(msg.type) ? msg.type !== "loading" : msg.type === "openScene" && !!msg.add);
  if (person) asked = false;
  else if ((!asked || scene.empty) && !ASKS.test(msg.type)) scene.notMine();
  asPerson(() => handleHostMessage(msg), person);
}

window.addEventListener("message", (event: MessageEvent<HostToWebview>) => receive(event.data));

// Drag-and-drop is host-agnostic: dropped files are read into blob: URLs and fed
// through the same handler as host messages. A drop that carried only URIs (a drag
// out of the editor's file explorer) goes back to the host, which owns paths — but
// only where the host says it can open them (see dropZone.ts).
installDropZone(
  async (files) => {
    const missing = await scene.take(files);
    if (missing.length > 0) showError(lacks(missing));
  },
  (err) => showError((err as Error).message),
  host.opensUris ? (uris) => host.postMessage({ type: "openUris", uris }) : undefined,
  () => viewer.settings.interaction.edit // a drop adds to the scene: an edit
);

// Tell the host we are alive and ready to receive content.
host.postMessage({ type: "ready", version: __APP_VERSION__, apiVersion: API_VERSION });
