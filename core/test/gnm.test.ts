// GNM Head against GNM's own NumPy implementation: fixtures/gnm holds a few faces of the real model
// (cut down by GNM's prune_vertices) and its outputs; make_fixture.py there writes both.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { readFileSync } from "node:fs";
import { readNpz, type NpyArray } from "../src/webview/npz";
import { isGnmBody, isGnmModel, readGnmModel } from "../src/webview/gnm/model";
import { isSmplModel, readSmplxModel } from "../src/webview/smplx/model";
import type { ParametricModel } from "../src/webview/parametric/model";
import { GnmDecoder } from "../src/webview/gnm/decoder";
import { HEAD_EXPRESSIONS } from "../src/shared/messages";

const read = (path: string) => readNpz(new Uint8Array(readFileSync(new URL(path, `file://${__dirname}/`))));
// The test bundle runs from out/test; the fixtures stay in the sources.
const fixture = (name: string) => read(`../../test/fixtures/gnm/${name}`);
const vendor = (name: string) => read(`../../vendor/gnm/${name}`);

const maxError = (a: Float32Array, b: Float32Array) => {
  assert.equal(a.length, b.length);
  return a.reduce((e, v, i) => Math.max(e, Math.abs(v - b[i])), 0);
};
const f32 = (arrays: Map<string, NpyArray>, name: string) => arrays.get(name)!.data as Float32Array;

test("a GNM model is told apart from other .npz content", async () => {
  assert.ok(isGnmModel(await fixture("gnm_tiny.npz")));
  assert.ok(!isGnmModel(new Map([["tracks", { dtype: "f4", shape: [1, 1, 3], data: new Float32Array(3) }]])));
});

/** Every case of a reference file, evaluated by `model`: the largest error, in metres. */
function worstError(model: ParametricModel, ref: Map<string, NpyArray>, cases: string[]): number {
  return Math.max(...cases.map((name) => {
    const get = (key: string) => ref.get(`${name}_${key}`)?.data as Float32Array | undefined;
    model.setIdentity(get("identity") ?? []);
    model.setExpression(get("expression") ?? []);
    model.setPose(get("rotations") ?? [], get("translation"));
    return maxError(model.vertices(), f32(ref, `${name}_vertices`));
  }));
}

test("GNM Body matches GNM's NumPy implementation", async () => {
  const arrays = await fixture("gnm_body_tiny.npz");
  assert.ok(isGnmModel(arrays) && isGnmBody(arrays));
  assert.ok(!isGnmBody(await fixture("gnm_tiny.npz")));
  const model = readGnmModel(arrays);
  assert.deepEqual([model.jointCount, model.identityCount, model.expressionCount], [64, 352, 383]);
  const cases = ["neutral", "identity", "expression", "twisted", "posed"]; // twisted: a limb's helper joints
  const error = worstError(model, await fixture("gnm_body_tiny_ref.npz"), cases);
  assert.ok(error < 1.5e-6, `max |error| ${error} m`);
});

test("SMPL-X's equations: a made-up model against an independent float64 evaluation", async () => {
  const arrays = await read("../../test/fixtures/smplx/smplx_synthetic.npz");
  assert.ok(isSmplModel(arrays) && !isGnmModel(arrays));
  assert.deepEqual(arrays.get("part2num"), { dtype: "O", shape: [], data: [] }); // pickled: not read
  const model = readSmplxModel(arrays);
  assert.deepEqual([model.jointCount, model.identityCount, model.expressionCount], [55, 300, 100]);
  const error = worstError(model, await read("../../test/fixtures/smplx/smplx_synthetic_ref.npz"), ["neutral", "identity", "expression", "posed"]);
  assert.ok(error < 1.5e-6, `max |error| ${error} m`);
  arrays.set("J_regressor", { dtype: "f8", shape: [24, 8], data: new Float64Array(24 * 8) });
  assert.throws(() => readSmplxModel(arrays), /Only SMPL-X is supported .* 24/);
});

test("GNM Head matches GNM's NumPy implementation", async () => {
  const model = readGnmModel(await fixture("gnm_tiny.npz"));
  const ref = await fixture("gnm_tiny_ref.npz");
  assert.deepEqual(model.jointNames, ["neck", "head", "left_eye", "right_eye"]);
  assert.deepEqual([model.vertexCount, model.identityCount, model.expressionCount], [61, 253, 383]);
  assert.equal(model.triangles.length, 36 * 3);

  const none = new Float32Array(0);
  for (const name of ["neutral", "identity", "expression", "posed"]) {
    const get = (key: string) => ref.get(`${name}_${key}`)?.data as Float32Array | undefined;
    model.setIdentity(get("identity") ?? none);
    model.setExpression(get("expression") ?? none);
    model.setPose(get("rotations") ?? none, get("translation"));
    const error = maxError(model.vertices(), f32(ref, `${name}_vertices`));
    assert.ok(error < 1e-6, `${name}: max |error| ${error} m`);
  }
});

test("moving one coefficient at a time ends where setting them all at once does", async () => {
  const arrays = await fixture("gnm_tiny.npz");
  const ref = await fixture("gnm_tiny_ref.npz");
  const target = f32(ref, "posed_expression");
  const stepwise = readGnmModel(arrays);
  const expression = new Float32Array(target.length);
  for (let pass = 0; pass < 3; pass++) {      // more updates than a resum's interval
    for (let k = 0; k < target.length; k++) {
      expression[k] = target[k] * (pass === 2 ? 1 : -0.5);
      stepwise.setExpression(expression);
    }
  }
  const direct = readGnmModel(arrays);
  direct.setExpression(target);
  assert.ok(maxError(stepwise.vertices(), direct.vertices()) < 1e-6);
  // What is not a number counts as 0, as a coefficient left out does.
  direct.setExpression([NaN, Infinity]);
  assert.ok(maxError(direct.vertices(), readGnmModel(arrays).vertices()) < 1e-7);
});

test("a model that is not what GNM writes is refused with a reason", async () => {
  const arrays = await fixture("gnm_tiny.npz");
  const broken = new Map(arrays);
  broken.set("skinning_weights", { dtype: "f4", shape: [4, 2], data: new Float32Array(8) });
  assert.throws(() => readGnmModel(broken), /skinning_weights/);
  const otherFrame = new Map(arrays);
  otherFrame.set("rotation_frame", { dtype: "U12", shape: [], data: ["camera_aligned"] });
  assert.throws(() => readGnmModel(otherFrame), /rotation frame/);
  const pickled = new Map(arrays).set("deformation_rig", { dtype: "O", shape: [], data: [] });
  assert.throws(() => readGnmModel(pickled), /pickled/);
});

test("GNM's expression decoder matches its NumPy implementation", async () => {
  const decoder = new GnmDecoder(await vendor("expression_decoder_model.npz"));
  const ref = await fixture("gnm_tiny_ref.npz");
  assert.deepEqual([decoder.latentSize, decoder.conditionSize, decoder.outputSize], [64, HEAD_EXPRESSIONS.length, 383]);
  const out = decoder.decode(f32(ref, "decoder_latent"), f32(ref, "decoder_label"));
  const error = maxError(out, f32(ref, "decoder_expression"));
  assert.ok(error < 1e-5, `max |error| ${error}`);
});

test("a GNM Head's mesh is the model's vertices, and follows it", async () => {
  const { GnmFigure } = await import("../src/webview/gnm/figure");
  const model = readGnmModel(await fixture("gnm_tiny.npz"));
  const head = new GnmFigure("head", model, new GnmDecoder(await vendor("expression_decoder_model.npz")));
  const geometry = head.mesh.geometry;
  const positions = () => head.vertices;
  assert.ok(maxError(positions(), model.vertices()) === 0);
  // Its triangles are the model's, a vertex on a seam of the texture being there more than once.
  const drawn = geometry.getAttribute("position").array as Float32Array, index = geometry.index!;
  assert.equal(index.count, model.triangles.length);
  assert.ok(geometry.getAttribute("position").count < model.triangles.length);
  assert.equal(geometry.getAttribute("uv").count, geometry.getAttribute("position").count);
  model.triangles.forEach((v, c) => {
    const i = index.getX(c);
    assert.deepEqual(drawn.slice(3 * i, 3 * i + 3), positions().slice(3 * v, 3 * v + 3));
  });
  // Normals and bounds are what three would give.
  const plain = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions(), 3)).setIndex(Array.from(model.triangles));
  plain.computeVertexNormals();
  plain.computeBoundingBox();
  plain.computeBoundingSphere();
  const normals = geometry.getAttribute("normal");
  model.triangles.forEach((v, c) => assert.ok(Math.abs(normals.getY(index.getX(c)) - plain.getAttribute("normal").getY(v)) < 1e-6));
  assert.deepEqual(geometry.boundingBox, plain.boundingBox);
  assert.ok(Math.abs(geometry.boundingSphere!.radius - plain.boundingSphere!.radius) < 1e-9);
  const before = geometry.boundingBox!.clone();
  model.setPose([0, 0, 0, 0.5, 0, 0], [0, 0.1, 0]); // nod the head, lift it all 10 cm
  head.update();
  assert.ok(maxError(positions(), model.vertices()) === 0);
  assert.ok(Math.abs(geometry.boundingBox!.min.y - before.min.y - 0.1) < 0.05); // the bounds follow
});

test("setHead's fields merge in, and what is not valid is ignored", async () => {
  const { NEUTRAL, mergeFigure, figureFields, fullFigure } = await import("../src/webview/gnm/params");
  const a = mergeFigure(NEUTRAL, { expressions: { happy: 2, squint: -1, nope: 1 } as never, head: [100, 5, Number.NaN] as never, identitySeed: -7.6 });
  assert.deepEqual(figureFields(a), { expressions: { happy: 1 }, identitySeed: 7, head: [90, 5, 0] });
  const b = mergeFigure(a, { expressions: { squint: 0.5 }, eyes: [3, 4] });
  assert.deepEqual(b.expressions, { squint: 0.5 }); // a mix replaces the whole mix
  assert.deepEqual(mergeFigure(b, { identity: [1, 2] }).identity, [1, 2]);
  assert.equal(mergeFigure(mergeFigure(b, { identity: [1, 2] }), { identitySeed: 1 }).identity, null);
  // fullFigure gives any head this one's state: what undo relies on.
  const raw = mergeFigure(b, { expression: [0.1], identity: [0.2] });
  for (const state of [b, raw]) assert.deepEqual(mergeFigure(mergeFigure(NEUTRAL, { neck: [1, 2, 3] }), fullFigure(state)), state);
  assert.deepEqual(figureFields(NEUTRAL), {});
});

test("a head's degrees become GNM's axis-angle rotations", async () => {
  const { axisAngle, headRotations, NEUTRAL } = await import("../src/webview/gnm/params");
  const close = (a: ArrayLike<number>, b: number[]) => b.forEach((v, i) => assert.ok(Math.abs(a[i] - v) < 1e-6, `${Array.from(a)} vs ${b}`));
  close(axisAngle([90, 0, 0]), [Math.PI / 2, 0, 0]);
  close(axisAngle([0, -30, 0]), [0, -Math.PI / 6, 0]);
  close(axisAngle([0, 0, 0]), [0, 0, 0]);
  const both = axisAngle([90, 90, 0]); // turn of a nod: 120° about (1, 1, -1)/√3
  close(both, [1, 1, -1].map((c) => (c / Math.sqrt(3)) * ((2 * Math.PI) / 3)));
  const rotations = headRotations({ ...NEUTRAL, eyes: [90, 0] }, ["neck", "head", "left_eye", "right_eye"]);
  close(rotations, [0, 0, 0, 0, 0, 0, Math.PI / 2, 0, 0, Math.PI / 2, 0, 0]);
});

test("named expressions: their sum moves the face linearly from neutral", async () => {
  const { NEUTRAL, mergeFigure, expressionCoefficients, gaussians } = await import("../src/webview/gnm/params");
  const decoder = new GnmDecoder(await vendor("expression_decoder_model.npz"));
  const at = (expressions: Record<string, number>, variation = 0) =>
    Array.from(expressionCoefficients(mergeFigure(NEUTRAL, { expressions, variation }), decoder));
  assert.deepEqual(at({}), []);
  const full = at({ happy: 1 });
  at({ happy: 0.25 }).forEach((c, i) => assert.ok(Math.abs(c - full[i] / 4) < 1e-6));
  at({ happy: 2, squint: 0 }).forEach((c, i) => assert.ok(Math.abs(c - full[i]) < 1e-6)); // capped at 1
  assert.notDeepEqual(at({ happy: 1 }, 3), full); // another face of the same mix
  assert.deepEqual(gaussians(5, 4), gaussians(5, 4));
  const draws = gaussians(1, 20000);
  const mean = draws.reduce((a, b) => a + b, 0) / draws.length;
  const variance = draws.reduce((a, b) => a + (b - mean) ** 2, 0) / draws.length;
  assert.ok(Math.abs(mean) < 0.03 && Math.abs(variance - 1) < 0.05, `${mean} ${variance}`);
});

test("a head reshaped by set, and not when nothing changed", async () => {
  const { GnmFigure } = await import("../src/webview/gnm/figure");
  const model = readGnmModel(await fixture("gnm_tiny.npz"));
  const head = new GnmFigure("head", model, new GnmDecoder(await vendor("expression_decoder_model.npz")));
  const position = head.mesh.geometry.getAttribute("position") as import("three").BufferAttribute;
  const neutral = Float32Array.from(position.array as Float32Array);
  assert.ok(head.set({ expressions: { surprise: 1 }, identitySeed: 2, head: [20, 0, 0] }));
  assert.ok(maxError(neutral, position.array as Float32Array) > 1e-4);
  const version = position.version;
  assert.equal(head.set({ head: [20, 0, 0] }), false);
  assert.equal(position.version, version);
  head.set({ expressions: {}, identitySeed: 0, head: [0, 0, 0] });
  assert.ok(maxError(neutral, position.array as Float32Array) < 1e-6);
});

test("the bind pose's sum (WebAssembly SIMD) is the plain sum, whatever the row count and length", async () => {
  const { RowSum } = await import("../src/webview/parametric/rowSum");
  for (const [count, n] of [[1, 1], [5, 7], [8, 12], [13, 183]]) {
    const sum = new RowSum(count, n);
    const expected = new Float64Array(n);
    for (let r = 0; r < count; r++) {
      const row = sum.row(r);
      row.forEach((_, i) => { row[i] = Math.sin(r * 31 + i); });
      sum.coefficients[r] = Math.cos(r);
      row.forEach((v, i) => { expected[i] += Math.fround(sum.coefficients[r]) * v; });
    }
    const out = sum.run();
    assert.equal(out.length, n);
    out.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-5, `${count}x${n} [${i}] ${v} vs ${expected[i]}`));
    assert.deepEqual(Array.from(sum.run()), Array.from(out)); // run again: the same, not added to
  }
});

test("an animation's frames are GNM's vertices for each frame's parameters", async () => {
  const { GnmFigure } = await import("../src/webview/gnm/figure");
  const { FigureAnimation, isGnmAnimation } = await import("../src/webview/gnm/animation");
  const model = readGnmModel(await fixture("gnm_tiny.npz"));
  const head = new GnmFigure("head", model, new GnmDecoder(await vendor("expression_decoder_model.npz")));
  const arrays = await fixture("gnm_tiny_clip.npz");
  assert.ok(isGnmAnimation(arrays) && !isGnmAnimation(await fixture("gnm_tiny.npz")));
  const clip = new FigureAnimation(arrays, model);
  assert.equal(clip.frameCount, 3);
  const ref = f32(await fixture("gnm_tiny_ref.npz"), "clip_vertices");
  const V3 = 3 * model.vertexCount;
  head.set({ head: [30, 0, 0] }); // the clip's rotations replace the head's pose
  head.setAnimation(clip, "clip.npz", "clip.npz");
  for (const t of [0, 2, 1]) {
    head.setFrame(t);
    assert.equal(head.frame, t);
    const error = maxError(head.vertices, ref.subarray(t * V3, (t + 1) * V3));
    assert.ok(error < 1e-6, `frame ${t}: max |error| ${error}`);
  }
  head.setFrame(99);
  assert.equal(head.frame, 2); // clamped
  assert.deepEqual([head.state.animation, head.fields.animation], ["clip.npz", "clip.npz"]);
  head.setAnimation(undefined, null, null);
  assert.equal(head.state.animation, null);
  assert.equal(head.fields.head?.[0], 30); // its own pose again
});

test("an animation that does not fit the model is refused with a reason", async () => {
  const { FigureAnimation } = await import("../src/webview/gnm/animation");
  const model = readGnmModel(await fixture("gnm_tiny.npz"));
  const f = (shape: number[]) => ({ dtype: "f4", shape, data: new Float32Array(shape.reduce((a, b) => a * b, 1)) });
  const refused = (arrays: Record<string, ReturnType<typeof f>>, reason: RegExp) =>
    assert.throws(() => new FigureAnimation(new Map(Object.entries(arrays)), model), reason);
  refused({ translation: f([3, 3]) }, /needs expression or rotations/);
  refused({ expression: f([3, 100]) }, /expression is \(3,100\), expected \(frames, 383\)/);
  refused({ rotations: f([3, 5, 3]) }, /expected \(frames, 4, 3\)/);
  refused({ expression: f([3, 383]), rotations: f([2, 4, 3]) }, /disagree on the number of frames/);
  const one = new FigureAnimation(new Map(Object.entries({ rotations: f([5, 4, 3]), identity: f([253]) })), model);
  assert.equal(one.frameCount, 5);
  assert.equal(one.identity!.length, 1); // one identity, held for every frame
});

test("a GNM model whose UDIM tiles cannot be told is drawn untextured, not refused", async () => {
  const { GnmFigure } = await import("../src/webview/gnm/figure");
  const arrays = await fixture("gnm_tiny.npz");
  arrays.delete("vertex_groups");
  const model = readGnmModel(arrays);
  const head = new GnmFigure("head", model, new GnmDecoder(await vendor("expression_decoder_model.npz")));
  const geometry = head.mesh.geometry;
  assert.equal(geometry.getAttribute("uv"), undefined);
  assert.equal(geometry.getAttribute("position").count, model.vertexCount); // the indexed mesh itself
});

test("each triangle's UDIM tile is GNM's, and its texture coordinates land in that tile's cell", async () => {
  const { triangleTiles, atlasUvs, atlasCell, tileOf, ATLAS } = await import("../src/webview/gnm/udim");
  const model = readGnmModel(await fixture("gnm_tiny.npz"));
  const tiles = triangleTiles(model.triangles, model.vertexCount, (n) => model.vertexGroup(n));
  const expected = (await fixture("gnm_tiny_ref.npz")).get("triangle_tiles")!.data as Int32Array;
  assert.deepEqual(Array.from(tiles), Array.from(expected));
  const uvs = atlasUvs(model.triangleUvs!, tiles);
  tiles.forEach((tile, t) => {
    const { x, y, size } = atlasCell(tile);
    for (let c = 0; c < 3; c++) {
      const [u, v] = uvs.subarray(2 * (3 * t + c), 2 * (3 * t + c) + 2);
      const px = u * ATLAS.width, py = (1 - v) * ATLAS.height; // from the atlas's top left
      assert.ok(px > x && px < x + size && py > y && py < y + size, `triangle ${t} (tile ${tile}) corner ${c}`);
    }
  });
  // The cells tile the atlas without overlapping.
  for (const a of [1001, 1002, 1003, 1004, 1005, 1006, 1007]) {
    const p = atlasCell(a);
    assert.ok(p.x + p.size <= ATLAS.width && p.y + p.size <= ATLAS.height);
    for (const b of [1001, 1002, 1003, 1004, 1005, 1006, 1007]) {
      const q = atlasCell(b);
      if (a !== b) assert.ok(p.x + p.size <= q.x || q.x + q.size <= p.x || p.y + p.size <= q.y || q.y + q.size <= p.y, `${a} / ${b}`);
    }
  }
  assert.deepEqual(["head.1001.png", "skin_1007.jpg", "albedo-1003-v2.exr", "head.10010.png", "x.png"].map(tileOf), [1001, 1007, 1003, undefined, undefined]);
});

test("a GNM Body as a figure: its own frames for the head's turn, bone lengths drawn together, a clip", async () => {
  const { GnmFigure } = await import("../src/webview/gnm/figure");
  const { FigureAnimation } = await import("../src/webview/gnm/animation");
  const { gaussians } = await import("../src/webview/gnm/params");
  const arrays = await fixture("gnm_body_tiny.npz");
  const model = readGnmModel(arrays);
  const body = new GnmFigure("body", model, new GnmDecoder(await vendor("expression_decoder_model.npz")));
  assert.ok(body.mesh.geometry.getAttribute("uv"), "its triangles lie in GNM's UDIM tiles");

  // A turn is given along the model's axes, GNM takes it in the bone's frame: B · (Bᵀ · r) = r.
  const frames = f32(arrays, "bone_aligned_template_joint_orientations");
  const head = model.jointNames.indexOf("head");
  const given = new Float32Array(3 * model.jointCount);
  given.set([0.1, -0.2, 0.3], 3 * head);
  const own = model.toJointFrames(given.slice()).subarray(3 * head, 3 * head + 3);
  [0.1, -0.2, 0.3].forEach((v, r) => {
    const back = [0, 1, 2].reduce((sum, c) => sum + frames[9 * head + 3 * r + c] * own[c], 0);
    assert.ok(Math.abs(back - v) < 1e-6);
  });

  // The skeleton's coefficients are z · M, the others the draws themselves.
  const draws = gaussians(2, model.identityCount);
  const identity = model.identityFrom(draws);
  const m = f32(arrays, "skeletal_pca_mapping");
  assert.ok(Math.abs(identity[7] - draws.slice(0, 61).reduce((sum, z, r) => sum + z * m[61 * r + 7], 0)) < 1e-6);
  assert.deepEqual(identity.slice(61), draws.slice(61));

  // The reference's pose as a clip of one frame.
  const ref = await fixture("gnm_body_tiny_ref.npz");
  const row = (name: string) => { const a = ref.get(`posed_${name}`)!; return [name, { ...a, shape: [1, ...a.shape] }] as [string, NpyArray]; };
  body.setAnimation(new FigureAnimation(new Map(["identity", "expression", "rotations", "translation"].map(row)), model), "c.npz", "c.npz");
  assert.ok(maxError(body.vertices, f32(ref, "posed_vertices")) < 1.5e-6);
});

test("a body's joints: GNM's own rotations in degrees; those it does not have, and the head's, are left out", async () => {
  const { GnmFigure } = await import("../src/webview/gnm/figure");
  const { NEUTRAL, jointRotations } = await import("../src/webview/gnm/params");
  const decoder = new GnmDecoder(await vendor("expression_decoder_model.npz"));
  const model = readGnmModel(await fixture("gnm_body_tiny.npz"));
  const ref = await fixture("gnm_body_tiny_ref.npz");
  const body = new GnmFigure("body", model, decoder);
  const degrees = (r: number) => (r * 180) / Math.PI;
  body.set({ joints: { left_hand: [0, 0, degrees(2.4)], right_foot: [0, 0, degrees(-1.2)], left_arm: [0, 0, degrees(1.5)],
    right_leg: [0, 0, degrees(1)], head: [9, 9, 9], tail: [1, 2, 3], left_knee: [0, 0, 0] } });
  assert.ok(maxError(body.vertices, f32(ref, "twisted_vertices")) < 1.5e-6);
  assert.deepEqual(Object.keys(body.fields.joints!), ["left_hand", "right_foot", "left_arm", "right_leg"]);
  assert.equal(body.set({ joints: [[1, 2, 3]] as never }), false); // no pose: ignored, not an empty one
  body.set({ joints: {} });
  assert.deepEqual(body.fields, {});
  const head = new GnmFigure("head", readGnmModel(await fixture("gnm_tiny.npz")), decoder);
  assert.equal(head.set({ joints: { left_arm: [1, 2, 3] } }), false);
  assert.equal(jointRotations({ ...NEUTRAL, joints: { hips: [180, 0, 0] } }, model)[0], Math.fround(Math.PI));
});

test("the pose controls name the body's joints, and read back what they set", async () => {
  const { TORSO_CONTROLS, limbControls, controlValue, withControl, BODY_POSES } = await import("../src/webview/gnm/pose");
  const names = readGnmModel(await fixture("gnm_body_tiny.npz")).jointNames;
  let joints = {};
  const all = [...TORSO_CONTROLS, ...limbControls("left"), ...limbControls("right")];
  all.forEach((c) => { assert.ok(c.joints.every((j) => names.includes(j)), c.label); joints = withControl(joints, c, c.max); });
  all.forEach((c) => assert.equal(controlValue(joints, c), c.max, c.label)); // none undoes another
  all.forEach((c) => { joints = withControl(joints, c, 0); });
  assert.deepEqual(joints, {});
  const curl = limbControls("left").find((c) => c.label === "Curl fingers")!;
  assert.equal(withControl({}, curl, 240).left_hand_ring_2[1], 80); // shared by a finger's three joints, not by all twelve
  assert.deepEqual(BODY_POSES["T-pose"], { left_arm: [-45, 0, 0], right_arm: [-45, 0, 0] });
});
