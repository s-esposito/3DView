// The scene timeline: eases, keys, patterns, and laying values over a scene and taking them back.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

import type { SceneTimeline, TimelineEase, TimelineTrack } from "../src/shared/messages";
import { DEFAULT_LIGHT, LightLayer } from "../src/webview/lightLayer";
import { bulbValues, DEFAULT_LIGHT_STRING, lightStringFields, mergeLightString } from "../src/webview/lightString";
import { aim } from "../src/webview/aim";
import type { SceneLayer } from "../src/webview/sceneLayer";
import { mergeShot, ShotLayer, type ShotSettings } from "../src/webview/shotLayer";
import { addKey, animate, asCameraItem, blockKeys, blockOf, camerasOf, cutTo, changeKey, changeTrack, copyKeys, deleteKey, deleteKeys, keyValue, moveKey, moveKeys, pasteKeys, retime, setDuration, setKey, sorted, stateAt, trackOf, valueAt, withCamera, type Block } from "../src/webview/timeline/edit";
import { compileTimeline, TimelinePlayer } from "../src/webview/timeline/player";
import { parseValue } from "../src/webview/timeline/properties";
import { curveOf, eased, keyed, patterned, type Key, type Pattern } from "../src/webview/timeline/sources";

const near = (a: number, b: number, what?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${what ?? ""} ${a} is not ${b}`);
const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

test("every ease goes from 0 to 1, but hold, which stays", () => {
  const eases: TimelineEase[] = ["linear", "smooth", "in", "out", [0.42, 0, 0.58, 1], [0.3, -0.5, 0.7, 1.5]];
  for (const e of eases) {
    near(eased(e, 0), 0, String(e));
    near(eased(e, 1), 1, String(e));
  }
  assert.equal(eased("hold", 0.99), 0);
  near(eased([0, 0, 1, 1], 0.3), 0.3, "a straight curve");
  near(eased([0.25, 0.1, 0.25, 1], 0.5), 0.8024033877399112, "CSS's `ease` halfway");
});

test("keys: held outside, a jump at exactly its key's time", () => {
  const keys: Key<number>[] = [
    { t: 1, value: 0, ease: "linear" }, { t: 2, value: 10, ease: "hold" }, { t: 3, value: 5, ease: "linear" },
    { t: 4, value: 6, ease: "linear" }, { t: 4, value: 20, ease: "linear" }, { t: 5, value: 30, ease: "linear" },
  ];
  const at = (t: number) => keyed(keys, t, lerp);
  assert.deepEqual([0, 1, 1.5, 2, 2.999, 3, 3.5, 4, 4.5, 5, 9].map(at), [0, 0, 5, 10, 10, 5, 5.5, 20, 25, 30, 30]);
  near(at(4 - 1e-9), 6, "just before the jump");
});

test("patterns: in their range, spread over the items, without a seam in a loop", () => {
  const pattern = (p: Partial<Pattern>): Pattern => ({ kind: "pulse", period: 2, depth: 1, spread: 0, duty: 0.5, ...p });
  near(patterned(pattern({}), 0), 1);
  near(patterned(pattern({ depth: 0.6 }), 1), 0.4);
  assert.deepEqual([0, 0.99, 1, 1.99, 2].map((t) => patterned(pattern({ kind: "blink", depth: 0.75 }), t)), [1, 1, 0.25, 0.25, 1]);
  near(patterned(pattern({ spread: 1 }), 0.5, 1, 4), 1, "the second of four, a quarter behind");
  for (const kind of ["pulse", "blink", "flicker"] as const) {
    const p = pattern({ kind, period: 3, depth: 0.8, spread: 0.3 });
    for (let t = 0; t < 10; t += 0.13) {
      const v = patterned(p, t, 1, 3, 10);
      assert.ok(v >= 0.2 - 1e-9 && v <= 1 + 1e-9, `${kind} ${v}`);
    }
    near(patterned(p, 0.2, 1, 3, 10), patterned(p, 10.2, 1, 3, 10), `${kind} comes round`);
  }
});

/** An item with a place, as far as the timeline is concerned. */
const thing = () => ({ kind: "asset", visible: true, object: new THREE.Group() }) as unknown as SceneLayer;

function scene(tracks: TimelineTrack[], more: Partial<SceneTimeline> = {}) {
  const items: Record<string, SceneLayer> = { a: thing(), b: thing(), lamp: new LightLayer("lamp", "Lamp", { ...DEFAULT_LIGHT, intensity: 2, color: 0xff0000 }, 1) };
  const root = new THREE.Group();
  root.add(...Object.values(items).map((l) => l.object));
  const clip = { count: 21, at: 4 };
  const stage = {
    frames: (l: SceneLayer) => (l === items.a ? clip : undefined), goTo: (_: SceneLayer, to: number) => void (clip.at = to),
    camera: new THREE.PerspectiveCamera(), target: new THREE.Vector3(), root, roll: 0, center: new THREE.Vector3(), ambient: 0.6, falls: (l: SceneLayer) => l === items.a,
  };
  stage.camera.position.set(0, 0, 5);
  const player = new TimelinePlayer();
  player.set({ duration: 10, tracks, ...more });
  const show = (time: number, camera = true) => {
    player.seek(time);
    return player.show((id) => items[id], stage, camera);
  };
  return { items, clip, stage, player, show };
}

test("values are laid over the scene, then taken back", () => {
  const keys = (from: number | [number, number, number], to: typeof from) =>
    [{ t: 0, value: from, ease: "linear" as const }, { t: 10, value: to }];
  const { items, stage, show } = scene([
    { property: "orbit", items: ["a", "lamp"], keys: keys(0, 180), center: [0, 0, 0] }, // after the position, whatever the order
    { property: "position", items: ["a", "gone"], keys: keys([1, 0, 0], [3, 0, 0]) },
    { property: "scale", items: ["b"], keys: keys([1, 1, 1], [3, 3, 3]) },
    { property: "visible", items: ["b", "lamp"], keys: [{ t: 0, value: true }, { t: 6, value: false }] },
    { property: "intensity", items: ["lamp"], pattern: { kind: "pulse", period: 10 } },
    { property: "ambient", keys: keys(0, 1) },
    { property: "cameraOrbit", keys: keys(0, 180) },
  ]);
  const lamp = items.lamp as LightLayer;
  const before = JSON.stringify([items.a.object.matrix, items.b.object.matrix, stage.camera.position, stage.camera.quaternion, lamp.settings]);

  let back = show(5);
  const p = items.a.object.position;
  near(p.x, 0); near(p.z, -2);
  near(items.b.object.scale.y, 2);
  assert.equal(items.b.visible, true);
  near(lamp.settings.intensity, 0, "the pulse's low");
  near(stage.ambient, 0.5);
  near(stage.camera.position.x, 5, "a quarter turn");
  assert.ok(lamp.home, "its reach goes by where it was put");
  back();
  assert.equal(JSON.stringify([items.a.object.matrix, items.b.object.matrix, stage.camera.position, stage.camera.quaternion, lamp.settings]), before);
  assert.equal(lamp.home, undefined);

  back = show(6, false);
  assert.deepEqual([items.b.visible, items.b.object.visible, lamp.visible, lamp.settings.intensity], [false, false, true, 0]);
  near(stage.camera.position.z, 5, "another camera's own path");
  back();
  assert.equal(items.b.visible, true);

  items.b.visible = false;
  show(1)();
  assert.equal(items.b.visible, false, "hidden by a person");
});

test("an item's own animation goes where the timeline says, and stays", () => {
  const { clip, player, show } = scene([
    { property: "progress", items: ["a", "b"], keys: [{ t: 0, value: 0, ease: "linear" }, { t: 5, value: 1, ease: "linear" }, { t: 10, value: 0 }] },
  ]);
  show(2.5)();
  assert.equal(clip.at, 10);
  show(5)();
  assert.equal(clip.at, 20, "the last frame");
  show(7.5)();
  assert.equal(clip.at, 10, "and back");
  assert.deepEqual([player.drives("a"), player.drives("lamp")], [true, false]);
});

test("colours go through linear light, rotations the short way", () => {
  const { items, show } = scene([
    { property: "color", items: ["lamp"], keys: [{ t: 0, value: "#000", ease: "linear" }, { t: 10, value: "white" }] },
    { property: "rotation", items: ["a"], keys: [{ t: 0, value: [0, 170, 0], ease: "linear" }, { t: 10, value: [0, -170, 0] }] },
  ]);
  const back = show(5);
  assert.equal((items.lamp as LightLayer).settings.color, 0xbcbcbc);
  near(Math.abs(items.a.object.quaternion.y), 1, "through 180");
  back();
});

test("the clock: a loop comes round, one without stops, and starts again", () => {
  const { player } = scene([{ property: "ambient", keys: [{ t: 0, value: 1 }] }]);
  assert.equal(player.tick(1), false, "paused");
  player.play(true);
  player.seek(9.5);
  player.tick(1);
  near(player.time, 0.5);
  player.seek(-1);
  near(player.time, 9);
  player.seek(0.2);
  assert.equal(player.time, 0.2, "exactly");
  player.set({ duration: 2, loop: false, tracks: [] });
  player.play(true);
  player.tick(3);
  assert.deepEqual([player.time, player.playing], [2, false]);
  player.play(true);
  assert.deepEqual([player.time, player.playing], [0, true]);
});

test("a wrong timeline says what is wrong, and leaves the one there is", () => {
  const wrong = (track: object, message: RegExp) =>
    assert.throws(() => compileTimeline({ duration: 1, tracks: [track as TimelineTrack] }), message);
  const keys = [{ t: 0, value: 1 }];
  wrong({ property: "size", items: ["a"], keys }, /track 1 \(size\): no such property/);
  wrong({ property: "toString", items: ["a"], keys }, /no such property/);
  wrong({ property: "orbit", keys }, /needs `items`/);
  wrong({ property: "orbit", items: ["a"] }, /needs `keys` or a `pattern`/);
  wrong({ property: "position", items: ["a"], keys }, /key 1: value must be \[x, y, z\]/);
  wrong({ property: "color", items: ["a"], keys: [{ t: 0, value: "reddish" }] }, /a CSS color/);
  wrong({ property: "visible", items: ["a"], pattern: { kind: "blink" } }, /only a number/);
  wrong({ property: "orbit", items: ["a"], keys: [{ t: 0, value: 1, ease: "bouncy" }] }, /ease is one of/);
  wrong({ property: "orbit", items: ["a"], keys: [{ t: 0, value: 1, ease: [2, 0, 1, 1] }] }, /x1 and x2/);
  wrong({ property: "orbit", items: ["a"], keys: [{ value: 1 }] }, /needs a time/);
  wrong({ property: "orbit", items: ["a"], pattern: { kind: "pulse", period: "fast" } }, /the pattern's period must be a number/);
  wrong({ property: "orbit", items: ["a"], center: [0, 0], keys }, /value must be \[x, y, z\]/);
  wrong({ property: "camera", keys }, /the id of a camera item/);
  wrong({ property: "camera", keys: [{ t: 0, value: "wide", ease: "smooth" }] }, /cuts from camera to camera/);
  const [given] = compileTimeline({ duration: 1, tracks: [{ property: "ambient", pattern: { kind: "pulse", spread: undefined } }] });
  assert.deepEqual(given.pattern, { kind: "pulse", period: 2, depth: 1, spread: 0, duty: 0.5 });
  assert.throws(() => compileTimeline({ duration: 0, tracks: [] }), /duration/);

  const { player } = scene([{ property: "ambient", keys }]);
  const had = player.timeline;
  assert.throws(() => player.set({ duration: -1, tracks: [] }));
  assert.equal(player.timeline, had);
});

test("what fails while the values are laid takes them back, and the next draw has them again", () => {
  const { items, stage, show } = scene([
    { property: "position", items: ["a"], keys: [{ t: 0, value: [1, 0, 0] }] },
    { property: "progress", items: ["a"], keys: [{ t: 0, value: 1 }] },
  ]);
  const { goTo } = stage;
  stage.goTo = () => { throw new Error("no such frame"); };
  assert.throws(() => show(0), /no such frame/);
  near(items.a.object.position.x, 0);
  stage.goTo = goTo;
  const back = show(0);
  near(items.a.object.position.x, 1);
  back();
});

test("a string of lights: its bulbs' colours and strengths", () => {
  const s = mergeLightString(DEFAULT_LIGHT_STRING, { count: 4, colors: ["#f00", "#00f"], intensity: 2, reveal: 0.625 });
  const out = new Float32Array(16);
  const strengths = () => [3, 7, 11, 15].map((i) => out[i]);
  bulbValues(s, null, out);
  assert.deepEqual(strengths(), [2, 2, 1, 0], "two and a half of the four");
  assert.deepEqual([...out.slice(0, 3), ...out.slice(4, 7)], [1, 0, 0, 0, 0, 1]);
  bulbValues({ ...s, shift: 1 }, [1, 0.5, 1, 1], out);
  assert.deepEqual([...out.slice(0, 3)], [0, 0, 1], "moved by one");
  assert.equal(strengths()[1], 1, "scaled by the timeline");
});

test("a string of lights: what is wrong is ignored, what is at its default left out", () => {
  const d = DEFAULT_LIGHT_STRING;
  assert.deepEqual(mergeLightString(d, { count: NaN, colors: ["nope"], size: -1, points: [[0, 0, 0]], reveal: 3 }), d);
  const params = { count: 10, size: 0.1, colors: ["#ff0000"], wire: null, points: [[0, 0, 0], [1, 0, 0]] as [number, number, number][] };
  assert.deepEqual(lightStringFields(mergeLightString(d, params)), params);
  assert.deepEqual(lightStringFields(d), {});
});

/** A path's place at `t`. */
const place = (timeline: SceneTimeline, t: number) => (valueAt(timeline, 0, t) as THREE.Vector3).toArray();
const speed = (timeline: SceneTimeline, t: number) =>
  new THREE.Vector3(...place(timeline, t + 1e-4)).sub(new THREE.Vector3(...place(timeline, t - 1e-4))).divideScalar(2e-4);

test("through: one curve over the keys, at rest at its ends only", () => {
  const points: [number, number, number][] = [[0, 0, 0], [2, 1, 0], [4, 0, 1], [6, 3, 0]];
  const path = (more: Partial<SceneTimeline> = {}, ends = points): SceneTimeline => ({
    duration: 7, tracks: [{ property: "cameraPosition", keys: ends.map((value, i) => ({ t: [0, 1, 3, 7][i], value, ease: "through" })) }], ...more,
  });
  const open = path();
  points.forEach((p, i) => place(open, [0, 1, 3, 7][i]).forEach((x, a) => near(x, p[a], `key ${i}`)));
  assert.ok(speed(open, 1e-3).length() < 0.05 && speed(open, 7 - 1e-3).length() < 0.05, "at rest at the ends");
  for (const t of [1, 3]) {
    const before = speed(open, t - 2e-4), after = speed(open, t + 2e-4);
    assert.ok(before.length() > 0.5 && before.distanceTo(after) < 0.01, `no stop and no corner at ${t}`);
  }
  // Its way back to where it began, in a loop: no stop there either. Without a loop it stops.
  const round: [number, number, number][] = [...points.slice(0, 3), points[0]];
  const turn = speed(path({}, round), 2e-4);
  assert.ok(turn.length() > 0.2 && turn.distanceTo(speed(path({}, round), 7 - 2e-4)) < 0.01);
  assert.ok(speed(path({ loop: false }, round), 2e-4).length() < 0.05);
  // A key that goes on another way ends the curve; a jump too.
  const mixed = path();
  mixed.tracks[0].keys![1].ease = "linear";
  assert.ok(speed(mixed, 1 - 1e-3).length() < 0.05);
  assert.throws(() => compileTimeline({ duration: 1, tracks: [{ property: "ambient", keys: [{ t: 0, value: 1, ease: "through" }] }] }), /go `through`/);
});

test("editing: keys come, change, move past each other and go, and the timeline before is as it was", () => {
  const before = sorted({ duration: 10, tracks: [
    { property: "intensity", items: ["a"], keys: [{ t: 8, value: 4 }, { t: 0, value: 0, ease: "linear" }] },
    { property: "intensity", items: ["b"], keys: [{ t: 1, value: 1 }], pattern: { kind: "pulse" } },
  ] });
  const copy = JSON.stringify(before);
  const { timeline: two, ref } = addKey(before, 0, 2);
  assert.deepEqual([ref, two.tracks[0].keys![1]], [{ track: 0, key: 1 }, { t: 2, value: 1, ease: "linear" }], "on the line it splits");
  assert.equal(addKey(two, 0, 2.001).timeline, two, "there is one");
  assert.equal(addKey(two, 0, 2, 3).timeline.tracks[0].keys![1].value, 3, "and it takes the value");
  assert.equal(changeKey(two, ref, { ease: "hold" }).tracks[0].keys![1].ease, "hold");

  const past = moveKey(two, ref, 9.004);
  assert.deepEqual([past.ref.key, past.timeline.tracks[0].keys!.map((k) => k.t)], [2, [0, 8, 9]]);
  assert.equal(moveKey(two, ref, 99).timeline.tracks[0].keys![2].t, 10, "not out of it");
  assert.deepEqual([moveKey(two, ref, 8).ref.key, moveKey(two, { track: 0, key: 2 }, 2).ref.key], [1, 2], "a jump, from its side");

  for (const duration of [8.333, 8.337]) {
    const odd = { ...two, duration };
    assert.equal(moveKey(odd, ref, 99).timeline.tracks[0].keys![2].t, duration, "at the very end, not a rounding beside it");
  }

  assert.equal(deleteKey(before, { track: 1, key: 0 }).tracks[1].keys, undefined, "the pattern stays");
  const none = deleteKey(deleteKey(before, { track: 0, key: 0 }), { track: 0, key: 0 });
  assert.deepEqual(none.tracks.map((t) => t.items), [["b"]]);
  assert.equal(JSON.stringify(before), copy);
});

test("editing: several keys move, stretch, go and are pasted together", () => {
  const at = (...times: number[]) => times.map((t) => ({ t, value: t }));
  const before = sorted({ duration: 10, tracks: [
    { property: "intensity", items: ["a"], keys: at(0, 2, 4) },
    { property: "ambient", keys: [{ t: 1, value: 1, ease: "hold" }, { t: 6, value: 6 }], pattern: { kind: "blink" } },
  ] });
  const copy = JSON.stringify(before), times = (t: SceneTimeline) => t.tracks.map((x) => x.keys?.map((k) => k.t));
  const some = [{ track: 0, key: 1 }, { track: 1, key: 0 }];
  const moved = moveKeys(before, some, 3.5);
  assert.deepEqual([times(moved.timeline), moved.refs], [[[0, 4, 5.5], [4.5, 6]], [{ track: 0, key: 2 }, { track: 1, key: 0 }]], "past another");
  assert.deepEqual(times(moveKeys(before, some, -5).timeline), [[0, 1, 4], [0, 6]], "as far as the first can go");
  assert.deepEqual(times(moveKeys(before, some, 50).timeline), [[0, 4, 10], [6, 9]], "and the last");
  assert.deepEqual(times(retime(before, [{ track: 0, key: 0 }, { track: 0, key: 1 }, { track: 0, key: 2 }], (t) => 1 + t / 2).timeline)[0], [1, 2, 3]);

  const gone = deleteKeys(before, [{ track: 0, key: 0 }, { track: 1, key: 0 }, { track: 0, key: 2 }, { track: 0, key: 1 }]);
  assert.deepEqual([gone.tracks.length, times(gone)], [1, [[6]]]);

  const copied = copyKeys(before, some);
  assert.deepEqual(copied.map((t) => [t.property, "pattern" in t, t.keys!.map((k) => k.t)]), [["intensity", false, [1]], ["ambient", false, [0]]]);
  const pasted = pasteKeys(before, copied, 3);
  assert.deepEqual([times(pasted.timeline), pasted.refs], [[[0, 2, 4], [1, 3, 6]], [{ track: 0, key: 2 }, { track: 1, key: 1 }]], "in place of what is there");
  assert.deepEqual([pasted.timeline.tracks[0].keys![2].value, pasted.timeline.tracks[1].keys![1].ease], [2, "hold"]);
  assert.deepEqual(times(pasteKeys(before, copied, 9.5).timeline), [[0, 2, 4], [1, 6, 9.5]], "not after the end");
  assert.deepEqual(times(pasteKeys(gone, copied, 0).timeline), [[0, 6], [1]], "a track that is gone comes back");
  const shared = changeTrack(before, copied[0].items ? before.tracks.findIndex((t) => t.property === "intensity") : 0, { items: ["another", ...(copied[0].items ?? [])] });
  assert.equal(pasteKeys(shared, copied, 3).timeline.tracks.length, before.tracks.length, "on its track, which has another item more by now");
  assert.equal(JSON.stringify(before), copy);
});

test("an own curve begins as the ease it replaces", () => {
  for (const ease of ["linear", "smooth", "in", "out"] as const) {
    for (const x of [0.1, 0.3, 0.5, 0.8]) assert.ok(Math.abs(eased(curveOf(ease), x) - eased(ease, x)) < 0.01, `${ease} at ${x}`);
  }
});

test("editing: animating a property, on the track that says what it is or a new one", () => {
  const empty: SceneTimeline = { duration: 4, tracks: [] };
  const { timeline, ref } = animate(empty, "color", "lamp", 1, "#ff0000");
  assert.deepEqual([ref, timeline.tracks], [{ track: 0, key: 0 }, [{ property: "color", items: ["lamp"], keys: [{ t: 1, value: "#ff0000" }] }]]);
  assert.equal(animate(timeline, "color", "lamp", 3, "#00ff00").timeline.tracks[0].keys![1].value, "#ff0000", "what it is there");
  const camera = animate(timeline, "cameraOrbit", null, 0, 0).timeline;
  assert.deepEqual([camera.tracks[1].items, trackOf(camera, "cameraOrbit", null), trackOf(camera, "color", "x")], [undefined, 1, -1]);
  const pulsing: SceneTimeline = { duration: 4, tracks: [{ property: "intensity", items: ["lamp"], pattern: { kind: "pulse" } }] };
  assert.deepEqual(animate(pulsing, "intensity", "lamp", 2, 1.5).timeline.tracks[0].keys, [{ t: 2, value: 1.5 }], "a pattern's first key");
  assert.doesNotThrow(() => compileTimeline(camera));
});

test("editing: every kind of value reads back as it was; another length keeps or stretches the times", () => {
  for (const [type, value] of [["number", 1.5], ["switch", false], ["vector", [1, -2, 0.5]], ["rotation", [30, -45, 60]], ["color", "#12ab9f"]] as const) {
    assert.deepEqual(keyValue(parseValue(type, value)), value);
  }
  const timeline: SceneTimeline = { duration: 4, tracks: [{ property: "ambient", keys: [{ t: 1, value: 0 }, { t: 4, value: 1 }], pattern: { kind: "blink" } }] };
  assert.deepEqual(setDuration(timeline, 2, false).tracks, timeline.tracks);
  const half = setDuration(timeline, 2, true).tracks[0];
  assert.deepEqual([half.keys!.map((k) => k.t), half.pattern!.period], [[0.5, 2], 1]);
});

test("an edited timeline goes on from where the old one was, unless it is wrong", () => {
  const player = new TimelinePlayer();
  const timeline: SceneTimeline = { duration: 4, tracks: [{ property: "ambient", keys: [{ t: 1, value: 0 }] }] };
  player.set(timeline);
  player.seek(3);
  player.play(true);
  player.replace(setDuration(timeline, 6, false));
  assert.deepEqual([player.time, player.playing, player.timeline!.duration], [3, true, 6]);
  player.replace(setDuration(timeline, 2, false));
  assert.equal(player.time, 2);
  player.replace(setDuration(timeline, 6, false));
  assert.equal(player.time, 3, "back, once it is long enough again");
  player.replace(setDuration(timeline, 2, false));
  assert.throws(() => player.replace({ duration: 0, tracks: [] }));
  assert.equal(player.timeline!.duration, 2);
});

test("a setting's place in the timeline: its value and whether a key is there; what is animated takes new values", () => {
  const timeline: SceneTimeline = {
    duration: 10,
    tracks: [
      { property: "position", items: ["a"], keys: [{ t: 8, value: [4, 0, 0], ease: "linear" }, { t: 0, value: [0, 0, 0], ease: "linear" }] },
      { property: "rotation", items: ["a"], keys: [{ t: 2, value: [0, 200, 0] }] },
      { property: "color", items: ["l"], keys: [{ t: 0, value: "red" }] },
      { property: "intensity", items: ["l"], pattern: { kind: "pulse" } },
    ],
  };
  assert.deepEqual(stateAt(timeline, "position", "a", 4), { value: [2, 0, 0], here: false });
  assert.deepEqual(stateAt(timeline, "rotation", "a", 2), { value: [0, 200, 0], here: true }, "as the key says it");
  assert.deepEqual(stateAt(timeline, "color", "l", 0), { value: "#ff0000", here: true });
  assert.deepEqual(stateAt(timeline, "intensity", "l", 1), { here: false }, "a pattern alone");
  assert.equal(stateAt(timeline, "scale", "a", 1), undefined);

  const copy = JSON.stringify(timeline);
  const moved = setKey(sorted(timeline), "position", "a", 4, [9, 0, 0]).timeline;
  const { tracks } = setKey(moved, "rotation", "a", 4, [0, 0, 5]).timeline;
  assert.deepEqual(tracks[0].keys!.map((k) => [k.t, k.value]), [[0, [0, 0, 0]], [4, [9, 0, 0]], [8, [4, 0, 0]]]);
  assert.deepEqual(tracks[1].keys!.map((k) => k.t), [2, 4]);
  assert.equal(setKey(timeline, "scale", "a", 4, [2, 2, 2]).timeline.tracks.length, 5);
  assert.equal(JSON.stringify(timeline), copy);
});

test("an animation as a block: over and over, backwards; other keys are none", () => {
  const twice = { start: 1, length: 3.3333, times: 3, from: 0, to: 1 };
  const track = (block: Block) => ({ property: "progress" as const, items: ["a"], keys: blockKeys(block) });
  const timeline: SceneTimeline = { duration: 20, tracks: [track(twice)] };
  assert.equal(timeline.tracks[0].keys!.length, 6);
  const read = blockOf(timeline.tracks[0])!;
  near(read.length, 3.3333, "its length");
  assert.deepEqual({ ...read, length: 0 }, { ...twice, length: 0 });
  assert.equal(blockOf(track({ ...twice, from: 1, to: 0 }))!.to, 0);
  compileTimeline(timeline);

  // The gallery's snowfall: twice through 20 s.
  const snow = [{ t: 0, value: 0, ease: "linear" as const }, { t: 10, value: 1 }, { t: 10, value: 0, ease: "linear" as const }, { t: 20, value: 1 }];
  assert.deepEqual(blockOf({ property: "progress", items: ["s"], keys: snow }), { start: 0, length: 10, times: 2, from: 0, to: 1 });
  const not = (keys: SceneTimeline["tracks"][0]["keys"]) => assert.equal(blockOf({ property: "progress", items: ["s"], keys }), null);
  not(snow.slice(0, 3));
  not([snow[0], { t: 7, value: 1 }, { ...snow[2], t: 7 }, snow[3]]);
  not([{ t: 0, value: 0 }, { t: 10, value: 1 }]);
  assert.equal(blockOf({ property: "intensity", items: ["s"], keys: snow }), null);
});

test("a track's pattern and items; one with nothing left goes", () => {
  const timeline: SceneTimeline = { duration: 5, tracks: [{ property: "intensity", items: ["a", "b"], keys: [{ t: 0, value: 1 }] }] };
  const blinking = changeTrack(timeline, 0, { pattern: { kind: "blink" } });
  assert.deepEqual(blinking.tracks[0].pattern, { kind: "blink" });
  assert.equal("pattern" in changeTrack(blinking, 0, { pattern: undefined }).tracks[0], false);
  const alone = deleteKey(blinking, { track: 0, key: 0 });
  assert.equal(changeTrack(alone, 0, { pattern: undefined }).tracks.length, 0);
  assert.deepEqual(changeTrack(timeline, 0, { items: ["b"] }).tracks[0].items, ["b"]);
  assert.equal(changeTrack(timeline, 0, { items: [] }).tracks.length, 0);
});

test("a key put past either end is the one there", () => {
  const timeline: SceneTimeline = { duration: 10, tracks: [{ property: "ambient", keys: [{ t: 0, value: 0 }, { t: 10, value: 1 }] }] };
  assert.deepEqual([addKey(timeline, 0, -0.1).ref.key, addKey(timeline, 0, 10.1).ref.key], [0, 1]);
  assert.equal(addKey(timeline, 0, -0.1, 5).timeline.tracks[0].keys!.length, 2);
});

test("keys before the start or after the end do not push the others; the shortest block is one still", () => {
  const timeline: SceneTimeline = { duration: 10, tracks: [{ property: "ambient", keys: [{ t: -2, value: 0 }, { t: 3, value: 1 }] }] };
  const refs = [{ track: 0, key: 0 }, { track: 0, key: 1 }];
  assert.equal(moveKeys(timeline, refs, -0.1).timeline.tracks[0].keys![1].t, 3);
  for (let i = 0; i < 100; i++) {
    const keys = blockKeys({ start: i / 10, length: 0.01, times: 10, from: 0, to: 1 });
    assert.ok(blockOf({ property: "progress", items: ["a"], keys }), `from ${i / 10}`);
  }
});

test("two orbits round different places are two tracks: a key is pasted on its own", () => {
  const orbit = (x: number) => ({ property: "orbit" as const, items: ["a"], center: [x, 0, 0] as [number, number, number], keys: [{ t: 0, value: 0 }, { t: 10, value: 90 * x }] });
  const both = { duration: 10, tracks: [orbit(1), orbit(2)] };
  const { timeline, refs } = pasteKeys(both, copyKeys(both, [{ track: 1, key: 1 }]), 4);
  assert.deepEqual(refs, [{ track: 1, key: 1 }]);
  assert.deepEqual(timeline.tracks.map((t) => t.keys!.length), [2, 3]);
});

test("cuts: the camera at each time, of those that are there", () => {
  const cuts: TimelineTrack = { property: "camera", keys: [{ t: 4, value: "near" }, { t: 1, value: "wide" }, { t: 6, value: "wide" }] };
  const { player } = scene([cuts]), film = { duration: 8, tracks: [cuts] };
  const stars = (there: string[]) => [0, 1, 3.999, 4, 6, 8].map((t) => player.star((id) => there.includes(id), t));
  assert.deepEqual(stars(["wide", "near"]), ["wide", "wide", "wide", "near", "wide", "wide"]);
  assert.deepEqual(stars(["wide"]), Array(6).fill("wide"), "one that is gone leaves its shot to the one before");
  assert.deepEqual(stars(["near"]), Array(6).fill("near"), "or, the first, to the next");
  assert.equal(player.star(() => false, 0), undefined);
  assert.deepEqual(camerasOf(film), ["near", "wide"]);
  player.set({ duration: 8, camera: "one", tracks: [] });
  assert.equal(player.star(() => true), "one");
  player.set({ ...film, camera: "one" });
  assert.equal(player.star(() => true), "wide", "the cuts win");
  // Made in the editor: the camera it had has the shot before.
  const cutsOf = (t: SceneTimeline) => t.tracks[0].keys!.map((k) => [k.t, k.value]);
  assert.deepEqual(cutsOf(cutTo({ duration: 8, camera: "one", tracks: [] }, "near", 3)), [[0, "one"], [3, "near"]]);
  assert.equal(cutTo({ duration: 8, camera: "one", tracks: [] }, "near", 3).camera, undefined);
  assert.deepEqual(cutsOf(cutTo({ duration: 8, tracks: [] }, "near", 3)), [[0, "near"]]);
  assert.deepEqual(cutsOf(cutTo(sorted(film), "near", 6)), [[1, "wide"], [4, "near"], [6, "near"]]);
  // One given the view when none of them is there any more has it.
  player.set(withCamera(film, "new"));
  assert.equal(player.star((id) => id === "new"), "new");
  const added = setKey(film, "camera", null, 2, "near").timeline.tracks[0];
  assert.deepEqual(compileTimeline({ duration: 8, tracks: [added] })[0].keys.map((k) => [k.t, k.value, k.ease]),
    [[1, "wide", "hold"], [2, "near", "hold"], [4, "near", "hold"], [6, "wide", "hold"]]);
});

test("the camera's tracks as a camera item's: the same film", () => {
  const target: [number, number, number] = [1, -1, 0.5];
  const moves: TimelineTrack = { property: "cameraPosition", keys: [{ t: 0, value: [0, -1, -5], ease: "through" }, { t: 4, value: [4, -3, -2], ease: "through" }, { t: 10, value: [0, -1, -5] }] };
  const looks: TimelineTrack = { property: "cameraTarget", keys: [{ t: 0, value: [0, 0, 0] }, { t: 10, value: [2, -1, 1] }] };
  const turns: TimelineTrack = { property: "cameraOrbit", keys: [{ t: 0, value: 0, ease: "linear" }, { t: 10, value: 360 }] };
  const base: ShotSettings = { projection: "perspective", fov: 60, orthoHeight: 2, size: [16, 9], focus: 5, blur: 0, lookAt: null, autofocus: false };
  for (const tracks of [[moves], [moves, looks], [turns], [moves, turns]]) {
    const old: SceneTimeline = { duration: 10, tracks }, timeline = asCameraItem(old, "shot", target)!;
    assert.equal(timeline.camera, "shot");
    const { stage, items, player, show } = scene(tracks);
    stage.root.rotation.x = Math.PI; // as COLMAP's scenes are shown
    stage.root.updateMatrixWorld(true);
    const start = new THREE.Vector3(0, -1, -5), eye = stage.camera;
    stage.target.copy(stage.root.localToWorld(new THREE.Vector3(...target)));
    eye.position.copy(stage.root.localToWorld(start.clone()));
    eye.lookAt(stage.target);
    const shot = new ShotLayer("shot", "Shot", mergeShot(base, { lookAt: target }), 1);
    shot.object.position.copy(start);
    stage.root.add(shot.object);
    items.shot = shot;
    for (let t = 0; t <= 10; t += 0.7) {
      player.set(old);
      const own = stage.target.clone();
      let back = show(t);
      const position = eye.position.clone(), quaternion = eye.quaternion.clone();
      back();
      stage.target.copy(own); // a draw has its own stage
      player.set(timeline);
      back = show(t);
      aim(shot, new THREE.Vector3(...(shot.settings.lookAt as [number, number, number])), new THREE.Vector3(0, -1, 0));
      const pose = shot.pose();
      assert.ok(pose.position.distanceTo(position) < 1e-6, `at ${t}`);
      assert.ok(pose.quaternion.angleTo(quaternion) < 1e-5, `turned at ${t}: ${pose.quaternion.angleTo(quaternion)}`);
      back();
    }
  }
  assert.equal(asCameraItem({ duration: 10, tracks: [looks, turns] }, "shot", target), null, "an orbit has one centre");
  assert.throws(() => compileTimeline({ duration: 1, tracks: [], camera: 3 as unknown as string }), /camera/);
});
