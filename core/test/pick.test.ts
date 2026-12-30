import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { ArrayData, Splats } from "@sparkjsdev/radix/core";
import { depthOf, splatHits, surfaceAt } from "../src/webview/pick";
import { PointCloud, buildFatLines } from "../src/webview/builders";
import { DEFAULT_LIGHT_STRING, LightString, mergeLightString } from "../src/webview/lightString";
import { Sections } from "../src/webview/sections";
import { SplatObject } from "../src/webview/splats";

type Gaussian = { at: [number, number, number]; scales?: [number, number, number]; opacity?: number; turn?: THREE.Quaternion };

/** Splats in Radix's packed layout, or with a material's. */
function splats(list: Gaussian[], layout: "packedSplats" | "extSplats" = "packedSplats"): ArrayData {
  const data = new ArrayData({ count: list.length, capacity: list.length });
  const bundle = Splats.add(data, { layout });
  list.forEach(({ at: [x, y, z], scales: [sx, sy, sz] = [0.1, 0.1, 0.1], opacity = 1, turn = new THREE.Quaternion() }, i) => {
    const s = Splats.makeSplat();
    Object.assign(s, { center: { x, y, z }, scales: { x: sx, y: sy, z: sz }, quaternion: turn, opacity });
    Splats.store(bundle, i, s);
  });
  return data;
}
const ray = (x = 0, y = 0) => new THREE.Ray(new THREE.Vector3(x, y, 0), new THREE.Vector3(0, 0, 1));
const close = (a: number | null, b: number, by = 0.01) => assert.ok(a !== null && Math.abs(a - b) < by, `${a}, expected ${b}`);

test("the depth is where half of what is seen is in front", () => {
  assert.equal(depthOf([]), null);
  assert.equal(depthOf([{ t: 1, alpha: 0.05 }]), null);
  assert.equal(depthOf([{ t: 5, alpha: 1 }, { t: 2, alpha: 0.2 }]), 5); // a floater
  assert.equal(depthOf([{ t: 9, alpha: 1 }, { t: 2, alpha: 0.7 }]), 2);
  assert.equal(depthOf([{ t: 3, alpha: 0.3 }]), 3); // faint, but all there is
});

for (const layout of ["packedSplats", "extSplats"] as const) {
  test(`a ray through Gaussians: ${layout}`, () => {
    const at = (list: Gaussian[], r = ray()) => depthOf(splatHits(splats(list, layout), r));
    close(at([{ at: [0, 0, 4] }, { at: [0, 0, 8] }]), 4);
    close(at([{ at: [0, 0, 2], opacity: 0.2 }, { at: [0, 0, 4] }]), 4);
    assert.equal(at([{ at: [0, 0, -4] }]), null); // behind
    assert.equal(at([{ at: [1, 0, 4] }]), null); // beside
    // One long along x reaches the ray; turned a quarter about z, it does not.
    const long: Gaussian = { at: [1, 0, 4], scales: [0.8, 0.01, 0.01] };
    close(at([long]), 4);
    assert.equal(at([{ ...long, turn: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2) }]), null);
    // A flat one that leans: where the ray crosses it, not where its centre is.
    const lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4);
    close(at([{ at: [0, 0, 4], scales: [1, 1, 0.001], turn: lean }], ray(0.3)), 3.7, 0.03);
  });
}

test("meshes, points and splats under any transform; the nearest is met", () => {
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  box.position.set(0, 0, 10);
  const cloud = new PointCloud(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([0.01, 0, 3, 1, 1, 1], 3)), 0xffffff);
  cloud.scale.setScalar(2);
  const splat = new SplatObject(splats([{ at: [0, 0, 1], scales: [0.1, 0.1, 0.01] }]));
  splat.scale.setScalar(4);
  const met = (...roots: THREE.Object3D[]) => surfaceAt(roots, ray(), (t) => t / 100)?.z ?? null;
  close(met(box), 9.5);
  close(met(box, cloud), 6);
  close(met(box, cloud, splat), 4);
  splat.visible = false;
  close(met(box, cloud, splat), 6);
  box.material.opacity = 0.3; // glass
  box.position.z = 4;
  close(met(box, cloud), 6);
  assert.equal(met(), null);
});

test("what a section hides is not met", () => {
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  box.position.z = 10;
  const splat = new SplatObject(splats([{ at: [0, 0, 1], scales: [0.1, 0.1, 0.01] }]));
  splat.scale.setScalar(4);
  const cloud = new PointCloud(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 3], 3)), 0xffffff);
  cloud.scale.setScalar(2);
  const lines = buildFatLines([-1, 0, 3, 1, 0, 3, -1, 0, 7, 1, 0, 7], 0xffffff, 2);
  const roots = [box, splat, cloud, lines], sections = new Sections();
  const met = (...of: THREE.Object3D[]) => surfaceAt(of, ray(), (t) => t / 1000, sections)?.z ?? null;
  // The half space with z > 5 stays: a plane's inside is along its y axis.
  const plane = new THREE.Matrix4().compose(new THREE.Vector3(0, 0, 5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)), new THREE.Vector3(1, 1, 1));
  const all = new Map<THREE.Object3D, number>(roots.map((o) => [o, 1]));
  close(met(cloud), 2);
  sections.show([{ shape: "plane", hide: "outside", inverse: plane.clone().invert() }], all);
  assert.equal(met(splat), null);
  close(met(cloud), 6);
  close(met(lines), 7);
  close(met(box), 9.5);
  // A box as a hole, which takes the front of the solid one: its back is met, from inside.
  sections.show([{ shape: "box", hide: "inside", inverse: new THREE.Matrix4().makeTranslation(0, 0, 9.5).invert() }], all);
  close(met(box), 10.5);
  sections.show([{ shape: "box", hide: "outside", inverse: new THREE.Matrix4().makeTranslation(0, 0, 9.5).invert() }], all);
  close(met(...roots), 9.5);
});

test("lines and bulbs: where they are drawn", () => {
  const met = (o: THREE.Object3D, r = ray()) => surfaceAt([o], r, (t) => t / 1000)?.z ?? null;
  const lines = buildFatLines([-1, 0, 2, 1, 0, 4, -1, 0, 1, 1, 0, 1], 0xffffff, 2); // one leans away, one is nearer
  lines.position.z = 1;
  lines.scale.setScalar(2);
  close(met(lines), 3);
  close(met(lines, ray(0, 0.01)), 3); // within 4 pixels
  assert.equal(met(lines, ray(0, 0.1)), null);
  assert.equal(met(lines, ray(3, 0)), null); // past its end
  lines.geometry.instanceCount = 1; // as a track's trail
  close(met(lines), 7);

  const string = new LightString(mergeLightString(DEFAULT_LIGHT_STRING, { points: [[-1, 0, 5], [1, 0, 5]], count: 3, size: 0.2 }));
  close(met(string.object), 5);
  close(met(string.object, ray(1.08)), 5);
  assert.equal(met(string.object, ray(0.5)), null); // between two
});

test("millions of splats take a moment", () => {
  const n = 2_000_000, words = new Uint32Array(4 * n), one = splats([{ at: [3, 3, 9] }, { at: [0, 0, 5] }]);
  const [far, hit] = [0, 1].map((i) => (one.bundles.packedSplats.channels.packed.data as Uint32Array).subarray(4 * i, 4 * i + 4));
  for (let i = 0; i < n; i++) words.set(i === n - 1 ? hit : far, 4 * i);
  const object = new SplatObject(words, n, { rgbMin: 0, rgbMax: 1, lnScaleMin: -12, lnScaleMax: 9 } as never);
  splatHits(object.data, ray());
  const start = performance.now();
  close(depthOf(splatHits(object.data, ray())), 5);
  const took = performance.now() - start;
  console.log(`# ${took.toFixed(0)} ms for 2 M`);
  assert.ok(took < 400, `${took} ms`);
});
