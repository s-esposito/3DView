// A light item's parameters (lightLayer.ts) and unified SceneLighting (lighting.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { DataColors } from "../src/webview/dataColors";
import { Sections } from "../src/webview/sections";

import { replayLightMessages } from "../src/shared/messages";
import { DEFAULT_LIGHT, LightLayer, lightFields, mergeLight } from "../src/webview/lightLayer";
import { cubeUvParams, DEFAULT_AMBIENT, DEFAULT_TONE_MAPPING, directionalLightIntensity, MAX_LIGHTS, pointLightIntensity, SceneLighting, threeToneMapping } from "../src/webview/lighting";

test("a light's parameters merge field by field, a CSS colour becoming 0xRRGGBB", () => {
  assert.deepEqual(mergeLight(DEFAULT_LIGHT, {}), DEFAULT_LIGHT);
  const warm = mergeLight(DEFAULT_LIGHT, { color: "#ffc98b", intensity: 1.5 });
  assert.deepEqual(warm, { ...DEFAULT_LIGHT, color: 0xffc98b, intensity: 1.5 });
  // A field sent as undefined (an SDK call's optional argument) keeps the value.
  assert.equal(mergeLight(warm, { intensity: undefined }).intensity, 1.5);
});

test("a light item is picked by its ball and leaves the scene's content alone", () => {
  const light = new LightLayer("key", "Key", DEFAULT_LIGHT, 0.5);
  assert.equal(light.kind, "light");
  assert.deepEqual(light.bounds(), { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] });
  assert.equal(light.pointLight.decay, 2);
  light.set({ intensity: 2, color: "#ff8800" });
  assert.equal(light.settings.intensity, 2);
  assert.equal(light.pointLight.color.getHex(), 0xff8800);
  light.setVisible(false);
  assert.equal(light.object.visible, false);
  // Marker sphere resizes dynamically on recomputeBounds via setSize().
  light.setSize(0.25);
  assert.deepEqual(light.bounds(), { min: [-0.25, -0.25, -0.25], max: [0.25, 0.25, 0.25] });
  const parent = new THREE.Group();
  parent.add(light.object);
  assert.equal(light.object.parent, parent);
  light.dispose();
  assert.equal(light.object.parent, null, "dispose detaches light from scene graph");
});

test("replayLightMessages reproduces saved lights and their hidden state across panel recreates", () => {
  const msgs = replayLightMessages([
    { id: "light-1", label: "Key", position: [1, 2, 3], color: "#ffc98b", intensity: 2.5, visible: true },
    { id: "light-2", label: "Fill", position: [-1, 0, 1], color: "#88aaff", intensity: 0.8, visible: false },
    { id: "sun", label: "Sun", kind: "directional", position: [0, 0, 0], color: "#ffffff", intensity: 1, castShadow: true, visible: true },
  ]);
  assert.deepEqual(msgs, [
    { type: "addLight", id: "light-1", label: "Key", position: [1, 2, 3], color: "#ffc98b", intensity: 2.5 },
    { type: "addLight", id: "light-2", label: "Fill", position: [-1, 0, 1], color: "#88aaff", intensity: 0.8 },
    { type: "setItemVisible", id: "light-2", visible: false },
    { type: "addLight", id: "sun", label: "Sun", kind: "directional", position: [0, 0, 0], color: "#ffffff", intensity: 1, castShadow: true },
  ]);
});

test("PointLight intensity gives the splat shader's irradiance at the scene centre", () => {
  // Light at distance d = 4 from centre (reach = 16), intensity = 2.5.
  // Three.js PointLight (decay 2) irradiance at d is I_three / d²; Lambert divides by π.
  const reach = 16;
  const intensity = 2.5;
  const threeIntensity = pointLightIntensity(intensity, reach);
  const irradianceAtCentre = threeIntensity / reach;
  assert.ok(Math.abs(irradianceAtCentre / Math.PI - intensity) < 1e-12);
});

test("SceneLighting toggles Studio and Shaded, and syncs PointLights + uniforms up to MAX_LIGHTS", () => {
  const lighting = new SceneLighting(new Sections(), new DataColors());
  // Every lighting switch is off until asked for.
  assert.equal(lighting.studio, false);
  assert.equal(lighting.hemisphere.visible, false);
  assert.equal(lighting.key.visible, false);
  assert.equal(lighting.studioOn.value, 0);
  assert.equal(lighting.shaded, false);
  assert.equal(lighting.shadedOn.value, 0);
  assert.equal(DEFAULT_LIGHT.castShadow, false);

  lighting.setStudio(true);
  assert.equal(lighting.studio, true);
  assert.equal(lighting.hemisphere.visible, true);
  assert.equal(lighting.key.visible, true);
  assert.equal(lighting.studioOn.value, 1);

  lighting.setShaded(true);
  assert.equal(lighting.shaded, true);
  assert.equal(lighting.shadedOn.value, 1);

  const root = new THREE.Group();
  const layers = Array.from({ length: MAX_LIGHTS + 2 }, (_, i) => {
    const l = new LightLayer(`l${i}`, `Light ${i}`, { ...DEFAULT_LIGHT, intensity: i + 1 }, 0.2);
    l.object.position.set(0, 0, i + 2);
    root.add(l.object);
    return l;
  });
  // Hide the second light so slots fill with 0, 2, 3, 4 and 5 overflows.
  layers[1].setVisible(false);
  root.updateMatrixWorld(true);

  lighting.update(layers, new THREE.Vector3(0, 0, 0), false);
  assert.equal(layers[0].pointLight.visible, true);
  assert.equal(layers[0].object.children[0].visible, false); // marker hidden when showMarkers=false
  assert.equal(layers[1].pointLight.visible, false);
  assert.equal(layers[2].pointLight.visible, true);
  assert.equal(layers[3].pointLight.visible, true);
  assert.equal(layers[4].pointLight.visible, true);
  assert.equal(layers[5].pointLight.visible, false); // beyond MAX_LIGHTS

  lighting.update(layers, new THREE.Vector3(0, 0, 0), true);
  assert.equal(layers[0].object.children[0].visible, true); // marker shown when showMarkers=true

  // Slot 0 matches layer 0 at distance 2 (reach = 4, intensity = 1).
  assert.equal(lighting.lights[0].on.value, 1);
  assert.equal(lighting.lights[0].reach.value, 4);
  assert.ok(Math.abs(layers[0].pointLight.intensity - pointLightIntensity(1, 4)) < 1e-9);

  // Slot 1 skipped hidden layer 1 and took layer 2 (distance 4, reach = 16, intensity = 3).
  assert.equal(lighting.lights[1].reach.value, 16);
  assert.ok(Math.abs(layers[2].pointLight.intensity - pointLightIntensity(3, 16)) < 1e-9);

  // Scene-wide ambient starts at DEFAULT_AMBIENT and clamps at 0.
  assert.equal(lighting.ambient, DEFAULT_AMBIENT);
  assert.equal(lighting.ambientUniform.value, DEFAULT_AMBIENT);
  lighting.setAmbient(0);
  assert.equal(lighting.ambient, 0);
  lighting.setAmbient(-0.5);
  assert.equal(lighting.ambient, 0);

  // Scene-wide tone mapping defaults to "none" and maps to Three's enum.
  assert.equal(lighting.toneMapping, DEFAULT_TONE_MAPPING);
  assert.equal(threeToneMapping("none"), THREE.NoToneMapping);
  assert.equal(threeToneMapping("aces"), THREE.ACESFilmicToneMapping);
  const fakeRenderer = { toneMapping: THREE.NoToneMapping as THREE.ToneMapping, toneMappingExposure: 1 };
  lighting.exposure = -1;
  lighting.tone(fakeRenderer);
  assert.deepEqual(fakeRenderer, { toneMapping: THREE.LinearToneMapping, toneMappingExposure: 0.5 }); // "none" has no exposure in three
  lighting.setToneMapping("aces");
  lighting.setToneMapping("film" as "aces"); // no such one
  lighting.tone(fakeRenderer);
  assert.equal(lighting.toneMapping, "aces");
  assert.equal(fakeRenderer.toneMapping, THREE.ACESFilmicToneMapping);

  // CubeUV parameters match Three.js PMREMGenerator's layout (1024px tall -> maxMip 8).
  const p = cubeUvParams(1024);
  assert.equal(p.maxMip, 8);
  assert.ok(Math.abs(p.texelHeight - 1 / 1024) < 1e-12);
  assert.ok(Math.abs(p.texelWidth - 1 / (3 * 256)) < 1e-12);

  layers.forEach((l) => l.dispose());
});

test("SceneLighting syncs directional (Sun) lights and matches Three.js DirectionalLight irradiance", () => {
  const lighting = new SceneLighting(new Sections(), new DataColors());
  const root = new THREE.Group();
  const sun = new LightLayer("sun", "Sun 1", { ...DEFAULT_LIGHT, kind: "directional", color: 0xffe0b2, intensity: 2.5 }, 0.2);
  root.add(sun.object);
  root.updateMatrixWorld(true);

  lighting.update([sun], new THREE.Vector3(0, 0, 0), true);
  assert.equal(sun.pointLight.visible, false);
  assert.equal(sun.directionalLight.visible, true);
  assert.ok(Math.abs(sun.directionalLight.intensity - directionalLightIntensity(2.5)) < 1e-9);
  assert.equal(lighting.lights[0].on.value, 1);
  assert.equal(lighting.lights[0].directional.value, 1);
  assert.ok(Math.abs(lighting.lights[0].position.value.z - -1) < 1e-6);

  // Rotating 90° around X tilts local +Z toward -Y, so worldDirectionToward points along +Y.
  sun.object.rotation.set(Math.PI / 2, 0, 0);
  root.updateMatrixWorld(true);
  lighting.update([sun], new THREE.Vector3(0, 0, 0), false);
  assert.equal(sun.object.children[0].visible, false);
  assert.ok(Math.abs(lighting.lights[0].position.value.y - 1) < 1e-6);

  sun.dispose();
  assert.equal(sun.object.parent, null);
});

test("a spot's cone and a light's shadow softness are held to their ranges, and left out at their defaults", () => {
  const spot = mergeLight(DEFAULT_LIGHT, { kind: "spot", angle: 120, penumbra: -1, shadowSoftness: 2 });
  assert.deepEqual([spot.angle, spot.penumbra, spot.shadowSoftness], [89, 0, 1]);
  assert.deepEqual(lightFields(DEFAULT_LIGHT), { color: "#ffffff", intensity: 3 });
  assert.deepEqual(lightFields({ ...spot, angle: 25 }), {
    kind: "spot", color: "#ffffff", intensity: 3, angle: 25, penumbra: 0, shadowSoftness: 1,
  });
  const msgs = replayLightMessages([
    { id: "s", label: "Spot", kind: "spot", position: [0, 0, 0], rotation: [10, 0, 0], color: "#fff", intensity: 2, angle: 25, shadowSoftness: 0.5, visible: true },
  ]);
  assert.deepEqual(msgs, [
    { type: "addLight", id: "s", label: "Spot", kind: "spot", position: [0, 0, 0], rotation: [10, 0, 0], color: "#fff", intensity: 2, angle: 25, shadowSoftness: 0.5 },
  ]);
});

test("SceneLighting syncs a spot light: three's SpotLight, aimed along its local +Z, and the shader's cone", () => {
  const lighting = new SceneLighting(new Sections(), new DataColors());
  const root = new THREE.Group();
  const spot = new LightLayer("spot", "Spot 1", mergeLight(DEFAULT_LIGHT, { kind: "spot", angle: 40, penumbra: 0.5 }), 0.2);
  spot.object.position.set(0, 0, -2);
  root.add(spot.object);
  root.updateMatrixWorld(true);

  lighting.update([spot], new THREE.Vector3(0, 0, 0), false);
  assert.equal(spot.shining, spot.spotLight);
  assert.deepEqual(spot.threeLights.map((l) => l.visible), [false, false, true]);
  assert.ok(Math.abs(spot.spotLight.angle - THREE.MathUtils.degToRad(40)) < 1e-12);
  assert.equal(spot.spotLight.penumbra, 0.5);
  // As bright along its axis as a point light at that place.
  assert.ok(Math.abs(spot.spotLight.intensity - pointLightIntensity(3, 4)) < 1e-9);
  const u = lighting.lights[0];
  assert.equal(u.directional.value, 0);
  assert.equal(u.spot.value, 1);
  assert.ok(Math.abs(u.axis.value.z - -1) < 1e-6, "toward the light, against its local +Z");
  assert.ok(Math.abs(u.coneCos.value - Math.cos(THREE.MathUtils.degToRad(40))) < 1e-12);
  assert.ok(Math.abs(u.penumbraCos.value - Math.cos(THREE.MathUtils.degToRad(20))) < 1e-12);

  spot.set({ kind: "point" });
  lighting.update([spot], new THREE.Vector3(0, 0, 0), false);
  assert.equal(u.spot.value, 0);
  assert.deepEqual(spot.threeLights.map((l) => l.visible), [true, false, false]);
  spot.dispose();
});
