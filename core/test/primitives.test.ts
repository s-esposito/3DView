// Unit tests for primitives.ts: material merge + the fields the API gives, the shapes' frame, and
// what a primitive draws with under the scene's switches.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

import {
  DEFAULT_PRIMITIVE_MATERIAL, Primitive, mergePrimitiveMaterial, primitiveFields, primitiveGeometry,
} from "../src/webview/primitives";
import { PRIMITIVE_SHAPES } from "../src/shared/messages";

test("material fields merge in, clamped; the rest of MaterialParams is ignored", () => {
  const m = mergePrimitiveMaterial(DEFAULT_PRIMITIVE_MATERIAL, { color: "red", roughness: 2, metalness: -1, wrap: 0.4 });
  assert.deepEqual(m, { ...DEFAULT_PRIMITIVE_MATERIAL, color: 0xff0000, roughness: 1, metalness: 0 });
  assert.equal(mergePrimitiveMaterial(m, { shadowOnly: true, shadowStrength: 0.8 }).color, 0xff0000);
  assert.deepEqual(mergePrimitiveMaterial(m, { color: null, roughness: null, metalness: null }), DEFAULT_PRIMITIVE_MATERIAL);
});

test("the API's fields leave out the defaults, but the colour", () => {
  assert.deepEqual(primitiveFields(DEFAULT_PRIMITIVE_MATERIAL), { color: "#cccccc" });
  assert.deepEqual(primitiveFields({ ...DEFAULT_PRIMITIVE_MATERIAL, shadowOnly: true, metalness: 1 }),
    { color: "#cccccc", metalness: 1, shadowOnly: true });
});

test("every shape is one unit, centred; a plane faces up and a cone points up (-y: the data's y is down)", () => {
  for (const shape of PRIMITIVE_SHAPES) {
    const g = primitiveGeometry(shape);
    g.computeBoundingBox();
    const size = g.boundingBox!.getSize(new THREE.Vector3());
    assert.ok(Math.abs(size.x - 1) < 1e-6 && Math.abs(size.z - 1) < 1e-6, shape);
    assert.ok(Math.abs(size.y - (shape === "plane" ? 0 : 1)) < 1e-6, shape);
    assert.ok(g.boundingBox!.getCenter(new THREE.Vector3()).length() < 1e-6, shape);
  }
  const normal = primitiveGeometry("plane").getAttribute("normal");
  assert.ok(Math.abs(normal.getY(0) + 1) < 1e-6);
  const cone = primitiveGeometry("cone").getAttribute("position");
  let tip = 0;
  for (let i = 0; i < cone.count; i++) tip = Math.min(tip, cone.getY(i));
  assert.equal(tip, -0.5);
  // The tip is where the radius goes to 0.
  for (let i = 0; i < cone.count; i++) if (cone.getY(i) === -0.5) assert.ok(Math.hypot(cone.getX(i), cone.getZ(i)) < 1e-6);
});

test("shadows only: depth alone, and the shadows over it while the scene is shaded", () => {
  const p = new Primitive("plane", { ...DEFAULT_PRIMITIVE_MATERIAL, color: 0x336699 });
  const catcher = p.mesh.children[0] as THREE.Mesh;
  assert.equal((p.mesh.material as THREE.MeshBasicMaterial).color.getHex(), 0x336699); // unlit to begin with
  p.show(true, false);
  assert.ok(p.mesh.material instanceof THREE.MeshStandardMaterial);
  assert.equal(catcher.visible, false);
  p.set({ ...p.settings, shadowOnly: true, shadowStrength: 0.7 });
  assert.equal((p.mesh.material as THREE.Material).colorWrite, false);
  assert.equal(catcher.visible, true);
  assert.equal(catcher.receiveShadow && !catcher.castShadow, true);
  assert.equal((catcher.material as THREE.Material).opacity, 0.7);
  p.show(false, false);
  assert.equal(catcher.visible, false); // unshaded: no shadows anywhere
  assert.equal((p.mesh.material as THREE.Material).colorWrite, false); // still hides what is behind it
  p.dispose();
});

test("what is not valid leaves the material as it was", () => {
  const base = mergePrimitiveMaterial(DEFAULT_PRIMITIVE_MATERIAL, { color: "#336699" });
  const m = mergePrimitiveMaterial(base, {
    color: "not a colour", roughness: NaN, metalness: "1" as unknown as number, shadowOnly: 1 as unknown as boolean,
  });
  assert.deepEqual(m, base);
});

test("a shadows-only primitive casts no shadow, and its catcher draws before the splats", () => {
  const p = new Primitive("box", { ...DEFAULT_PRIMITIVE_MATERIAL, shadowOnly: true });
  p.mesh.castShadow = true; // what shadows.ts leaves on a lit mesh
  p.show(true, false);
  assert.equal(p.mesh.castShadow, false);
  assert.ok(p.mesh.children[0].renderOrder < 0);
  p.dispose();
});
