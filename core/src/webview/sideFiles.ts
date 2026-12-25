// The files that came with an asset (an .obj's .mtl and textures, a .gltf's buffers). A dropped file is a blob: URL, which has
// no folder to look for them in, so whoever takes it in hands them over: by name, or by path from the asset.
const byAsset = new Map<string, ReadonlyMap<string, string>>();

/** Record `files` (name or path → blob: URL) as those beside the asset at `assetUri`. */
export function setSideFiles(assetUri: string, files: ReadonlyMap<string, string>): void {
  if (files.size > 0) byAsset.set(assetUri, files);
}

/** The URLs of those that came with it. */
export const sideFilesOf = (assetUri: string): string[] => [...(byAsset.get(assetUri)?.values() ?? [])];

/** It is gone, and so are they. */
export const forgetSideFiles = (assetUri: string) => byAsset.delete(assetUri);

/** Where `url`, a file the asset at `assetUri` asks for, is: the one of that path, or name, that came with it, else
 *  `url` itself. */
export function sideFileUrl(assetUri: string, url: string): string {
  const files = byAsset.get(assetUri);
  if (!files) return url;
  const path = decodeURIComponent(url).replace(/\\/g, "/"), name = (p: string) => p.split("/").pop();
  const at = (test: (p: string) => boolean) => [...files.keys()].find(test);
  const found = at((p) => p === path || path.endsWith(`/${p}`)) ?? at((p) => name(p) === name(path));
  return found === undefined ? url : files.get(found)!;
}
