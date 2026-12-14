// In-browser COLMAP loader. Given URLs for a model's three files, fetch them and
// run the pure parsers (from the host-agnostic `colmap/` library) to build the
// render-ready ModelData — entirely in the webview. This lets a host hand over
// plain URLs instead of a parsed model, so the host never re-implements parsing
// and never serializes large typed arrays across its message bridge.
import {
  basename,
  parseCamerasBin,
  parseCamerasText,
  parseImagesBin,
  parseImagesText,
  parsePoints3DBin,
  parsePoints3DText,
  imagesToPoses,
  modelName,
  computeBounds,
} from "../colmap";
import type { CameraView, ModelData } from "../shared/messages";
import { downloadProgress, yieldToPaint, type ProgressCallback } from "./loadingTracker";

/** URLs of a COLMAP model's three files (same origin/scheme the host serves). */
export interface ColmapUrls {
  cameras: string;
  images: string;
  points3d: string;
}

/**
 * Fetch + parse a COLMAP model from URLs, producing the same `ModelData` the VS
 * Code host builds in `host/modelData.ts`. Each camera's `imageUri` is resolved
 * (in priority order) from `imageUrls` — a per-name/basename URL map, for hosts
 * with opaque URLs like the demo's blob: URLs — then from `imageBaseUrl`, built
 * as `<imageBaseUrl>/<name>` (per-segment encoded). The host serving URLs is
 * responsible for guarding path escapes.
 */
export async function loadColmapFromUrls(
  urls: ColmapUrls,
  format: "bin" | "txt",
  imageBaseUrl?: string,
  imageUrls?: Record<string, string>,
  onProgress?: ProgressCallback
): Promise<ModelData> {
  const tracked = [
    { loaded: 0, total: 0, known: false },
    { loaded: 0, total: 0, known: false },
    { loaded: 0, total: 0, known: false },
  ];
  const emitDownload = () => {
    if (!onProgress) return;
    const loaded = tracked.reduce((s, t) => s + t.loaded, 0);
    const total = tracked.every((t) => t.known) ? tracked.reduce((s, t) => s + t.total, 0) : 0;
    onProgress(downloadProgress(loaded, total));
  };
  const [cam, img, pts] = await Promise.all([
    fetchTracked(urls.cameras, tracked[0], emitDownload),
    fetchTracked(urls.images, tracked[1], emitDownload),
    fetchTracked(urls.points3d, tracked[2], emitDownload),
  ]);
  onProgress?.({ phase: "Parsing COLMAP", fraction: null });
  await yieldToPaint();
  const decoder = format === "txt" ? new TextDecoder() : null;
  const model =
    format === "bin"
      ? {
          cameras: parseCamerasBin(cam),
          images: parseImagesBin(img),
          points: parsePoints3DBin(pts),
        }
      : {
          cameras: parseCamerasText(decoder!.decode(cam)),
          images: parseImagesText(decoder!.decode(img)),
          points: parsePoints3DText(decoder!.decode(pts)),
        };

  const cameras: CameraView[] = [];
  for (const pose of imagesToPoses(model.images)) {
    const cam = model.cameras.get(pose.cameraId);
    if (!cam) {
      continue; // image references a camera we don't have; skip its frustum
    }
    cameras.push({
      imageId: pose.imageId,
      cameraId: pose.cameraId,
      name: pose.name,
      model: modelName(cam.model),
      center: pose.center,
      worldFromCamera: pose.worldFromCamera,
      fx: cam.fx,
      fy: cam.fy,
      cx: cam.cx,
      cy: cam.cy,
      width: cam.width,
      height: cam.height,
      imageUri: resolveImageUri(pose.name, imageUrls, imageBaseUrl),
    });
  }

  return {
    count: model.points.count,
    positions: model.points.positions,
    colors: model.points.colors,
    cameras,
    bounds: computeBounds(model.points.positions),
  };
}

async function fetchTracked(
  url: string,
  slot: { loaded: number; total: number; known: boolean },
  emit: () => void
): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url} (${res.status})`);
  }
  const total = Number(res.headers.get("Content-Length")) || 0;
  slot.total = total;
  slot.known = total > 0;
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    slot.loaded = buf.byteLength;
    slot.total = buf.byteLength;
    slot.known = true;
    emit();
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let lastEmit = 0;
  emit();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    slot.loaded += value.length;
    const now = Date.now();
    if (now - lastEmit >= 40 || (total > 0 && slot.loaded >= total)) {
      lastEmit = now;
      emit();
    }
  }
  if (!slot.known) {
    slot.total = slot.loaded;
    slot.known = true;
  }
  emit();
  const out = new Uint8Array(slot.loaded);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Resolve a camera image's URL. Prefer an explicit `imageUrls` entry — matched
 * by full COLMAP name, then by basename (hosts with opaque blob: URLs key the
 * map by basename) — otherwise fall back to `<imageBaseUrl>/<name>`.
 */
function resolveImageUri(
  name: string,
  imageUrls?: Record<string, string>,
  imageBaseUrl?: string
): string | undefined {
  if (imageUrls) {
    const direct = imageUrls[name];
    if (direct) return direct;
    const base = basename(name);
    if (base && imageUrls[base]) return imageUrls[base];
  }
  return imageBaseUrl ? imageUrl(imageBaseUrl, name) : undefined;
}

/** Join an image name onto a base URL, encoding each path segment (keeps subdirs). */
function imageUrl(baseUrl: string, name: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const segments = name.split("/").map(encodeURIComponent).join("/");
  return `${base}/${segments}`;
}
