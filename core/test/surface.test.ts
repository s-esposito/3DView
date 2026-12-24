// Unit tests for surface.ts: what setMaterial changes of a loaded mesh's materials, and that the
// file's own comes back whole.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

import { FILE_SURFACE, applySurface, mergeSurface, readFileMaterial, shownSurface, surfaceFields, surfaceParams } from "../src/webview/surface";

test("fields merge in, clamped; null is the file's own; what is not valid is ignored", () => {
  const s = mergeSurface(FILE_SURFACE, { color: "red", roughness: 2, metalness: -1, textures: false });
  assert.deepEqual(s, { color: 0xff0000, roughness: 1, metalness: 0, opacity: 1, textures: false });
  assert.deepEqual(mergeSurface(s, { color: "no colour", roughness: Number.NaN, wrap: 0.4 }), s);
  assert.deepEqual(mergeSurface(s, { color: null, roughness: null }), { ...s, color: null, roughness: null });
  for (const css of ["black", "white"]) assert.notEqual(mergeSurface(FILE_SURFACE, { color: css }).color, null, css);
});

test("the API's fields are those that are not the file's; undo's are all of them", () => {
  assert.deepEqual(surfaceFields(FILE_SURFACE), {});
  const s = mergeSurface(FILE_SURFACE, { color: "#102030", metalness: 0 });
  assert.deepEqual(surfaceFields(s), { color: "#102030", metalness: 0 });
  assert.deepEqual(mergeSurface(s, surfaceParams(FILE_SURFACE)), FILE_SURFACE);
});

/** As GLTFLoader makes one with every texture: factors of 1 that carry their maps. */
function textured() {
  const [map, rough, glow] = [new THREE.Texture(), new THREE.Texture(), new THREE.Texture()];
  const lit = new THREE.MeshStandardMaterial({
    color: 0x808080, roughness: 1, metalness: 1, emissive: 0xffffff,
    map, roughnessMap: rough, metalnessMap: rough, emissiveMap: glow,
  });
  const unlit = new THREE.MeshBasicMaterial({ color: 0x808080, map });
  return { lit, unlit, file: readFileMaterial(lit), map, rough, glow };
}

test("a value is the material's factor, its maps still on it; the unlit twin takes the colour", () => {
  const { lit, unlit, file, map, rough } = textured();
  applySurface(lit, unlit, file, { ...FILE_SURFACE, color: 0xff0000, roughness: 0.3 });
  assert.deepEqual([lit.color.getHex(), lit.roughness, lit.metalness], [0xff0000, 0.3, 1]);
  assert.deepEqual([lit.map, lit.roughnessMap], [map, rough]);
  assert.equal(unlit.color.getHex(), 0xff0000);
});

test("without textures nothing turns to metal or glows; all of it comes back", () => {
  const { lit, unlit, file, map, rough, glow } = textured();
  const version = lit.version;
  applySurface(lit, unlit, file, { ...FILE_SURFACE, textures: false });
  assert.deepEqual([lit.map, lit.roughnessMap, lit.metalnessMap, lit.emissiveMap, unlit.map], [null, null, null, null, null]);
  assert.deepEqual([lit.metalness, lit.emissive.getHex()], [0, 0]);
  assert.ok(lit.version > version, "compiled anew");
  applySurface(lit, unlit, file, { ...FILE_SURFACE, textures: false, metalness: 0.8 });
  assert.equal(lit.metalness, 0.8, "asked for, it is metal");
  applySurface(lit, unlit, file, FILE_SURFACE);
  assert.deepEqual([lit.map, lit.roughnessMap, lit.metalnessMap, lit.emissiveMap, unlit.map], [map, rough, rough, glow, map]);
  assert.deepEqual([lit.metalness, lit.roughness, lit.emissive.getHex(), lit.color.getHex()], [1, 1, 0xffffff, 0x808080]);
});

test("every texture goes, a physical material's too, with the factors that carry them", () => {
  const map = new THREE.Texture();
  const lit = new THREE.MeshPhysicalMaterial({ transmission: 1, transmissionMap: map, clearcoat: 0.5, clearcoatNormalMap: map, sheenColorMap: map });
  const unlit = new THREE.MeshBasicMaterial();
  const file = readFileMaterial(lit);
  applySurface(lit, unlit, file, { ...FILE_SURFACE, textures: false });
  assert.deepEqual([lit.transmissionMap, lit.clearcoatNormalMap, lit.sheenColorMap], [null, null, null]);
  assert.deepEqual([lit.transmission, lit.clearcoat], [0, 0.5], "a clearcoat with no map of its strength stays");
  applySurface(lit, unlit, file, FILE_SURFACE);
  assert.deepEqual([lit.transmissionMap, lit.sheenColorMap, lit.transmission], [map, map, 1]);
});

test("a head's textures taken away leave no switch for them", () => {
  const lit = new THREE.MeshStandardMaterial();
  const file = readFileMaterial(lit);
  file.maps.map = undefined; // as AssetLayer.setAtlas does
  assert.equal(shownSurface([lit], [file], FILE_SURFACE).textures, null);
});

test("a factor of its own stays without textures; a slider compiles nothing", () => {
  const lit = new THREE.MeshStandardMaterial({ metalness: 0.7, emissive: 0x112233 });
  const unlit = new THREE.MeshBasicMaterial();
  const file = readFileMaterial(lit);
  const version = lit.version;
  applySurface(lit, unlit, file, { ...FILE_SURFACE, textures: false, roughness: 0.2 });
  assert.deepEqual([lit.metalness, lit.emissive.getHex(), lit.roughness, lit.version], [0.7, 0x112233, 0.2, version]);
});

test("the panel shows what is drawn: the file's own values too, and no textures switch without any", () => {
  const { lit, unlit, file } = textured();
  assert.deepEqual(shownSurface([lit], [file], FILE_SURFACE), { color: 0x808080, roughness: 1, metalness: 1, opacity: 1, textures: true });
  const bare = { ...FILE_SURFACE, textures: false };
  applySurface(lit, unlit, file, bare);
  assert.deepEqual(shownSurface([lit], [file], bare), { color: 0x808080, roughness: 1, metalness: 0, opacity: 1, textures: false });
  const plain = new THREE.MeshBasicMaterial({ color: 0x112233 });
  assert.deepEqual(shownSurface([plain], [readFileMaterial(plain)], FILE_SURFACE), { color: 0x112233, roughness: null, metalness: null, opacity: 1, textures: null });
});

test("an unlit glTF's material takes the colour and the texture switch alone", () => {
  const map = new THREE.Texture();
  const lit = new THREE.MeshBasicMaterial({ map });
  const unlit = lit.clone();
  applySurface(lit, unlit, readFileMaterial(lit), { color: 0x00ff00, roughness: 0.1, metalness: 1, opacity: 1, textures: false });
  assert.deepEqual([lit.color.getHex(), lit.map, "roughness" in lit, unlit.map], [0x00ff00, null, false, null]);
});

test("opacity is a share of the file's own, on both twins; below 1 no depth is written, and all of it comes back", () => {
  const lit = new THREE.MeshStandardMaterial(), glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.4 });
  for (const [m, own] of [[lit, 1], [glass, 0.4]] as const) {
    const twin = new THREE.MeshBasicMaterial({ transparent: m.transparent, opacity: own }), file = readFileMaterial(m);
    applySurface(m, twin, file, mergeSurface(FILE_SURFACE, { opacity: 0.5 }));
    for (const x of [m, twin]) assert.deepEqual([x.opacity, x.transparent, x.depthWrite], [own / 2, true, false]);
    applySurface(m, twin, file, mergeSurface(mergeSurface(FILE_SURFACE, { opacity: 0.5 }), { opacity: null }));
    for (const x of [m, twin]) assert.deepEqual([x.opacity, x.transparent, x.depthWrite], [own, m === glass, true]);
  }
  assert.deepEqual(surfaceFields(mergeSurface(FILE_SURFACE, { opacity: 0.5 })), { opacity: 0.5 });
});
