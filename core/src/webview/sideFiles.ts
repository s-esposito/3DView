// The files dropped beside an asset (an .obj's .mtl and its textures). A dropped file is a
// blob: URL, which has no folder to look for them in, so the drop zone hands them over by name.
const byAsset = new Map<string, Map<string, string>>();

/** Record `files` (name → blob: URL) as the side files of the asset at `assetUri`. */
export function setSideFiles(assetUri: string, files: Map<string, string>): void {
  if (files.size > 0) byAsset.set(assetUri, files);
}

/** Where `url`, a side file the asset at `assetUri` asks for, is: a dropped file of that name, else
 *  `url` itself. */
export function sideFileUrl(assetUri: string, url: string): string {
  const name = decodeURIComponent(url.split(/[\\/]/).pop() ?? url);
  return byAsset.get(assetUri)?.get(name) ?? url;
}
