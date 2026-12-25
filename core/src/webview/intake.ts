// What files are to the viewer, however they came: dropped, or in a .zip. A scene is sceneFiles.ts's; anything else becomes the
// messages a host would send, with `blob:` URLs. A complete COLMAP model (a cameras/images/points3D trio, .bin or .txt, at
// any depth) loads as a reconstruction with its photos, found by name; other files the viewer knows as assets. The path
// classification is shared with the demo host's folder picker (colmap/grouping.ts).
import type { AddAssetMsg, ColmapModelRef, HostToWebview } from "../shared/messages";
import { ASSET_EXTS, assetsAmong, extOf } from "../shared/messages";
import { sharedFolderName } from "../shared/naming";
import type { Files } from "../shared/sceneFiles";
import { unzip } from "../shared/zip";
import { basename, groupColmapModels, isImagePath, type ColmapModelPaths } from "../colmap";
import { setSideFiles } from "./sideFiles";

const ENV_EXTS = ["hdr", "exr"];

/** Ids for what comes by itself: no host gives them. Stamped with the page's start: a scene saved in another session may be
 *  opened here, and an id of its items given again would take that item's place. */
const session = Date.now().toString(36);
let counter = 0;
const nextId = (kind: string) => `dnd-${kind}-${session}-${++counter}`;

/** `files`, or what is in it if they are one .zip: read from a copy that the browser keeps, as the scene may be saved over the
 *  very file it was opened from. */
export async function unpacked(files: Files): Promise<Files> {
  const [[path, open]] = files;
  return files.size === 1 && extOf(path) === "zip" ? unzip(await new Response((await open()).stream()).blob()) : files;
}

/** What to add for `files`, and an environment map among them. Throws when there is nothing to show. */
export async function contentOf(files: Files): Promise<{ messages: HostToWebview[]; environment?: { file: Blob; name: string } }> {
  const paths = [...files.keys()], sky = paths.find((p) => ENV_EXTS.includes(extOf(p)));
  const environment = sky === undefined ? undefined : { file: await files.get(sky)!(), name: basename(sky) };
  const rest = paths.filter((p) => !ENV_EXTS.includes(extOf(p)));
  return { messages: environment && rest.length === 0 ? [] : [await buildContent(rest, files)], environment };
}

async function buildContent(paths: string[], files: Files): Promise<HostToWebview> {
  const url = async (path: string) => URL.createObjectURL(await files.get(path)!());
  const urls = async (some: string[]) => Promise.all(some.map(async (p): Promise<[string, string]> => [basename(p), await url(p)]));
  // A COLMAP model among them wins outright: a real reconstruction tree routinely
  // holds meshes too (dense/fused.ply, meshed-poisson.ply), and loading those
  // alongside it would be slow and surprising. Drop them on their own to see them.
  const models = groupColmapModels(paths);
  if (models.length > 0) {
    // Its photos live alongside the model(s) under one folder; map them once and share
    // the blob: URLs across every model (the webview keys frustum textures by name).
    const imageUrls = Object.fromEntries(await urls(paths.filter(isImagePath)));
    const refs = await Promise.all(models.map((m) => toColmapRef(m, url, imageUrls)));
    return refs.length === 1 ? { type: "loadColmap", ...refs[0] } : { type: "chooseColmap", models: refs };
  }
  // Every asset, not just the first: dropping a folder of per-frame
  // splats is how a temporal item is meant to arrive.
  const assets = assetsAmong(paths, (p) => p, (p) => p.includes("/"));
  let sides: Map<string, string> | undefined;
  const asset = async (path: string): Promise<AddAssetMsg> => {
    const name = basename(path), uri = await url(path);
    if (["obj", "gltf"].includes(extOf(path))) {
      sides ??= new Map(await urls(paths.filter((p) => !assets.includes(p)))); // what it asks for, by name
      setSideFiles(uri, sides);
    }
    return { type: "addAsset", id: nextId("asset"), label: name, asset: { uri, name } };
  };
  if (assets.length === 1) return asset(assets[0]);
  if (assets.length > 1) {
    return { type: "addGroup", id: nextId("group"), label: sharedFolderName(assets) ?? "Dropped files", members: await Promise.all(assets.map(asset)) };
  }
  throw new Error(
    `Nothing to open here: expected a scene (scene.json), a COLMAP folder (cameras/images/points3D), an HDRI (.hdr / .exr), or an asset file (${ASSET_EXTS.map((e) => `.${e}`).join(" / ")}).`
  );
}

async function toColmapRef(model: ColmapModelPaths, url: (path: string) => Promise<string>, imageUrls: Record<string, string>): Promise<ColmapModelRef> {
  const label = basename(model.dir) || "COLMAP Model";
  return {
    id: nextId("colmap"), label, source: model.dir || label, format: model.format,
    urls: { cameras: await url(model.cameras), images: await url(model.images), points3d: await url(model.points3d) },
    ...(Object.keys(imageUrls).length > 0 && { imageUrls }),
  };
}
