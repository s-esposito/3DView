// The page's part of `capture-diff.mjs verify-photography`: each kind of asset alone before a camera item, and what the
// camera's settings and the scene's exposure do to its picture.
const SIDE = 300; // of the window and of the camera's picture
const BLUR = 0.12;

let viewer, KINDS;

const asset = (file) => (base) => [{ type: "addAsset", id: "it", label: file, asset: { uri: `${base}/fixtures/${file}`, name: file } }];
const colmap = (id, base) => ({
  type: "loadColmap", id, label: id, format: "txt",
  urls: { cameras: `${base}/fixtures/colmap/cameras.txt`, images: `${base}/fixtures/colmap/images.txt`, points3d: `${base}/fixtures/colmap/points3D.txt` },
});
const sequence = (file) => (base) => [{ type: "addGroup", id: "it", label: "steps", grouping: "temporal", members: [0, 1].map((i) => ({ ...asset(file)(base)[0], id: `step${i}` })) }];

/** `needs`: the environment variable with its file. `look`: of `configure`. `after`: once it is there. `lamp`: a light with shadows. `clear`: nothing in it stops the light
 *  behind it, or is a surface: there is nothing to focus on. `within`: how many radii from the middle something of it is. */
const kinds = {
  mesh: { add: asset("sphere.gltf") },
  "mesh-textured": { add: asset("textured.gltf"), look: { show: { shaded: true, studio: true } } },
  "mesh-cutout": { add: asset("cutout.gltf") },
  "mesh-metal-environment": { add: asset("metal-sphere.gltf"), look: { show: { shaded: true, skybox: true }, environment: "sunset" }, sky: true },
  "mesh-wireframe": { add: asset("sphere.gltf"), look: { show: { wireframe: true } } },
  "mesh-see-through": { add: asset("sphere.gltf"), after: { type: "setMaterial", id: "it", opacity: 0.5 } },
  "mesh-animated": { add: asset("animated.gltf"), after: { type: "setFrame", id: "it", frame: 3 } },
  "mesh-obj": { add: asset("ball.obj"), look: { show: { shaded: true, studio: true } } },
  "mesh-ply": { add: asset("mesh.ply") },
  "mesh-shadows": { add: asset("lambert-sphere.gltf"), look: { show: { shaded: true } }, lamp: true },
  primitive: { add: () => [{ type: "addPrimitive", id: "it", shape: "box", color: "#c06030" }] },
  "point-cloud": { add: asset("cloud.ply") },
  splats: { add: asset("plain.ply") },
  "splats-as-ellipsoids": { add: asset("plain.ply"), look: { splatMode: "ellipsoids" } },
  "splats-as-points": { add: asset("plain.ply"), look: { splatMode: "points" } },
  "splats-relit": { add: asset("plain.ply"), look: { show: { shaded: true, studio: true } }, after: { type: "setMaterial", id: "it", relight: true } },
  "splats-material": { add: asset("material.ply"), look: { show: { shaded: true, studio: true } } },
  "splats-material-shadows": { add: asset("lambert-splat.ply"), look: { show: { shaded: true } }, lamp: true },
  "splats-dot-splat": { add: asset("ball.splat") },
  "splats-chunked": { add: asset("chunked.npz") },
  "splats-sequence": { add: sequence("plain.ply"), after: { type: "setFrame", id: "it", frame: 1 } },
  "mesh-sequence": { add: sequence("sphere.gltf"), after: { type: "setFrame", id: "it", frame: 1 } },
  tracks: { add: asset("tracks.npy"), after: { type: "setFrame", id: "it", frame: 11 } },
  voxels: { add: asset("labelled.npy") },
  picture: { add: asset("cut.png"), flat: true },
  video: { add: asset("frames.mp4"), flat: true, after: { type: "setFrame", id: "it", frame: 20 } },
  "gnm-head": { add: asset("gnm_head.npz"), look: { show: { shaded: true, studio: true } }, needs: "GNM_HEAD" },
  "gnm-body": { add: asset("gnm_body.npz"), look: { show: { shaded: true, studio: true } }, needs: "GNM_BODY" },
  reconstruction: { add: (base) => [colmap("it", base)], within: 2 },
  "light-string": { add: () => [{ type: "addLightString", id: "it", count: 60, colors: ["#ff3b30", "#2f7bff"], points: [[-1, 0, 0], [0, 0.6, 0], [1, 0, 0]] }] },
  text: { add: () => [{ type: "addText", id: "it", text: "Sharp", size: 60, position: [0, 0, 0] }], clear: true },
};

export async function start(base, gpu) {
  await new Promise((resolve, reject) => document.head.append(Object.assign(document.createElement("script"), { src: `${base}/dist/embed.js`, onload: resolve, onerror: reject })));
  const box = document.body.appendChild(document.createElement("div"));
  box.style.cssText = `width:${SIDE}px;height:${SIDE}px`;
  viewer = await ThreeDView.mount(box, { src: `${base}/embed.html?gpu=${gpu}`, config: { preset: "full" } });
  KINDS = Object.fromEntries(Object.entries(kinds).map(([name, kind]) => [name, { ...kind, messages: kind.add(base) }]));
  return Object.entries(KINDS).map(([name, { needs }]) => ({ name, needs }));
}

const PLAIN = {
  show: { grid: false, axes: false, box: false, shaded: false, studio: false, skybox: false, wireframe: false, lightMarkers: false, points: true, frustums: true, images: true },
  splatMode: "splatting", environment: "room", toneMapping: "none", exposure: 0,
};

const toLinear = Float64Array.from({ length: 256 }, (_, v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
const toScreen = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.min(v, 1) ** (1 / 2.4) - 0.055);

async function pixels(url) {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob()), { width, height } = bitmap;
  const context = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d");
  context.drawImage(bitmap, 0, 0);
  return { url, width, height, data: context.getImageData(0, 0, width, height).data };
}

/** The mean difference of two pictures, of 255. */
function apart(a, b) {
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) sum += Math.abs(a.data[i] - b.data[i]);
  return sum / ((a.data.length * 3) / 4);
}

/** The light of a picture, beyond that of the empty one. */
function light(a, empty) {
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) if (i % 4 < 3) sum += toLinear[a.data[i]] - toLinear[empty.data[i]];
  return sum;
}

/** How much a picture changes from one pixel to the next. */
function detail({ data, width }) {
  let sum = 0;
  for (let i = 4; i < data.length; i++) if (i % 4 < 3 && Math.floor(i / 4) % width) sum += (toLinear[data[i]] - toLinear[data[i - 4]]) ** 2;
  return sum;
}

/** The share of the pixels that are not what so many stops make of them; what the screen cannot show tells nothing. */
function offExposure(a, b, stops) {
  let wrong = 0, all = 0;
  for (let i = 0; i < a.data.length; i++) {
    if (i % 4 === 3 || a.data[i] === 255 || (a.data[i] < 24 && b.data[i] < 24)) continue;
    all++;
    const least = toScreen(toLinear[Math.max(a.data[i] - 1, 0)] * 2 ** stops) - 2, most = toScreen(toLinear[a.data[i] + 1] * 2 ** stops) + 2;
    if (b.data[i] < least || b.data[i] > most) wrong++;
  }
  return all ? wrong / all : 1;
}

export async function check(name) {
  const kind = KINDS[name], wrong = [], says = [];
  const must = (what, ok, value) => {
    says.push(`${what} ${value}`);
    if (!ok) wrong.push(`NOT ${what} (${value})`);
  };
  viewer.lookThrough(null);
  const gone = (await viewer.getState()).items.map((i) => i.id);
  for (const id of gone) viewer.removeItem(id);
  viewer.configure({ ...PLAIN, ...kind.look, show: { ...PLAIN.show, ...kind.look?.show } });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("not loaded in 40 s")), 40000);
    const off = [viewer.on("itemLoaded", ({ id }) => id === "it" && done(resolve)), viewer.on("itemFailed", ({ message }) => done(() => reject(new Error(message))))];
    const done = (then) => (clearTimeout(timer), off.forEach((f) => f?.()), then());
    for (const message of kind.messages) viewer.send(message);
  });
  if (kind.after) viewer.send(kind.after);
  const item = (await viewer.getState()).items.find((i) => i.id === "it"), m = item.matrix;
  // The bounds are in the item's own frame, or it has none.
  const { min, max } = item.bounds ?? { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };
  const middle = [0, 1, 2].map((r) => (min[r] + max[r]) / 2), radius = Math.hypot(...[0, 1, 2].map((k) => max[k] - min[k])) / 2;
  if (!(radius > 0)) throw new Error(`no size: ${JSON.stringify(item)}`);
  const far = 3.4 * radius, position = [middle[0], middle[1], middle[2] - far];
  if (kind.lamp) {
    viewer.addPrimitive("floor", "plane", { color: "#ffffff" });
    viewer.setTransform("floor", [3 * radius, 0, 0, middle[0], 0, 1, 0, max[1], 0, 0, 3 * radius, middle[2], 0, 0, 0, 1]);
    viewer.addLight("lamp", { position: [middle[0] - radius, middle[1] - 3 * radius, middle[2] - radius], intensity: 2, castShadow: true });
  }
  viewer.setView(position, middle);
  viewer.addCamera("eye", { position, target: middle, fov: 45, size: [SIDE, SIDE] });
  const take = async (options) => pixels(await viewer.capture({ camera: "eye", transparent: false, samples: 1, ...options }));
  const lens = (settings) => viewer.setCamera("eye", { lookAt: null, blur: 0, focus: far, ...settings });

  viewer.setItemVisible("it", false);
  const empty = await take();
  viewer.setItemVisible("it", true);
  const plain = await take(), pictures = { plain };
  must("drawn", apart(plain, empty) > 0.2, apart(plain, empty).toFixed(1));
  must("the same twice", apart(plain, await take()) < 0.05, apart(plain, await take()).toFixed(2));

  const smooth = (pictures.smooth = await take({ samples: 32 })), shown = light(plain, empty);
  const share = (a) => light(a, empty) / shown;
  const kept = (a, by) => kind.sky || kind.lamp || Math.abs(share(a) - 1) < by; // else light leaves the picture, too
  must("smooth keeps the picture", apart(plain, smooth) < 4 && kept(smooth, 0.08), `${apart(plain, smooth).toFixed(2)}, light ${share(smooth).toFixed(2)}`);

  lens({ blur: BLUR });
  const atFocus = (pictures.focused = await take({ samples: 32 }));
  lens({ blur: BLUR, focus: far / 3 });
  const blurred = (pictures.blurred = await take({ samples: 32 }));
  const left = detail(blurred) / detail(smooth);
  must("blurred out of focus", left < 0.7 && kept(blurred, 0.12), `detail ${left.toFixed(2)}, light ${share(blurred).toFixed(2)}`);
  must("sharper at the focus", detail(atFocus) > 1.3 * detail(blurred), (detail(atFocus) / detail(smooth)).toFixed(2));
  if (kind.flat) must("all sharp in the plane of the focus", apart(atFocus, smooth) < 1, apart(atFocus, smooth).toFixed(2));

  // What the window shows through it, and a click on what is to be sharp.
  viewer.lookThrough("eye");
  viewer.selectItem("eye");
  const live = await pixels(await viewer.capture({ transparent: false }));
  lens({ focus: far / 3 });
  const sharp = await pixels(await viewer.capture({ transparent: false }));
  must("blurred in the view", detail(live) < 0.7 * detail(sharp), (detail(live) / detail(sharp)).toFixed(2));
  if (!kind.clear) {
    viewer.setItemVisible("it", false);
    const without = await pixels(await viewer.capture({ transparent: false }));
    viewer.setItemVisible("it", true);
    await viewer.getState();
    const at = nearestShown(sharp, without);
    await focusOn(at);
    const { focus } = (await viewer.getState()).items.find((i) => i.id === "eye").camera;
    must("focus by a click", Math.abs(focus - far) < (kind.within ?? 1.3) * radius, `${(focus / far).toFixed(2)} of the way to the middle`);
  }
  viewer.lookThrough(null);

  if (item.bounds) {
    lens({ blur: BLUR });
    const set = await take({ samples: 16 });
    viewer.setCamera("eye", { lookAt: { item: "it" }, autofocus: true, blur: BLUR });
    const auto = await take({ samples: 16 });
    must("autofocus", apart(set, auto) < 1, apart(set, auto).toFixed(2));
  }
  lens({});

  for (const stops of [1, -1]) {
    viewer.configure({ exposure: stops });
    const exposed = (pictures[stops > 0 ? "brighter" : "darker"] = await take()), off = offExposure(plain, exposed, stops);
    must(`exposure ${stops}`, off < 0.02, `${(100 * off).toFixed(1)}% off`);
  }
  for (const toneMapping of ["aces", "agx", "neutral"]) {
    viewer.configure({ toneMapping, exposure: 0 });
    const mapped = (pictures[toneMapping] = await take()), averaged = await take({ samples: 32 });
    viewer.configure({ exposure: 1 });
    const up = await take();
    must(toneMapping, apart(mapped, up) > 0.2 && apart(mapped, averaged) < 4 && light(up, empty) > light(mapped, empty) && (toneMapping === "neutral" || apart(mapped, plain) > 0.2),
      `${apart(mapped, plain).toFixed(1)}, averaged ${apart(mapped, averaged).toFixed(2)}`);
  }
  return { wrong, says: says.join(", "), pictures: Object.fromEntries(Object.entries(pictures).map(([k, p]) => [k, p.url])) };
}

/** The pixel nearest to the middle of those that show it well: not the edge of a halo. */
function nearestShown(a, empty) {
  const { width, height } = a, by = new Uint16Array(width * height);
  for (let i = 0; i < by.length; i++) by[i] = Math.max(...[0, 1, 2].map((c) => Math.abs(a.data[4 * i + c] - empty.data[4 * i + c])));
  const least = by.reduce((most, v) => Math.max(most, v), 0) * 0.7;
  let best = [width / 2, height / 2], off = Infinity;
  by.forEach((v, i) => {
    const x = i % width, y = Math.floor(i / width), its = Math.hypot(x - width / 2, y - height / 2);
    if (v >= least && its < off) [best, off] = [[x, y], its];
  });
  return best;
}

async function focusOn([clientX, clientY]) {
  const page = viewer.iframe.contentWindow, find = (text) => [...page.document.querySelectorAll("#viewer-ui button")].find((b) => b.textContent.includes(text));
  if (!find("Focus on…")) find("Scene")?.click();
  const button = find("Focus on…");
  if (!button) throw new Error("no Focus on… button");
  button.click();
  const canvas = page.document.querySelector("canvas");
  canvas.setPointerCapture = canvas.releasePointerCapture = () => {};
  const at = { bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX, clientY, button: 0 };
  canvas.dispatchEvent(new page.PointerEvent("pointerdown", { ...at, buttons: 1 }));
  canvas.dispatchEvent(new page.PointerEvent("pointerup", at));
  canvas.dispatchEvent(new page.MouseEvent("click", at));
}
