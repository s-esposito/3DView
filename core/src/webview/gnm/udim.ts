// A GNM Head's textures: GNM's UDIM layout (gnm/shape/gnm_udim.py) — every surface's texture
// coordinates in the unit square, each surface in a tile of its own — and the one atlas the tiles are
// drawn into, so the head stays one mesh with one material. Pure.

/** GNM's tiles: the skin, each eye's interior and exterior, the teeth and gums, the tongue. */
export const UDIM_TILES = [1001, 1002, 1003, 1004, 1005, 1006, 1007] as const;

/** Each tile's surface, as GNM's vertex_group_mask takes it: `[op][~]group`, op `|` (default) `&` `-`,
 *  applied in order. */
const TILE_REGIONS: Record<number, string[]> = {
  1001: ["skin"],
  1002: ["left_eye", "&eye_interiors"],
  1003: ["left_eye", "&eye_exteriors"],
  1004: ["right_eye", "&eye_interiors"],
  1005: ["right_eye", "&eye_exteriors"],
  1006: ["upper_teeth_and_gums", "lower_teeth_and_gums"],
  1007: ["tongue"],
};

/** GNM's threshold for a vertex being in a group. */
const IN_GROUP = 1e-4;

/** The tile of each triangle: the one whose surface holds all its corners, as gnm_udim.assign_tiles. */
export function triangleTiles(
  triangles: Uint32Array,
  vertexCount: number,
  group: (name: string) => Float32Array | undefined
): Int32Array {
  const tiles = new Int32Array(triangles.length / 3);
  for (const tile of UDIM_TILES) {
    const names = TILE_REGIONS[tile];
    if (!names.every((n) => group(n.replace(/^[|&-]?~?/, "")))) continue;
    const mask = new Uint8Array(vertexCount);
    for (const entry of names) {
      const [, op = "|", not, name] = /^([|&-])?(~)?(.+)$/.exec(entry)!;
      const weights = group(name)!;
      for (let v = 0; v < vertexCount; v++) {
        const inside = weights[v] > IN_GROUP !== !!not;
        mask[v] = op === "|" ? mask[v] | +inside : op === "&" ? mask[v] & +inside : mask[v] & +!inside;
      }
    }
    for (let t = 0; t < tiles.length; t++) {
      if (!mask[triangles[3 * t]] || !mask[triangles[3 * t + 1]] || !mask[triangles[3 * t + 2]]) continue;
      if (tiles[t]) throw new Error(`GNM model: UDIM tiles ${tiles[t]} and ${tile} both claim a triangle`);
      tiles[t] = tile;
    }
  }
  if (tiles.some((t) => t === 0)) throw new Error("GNM model: a triangle lies in no UDIM tile");
  return tiles;
}

/** The atlas: the skin in a 2048 square, the six small tiles in 512 squares beside it (2 x 3). */
export const ATLAS = { width: 3072, height: 2048 };

/** Where tile `tile` lies in the atlas, in pixels from its top left, and the gutter kept round it (its
 *  edge colours, so filtering does not bleed one tile into the next). */
export function atlasCell(tile: number): { x: number; y: number; size: number; gutter: number } {
  if (tile === 1001) return { x: 0, y: 0, size: 2048, gutter: 16 };
  const i = tile - 1002;
  return { x: 2048 + (i % 2) * 512, y: Math.floor(i / 2) * 512, size: 512, gutter: 4 };
}

/** Each corner's texture coordinates in the atlas (a texture drawn top row first: v up, as GNM's). */
export function atlasUvs(triangleUvs: Float32Array, tiles: Int32Array): Float32Array {
  const out = new Float32Array(triangleUvs.length);
  for (let t = 0; t < tiles.length; t++) {
    const { x, y, size, gutter } = atlasCell(tiles[t]);
    const inner = size - 2 * gutter;
    for (let c = 0; c < 3; c++) {
      const k = 2 * (3 * t + c);
      out[k] = (x + gutter + triangleUvs[k] * inner) / ATLAS.width;
      out[k + 1] = 1 - (y + gutter + (1 - triangleUvs[k + 1]) * inner) / ATLAS.height;
    }
  }
  return out;
}

/** The tile a texture file is for, by the UDIM number in its name (`head.1001.png`); undefined if none. */
export function tileOf(fileName: string): number | undefined {
  const found = [...fileName.matchAll(/(?<!\d)(100[1-7])(?!\d)/g)].pop();
  return found ? Number(found[1]) : undefined;
}
