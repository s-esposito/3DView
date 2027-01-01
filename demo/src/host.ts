import type { HostBridge, HostToWebview, OpenFilesMsg, WebviewToHost, AddKind } from "@3dview/core";
import { ASSET_EXTS, ASSET_KIND_EXTS, extOf } from "@3dview/core";
import { createExamplesController } from "./examples";
import { takeHanded } from "./handed";
import { LastScene } from "./lastScene";

// Web host bridge for the GitHub Pages demo: installs window.__viewerHost, opens
// the OS picker for the Scene "+" menu, and hands the webview the files picked, opened or shared.
// What they are is found out in the core bundle — this host stays thin.

/** A file and its path, relative to the folder that was picked. */
export type HandedFile = OpenFilesMsg["files"][number];

/** Open the OS picker for a COLMAP folder or zip, or an asset file; resolves null if cancelled. */
function showFilePicker(kind: AddKind): Promise<FileList | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    if (kind === "archive") {
      input.accept = ".zip,application/zip"; // a type every OS knows, phones included
    }
    // Several at once (but one zip): a dynamic capture is a folder of per-frame
    // files, and the webview offers to load such a pick as one temporal item.
    input.multiple = kind !== "archive";
    if (kind === "colmap" || kind === "assetFolder") {
      // Both pick a folder: a COLMAP model is a folder (e.g. sparse/0) of
      // cameras/images/points3D, and an "assetFolder" is a folder of per-frame
      // asset files. `webkitdirectory` switches the dialog to folder selection; the
      // FileList then holds every file under the chosen folder (each with a
      // `webkitRelativePath`), and it overrides `accept`, so we set none. Where the
      // browser can't pick folders (Android, older iOS) it is ignored and `multiple`
      // lets the user select the files themselves — the model trio plus its images,
      // which the grouping finds at the top level just the same.
      input.webkitdirectory = true;
    } else if (kind !== "archive" && !touchOnly()) {
      // Filtered to the kind the Scene "+" asked for (mesh / 3DGS / tracks). Not on
      // a phone: iOS greys out every file whose extension it has no type for
      // (.ply, .splat, .npz…), so there the dialog shows everything and the
      // viewer says so when it cannot open what was picked.
      input.accept = ASSET_KIND_EXTS[kind].map((e) => `.${e}`).join(",");
    }
    input.addEventListener("change", () => resolve(input.files));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

/** True on a phone / tablet (a finger, no hover) — mirrors core's `isTouchOnly`. */
const touchOnly = () => matchMedia("(hover: none) and (pointer: coarse)").matches;

/** Install the host bridge on the global object before the webview bundle loads. */
export function installHostBridge() {
  const send = (msg: HostToWebview) => window.postMessage(msg, "*");
  /** Who waits for an answer of the viewer, by the request's id. */
  const waiting = new Map<string | number, (msg: WebviewToHost) => void>();
  let requests = 0;
  const ask = (msg: Extract<HostToWebview, { type: "openScene" | "readFile" }>) =>
    new Promise<WebviewToHost>((resolve) => (waiting.set(msg.requestId!, resolve), send(msg)));
  /** A dropped file by its URL, which is of this page too; one that came with it only the viewer finds. */
  const read = async (url: string, beside?: string) => {
    if (beside === undefined) return (await fetch(url)).blob();
    const answer = await ask({ type: "readFile", requestId: `file-${++requests}`, url, beside });
    if (answer.type !== "fileRead" || !answer.data) throw new Error(`${url} cannot be read`);
    return new Blob([answer.data]);
  };
  const last: LastScene = new LastScene(read, () => examples.showLast());
  const examples = createExamplesController(send, (msg) => ask({ type: "openScene", requestId: `scene-${++requests}`, ...msg }), last);

  let isReady = () => {};
  const ready = new Promise<void>((resolve) => (isReady = resolve));
  takeHanded((reading, handle) => {
    examples.leave();
    Promise.all([reading, ready]).then(
      ([files]) => send({ type: "openFiles", files, handle }),
      (err: Error) => ready.then(() => send({ type: "error", message: `The file could not be read: ${err.message}` }))
    );
  });

  (globalThis as { __viewerHost?: HostBridge }).__viewerHost = {
    // The "+" menu offers "COLMAP (zip)": a phone browser can't pick a folder.
    opensArchives: true,
    syncsScene: true,
    postMessage(msg: WebviewToHost) {
      if ("requestId" in msg && msg.requestId !== undefined && waiting.has(msg.requestId)) {
        waiting.get(msg.requestId)!(msg);
        waiting.delete(msg.requestId);
        return;
      }
      if (msg.type === "syncScene") {
        examples.onScene(msg.name ?? "", msg.unsaved === true);
        if (msg.unsaved) last.keep(msg.manifest, msg.name ?? "");
        return;
      }
      if (msg.type === "ready") {
        examples.onReady();
        isReady();
        return;
      }
      if (msg.type === "itemAdded") {
        examples.onItemAdded();
        return;
      }
      if (msg.type === "requestAdd") {
        examples.collapse();
        handleAdd(msg.kind).catch((err) => {
          console.error("[demo host]", err);
          const message = err instanceof Error ? err.message : String(err);
          send({ type: "error", message });
        });
      }
    },
  };
  console.log("[demo host] bridge installed");
}

/** Run the picker for a Scene "+" request and forward the files to the webview. */
async function handleAdd(kind: AddKind): Promise<void> {
  const picked = await showFilePicker(kind);
  if (!picked || picked.length === 0) return; // cancelled / empty
  let files: HandedFile[] = Array.from(picked, (file) => ({ path: file.webkitRelativePath || file.name, file }));
  // A per-frame capture: what else is in its folder, a COLMAP model say, was not asked for.
  if (kind === "assetFolder") files = files.filter(({ path }) => ASSET_EXTS.includes(extOf(path)));
  window.postMessage({ type: "openFiles", files, add: true } satisfies HostToWebview, "*");
}
