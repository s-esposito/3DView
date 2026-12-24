import type {
  HostBridge,
  HostToWebview,
  WebviewToHost,
  ColmapModelRef,
  ColmapModelPaths,
  AddKind,
} from "@3dview/core";
import { basename, extOf, groupColmapModels, isImagePath, assetsAmong, ASSET_EXTS, ASSET_KIND_EXTS } from "@3dview/core";
import { readZip } from "./archive";
import type { PickedFile } from "./archive";
import { createExamplesController } from "./examples";

// Web host bridge for the GitHub Pages demo: installs window.__viewerHost, opens
// the OS picker for the Scene "+" menu, and hands the webview blob: URLs to fetch.
// All parsing/rendering lives in the core bundle — this host stays thin.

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
      // (.ply, .splat, .npz…), so there the dialog shows everything and
      // `sendAssets` drops what isn't an asset.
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
  const examples = createExamplesController(send);
  // These are itemAdded only once they are read: an example opened before that takes them away too.
  window.addEventListener("message", ({ data }: MessageEvent<HostToWebview | undefined>) => {
    if (data?.type === "loadColmap" || data?.type === "addGroup") examples.onItemAdded(data.id);
  });

  (globalThis as { __viewerHost?: HostBridge }).__viewerHost = {
    // The "+" menu offers "COLMAP (zip)": a phone browser can't pick a folder.
    opensArchives: true,
    postMessage(msg: WebviewToHost) {
      if (msg.type === "ready") {
        examples.onReady();
        return;
      }
      if (msg.type === "itemAdded") {
        examples.onItemAdded(msg.id);
        return;
      }
      if (msg.type === "removed") {
        examples.onItemRemoved(msg.id);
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

/** Run the picker for a Scene "+" request and forward the result to the webview. */
async function handleAdd(kind: AddKind): Promise<void> {
  const files = await showFilePicker(kind);
  if (!files || files.length === 0) return; // cancelled / empty
  if (kind === "colmap") sendColmap(picked(files));
  else if (kind === "assetFolder") sendAssetFolder(picked(files));
  else if (kind === "archive") await sendArchive(files[0]);
  else sendAssets(files);
}

/** Picked files with their paths relative to the chosen folder (the key the
 *  grouping uses) — the same shape an unpacked zip comes as. */
const picked = (files: FileList): PickedFile[] =>
  Array.from(files, (file) => ({ path: file.webkitRelativePath || file.name, file }));

/** Unpack a zipped COLMAP project and load it as the folder it was made from. */
async function sendArchive(zip: File): Promise<void> {
  window.postMessage({ type: "loading", message: `Unzipping ${zip.name}` } satisfies HostToWebview, "*");
  sendColmap(await readZip(zip), zip.name);
}

/**
 * Map every image-like file under the picked folder to a blob URL, keyed by
 * basename. The webview's loader matches COLMAP image names against this (full
 * name, then basename), so frustums get textures despite blob: URLs not being
 * addressable under a single base path. Last file wins on a basename collision —
 * fine for the demo's typical flat `images/` layout.
 */
function buildImageUrls(files: File[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const file of files) {
    if (isImagePath(file.name)) map[file.name] = URL.createObjectURL(file);
  }
  return map;
}

/** Locate the model(s) in the picked folder and post them (+ any images) to the
 *  webview — one `loadColmap`, or a `chooseColmap` chooser when several are found.
 *  Path classification is shared with drag-and-drop via core's `groupColmapModels`. */
function sendColmap(list: PickedFile[], from = "the selected folder"): void {
  const models = groupColmapModels(list.map((p) => p.path));
  if (models.length === 0) {
    throw new Error(
      `No COLMAP model in ${from} — expected a directory with ` +
        "(cameras, images, points3D) as .bin or .txt."
    );
  }
  const byPath = new Map(list.map((p) => [p.path, p.file]));
  // Images live alongside the model(s); map once and share the blob: URLs across all.
  const imageUrls = buildImageUrls(list.map((p) => p.file));
  const imageCount = Object.keys(imageUrls).length;
  const refs = models.map((model, i) => toColmapRef(model, i, byPath, imageUrls));
  const msg: HostToWebview =
    refs.length === 1 ? { type: "loadColmap", ...refs[0] } : { type: "chooseColmap", models: refs };
  window.postMessage(msg, "*");
  console.log(`[demo host] found ${models.length} COLMAP model(s) (${imageCount} image(s))`);
}

/** Shape a located model (paths → its picked Files) into a ColmapModelRef payload. */
function toColmapRef(
  model: ColmapModelPaths,
  index: number,
  byPath: Map<string, File>,
  imageUrls: Record<string, string>
): ColmapModelRef {
  return {
    id: `colmap-${Date.now()}-${index}`,
    label: basename(model.dir) || "COLMAP Model",
    source: model.dir,
    format: model.format,
    urls: {
      cameras: URL.createObjectURL(byPath.get(model.cameras)!),
      images: URL.createObjectURL(byPath.get(model.images)!),
      points3d: URL.createObjectURL(byPath.get(model.points3d)!),
    },
    // Per-image blob URLs keyed by basename; omitted when no images were found.
    imageUrls: Object.keys(imageUrls).length > 0 ? imageUrls : undefined,
  };
}

/** Post every asset file in a picked folder — a per-frame capture, which the webview
 *  offers to load as one temporal item (it orders the frames). The folder's other
 *  files (a README, images) are ignored. */
function sendAssetFolder(list: PickedFile[]): void {
  const assets = assetsAmong(list.map((p) => p.file), (f) => f.name, () => true);
  if (assets.length === 0) {
    throw new Error(
      `No asset files in the selected folder — expected ${ASSET_EXTS.map((e) => `.${e}`).join(" / ")}.`
    );
  }
  sendAssets(assets);
}

/** Post the picked asset files (meshes / splats / tracks) to the webview as blob
 *  URLs — one `addAsset`, or an `addGroup` when several were picked, which the
 *  webview offers to load as a single temporal item. */
function sendAssets(files: FileList | File[]): void {
  // An unfiltered (phone) pick can hold anything; keep the files the viewer reads.
  const assets = Array.from(files).filter((f) => ASSET_EXTS.includes(extOf(f.name)));
  if (assets.length === 0) {
    throw new Error(`Not an asset file — expected ${ASSET_EXTS.map((e) => `.${e}`).join(" / ")}.`);
  }
  const stamp = Date.now();
  const members = assets.map((file, i) => ({
    type: "addAsset" as const,
    id: `asset-${stamp}-${i}`,
    label: file.name,
    asset: { uri: URL.createObjectURL(file), name: file.name },
  }));
  const msg: HostToWebview =
    members.length === 1
      ? members[0]
      : { type: "addGroup", id: `group-${stamp}`, label: `${members.length} files`, members };
  window.postMessage(msg, "*");
  console.log(`[demo host] loaded ${members.length} asset(s)`);
}
