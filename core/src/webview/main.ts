// Webview entry point. Wires the host message channel, keyboard shortcuts, and
// status text to the Viewer and its UI. All real work lives in the modules. This
// bundle is host-agnostic: it talks to the embedding IDE only through the
// `window.__viewerHost` bridge (see shared/hostBridge), never a host-specific API.
import type {
  AddItem,
  HostToWebview,
  ColmapModelRef,
  GroupingChoice,
} from "../shared/messages";
import { API_VERSION } from "../shared/messages";
import { getHostBridge } from "../shared/hostBridge";
import { Viewer, GlobalToggle } from "./viewer";
import type { TemporalFrame } from "./viewer";
import { compareNatural, sharedFolderName } from "../shared/naming";
import { ControlPanel } from "./ui/controlPanel";
import { InfoPopup, showColmapChooser, askTemporalGrouping, showShortcuts } from "./ui/overlays";
import { ensureStyles } from "./ui/styles";
import { isTouchOnly } from "./ui/components";
import { loadColmapFromUrls } from "./colmapLoader";
import { installDropZone } from "./dropZone";

// The host (VS Code or PyCharm/JCEF) installs `window.__viewerHost` before this
// bundle runs; we never reference a host-specific API directly.
const host = getHostBridge();
const status = document.getElementById("status")!;
/** Whether the overlay shows an error: an empty scene keeps it rather than its hint. */
let errorShown = false;

ensureStyles();
const viewer = new Viewer();
const panel = new ControlPanel(viewer, { archives: host.opensArchives });
viewer.onOpenPanel = (name) => panel.openPanel(name);
// The host's configuration (messages.ts ViewerConfig), before anything is drawn.
if (host.config) {
  viewer.configure(host.config);
}
const popup = new InfoPopup();

// Selecting a camera shows its info popup; closing it (✕) clears the highlight
// but keeps the view; deselecting (Esc / exit POV) hides it.
viewer.onSelect = (cam) => {
  if (cam) {
    popup.show(cam, () => viewer.clearSelection());
  } else {
    popup.hide();
  }
};

// Content changes re-render the panel and refresh the status line.
viewer.onChange = () => {
  panel.render();
  updateStatus();
};
viewer.onError = (message) => showError(message);
// Async loaders report their phase (download %, "Decoding…") here.
viewer.onProgress = (message) => showStatus(message, true);

// Playback moves a temporal item's playhead; the panel updates that one slider in
// place (a re-render would rebuild it several times a second, losing any drag).
viewer.onFrame = (id, frame) => panel.setPlayhead(id, frame);
viewer.onPhysics = (id, status) => panel.setPhysicsStatus(id, status);
viewer.onFps = (fps) => panel.setFps(fps);

// The Scene "+" asks the host to open a picker; what happens to the items (added, loaded,
// failed, removed, selected) is the host's to hear.
viewer.onRequestAdd = (kind) => host.postMessage({ type: "requestAdd", kind });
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
const EMPTY_HINT = isTouchOnly()
  ? "Open a reconstruction or asset — tap + in the Scene panel."
  : "Open a reconstruction or asset — drag & drop, or use + in the Scene panel.";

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
  if (e.target instanceof HTMLInputElement || !viewer.settings.ui.keyboard) {
    return; // don't hijack keys while a control is focused, or when the host turned them off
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
    viewer.resetView();
    return;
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
    // Out of Shoot / Blast first; then out of a camera's view.
    if (viewer.getState().clickMode !== "select") viewer.setClickMode("select");
    else viewer.exitPov();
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

/** The overlay's message node, and the shape (spinner? Cancel?) it was built for. It
 *  is updated in place while the shape holds: a video render reports every frame,
 *  and rebuilding would swap the Cancel button out from under a finger mid-tap. */
let statusText: HTMLSpanElement | undefined;
let statusShape = "";

/** Show the centered overlay. When `busy`, prefix an animated spinner (the work
 *  runs off the main thread — e.g. a fetch or the Spark decode worker — so it
 *  keeps spinning, signalling progress even without a percentage). While a video
 *  renders it carries a Cancel button — the one way to stop it without a keyboard. */
function showStatus(message: string, busy = false) {
  errorShown = false;
  status.style.display = "flex";
  const cancellable = viewer.isRenderingVideo;
  const shape = `${busy}|${cancellable}`;
  if (!statusText || shape !== statusShape) {
    statusShape = shape;
    status.replaceChildren();
    const wrap = document.createElement("span");
    wrap.className = "viewer-status";
    if (busy) {
      const spinner = document.createElement("span");
      spinner.className = "viewer-spinner";
      wrap.append(spinner);
    }
    statusText = document.createElement("span");
    wrap.append(statusText);
    if (cancellable) {
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "viewer-status-cancel";
      cancel.textContent = isTouchOnly() ? "Cancel" : "Cancel (Esc)";
      cancel.addEventListener("click", () => viewer.cancelVideo());
      wrap.append(cancel);
    }
    status.append(wrap);
  }
  statusText.textContent = message;
}

function showError(message: string) {
  showStatus(`Error: ${message}`);
  errorShown = true;
}

/** Hide the overlay once the scene has content; otherwise show the empty-scene hint, where the
 *  person can add something (interaction.edit), unless an error says why it is empty. */
function updateStatus() {
  const empty = viewer.getState().items.length === 0;
  if (empty && errorShown) {
    return;
  }
  if (empty && viewer.settings.interaction.edit) {
    showStatus(EMPTY_HINT);
  } else {
    status.style.display = "none";
  }
}

// Handle a content message, whether it arrives from the embedding host (the
// message channel below) or from an in-webview drag-and-drop (dropZone produces
// the same host-shaped messages from dropped files). Both converge here.
function handleHostMessage(msg: HostToWebview) {
  switch (msg.type) {
    case "loading":
      showStatus(msg.message, true);
      break;
    case "addReconstruction":
      viewer.addReconstruction(msg.id, msg.label, msg.data, msg.source); // fires onChange
      break;
    case "addAsset":
      showStatus(`Loading ${msg.label}`, true);
      viewer.addAsset(msg.id, msg.label, msg.asset.uri, msg.asset.name); // async; onChange/onError
      break;
    case "loadColmap":
      // The host hands us URLs (not parsed data); fetch + parse in-browser, then
      // converge on the same addReconstruction path the inline `data` case uses.
      loadColmapModel(msg);
      break;
    case "addGroup":
      // Several items from one user action — ask once what they are.
      void addItems(msg.id, msg.label, msg.members, msg.grouping);
      break;
    case "chooseColmap":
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
          void addItems(nextGroupId(), label ?? picked[0].label, members);
        },
        () => {
          msg.models.forEach((m) => revokeColmapTrio(m.urls));
          updateStatus(); // drop a host's "loading" message: nothing is coming
        }
      );
      break;
    case "setView":
      viewer.setHomeView(msg.position, msg.target);
      break;
    case "setTransform":
      viewer.setItemMatrix(msg.id, msg.matrix, msg.node);
      break;
    case "configure":
      viewer.configure(msg);
      updateStatus(); // the empty-scene hint follows interaction.edit
      break;
    // The item and physics messages are the panel's own actions; the panel follows where the
    // viewer call does not re-render it (onChange) itself.
    case "removeItem":
      viewer.removeItem(msg.id);
      break;
    case "setItemVisible":
      viewer.setItemVisible(msg.id, msg.visible);
      panel.render();
      break;
    case "setItemLabel":
      viewer.renameItem(msg.id, msg.label);
      break;
    case "addLight": {
      const { type: _type, ...light } = msg;
      viewer.addLight(light);
      break;
    }
    case "setLight": {
      const { type: _type, id, ...params } = msg;
      viewer.setLight(id, params);
      break;
    }
    case "selectItem":
      viewer.selectItem(msg.id);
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
    case "setPhysicsMode":
      void viewer.setPhysicsMode(msg.id, msg.mode);
      break;
    case "getState":
      host.postMessage({ type: "state", requestId: msg.requestId, state: viewer.snapshot() });
      break;
    case "capture":
      // `ready` comes before the renderer is up: a capture asked at once waits for it.
      void viewer.rendererUp.then(() => {
        try {
          const data = viewer.capture(msg.scale ?? 1, msg.transparent ?? true);
          host.postMessage({ type: "captured", requestId: msg.requestId, data });
        } catch (err) {
          host.postMessage({ type: "captured", requestId: msg.requestId, error: (err as Error).message });
        }
      });
      break;
    case "physics":
      if (msg.action === "restoreAll") viewer.resetPhysics();
      else viewer.playPhysics(msg.action === "play");
      break;
    case "error":
      showError(msg.message);
      break;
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
  const answer = grouping ?? (await askTemporalGrouping(ordered.length, label));
  if (answer === "separate") {
    ordered.forEach(handleHostMessage);
    return;
  }
  if (answer === "cancel") {
    ordered.forEach(release);
    updateStatus(); // drop a host's "loading" message: nothing is coming
    return;
  }
  viewer.expectItem(groupId); // removable while its members are fetched
  const frames: TemporalFrame[] = [];
  for (const m of ordered) {
    const frame = await toFrame(m);
    if (frame) {
      frames.push(frame);
    }
  }
  await viewer.addTemporal(groupId, label, frames);
}

/** One group member as a frame the Viewer can build, fetching the model first for
 *  the URL-served kind. Undefined when that fetch failed — the sequence goes on
 *  without it, as it does for a frame the Viewer itself can't build. */
async function toFrame(m: AddItem): Promise<TemporalFrame | undefined> {
  const { id, label } = m;
  if (m.type === "addAsset") {
    return { kind: "asset", id, label, uri: m.asset.uri, name: m.asset.name };
  }
  if (m.type === "addReconstruction") {
    return { kind: "reconstruction", id, label, data: m.data, source: m.source };
  }
  showStatus(`Loading ${label}`, true);
  try {
    return { kind: "reconstruction", id, label, data: await loadColmapData(m), source: m.source };
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
    return undefined;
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

/**
 * Fetch + parse a URL-served COLMAP model. The trio is fetched exactly once, so the
 * URLs are freed either way: a dropped / demo blob: model (a large points3D
 * especially) must not stay pinned for the session. A no-op on non-blob host URLs
 * (VS Code / PyCharm). The per-image `imageUrls` are deliberately NOT revoked —
 * frustum textures load lazily and re-fetch after eviction (and the map is shared
 * across a chooser's models).
 */
function loadColmapData(m: ColmapModelRef) {
  return loadColmapFromUrls(m.urls, m.format, m.imageBaseUrl, m.imageUrls).finally(() =>
    revokeColmapTrio(m.urls)
  );
}

/** Fetch + parse a URL-served COLMAP model and add it to the scene. */
function loadColmapModel(m: ColmapModelRef) {
  showStatus(`Loading ${m.label}`, true);
  viewer.expectItem(m.id); // removable while it is fetched
  loadColmapData(m)
    .then((data) => viewer.addReconstruction(m.id, m.label, data, m.source))
    .catch((err) => viewer.fail(m.id, err instanceof Error ? err.message : String(err)));
}

function revokeColmapTrio(urls: { cameras: string; images: string; points3d: string }) {
  URL.revokeObjectURL(urls.cameras);
  URL.revokeObjectURL(urls.images);
  URL.revokeObjectURL(urls.points3d);
}

window.addEventListener("message", (event: MessageEvent<HostToWebview>) =>
  handleHostMessage(event.data)
);

// Drag-and-drop is host-agnostic: dropped files are read into blob: URLs and fed
// through the same handler as host messages. A drop that carried only URIs (a drag
// out of the editor's file explorer) goes back to the host, which owns paths — but
// only where the host says it can open them (see dropZone.ts).
installDropZone(
  handleHostMessage,
  host.opensUris ? (uris) => host.postMessage({ type: "openUris", uris }) : undefined,
  () => viewer.settings.interaction.edit // a drop adds to the scene: an edit
);

// Tell the host we are alive and ready to receive content.
host.postMessage({ type: "ready", version: __APP_VERSION__, apiVersion: API_VERSION });
