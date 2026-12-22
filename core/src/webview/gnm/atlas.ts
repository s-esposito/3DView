// A GNM Head's texture tiles drawn into one atlas (udim.ts lays it out): each tile scaled to its
// cell, its gutter filled with its own edges; a tile not given stays the head's grey.
import * as THREE from "three";
import { ATLAS, atlasCell } from "./udim";

/** The atlas of `textures` (tile number → image URL). Rejects, naming the tile, if one cannot be read;
 *  `signal` stops their download. */
export async function buildAtlas(textures: Record<string, string>, signal: AbortSignal): Promise<THREE.CanvasTexture> {
  const images = await Promise.all(Object.entries(textures).map(async ([tile, url]) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = url;
    signal.addEventListener("abort", () => (image.src = ""));
    try {
      await image.decode();
    } catch {
      throw new Error(`tile ${tile}: the image cannot be read`);
    }
    return [Number(tile), image] as const;
  }));
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS.width;
  canvas.height = ATLAS.height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#cccccc"; // the untextured head's
  context.fillRect(0, 0, canvas.width, canvas.height);
  for (const [tile, image] of images) {
    const { x, y, size, gutter } = atlasCell(tile);
    context.drawImage(image, x, y, size, size); // the gutter: its own edges, near enough
    context.drawImage(image, x + gutter, y + gutter, size - 2 * gutter, size - 2 * gutter);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
