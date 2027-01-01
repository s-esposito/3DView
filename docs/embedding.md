# Embedding 3DView

3DView can be put on any web page: a reconstruction, a mesh, 3D Gaussian splats or a sequence of
them, with the full viewer UI or a pared-down showcase, driven from the page by messages.
This page is the complete reference for that API: every URL parameter, configuration field,
message and event is listed here (a test fails if one is missing).

- **Base URL:** `https://s-esposito.github.io/3DView/v2/`. The `/v2/` pins the major version:
  everything below works the same for every 2.x release, with one exception: see [Versions](#versions).
- **API version:** `2.0.0` ships API version `1`. It goes up whenever something is added; see
  [Versions](#versions).

## Contents

1. [Quick start](#quick-start): an iframe, the SDK, or the bundle in your own page
2. [Concepts](#concepts): items and ids, the scene's frame, attached items and groups, files and CORS, before `ready`, versions
3. [embed.html URL parameters](#embedhtml-url-parameters)
4. [The SDK (embed.js)](#the-sdk-embedjs)
5. [Configuration](#configuration): how it looks, the UI, what a person may do
6. [Messages](#messages): page → viewer: items, camera and look, the [timeline](#the-scenes-timeline), physics, requests
7. [Events and replies](#events-and-replies): viewer → page
8. [Recipes](#recipes): a gallery, two versions side by side, a demo scene as a manifest, a turntable, live poses, thumbnails, clicks
9. [Migrating from 1.x](#migrating-from-1x)

## Quick start

There are three ways in. All three speak the same protocol; they differ only in how much you write.

### 1. An iframe, no JavaScript

```html
<iframe
  src="https://s-esposito.github.io/3DView/v2/embed.html?asset=https://example.org/models/mug.glb&preset=presentation"
  style="width: 640px; height: 480px; border: 0"></iframe>
```

The URL says what to show and how; see [embed.html URL parameters](#embedhtml-url-parameters).
The files must be reachable from the viewer's origin; see [files and CORS](#files-and-cors).

### 2. The SDK

```html
<div id="viewer" style="width: 640px; height: 480px"></div>
<script src="https://s-esposito.github.io/3DView/v2/dist/embed.js"></script>
<script>
  ThreeDView.mount("#viewer", {
    config: { preset: "presentation", theme: "light" },
    items: [{ url: "models/mug.glb", id: "mug" }],   // relative URLs resolve against this page
  }).then(async (viewer) => {
    viewer.on("selected", (e) => console.log("selected", e.id));
    const id = await viewer.add({ colmap: "scenes/desk/sparse/0", images: "scenes/desk/images" });
    const png = await viewer.capture({ scale: 2 });
  });
</script>
```

`ThreeDView.mount` makes the iframe of option 1 and gives back an object with a method per
message and promises for the answers. See [The SDK](#the-sdk-embedjs).

### 3. The bundle in your own page

This is how the VS Code and PyCharm extensions host the viewer. Load the viewer bundle
(`/v2/dist/webview.js`) into a page you control, and install a *host bridge* before it runs:

```html
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; }
  canvas { display: block; position: fixed; top: 0; left: 0; }   /* the viewer's, sized to the window */
</style>
<div id="status"></div>
<script>
  window.__viewerHost = {
    config: { preset: "presentation" },            // optional: Configuration, before the first frame
    postMessage(msg) { console.log("viewer says", msg); },   // events and replies
  };
</script>
<script src="https://s-esposito.github.io/3DView/v2/dist/webview.js"></script>
<script>
  // Messages go to the window the viewer runs in. The bundle posts `ready` as its script
  // finishes running, so a script after it may send at once.
  window.postMessage({ type: "addAsset", id: "mug", label: "Mug",
                       asset: { uri: "models/mug.glb", name: "mug.glb" } }, "*");
</script>
```

The viewer appends its canvas to the body and sizes it to the window, so it takes the whole
page. Put it in its own page, and that page in an iframe if it must share the screen. `#status`
is where it writes loading progress and errors; style it as you like. The bridge may also declare:
- `savesFiles: true`: the host saves captures itself, from `saveFile` events. Without it the
  viewer downloads them in the page.
- `opensUris`, `opensArchives`, `syncsScene`, `savesScenes`: hosts that own files, or keep the scene, see [IDE host messages](#ide-host-messages).

## Concepts

### Items and ids

Everything in the scene is an **item**: a COLMAP reconstruction, one asset file, or a
**sequence** (several files shown one at a time, with a timeline). The page names each item with
an `id` of its choice when adding it. Every later message about the item and every event
about it carry that id. A sequence's members get the ids `<id>/0`, `<id>/1`, …; messages and
events use the sequence's own id. Ids should be unique; adding a second item with an id in use is
not supported.

### The scene's frame

Positions, matrices and bounds in messages are in the **scene's frame**: COLMAP's, with +x right,
+y **down** and +z forward. Files are placed in it as they are. The viewer shows the scene
upright (+y up on screen) by turning it 180° about x. That is a view setting (`upright` in the
[Configuration](#configuration)) and never changes the numbers in messages. To place the camera, give
`setView` a position and a target in the scene's frame.

### Attached items and groups

API 19. An item can be attached to another ([`setParent`](#setparent)): it then goes along with that one, by hand,
[timeline](#settimeline) or [physics](#physics), and shows only where and while that one does. A camera on a car, a
light on a head that moves, a sword in a hand. A **group** ([`groupItems`](#groupitems)) is an item with nothing of its own, for
others to be attached to.

- The place of an attached item, in [`setTransform`](#settransform), `items[].matrix` and the timeline, is in the frame of
  what it is attached to. `items[].sceneMatrix` is its place in the scene's frame; `items[].bounds` are in that one too.
- That frame has the other's place and rotation, **not its scale**: a mug on a table keeps its size when the table is made
  wider. A group's scale, one number, does scale all that is in it, and what is attached to that.
- Anything can be attached but an environment, and to anything but a text or an environment. Not to what is itself attached to it.
- An item that is attached to another item, rather than to groups alone, is not in the physics: it goes where that one goes, and does not collide.
- When an item is removed, what is attached to it stays where it is, now attached to what that one was attached to. Its
  texts go with it. [`removeItem`](#removeitem)'s `withChildren` takes all.

### Files and CORS

The viewer fetches the files itself, from inside the iframe. Files on another origin than the
viewer (`s-esposito.github.io`) must be served with `Access-Control-Allow-Origin`; GitHub Pages
does this for every file. Relative URLs:
- in `embed.html`'s parameters, they resolve against embed.html itself. Use absolute URLs there.
- in the SDK, they resolve against your page.

Formats:

| Kind | Extensions | Notes |
|------|-----------|-------|
| Mesh | `.glb` `.gltf` `.obj` `.ply` | glTF with its textures; a `.gltf`'s side files, and an `.obj`'s `.mtl` and textures, resolve next to it |
| Point cloud | `.ply` | a `.ply` with points only |
| 3D Gaussian splats | `.ply` `.splat` `.spz` `.ksplat` | a `.ply` with a 3DGS header |
| Point tracks | `.npz` `.npy` | 3D tracks over time |
| Voxel grid | `.npz` `.npy` | the occupied cells of a grid, as cubes: [its arrays](#voxel-grids) (API 15) |
| Picture | `.png` `.jpg` `.webp` | on a [flat plane](#pictures-and-videos) (API 16) |
| Video | `.mp4` `.webm` | likewise, played on the item's timeline, without its sound (API 16) |
| Breakable physics object | `.npz` | holding `physics_scene` + `physics_splats` (the README's Features) |
| GNM Head | `.npz` | [GNM](https://github.com/google/GNM)'s `gnm_head.npz`: a parametric head, shaped and posed with [`setHead`](#sethead) (API 8) |
| GNM Body | `.npz` | GNM's `gnm_body.npz`: a whole parametric body, face and hands included, with [`setBody`](#setbody) (API 10) |
| COLMAP model | a folder with `cameras`, `images`, `points3D` (`.bin` or `.txt`) | photos from a separate folder |

A `.ply` is told apart by what it holds, not by its name.

### Voxel grids

A NumPy file that says which cells of a grid are occupied (API 15), in either form:

```python
np.save("grid.npy", grid)                # (X, Y, Z): bool, probabilities (over 0.5), or a class per cell (0 is empty)
np.save("grid.npy", np.argwhere(grid))   # (N, 3): the occupied cells
np.savez("grid.npz", coords=cells, colors=colors, voxel_size=0.05, origin=[-1, -1, 0])
```

In an `.npz` the arrays go by name (a file's only array may have any):

| Array | Shape | What it is |
|-------|-------|------------|
| `voxels` | `(X, Y, Z)` | a dense grid, as above. By this name it may be of any size; under no known name, as in a `.npy`, Z has to be over 4, or it could be point tracks or an image |
| `coords` | `(N, 3)` | or a sparse one: the integer cell of each voxel. With four columns: x, y, z, class; or, where the first is all 0, a batch index and x, y, z (so save one batch, not several) |
| `colors` | `(X, Y, Z, 3)` or `(N, 3)` | optional: 0-255 as integers, 0-1 as floats; a fourth value (alpha) is not read. Without it: a colour per class, the same one in every file, or where there is one class only, one for the item |
| `labels` | `(N,)` | optional: the class of each of the `coords` |
| `voxel_size` | a number, or 3 | optional: the edge of a cell. `1` |
| `origin` | `(3,)` | optional: the corner of cell (0, 0, 0). `[0, 0, 0]` |
| `empty` | a number | optional: the class of an empty cell, in a grid of classes, dense or sparse. `0`. With another value, 0 is a class like the others |

`occupancy` and `semantics` are read as `voxels`, `indices` as `coords`; so files of TRELLIS, SurroundOcc and
Occ3D-nuScenes open as they are. Occ3D's free class, 17, is known by the masks (`mask_lidar`, `mask_camera`) beside its
`semantics`: a grid saved without them needs `empty=17`.

The arrays' x, y, z are the item's own, and a scene's y points down. A grid whose z is up, as most are, lies on its side
until it is stood up:

```json
{ "type": "addAsset", "id": "grid", "asset": { "uri": "grid.npz", "name": "grid.npz" } }
{ "type": "setTransform", "id": "grid", "matrix": [1, 0, 0, 0,  0, 0, -1, 0,  0, 1, 0, 0,  0, 0, 0, 1] }
```

Only the outer faces are drawn, 4 million at most: a grid with more is refused, with a message that says so. Without
`show.shaded` a cube's sides are shades of its colour, the top the lightest. A voxel grid takes
[`setMaterial`](#setmaterial) (`color` tints its colours, `opacity` is the whole grid's) and
[`setPhysicsMode`](#setphysicsmode) as a mesh does, and several files added as [one group](#addgroup) can be a sequence.
In the physics it collides as its own cells, exactly where they are drawn (a grid that takes too many boxes, over 10,000
as `static` or 1,500 as `dynamic`, by a coarser shape). A grid is one body: what should move by itself is an item of its own.

### Pictures and videos

A picture or a video file is an item of its own (API 16), type `"image"` or `"video"`: a flat plane with the file's
proportions, one unit high, centred on the item's origin. Unturned it stands upright and faces -z, as a
COLMAP camera at the origin's near side sees it; [`setTransform`](#settransform) places, turns and scales it. A picture
beside other files of a dropped folder is still their texture or a photo of theirs, not an item.

- It keeps the file's colours: the scene's lights and shadows leave it alone, with Shaded on too.
- What a picture has see-through (alpha below one half) is cut out. [`setMaterial`](#setmaterial)'s `opacity` fades the whole.
- [`setFacing`](#setfacing) has it turn to the camera. One that stays as placed can take part in the physics.

A video plays on the item's timeline as a glTF's animation does ([`setClip`](#setclip)): in real time at any `playbackFps`, drawn at
its own frame rate. To have it in step with the rest of the scene, put it on the scene's [timeline](#the-scenes-timeline): a
`progress` track from `0` to `1` over its `items[].duration`. It then shows the frame of the time the timeline is at, when
playing, seeking and looping; with as many frames, an animated head changes its pose at the same moments (the
[GNM guide](https://github.com/s-esposito/3DView/blob/main/docs/gnm.md#track-a-face-in-a-video) tracks one to a video).
[`capture`](#capture) and the videos wait for the exact frame. In live playback, a computer too slow to decode in time skips frames.

```json
{ "type": "setTimeline", "timeline": { "duration": 4, "tracks": [
  { "property": "progress", "items": ["clip", "head"], "keys": [
    { "t": 0, "value": 0, "ease": "linear" }, { "t": 3.9667, "value": 1 } ] } ] } }
```

Which videos play is up to the browser. H.264 in an `.mp4` plays in nearly every one, and in VS Code, which plays neither
VP9 nor AV1 nor H.265. One that cannot be played fails with [`itemFailed`](#itemfailed), which names its format. The whole file is
read into memory. Videos of an [`addGroup`](#addgroup) are items of their own, never frames of a sequence.

### Before `ready`

The viewer listens for messages from its `ready` event on; anything sent before is lost. The SDK
holds messages until then for you.

### Versions

- **Pin the major.** Load from `/v2/`. Unversioned paths (`/dist/webview.js`) follow the latest
  release and will break a page at the next major.
- **Within a major, the API only grows.** New messages, events, fields and parameters may appear;
  none are removed or change meaning.
- **One exception, in 2.5.0: lighting is off by default.** `show.shaded`, `show.studio` and
  `show.lightMarkers` used to default to `true`. A page or manifest that shows lit meshes, material
  splats or lights must now ask for it: `"show": { "shaded": true }`, plus `"studio": true` if it
  relied on the built-in lights. Values a page already sets are kept, and both work on older 2.x too.
- **One change in 2.7.0, in the experimental physics:** in a split view each pane simulates its own copy,
  where all panes used to share one. Without a split nothing changes.
- **What is marked experimental may still change** in a 2.x release: the physics, and the timeline and the
  strings of lights of 2.15. The table below will say so.
- **A default does not change within a major**, except as listed here.
- **The panel has no head start.** What a person can do in the viewer, a page can do through the API
  from the same release on (but undo, and the pointer's own tools: gizmo modes, walking).
- **What you set, you can read and save.** `getState` returns it, and
  [`exportManifest`](#exportmanifest) saves it.
- **Unknown things are ignored.** The viewer ignores message types and fields it does not know;
  a page should ignore event types and fields it does not know.
- **Feature-detect with `apiVersion`.** The `ready` event (and the SDK's `viewer.apiVersion`)
  carries it. Each section below notes the API version a feature arrived in when it is above 1.

| API | 3DView | Added |
|-----|--------|-------|
| 1 | 2.0 | the messages, events, configuration and SDK |
| 2 | 2.1 | lights (`addLight`, `setLight`), `setMaterial`, `show.studio`, `ambient`, `toneMapping` |
| 2 | 2.2 | `playbackFps`, `playbackMode`, `show.lightMarkers`, `relight`, `physics`'s `clickMode` |
| 2 | 2.3 | directional lights (`kind`, `rotation`) |
| 2 | 2.4 | `environment`, `envRotation`, `show.skybox` |
| 2 | 2.5 | `castShadow` |
| 3 | 2.6 | a split view ([configuration](#configuration): `split`, `ui.paneLabels`; [`setItemPanes`](#setitempanes), and `panes` on the messages that add items); [configuration](#configuration): `linkTimelines`; environments as items ([`addEnvironment`](#addenvironment), [`setEnvironment`](#setenvironment)); [configuration](#configuration): `adaptivePointSize`, `camera`, `physics`; messages: [`setAppearance`](#setappearance), [`setStandardView`](#setstandardview), [`resetView`](#resetview), [`setPhysics`](#setphysics), [`physics`](#physics) on one item, [`renderVideo`](#rendervideo), [`cancelVideo`](#cancelvideo), [`exportManifest`](#exportmanifest) |
| 4 | 2.7 | [`closePane`](#closepane); in a split view, the physics is simulated per pane |
| 5 | 2.8 | [configuration](#configuration): `splitMode` and `splitAt`, and the `split` panel in `ui.panels`; `split` on `syncLights` |
| 6 | 2.9 | lights ([`addLight`](#addlight)): `castShadow` on point lights, `"spot"` lights (`angle`, `penumbra`), `shadowSoftness` |
| 7 | 2.10 | primitives ([`addPrimitive`](#addprimitive)); [`setMaterial`](#setmaterial): `color`, `roughness`, `metalness`, `shadowOnly`, `shadowStrength`; `primitives` on `syncLights` |
| 8 | 2.11 | GNM heads: item type `"head"`, [`setHead`](#sethead) (with animations and textures), `items[].head`; glTF animations on the item timeline ([`setClip`](#setclip), `items[].clips`); [configuration](#configuration): `interpolate` |
| 9 | 2.12 | [`setMaterial`](#setmaterial) on loaded meshes and GNM heads: `color`, `roughness`, `metalness` (`null`: the file's own), `textures`; on lit and relit splats: `roughness`, `metalness` |
| 10 | 2.13 | GNM bodies: item type `"body"`, [`setBody`](#setbody), `items[].body` |
| 11 | 2.14 | [`setView`](#setview): `once`; [`syncScene`](#ide-host-messages), for a host that keeps the scene |
| 12 | 2.15 | experimental: a [timeline](#the-scenes-timeline) for the scene ([`setTimeline`](#settimeline), [`timeline`](#timeline), [`renderTimeline`](#rendertimeline), `state.timeline`); strings of lights: item type `"lightString"`, [`addLightString`](#addlightstring), [`setLightString`](#setlightstring), `items[].lightString`; [configuration](#configuration): `ui.timeline`, `ui.simulation` |
| 13 | 2.16 | experimental: the [timeline](#settimeline)'s ease `"through"`; its bar unfolds into an editor where `interaction.edit` allows; `timeline`'s `view` |
| 14 | 2.17 | texts: item type `"text"`, [`addText`](#addtext), [`setText`](#settext), `items[].text` |
| 15 | 2.18 | [voxel grids](#voxel-grids): item type `"voxels"`; [`setMaterial`](#setmaterial)'s `opacity` |
| 16 | 2.19 | [pictures and videos](#pictures-and-videos): item types `"image"` and `"video"`, [`setFacing`](#setfacing), `items[].facing`; `items[].duration` |
| 17 | 2.20 | cameras: item type `"camera"`, [`addCamera`](#addcamera), [`setCamera`](#setcamera), [`lookThrough`](#lookthrough), `items[].camera`, `state.lookingThrough`; [`capture`](#capture): `camera`, `width`, `height`, `pane`; [`renderTimeline`](#rendertimeline): `camera` |
| 18 | 2.21 | [`configure`](#configure): `exposure`, `toneMapping` `"agx"` and `"neutral"`; a camera's `blur`, `lookAt` and `autofocus` ([`addCamera`](#addcamera)), and as [timeline](#settimeline) properties `lookAt`, `focus`, `fov`, `blur`; the [timeline's `camera`](#settimeline); [`capture`](#capture), [`renderTimeline`](#rendertimeline): `samples` |
| 19 | 2.22 | [attached items and groups](#attached-items-and-groups): [`setParent`](#setparent), [`groupItems`](#groupitems), item type `"group"`, `items[].parent`, `items[].sceneMatrix`; [`removeItem`](#removeitem): `withChildren` |
| 20 | 2.23 | whole scenes: [`openScene`](#openscene), [`sceneOpened`](#sceneopened), and `files` on [`exportManifest`](#exportmanifest): a scene and its files as one `.zip`, which `manifest=` and the SDK's `manifest` option open too |
| 21 | 2.24 | editing: [`duplicateItem`](#duplicateitem), [`orderItem`](#orderitem), several items selected (`ids` of [`selectItem`](#selectitem) and [`selected`](#selected), `selection` in the [state](#state)) |
| 22 | 2.25 | [`getReport`](#getreport): what is in the items, and what is wrong with them; [`frameItems`](#frameitems): a camera, or the view, so that items just fill its picture; [`removeItem`](#removeitem): `replaced`; [`step`](#step): your changes as one step that a person can undo |
| 23 | 2.26 | cuts: the [timeline](#settimeline)'s `camera` property, which camera the view goes with from when on; [`renderTimeline`](#rendertimeline) films them; sections: item type `"section"`, [`addSection`](#addsection), [`setSection`](#setsection), `items[].section`; colours by data: [`setAppearance`](#setappearance)'s `colorBy`, `colorMap`, `colorRange`, `items[].values`, `ui.legend`; [`setValues`](#setvalues): values from a file beside an item's own; `mark` on [`askScene` and `syncScene`](#ide-host-messages) |
| 24 | 2.27 | events in the physics: the [timeline](#settimeline)'s `physics` property (`release`, `explode`, `crumble`), with which the simulation follows the timeline, and is in its video |
| 25 | 2.29 | [`openFiles`](#openfiles): files that the page has, opened as if dropped on the viewer |

Until 2.5 the number rose only with 2.1; from 2.6 on, it rises with every release that adds something.
To tell 2.2 to 2.5 apart, read `version`.

## embed.html URL parameters

`https://s-esposito.github.io/3DView/v2/embed.html?<parameters>`. All are optional. The item
parameters can repeat, and items are added in the order of their parameters.

| Parameter | Value | Example |
|-----------|-------|---------|
| `manifest` | the URL of a scene: a manifest JSON (relative URIs inside resolve against its URL), or a `.zip` of a scene with its files (API 20) | `manifest=https://x.org/marble/scene.json` |
| `asset` | a file URL: one item | `asset=https://x.org/mug.glb` |
| `colmap` | a COLMAP model folder URL (`.bin` files): one item | `colmap=https://x.org/desk/sparse/0` |
| `sequence` | file URLs, comma-separated: one item with a timeline | `sequence=https://x.org/f0.ply,https://x.org/f1.ply` |
| `items` | JSON array of [items](#items), for ids, labels, `.txt` models, photos | `items=[{"url":"https://x.org/a.glb","id":"a","label":"Mug"}]` |
| `view` | camera position and target, six numbers `px,py,pz,tx,ty,tz` ([scene frame](#the-scenes-frame)) | `view=0,-1,-4,0,0,0` |
| `config` | JSON [Configuration](#configuration) | `config={"ui":{"panels":false}}` |
| `preset` | a configuration preset, over `config` | `preset=presentation` |
| `theme` | `light` \| `dark` \| `dim`, over `config` | `theme=light` |
| `background` | a CSS colour, over `config` (`%23` for `#`) | `background=%23ffffff` |

Ids default to `item-1`, `item-2`, … in parameter order, and labels to the file or folder name.
A malformed parameter shows its error in the viewer and adds nothing. URL-encode values that hold
`&`, `#` or `+`.

embed.html posts every [event](#events-and-replies) to the page that embeds it (`window.parent`),
and takes [messages](#messages) posted to its window:

```js
const frame = document.querySelector("iframe");
window.addEventListener("message", (e) => {
  if (e.source !== frame.contentWindow) return;        // another frame's, or not the viewer's
  if (e.data.type === "ready") frame.contentWindow.postMessage({ type: "selectItem", id: "item-1" }, "*");
});
```

Wait for `ready` before sending (see [Before `ready`](#before-ready)).

## The SDK (embed.js)

`<script src="https://s-esposito.github.io/3DView/v2/dist/embed.js"></script>` defines the global
`ThreeDView`. It loads the `embed.html` of its own major.

### `ThreeDView.mount(target, options?) → Promise<EmbeddedViewer>`

Puts the viewer in `target` (an element or a CSS selector), as an iframe filling it. The promise
resolves when the viewer is ready.

| Option | Type | |
|--------|------|-|
| `config` | [Configuration](#configuration) | applied before the first frame |
| `manifest` | string | URL of a scene to load: a manifest JSON (URIs inside resolve against its URL), or a `.zip` of a scene with its files (API 20) |
| `items` | [Item](#items)`[]` | added at once; watch `itemLoaded` / `itemFailed` for them |
| `view` | `{ position: [x,y,z], target: [x,y,z] }` | the starting camera, [scene frame](#the-scenes-frame) |
| `src` | string | another embed.html to load (self-hosting) |

### Items

The object `add()`, `items` and the `items` URL parameter take. One of:

```ts
{ url: string }                                                 // one file
{ colmap: string, format?: "bin" | "txt", images?: string }     // a COLMAP model folder; images: its photos' folder
{ sequence: string[] }                                          // files as one item with a timeline
```

Each can also have an `id`, a `label`, and (API 3) `panes`: the panes of a
[split view](#setitempanes) it is in, all of them when left out.

### `EmbeddedViewer`

Each method sends the [message](#messages) of the same name; `add` sends `addAsset`,
`loadColmap` or `addGroup`.

| Member | Does |
|--------|------|
| `add(item) → Promise<id>` | adds an item; resolves once it is drawn. Rejects if it fails to load, or is removed first |
| `removeItem(id, withChildren?)` | removes an item; one still loading stops downloading. `withChildren` (API 19): with all that is attached to it |
| `configure(config)` | changes the configuration; the fields given merge in |
| `setView(position, target, once?)` | moves the camera; also the home view, unless `once` (API 11) |
| `setStandardView(view)` | looks along an axis: `"front"`, `"top"`, ... (API 3) |
| `frameItems(options?)` | places a camera, or the view, so that items just fill its picture ([`frameItems`](#frameitems), API 22) |
| `resetView(id?)` | back to the home view, or frames an item (API 3) |
| `setTransform(id, matrix, node?)` | places an item (or a named node of a glTF) |
| `setParent(id, parent, keepPlace?)` | attaches an item to another, or to none ([`setParent`](#setparent), API 19) |
| `groupItems(id, items?, label?)` | adds a group with items in it ([`groupItems`](#groupitems), API 19) |
| `orderItem(id, before)` | puts an item elsewhere in the Scene list ([`orderItem`](#orderitem), API 21) |
| `duplicateItem(id, as?)` | adds a copy of an item ([`duplicateItem`](#duplicateitem), API 21) |
| `setItemVisible(id, visible)` | shows / hides an item |
| `closePane(pane)` | closes one pane of a split view ([`closePane`](#closepane), API 4) |
| `setItemPanes(id, panes)` | which panes of a split view an item is in ([`setItemPanes`](#setitempanes), API 3) |
| `setItemLabel(id, label)` | renames an item |
| `addLight(id, light?)`, `setLight(id, params)` | add a point light, change its parameters (API 2) |
| `addEnvironment(id, environment?)`, `setEnvironment(id, params)` | add an environment map, change it ([`addEnvironment`](#addenvironment), API 3) |
| `addPrimitive(id, shape, primitive?)` | add a plane, box, sphere, cylinder or cone ([`addPrimitive`](#addprimitive), API 7) |
| `addLightString(id, string?)`, `setLightString(id, params)` | add a string of lights, change it ([`addLightString`](#addlightstring), API 12) |
| `addText(id, text, params?)`, `setText(id, params)` | add a text label, change it ([`addText`](#addtext), API 14) |
| `addCamera(id, camera?)`, `setCamera(id, params)` | keep a shot as a camera, change it ([`addCamera`](#addcamera), API 17) |
| `addSection(id, section?)`, `setSection(id, params)` | cut the scene open with a box or a plane, change it ([`addSection`](#addsection), API 23) |
| `lookThrough(camera \| null)` | look through a camera, or no longer ([`lookThrough`](#lookthrough), API 17) |
| `setMaterial(id, params)` | change an item's material: a splat's (`wrap`, `relight`; API 2; more in API 9), a primitive's (API 7) or a mesh's (API 9) |
| `setAppearance(id, params)` | change how an item is drawn: points, frustums, tracks ([`setAppearance`](#setappearance), API 3) |
| `setValues(id, url, name?)` | give an item values to be coloured by, from an `.npy` or `.npz`; `null` takes them away ([`setValues`](#setvalues), API 23) |
| `setHead(id, params)` | shape and pose a GNM head ([`setHead`](#sethead), API 8) |
| `setBody(id, params)` | shape and pose a GNM body ([`setBody`](#setbody), API 10) |
| `setClip(id, clip)` | put another of a glTF's animations on its timeline ([`setClip`](#setclip), API 8) |
| `setFacing(id, facing)` | have a picture or a video face the camera ([`setFacing`](#setfacing), API 16) |
| `selectItem(id \| ids \| null)` | selects an item, several, or nothing |
| `setFrame(id, frame)` | shows a sequence's frame |
| `setPlaying(id, playing)` | plays / pauses a sequence |
| `setPhysicsMode(id, mode)` | an item's part in the physics |
| `setPhysics(id, params)` | an item's `strength`, `shatterSpeed`, `shape` ([`setPhysics`](#setphysics), API 3) |
| `physics(action, options?)` | `"play"` \| `"pause"` \| `"restoreAll"`; with `{ id, height? }` (API 3), one item's: `"reset"`, `"drop"`, `"shatter"`, ... ([`physics`](#physics)); `{ clickMode }` |
| `setTimeline(timeline \| null)` | give the scene a timeline, or none ([`setTimeline`](#settimeline), API 12) |
| `timeline(action?, time?, view?)` | `"play"` or `"pause"` it, go to a time in it, free the view from its camera or go back to it ([`timeline`](#timeline), API 12; `view`: API 13) |
| `getState() → Promise<ViewerSnapshot>` | the viewer's state |
| `step(label, messages, undo)` | sends messages as one step that a person can undo ([`step`](#step), API 22) |
| `getReport(ids?) → Promise<ItemReport[]>` | what is in the items, and what is wrong with them ([`getReport`](#getreport), API 22) |
| `capture(options?) → Promise<dataURL>` | a PNG of the view, or of a camera; `{ scale?, transparent?, camera?, width?, height?, pane? }` ([`capture`](#capture)) |
| `renderVideo(id, options?, onProgress?) → Promise<{ data, extension }>` | a video through a reconstruction's cameras ([`renderVideo`](#rendervideo)); `onProgress(frame, frames)` (API 3) |
| `renderTimeline(options?, onProgress?) → Promise<{ data, extension }>` | the timeline as a video ([`renderTimeline`](#rendertimeline), API 12) |
| `cancelVideo()` | stops it: the promise rejects (API 3) |
| `exportManifest() → Promise<manifest>` | the scene as a manifest, ready to save as JSON (API 3) |
| `exportScene() → Promise<{ archive, missing }>` | the scene with a copy of its files: `archive`, a `.zip` as a `Blob` ([`exportManifest`](#exportmanifest) with `files`, API 20) |
| `openScene(scene, options?) → Promise<{ missing }>` | opens a scene in place of the one there: the URL of a `scene.json` or a `.zip`, or a manifest; `{ name?, add? }` ([`openScene`](#openscene), API 20) |
| `openFiles(files, options?) → Promise<{ missing }>` | opens files the page has, such as a file input's, as if dropped on the viewer; `{ add? }` ([`openFiles`](#openfiles), API 25) |
| `on(type, listener) → unsubscribe` | listens for an [event](#events-and-replies) |
| `send(message)` | sends any message as it is |
| `ready() → Promise<this>` | resolves once the viewer is ready (`mount` already waits for it) |
| `destroy()` | removes the iframe; what is pending, and anything asked later, rejects |
| `version`, `apiVersion` | 3DView's version and the API's, from `ready` |
| `iframe` | the iframe element |

## Configuration

The `ViewerConfig` object: in `window.__viewerHost.config`, the `config` URL parameter, the
SDK's `config` option, or a `configure` message at any time. Every field is optional. A
field left out keeps its value; at startup that is the preset's, else the full UI. Groups
(`show`, `camera`, `physics`, `ui`, `interaction`) merge field by field. A number outside
its range is brought to the nearest end of it.

| Field | Type | Default | |
|-------|------|---------|-|
| `preset` | `"full"` \| `"presentation"` | `"full"` | applied first, then the other fields. `full`: every panel and control, as in VS Code. `presentation`: a showcase: only the Scene panel, no footer, no timeline bar; selecting, editing and physics off; grid, axes and box hidden |
| `theme` | `"light"` \| `"dark"` \| `"dim"` | `"dark"` | the UI's and viewport's colours |
| `background` | CSS colour \| `null` | `null` | the viewport's background; `null` = the theme's |
| `show` | `{ grid, axes, box, points, frustums, images, shaded, wireframe, studio, lightMarkers, skybox }`, each boolean | the helpers and contents on (`grid`, `axes`, `box`, `points`, `frustums`, `images`); `wireframe` and the lighting switches off (`shaded`, `studio`, `lightMarkers`, `skybox`) | helpers and display switches. Lights, the environment and shadows show only with `shaded` on |
| `ambient` | number | `0.6` | scene-wide ambient lighting strength (mesh environment intensity & material splat ambient) |
| `toneMapping` | `"none"` \| `"aces"` \| `"agx"` \| `"neutral"` (the last two: API 18) | `"none"` | scene-wide tone mapping, applied to all that is drawn |
| `exposure` | `-10` – `10` | `0` | API 18. How much brighter the whole picture is, in stops: `1` twice as bright, `-1` half. 3D Gaussians have their light baked in: they too only get brighter or darker |
| `environment` | `"room"` \| `"studio"` \| `"outdoor"` \| `"sunset"` \| `.hdr`/`.exr` URL | `"room"` | the environment map in use: a built-in preset or an equirectangular file (relative URLs in manifests resolve against the manifest URL). The short form of an [environment item](#addenvironment): it changes the one in use, or adds one with the id `environment` |
| `envRotation` | number (`0`–`360` degrees) | `0` | its turn about the vertical axis |
| `split` | number (`1`–`4`) | `1` | splits the view into that many panes under one camera: columns for 2 and 3 (rows where the view is taller than wide), 2 x 2 for 4. Every item is in all of them until [`setItemPanes`](#setitempanes); everything else in this table holds for all of them (API 3) |
| `splitMode` | `"panes"` \| `"slices"` | `"panes"` | what each pane of a split shows: the whole view, smaller, or its own part of one view over the window, so that an item runs on across the lines (API 5) |
| `splitAt` | number[] | even | with `slices`, where the lines between them lie, as shares (0 to 1) of the view: one for 2, two for 3, and for 4 the upright one, then the level one. A person can drag them. Even again when `split` changes, or with `[]` (API 5) |
| `upright` | boolean | `true` | show +y up (the scene turned 180° about x) or the raw COLMAP frame |
| `splatMode` | `"splatting"` \| `"ellipsoids"` \| `"points"` | `"splatting"` | how Gaussian splats are drawn |
| `playbackFps` | number (`1`–`60`) | `10` | playback frame rate for temporal sequences |
| `playbackMode` | `"loop"` \| `"bounce"` | `"loop"` | wrap back to frame 0 (`loop`) or ping-pong (`bounce`) |
| `linkTimelines` | boolean | `false` | every sequence plays, pauses and scrubs with the others, on the same frame; a shorter one stays on its last until the longest wraps (API 3) |
| `interpolate` | boolean | `false` | playback draws between frames what can be drawn there: a glTF's animation, a GNM head's or body's; sequences of files still step (API 8) |
| `adaptivePointSize` | boolean | `true` | captures and videos size points by the cloud's own spacing, so that it fills in at their resolution (API 3) |
| `camera.fov` | number (`5`–`150`) | `60` | vertical field of view, in degrees (API 3) |
| `camera.roll` | number (`-180`–`180`) | `0` | tilt about the viewing direction, in degrees (API 3) |
| `camera.projection` | `"perspective"` \| `"orthographic"` | `"perspective"` | the projection (API 3) |
| `physics.gravity` | number (`0`–`100`) | `9.81` | gravity, in m/s² (API 3) |
| `physics.unit` | number (`0.001`–`1000`) | `1` | metres per scene unit. A new value puts every object back at rest (API 3) |
| `physics.floor` | boolean | `true` | a floor at the scene's bottom (API 3) |
| `physics.speed` | number (`0.01`–`10`) | `1` | simulated seconds per real second (API 3) |
| `physics.follow` | boolean | `true` | the camera follows the object last acted on (API 3) |
| `ui.panels` | `("scene" \| "display" \| "split" \| "physics" \| "capture")[]` \| `false` | all five | the icon rail's panels, in order; `false`: no rail, no panels. `split` is API 5; a list without it has the split switch in `display` |
| `ui.open` | panel name \| `null` | `"scene"` | the panel to open now (`null`: rail only). Opens once; the person may close it |
| `ui.footer` | boolean | `true` | the footer under the panels (frame rate, backend, version, help, theme) |
| `ui.fps` | boolean | `true` | the frame rate in the footer |
| `ui.themeSwitcher` | boolean | `true` | the theme switcher in the footer |
| `ui.help` | boolean | `true` | the "?" shortcuts overlay |
| `ui.keyboard` | boolean | `true` | keyboard shortcuts; off, keys do nothing in the viewer |
| `ui.legend` | boolean | `true` | API 23. In each pane, what the [colours by data](#setappearance) in it stand for; never in a capture or a video |
| `ui.paneLabels` | boolean | `true` | the number in each pane of a split view (API 3); where the `split` or `display` panel is offered, with a button that closes the pane (2.7) |
| `ui.timeline` | boolean \| `"hidden"` | `true` | the bar at the bottom of the view that plays and scrubs the scene's [timeline](#the-scenes-timeline), while it has one, with a button on the rail that shows and hides it. With `interaction.edit` it unfolds into an editor, and the button is there without a timeline too, to begin one. `"hidden"`: until that button is pressed; `false`: neither bar nor button (API 12, experimental) |
| `ui.simulation` | boolean \| `"hidden"` | `true` | the simulation's playback bar, in the same way, while an item is in the [physics](#physics) and `interaction.physics` is on (API 12) |
| `interaction.select` | boolean | `true` | a click selects an item (in the view or the Scene list) and opens its Inspector |
| `interaction.edit` | boolean | `true` | the scene can be changed: gizmo, placement fields, rename, remove, "+" add menu, file drops |
| `interaction.physics` | boolean | `true` | physics: the Physics panel, the playback bar, Shoot / Blast, an item's physics mode |

`interaction` limits what the **person** may do, not the page: `selectItem`, `setPhysicsMode` and
the other messages work whatever it says. `getState().config` gives back the configuration in
force with every field filled (but `ui.open`). A `configure` with it restores that look.

## Messages

Page → viewer. Post each message to the viewer's window: `iframe.contentWindow.postMessage(msg, "*")`,
or `window.postMessage(msg, "*")` in the bundle's own page. A message about an unknown id is ignored.
One about an item still loading waits for it (from API 3 on; before, a model or a sequence being
fetched missed it), so a page can add an item and place it in one go.

### Adding items

Each message that adds an item (`addLight`, `addEnvironment` and `addPrimitive` too) can have `panes` (API 3): the panes
of a split view it starts in, as [`setItemPanes`](#setitempanes) takes them.

#### `addAsset`

```json
{ "type": "addAsset", "id": "mug", "label": "Mug", "asset": { "uri": "https://x.org/mug.glb", "name": "mug.glb" } }
```

One file. `asset.name` picks the loader by its extension. Answered by `itemAdded`, then
`itemLoaded` or `itemFailed`.

#### `loadColmap`

```json
{ "type": "loadColmap", "id": "desk", "label": "desk", "format": "bin",
  "urls": { "cameras": "https://x.org/desk/sparse/0/cameras.bin",
            "images": "https://x.org/desk/sparse/0/images.bin",
            "points3d": "https://x.org/desk/sparse/0/points3D.bin" },
  "imageBaseUrl": "https://x.org/desk/images/" }
```

A COLMAP model, fetched and parsed by the viewer. Optional fields:
- `imageBaseUrl`: the photos' folder. A photo is fetched as `imageBaseUrl` + its name in the model.
- `imageUrls`: a map from a photo's name to its URL, which wins over `imageBaseUrl`.
- `source`: the text shown when hovering the item's row.

A failed fetch is answered by `itemFailed`.

#### `addReconstruction`

```json
{ "type": "addReconstruction", "id": "desk", "label": "desk", "data": { "...": "a parsed ModelData" } }
```

A model the host parsed itself (the VS Code extension does), with an optional `source` tooltip. Pages want `loadColmap`.

#### `addGroup`

```json
{ "type": "addGroup", "id": "run", "label": "run", "grouping": "temporal",
  "members": [ { "type": "addAsset", "id": "run/0", "label": "000.ply", "asset": { "uri": "https://x.org/run/000.ply", "name": "000.ply" } },
               { "type": "addAsset", "id": "run/1", "label": "001.ply", "asset": { "uri": "https://x.org/run/001.ply", "name": "001.ply" } } ] }
```

Several items added together. The members are `addAsset`, `loadColmap` or `addReconstruction`
messages, put in natural order by label.
- `"grouping": "temporal"`: one item with a timeline, answered under the group's `id`.
- `"separate"`: each member is its own item.
- Left out: the viewer asks the person.

### Changing items

#### `removeItem`

```json
{ "type": "removeItem", "id": "mug" }
```

Answered by `removed`. An item still loading is removed too: it never appears. What is [attached](#attached-items-and-groups)
to it stays where it is; `"withChildren": true` (API 19) removes that too, with a `removed` for each.
`"replaced": true` (API 22) says that you add another item of that id next, in its place: the selection, the view, what is attached
to it and what looks at it stay.

#### `step`

API 22. Several messages at once, as one step that a person can undo.

```json
{ "type": "step", "label": "Arrange",
  "messages": [{ "type": "setItemVisible", "id": "mug", "visible": false }, { "type": "removeItem", "id": "lamp" }],
  "undo": [{ "type": "addLight", "id": "lamp", "kind": "point", "position": [0, -2, 0] }, { "type": "setItemVisible", "id": "mug", "visible": true }] }
```

`messages` are handled in their order, as if sent one by one. **Ctrl+Z** then sends `undo`, which is yours to give: what puts back
what `messages` change. **Ctrl+Shift+Z** sends `messages` again. What the person did before can still be undone after it, also
to an item that the step removed. The messages of a page without `step` are no step: undo passes over them.

#### `setParent`

API 19. Attach an item to [another](#attached-items-and-groups), or with `null` to none.

```json
{ "type": "setParent", "id": "camera-1", "parent": "car" }
```

| Field | Default | |
|-------|---------|-|
| `parent` | | the `id` of the item to go along with, or `null` |
| `keepPlace` | `true` | the item stays where it is, and its placement becomes the one in the other's frame that is there. `false`: its placement stays the same numbers, which now count in that frame |

It waits for both items to load, and joins the other where that was when you asked. The keys that a timeline has for the item are not changed: they count in the new frame. It
does nothing where the item cannot be attached to that one.

#### `groupItems`

API 19. Add a group, at the origin of the scene, and attach `items` to it, which stay where they are.

```json
{ "type": "groupItems", "id": "table", "label": "Table", "items": ["mug", "plate"] }
```

`itemAdded` and `itemLoaded` come at once. Both `label` and `items` are optional. A group of that `id` that is there already takes the items in.
[`setTransform`](#settransform) places, turns and scales it, with all in it; an uneven scale is made even. A group is no part of the scene's
extent, but what is in it is, and its `bounds` are the box of that.

#### `duplicateItem`

API 21. Add a copy of an item, with what is [attached](#attached-items-and-groups) to it, its look, its physics and the keys that the
[timeline](#the-scenes-timeline) has for it.

```json
{ "type": "duplicateItem", "id": "mug", "as": "mug-left" }
```

The copy is beside the item, by its width along the scene's x axis: [`setTransform`](#settransform) puts it elsewhere. `as` is its `id`;
left out, or where that is taken, it gets a free one, which `itemAdded` tells. Its label counts on ("Mug 2"). The files are loaded again. It
waits for the item to load, and does nothing for an environment.

#### `orderItem`

API 21. Put an item elsewhere in the Scene list, which is also the order that a scene is saved in.

```json
{ "type": "orderItem", "id": "mug", "before": "table" }
```

It goes right before the item `before`, or with `null` to the end; where there is no such item, nothing changes. This is among the items that are
[attached](#attached-items-and-groups) to the same one; [`setParent`](#setparent) attaches it to another.

#### `setItemVisible`

```json
{ "type": "setItemVisible", "id": "mug", "visible": false }
```

A hidden physics item also leaves the simulation.

#### `setItemPanes`

API 3. Which panes of a split view ([`configure`](#configure)'s `split`) an item is in. To compare two
reconstructions side by side, see the [recipe](#two-versions-side-by-side).

```json
{ "type": "setItemPanes", "id": "ours", "panes": [1] }
```

`panes` are numbers from 1 to 4, in reading order. An item is in all of them until told otherwise, so in
the panes a larger `split` adds too; with an empty list it is in none. Panes beyond the `split` are kept
for when there are that many; without a split, everything shows in the one view.

A light lights the panes it is in, and what is in a pane casts its shadows there. A pane has one
[environment](#addenvironment): an environment item replaces the one each of its panes has, and one
replaced everywhere, or given no pane, is out of use (`visible: false`). A pane left with none has the
built-in `room`. Each pane simulates its own copy of the
physics (API 4; before, one world for all): a click shoots or blasts in the pane it is in, while the
[`physics`](#physics) actions act in every pane that shows the item.

#### `closePane`

```json
{ "type": "closePane", "pane": 2 }
```

API 4. Close one pane of a split view, by number. The panes after it move up by one, each with what it
shows. With one pane left, the view is what that pane showed: the items that were not in it are hidden
(`visible: false`). To add a pane, raise [`configure`](#configure)'s `split`.

#### `setItemLabel`

```json
{ "type": "setItemLabel", "id": "mug", "label": "The mug" }
```

The item's name in the Scene list. A [text](#addtext)'s is what it says.

#### `addLight`

API 2. A scene light (`"point"` or `"directional"` sun), as a scene item: placed by `setTransform`
(or its gizmo), hidden, renamed and removed like any other. Lights shade meshes, splat ellipsoids,
and splats whose file carries a material: a PLY that declares `roughness` or `metallic` per
Gaussian, beside its normal `nx ny nz` (in `"splatting"` mode), and optionally a subsurface weight
`sss` (0 to 1: a warm glow that wraps past the shadow line, as in marble, wax or skin; none on
metals). Material splats take their file colours as albedo, shaded by their normal, roughness and
metallic (GGX), per Gaussian; the built-in Studio lights (`show.studio`) illuminate meshes and
material splats alike, and scene light items add on top. Up to four lights shine at once. Lighting is
off by default: send `configure` with `"show": { "shaded": true }` for lights to have an effect.

```json
{ "type": "addLight", "id": "key", "label": "Key", "position": [-0.2, -0.1, -0.5],
  "color": "#ffc98b", "intensity": 1.3 }
```

| Field | Default | |
|-------|---------|-|
| `kind` | `"point"` | `"point"` (omnidirectional bulb), `"directional"` (sun light with parallel rays steered by rotation) or, from API 6, `"spot"` (a cone of light from its position, aimed by rotation) |
| `position` | above the scene, toward the camera | in the scene's frame |
| `rotation` | aimed at scene center (sun, spot) / `[0,0,0]` | Euler XYZ degrees in the scene's frame (for `"directional"` and `"spot"` lights: they shine along their local +Z) |
| `color` | `"#ffffff"` | any CSS colour |
| `intensity` | `3` | how much light it casts on the scene's centre, whatever the scene's units |
| `castShadow` | `false` | whether the light casts shadows: from and onto meshes and splats (plain 3DGS gets them on its baked colours). See-through materials cast none; stray floaters in a capture do cast. A `"point"` light casts from API 6 on (before, only a `"directional"` one did) |
| `angle` | `30` | a `"spot"` light's cone: half its opening, in degrees (1–89). API 6 |
| `penumbra` | `0.2` | a `"spot"` light's edge: the share of the cone over which it fades out (0–1). API 6 |
| `shadowSoftness` | `0` | how soft its shadows' edges are (0–1; 0 as sharp as the shadow map allows). API 6 |

A person adds one from the Scene panel's "+" menu (**Point light**, **Sun light** or **Spot light**),
edits it in its Inspector, rotates a sun or spot light with **R**, and holds **L** to move a light
with the pointer (a sun or spot aimed toward the scene center).

#### `setLight`

API 2. Change a light's parameters: the fields given merge in. Not a light: ignored.

```json
{ "type": "setLight", "id": "key", "intensity": 2 }
```

#### `addPrimitive`

API 7. A geometric primitive, as a scene item (`type` `"mesh"`): a `"plane"`, `"box"`, `"sphere"`,
`"cylinder"` or `"cone"`, one unit across. [`setTransform`](#settransform) sizes it (its scale), places and
turns it, as for any item; until one does, a plane lies under the scene's content, as wide as it, and any
other shape stands on that plane at the content's centre, a quarter of its radius in size (in an empty
scene: at the origin, one unit). A plane faces up and is seen from both sides. `itemAdded` and
`itemLoaded` come at once: there is no file.

```json
{ "type": "addPrimitive", "id": "floor", "label": "Floor", "shape": "plane", "shadowOnly": true }
```

`shape` is fixed; `label` is optional. Its material fields are those of [`setMaterial`](#setmaterial),
which changes them: `color`, `roughness`, `metalness`, `opacity`, and `shadowOnly`, which makes it a shadow catcher,
drawing nothing but the shadows cast onto it (at `shadowStrength`) while it still hides what is behind it,
as a floor would: the way to ground a capture with no floor of its own. Lit like any mesh: with
`"show": { "shaded": true }`, and shadows from a light with `castShadow`. A primitive takes part in the
[physics](#physics) as a mesh does.

A person adds one from the Scene panel's "+" menu (**Plane**, **Box**, **Sphere**, **Cylinder**,
**Cone**), sizes it with **S**, and edits its material in its Inspector.

#### `addLightString`

API 12, experimental. A string of lights, as a scene item (`type` `"lightString"`): bulbs in soft halos along a
path, on a wire. The bulbs glow whatever the scene's lighting is, and **light nothing themselves**: up to four
lights shine at once, so add a [light](#addlight) or two where the string should light the scene.

```json
{ "type": "addLightString", "id": "garland", "label": "Garland", "count": 200,
  "points": [[-1, -1, 0], [0, -0.7, 0], [1, -1, 0]], "colors": ["#ffc46b", "#ff5a4a", "#6aa8ff"] }
```

| Field | Default | |
|-------|---------|-|
| `points` | a coil up a cone, one unit in size | the path: two points or more, in the item's frame; the string runs smoothly through them |
| `count` | `120` | bulbs, evenly along the path (up to 5000) |
| `size` | `null` | a bulb's diameter, in the item's units; `null`: by the path's size |
| `colors` | `["#ffc46b"]` | CSS colours the bulbs take in turn |
| `intensity` | `1` | how strongly they glow (0–20) |
| `glow` | `6` | a halo's diameter, in bulbs' (0–50; `0`: none) |
| `wire` | `"#16301c"` | the wire's CSS colour; `null`: no wire |
| `reveal` | `1` | the share of the bulbs that is lit, from the first (0–1) |
| `shift` | `0` | how many bulbs along the colours have moved |

With `points` the item stands at the origin; without, it is placed as a [primitive](#addprimitive) is.
[`setTransform`](#settransform) moves it either way. `itemAdded` and `itemLoaded` come at once. Its `intensity`,
`color`, `reveal` and `shift` can be [animated](#settimeline), its bulbs one after the other.

A person adds one from the Scene panel's "+" menu (**String of lights**) and edits it in its Inspector.

#### `setLightString`

API 12, experimental. Change a string of lights: the fields given merge in. Not one: ignored.

```json
{ "type": "setLightString", "id": "garland", "intensity": 0.6, "glow": 8 }
```

#### `addText`

API 14. A text label in the scene, as a scene item (`type` `"text"`): it stands upright, faces the view, and keeps
its size on screen. It is drawn in the scene, so captures and videos have it.

```json
{ "type": "addText", "id": "name", "text": "Mug", "item": "mug", "size": 28 }
```

| Field | Default | |
|-------|---------|-|
| `text` | `"Text 1"`, ... | what it says, over several lines with `\n`. It is the item's `label` too |
| `size` | `20` | the height of its letters in pixels of the view (4–400); in a capture or a video, the same share of the picture |
| `color` | `"#ffffff"` | any CSS colour. An outline, dark or light, keeps it readable on anything |
| `item` | `null` | the `id` of the item it belongs to: it is placed in that item's own frame and follows it, by hand, [timeline](#settimeline) or [physics](#physics); shows only where and while that one does; and is removed with it. `null`: it is placed in the scene. An environment or another text cannot have one. [`setParent`](#setparent) changes it too (API 19) |
| `occluded` | `false` | meshes, points and lines in front of it hide it. Splats never do. `false`: it is drawn over everything |
| `position` | just above the item, or the scene | its middle, in the frame of its `item`, or in the [scene's](#the-scenes-frame) |

`itemAdded` and `itemLoaded` come at once. [`setTransform`](#settransform) moves it, in the same frame; a rotation or
a scale changes nothing. Its `position`, `orbit` and `visible` can be [animated](#settimeline). While content is loading, one without a `position` waits for it. A text is no part of the
scene's extent: the view is not fitted to it.

To name the panes of a [split view](#configuration), give each text the `panes` it is for.

A person adds one from the Scene panel's "+" menu (**Text**), on the selected item if there is one.

#### `setText`

API 14. Change a text: the fields of [`addText`](#addtext) given merge in, but for `position`, which is `setTransform`'s. With
another `item`, its place counts in that one's frame. Not a text: ignored.

```json
{ "type": "setText", "id": "name", "text": "The mug", "color": "#ffd24a" }
```

#### `addCamera`

API 17. Keep a shot with the scene, as a scene item (`type` `"camera"`): where it is taken from, its lens, and the size of
its picture. The view shows a marker of it, which captures and videos leave out.

```json
{ "type": "addCamera", "id": "front", "label": "Front", "position": [0, -1, -4], "target": [0, 0, 0], "fov": 40 }
```

| Field | Default | |
|-------|---------|-|
| `position`, `target` | the current view | where it is and what it looks at, in the [scene's frame](#the-scenes-frame). Without a `position` it is the current view, its lens included; with a `position` alone it looks at the middle of the scene |
| `photo` | | `{ "item": "garden", "image": "DSC07956.JPG" }`: a copy of that photo of a reconstruction, to move or to give another lens ([to look through it](#lookthrough) or [take a picture](#capture) needs none): its place, field of view and size. Waits for the reconstruction. Lens distortion, a principal point off the middle and different `fx` and `fy` are left out |
| `projection` | `"perspective"` | or `"orthographic"` |
| `fov` | `60` | the vertical field of view of its picture, in degrees (1–150; perspective) |
| `orthoHeight` | what the lens sees at `focus` | how much of the scene its picture shows from top to bottom, in scene units (orthographic) |
| `size` | `[1920, 1080]` | its picture's width and height, in pixels (1–16384 each) |
| `focus` | the distance to `target` | how far away is what it is about, in scene units |
| `blur` | `0` | API 18. How blurred is what is nearer or farther than `focus`: how wide a far-off point of light is in the picture, as a share of its height (0–0.2; perspective). `0`: all of it is sharp; `0.02` is strong |
| `lookAt` | `null` | API 18. What it keeps looking at, however either of them moves: `[x, y, z]` in the scene's frame, or `{ item }`, the middle of that item (of all its frames; without a size, where it is). Its picture is then upright, and its own rotation does not count, but is what `getState` gives as `matrix`. An item that is not there (yet) counts as `null`. Back to `null`, or once the item is removed, it stays turned as it is |
| `autofocus` | see right | API 18. Whether what it looks at is sharp: `focus` then follows the distance to it, and `getState`'s `focus` is the one set before. `true` once `lookAt` is given, until `focus` is |

`itemAdded` and `itemLoaded` come at once. [`setTransform`](#settransform) moves it: its frame is a COLMAP camera's,
which looks along its +z with y down; a scale changes nothing. Its `position` and `rotation` can be
[animated](#settimeline). A camera is no part of the scene's extent: the view is not fitted to it.

A person adds one from the Scene panel's "+" menu (**Camera**), as the view is then, or from a photo's popup (**Add as a camera**).

#### `setCamera`

API 17. Change a camera: the fields of [`addCamera`](#addcamera) given merge in, but for `position` and `target`, which are
`setTransform`'s. Not a camera: ignored.

```json
{ "type": "setCamera", "id": "front", "size": [2000, 3000] }
```

#### `addSection`

API 23. Cut the scene open: a scene item (`type` `"section"`), a box or a plane, with nothing drawn on one side of it. What it
hides is still there, for the physics, the scene's extent and its files.

```json
{ "type": "addSection", "id": "cutaway", "shape": "plane", "items": ["house"] }
{ "type": "setTransform", "id": "cutaway", "matrix": [1,0,0,0, 0,1,0,-1.5, 0,0,1,0, 0,0,0,1] }
```

| Field | Default | |
|-------|---------|-|
| `shape` | `"box"` | or `"plane"`, which has no end |
| `hide` | `"outside"` | the side that is not drawn. A box: `"outside"` leaves what is in it, `"inside"` cuts a hole. A plane: its inside is where its y axis points, which is below it (the [scene's](#the-scenes-frame) y points down), so `"outside"` takes away what is above |
| `items` | `null` | the ids of the items it cuts, a [group](#attached-items-and-groups)'s for all in it; `null`: every item |

`itemAdded` and `itemLoaded` come at once. [`setTransform`](#settransform) places it: a box is one unit wide about its place, so
its scale is its size; a plane goes through its place, across its y axis. Until then it is about the scene's middle, three
quarters as large as the scene. `position`, `rotation`, `scale` and `visible` can be [animated](#settimeline): a section that moves
through a scene uncovers it. It is no part of the scene's extent, and captures and videos leave its marker out.

- Meshes, tracks and points of a reconstruction or cloud are cut, their shadows too. A Gaussian splat and a point go whole, by
  their middle.
- Not cut: cameras' frustums, lights, strings of lights, texts.
- At most 4 cut at a time, in the order of the items; several take away what any of them does. In a split view a section cuts in
  its own [panes](#setitempanes).

A person adds one from the Scene panel's "+" menu (**Section**); *Fit* in its Inspector makes it as large as what it cuts.

#### `setSection`

API 23. Change a section: the fields of [`addSection`](#addsection) given merge in. Not a section: ignored.

```json
{ "type": "setSection", "id": "cutaway", "hide": "inside" }
```

#### `lookThrough`

API 17. Look through a [camera](#addcamera), at what its picture shows: that is framed, whole, and the rest of the view is dimmed.

```json
{ "type": "lookThrough", "camera": "front" }
{ "type": "lookThrough", "camera": { "item": "garden", "image": "DSC07956.JPG" } }
```

The `id` of a camera, or a photo of a reconstruction, by its image's name in the model: that is a camera too, at the photo's place, with
its field of view and size. [`capture`](#capture) and [`renderTimeline`](#rendertimeline) take either as well.

The view follows the camera, also where the [timeline](#the-scenes-timeline) moves it, and rather than the timeline's own camera.
When a person turns the view it goes free: the camera stays where it is, and the frame, with buttons to
move the camera to this view (not a photo's), to go back to it, and to close the frame. `camera` `null` goes back to the view from before, as do
[`setView`](#setview), [`resetView`](#resetview) and a [configuration](#configuration)'s `camera`. An unknown one is ignored.
A person does it with the camera's button in the Scene panel, a click on a photo's frustum, or **0**.

#### `addEnvironment`

```json
{ "type": "addEnvironment", "id": "sky", "label": "Evening sky", "source": "https://x.org/evening.hdr", "rotation": 90 }
```

API 3. An environment map, as a scene item: what meshes and material splats reflect (with
`show.shaded`), and the backdrop (with `show.skybox`; a pane
without one keeps the plain background). One is in use at a time
(one in each pane of a [split view](#setitempanes)): adding one puts it in use, and so does showing it
(`setItemVisible`), which hides the others. With none in use, the
built-in `room` lights the scene. It has no place in the scene: `setTransform` does nothing to it.

| Field | Default | |
|-------|---------|-|
| `source` | `"studio"` | `"room"`, `"studio"`, `"outdoor"`, `"sunset"`, or the URL of an equirectangular `.hdr` / `.exr` file |
| `name` | from the URL | the file's name, where the URL does not tell it (a `blob:` URL) |
| `rotation` | `0` | turn about the vertical axis, in degrees |

`itemLoaded` comes once it lights the scene; until then, the scene has the `room`. If it
cannot be loaded, `itemFailed` comes and the one it replaced is in use again. `label` is optional.

[`configure`](#configure)'s `environment` and `envRotation` are its short form. They change the one in
use (in the first pane), or add one with the id `environment`, which `"room"` with no rotation removes again.
For that one, no `itemAdded`, `itemLoaded`, `itemFailed` or `removed` is sent: the page did not add an item.

#### `setEnvironment`

```json
{ "type": "setEnvironment", "id": "sky", "rotation": 180 }
```

API 3. Change an environment: the `source`, `name` and `rotation` given merge in. A new file replaces the
old one once it is loaded; if it cannot be, the old one stays. Not an environment: ignored.

#### `setMaterial`

API 2. Change the material of a splat item, a primitive (API 7), or a loaded mesh, GNM head (API 9) or GNM body (API 10): the
fields given merge in, and each applies to the items it names. Non-asset or unknown ids are ignored; may
arrive while the asset is still loading.

On a mesh, `color`, `roughness` and `metalness` replace the file's own values in every material it has, and
its textures still apply on top: a colour tints the colour texture, the other two scale theirs. `null` gives
the file's own value back. A sequence's frames share one material. `color` shows whether or not the scene is
shaded; roughness and metalness show only with `show.shaded`.

On splats, `roughness` and `metalness` (API 9) are a relit 3DGS item's own values, and scale the per-Gaussian
ones of a material PLY, so there they can only lower them. They show in the `splatting` render mode.

```json
{ "type": "setMaterial", "id": "marble", "wrap": 0.42 }
{ "type": "setMaterial", "id": "mug", "color": "#d4a73a", "roughness": 0.3, "metalness": 1, "textures": false }
```

| Field | Default | |
|-------|---------|-|
| `wrap` | `0` | how far diffuse light wraps past the shadow line, softening it as in a translucent material (about `0.4` for marble, wax, skin) |
| `relight` | `false` | opt-in relighting for a plain 3DGS item using each Gaussian's thinnest axis as its surface normal (file colour as albedo); ignored on native material PLYs (always lit) |
| `color` | `"#cccccc"`; a mesh: `null` | any CSS colour, of a primitive (API 7) or a mesh (API 9) |
| `roughness` | `0.5`; others: `null` | `0` (mirror) to `1` (matte), of a primitive (API 7), a mesh or a lit splat (API 9). `null`: the file's own; `1` on a relit 3DGS item |
| `metalness` | `0`; others: `null` | `0` to `1`, of a primitive (API 7), a mesh or a lit splat (API 9). `null`: the file's own; `0` on a relit 3DGS item |
| `opacity` | `1` | how opaque a primitive or a mesh is, `0` to `1`, times its file's own opacity. Below 1 what is behind it shows, splats too; it casts no shadow, and is drawn over splats that are in front of it. API 15 |
| `textures` | `true` | draw a mesh with its textures; `false` takes all of them off, bumps and glow included (and cut-outs: a leaf becomes its card), leaving the bare shape. API 9 |
| `shadowOnly` | `false` | a primitive as a shadow catcher: only the shadows on it are drawn (it still hides what is behind it); its colour, roughness and metalness wait meanwhile. API 7 |
| `shadowStrength` | `0.5` | how dark a shadow catcher's shadows are: their opacity, `0` to `1`. API 7 |

#### `setAppearance`

API 3. Change how one item is drawn: the fields given merge in. A field applies to the items that have
such content and is ignored on the others. A sequence's frames share one appearance. It may be sent right
after the message that adds the item. `getState` gives the fields that apply in `items[].appearance`.

```json
{ "type": "setAppearance", "id": "tracks", "trackTrail": 12, "trackOpacity": 0.5 }
```

| Field | Range | Default | |
|-------|-------|---------|-|
| `pointSize` | `0.1`–`50` | `1.5` | size of points, in screen pixels: a reconstruction's, a point cloud's, and splats drawn as points |
| `frustumScale` | from `0`, or `null` | `null` | how far a reconstruction's camera frustums reach, in its own units; `null`: measured from what its cameras see |
| `frustumLineWidth` | `0.5`–`20` | `3` | width of the frustums' lines, in screen pixels |
| `frustumColor` | CSS colour | `"#6c8ebf"` | colour of the frustums' lines |
| `trackTrail` | from `2`, or `null` | `null` | length of the point tracks' trails, in time steps; `null`: all of them |
| `trackOpacity` | `0`–`1` | `1` | the tracks' opacity |
| `trackDensity` | `0.01`–`1` | `1` | the fraction of the tracks drawn |
| `trackLineWidth` | `0.5`–`20` | `3` | width of the tracks' lines, in screen pixels |
| `trackSmoothing` | `0`–`50` | `0.5` | smoothing of the tracks along time, in steps; `0`: as they are in the file |
| `colorBy` | see below, or `null` | `null` | API 23. What the item is coloured by, instead of its own colours |
| `colorMap` | `"viridis"`, `"inferno"`, `"gray"`, `"diverging"`, `"classes"` | `"viridis"` | API 23. All but `"normal"`: in which colours, from the lowest value to the highest; `"diverging"` is blue, white, red. `"classes"`: for whole numbers, a colour for each, the same in every file |
| `colorRange` | `[from, to]`, `"shared"`, or `null` | `null` | API 23. The values of the first colour and the last (depth and height: in scene units); `null`: measured, without the strays at either end; `"shared"`: from the lowest to the highest measured of all items with the same `colorBy` and `"shared"`, hidden ones too |

**Colours by data** (API 23): `colorBy` is one of
- `"depth"`: how far in front of the camera it is, along the view. As measured, the range follows the camera: give a `colorRange` to compare views.
- `"height"`: how high it is in the [scene's frame](#the-scenes-frame), whichever way up it is shown (minus its y).
- `"normal"`: the way its surface faces, as red, green and blue for x, y and z in the scene's frame, `-1` to `1`. Of a splat, its
  thinnest axis, turned to the camera. Points and lines face no way and keep their own colours.
- `{ "value": "<name>" }`: a number that its file has for each vertex, point, splat or voxel. Which ones: `items[].values` in the
  [state](#state). An item without it keeps its own colours; where there is no number (NaN), it is grey.

| File | Its values |
|---|---|
| PLY (mesh, points or splats) | every other property of a vertex that is one number, by its name: `confidence`, `label`… |
| COLMAP | `error` (reprojection error, in pixels) and `track length` (in how many photos a point was seen) |
| voxel grid | `label`, where it has classes |
| glTF | attributes of one number whose name starts with `_`, without that: `_TEMPERATURE` is `temperature` |
| any but a voxel grid | those of a file beside it: [`setValues`](#setvalues) |

No light or shadow falls on what is coloured so; a [tone mapping](#configuration) other than `"none"` still changes its colours. Each
splat gets one colour, that of its middle, and they blend: where a near one's edge is over a far one, the mix may be a colour that is
not in the map. Strings of lights, frustums, texts and lights keep their colours. To compare items, give them the same `colorRange`, or `"shared"`.

#### `setValues`

API 23. Give an item values that it can be [coloured by](#setappearance) from a file beside its own, as an error or a class that you
computed for it: a mesh, points, splats, a reconstruction, or a sequence of these.

```json
{ "type": "setValues", "id": "scan", "uri": "scan_error.npy" }
{ "type": "setAppearance", "id": "scan", "colorBy": { "value": "scan_error" } }
```

| Field | Values | Meaning |
|---|---|---|
| `uri` | URL, or `null` | an `.npy`, one value called as the file is, or an `.npz`, one by the name of each array; `null`: takes them away |
| `name` | string | what the file is called, where its URL does not say (`blob:`) |

An array has one number for each vertex, point or splat, in the order of the item's file; for a sequence, that (the same in every
frame) or `(frames, numbers)`. A file that cannot be read, or in which nothing
fits, leaves the item as it was, and the view says why; an `.npz`'s other arrays are left out. A
name that the item's own file has too is this one's. Another file replaces the one before. Held until the item is in; `items[].values` in the
[state](#state) has the names once it is read, and `items[].valuesFile` the file.

#### `setHead`

API 8. Shape and pose a [GNM](https://github.com/google/GNM) head (an item of type `"head"`): the fields
given merge in. Held until the head is in; ignored for anything else. `getState` gives the fields that
differ from the neutral head in `items[].head`. Where to get the models and how to make an animation:
the [GNM guide](https://github.com/s-esposito/3DView/blob/main/docs/gnm.md).

```json
{ "type": "setHead", "id": "head", "expressions": { "happy": 0.8 }, "head": [10, -20, 0], "identitySeed": 7 }
```

| Field | Default | |
|-------|---------|-|
| `expressions` | `{}` | named expressions, each a weight `0`–`1`: their ratios choose the mix, their sum (up to 1) how far the face goes from neutral toward it. Replaces the whole mix; `{}` is the neutral face. Names: `surprise`, `disgust`, `suck`, `compress_face`, `stretch_face`, `happy`, `squint`, `platysma`, `blow`, `funneler`, `smile_wide`, `corners_down`, `pucker`, `wink_left`, `wink_right`, `mouth_left`, `mouth_right`, `lips_roll_in`, `snarl`, `tongue_center` |
| `variation` | `0` | which face of that mix, a whole number: `0` is its average one |
| `expression` | | GNM's 383 expression coefficients (what its fitting gives), in place of `expressions` |
| `identitySeed` | `0` | a random identity, a whole number seeding GNM's 253 identity coefficients; `0` is GNM's average head |
| `identity` | | GNM's 253 identity coefficients, in place of `identitySeed` |
| `neck`, `head` | `[0, 0, 0]` | the neck's and the head's rotations, `[nod, turn, tilt]` in degrees, `-90`–`90`: nod down, turn toward the head's left, tilt toward its right shoulder |
| `eyes` | `[0, 0]` | where both eyes look, `[down, toward the head's left]` in degrees |
| `animation` | `null` | an animation to play on the head's timeline: the URL of an `.npz` (below), relative to a manifest's own; `null` takes it away. Read before it applies: a file that cannot be read leaves the head as it was, and a `setFrame` / `setPlaying` sent meanwhile waits for it |
| `animationName` | | the animation's file name, when its URL does not say it (a `blob:` URL) |
| `textures` | `null` | the head's colour textures, one image URL per [UDIM tile](#udim-tiles) (`{ "1001": "skin.png" }`), relative to a manifest's own; `null` takes them away. Replaces the whole set; a tile left out is plain grey. Read before they apply: an image that cannot be read leaves the head as it was |
| `textureNames` | | the tiles' file names, by tile, when their URLs do not say them (`blob:` URLs) |

An animation is GNM's own parameters per frame, as GNM's `gnm(identity, expression, rotations,
translation)` takes them batched, in an `.npz` (`np.savez("talk.npz", expression=..., rotations=...)`),
float32 or float64:

| Array | Shape | |
|-------|-------|-|
| `expression` | (frames, 383) | expression coefficients |
| `rotations` | (frames, 4, 3) | the joints' rotations (neck, head, eyes), axis-angle in radians, world-aligned |
| `translation` | (frames, 3) | the root joint's translation, in metres |
| `identity` | (253) or (frames, 253) | identity coefficients |

Each is optional, but one of `expression` and `rotations` is needed. What the animation leaves out, the
head's own fields give. While one plays, the head has a timeline as a sequence does: `frameCount`,
[`setFrame`](#setframe), [`setPlaying`](#setplaying), `playbackFps`, `linkTimelines`. Opened as an item of
its own, such an `.npz` fails: it needs a head or a body.

##### UDIM tiles

GNM lays its UVs out in UDIM tiles, each a unit square of its own (any image size; drawn over the
whole tile):

| Tile | |
|------|-|
| `1001` | skin |
| `1002`, `1003` | the left eye: inside, outside |
| `1004`, `1005` | the right eye: inside, outside |
| `1006` | teeth and gums |
| `1007` | tongue |

#### `setBody`

API 10. Shape and pose a [GNM](https://github.com/google/GNM) body (an item of type `"body"`, from the
`gnm_body.npz` of [GNM v4](https://huggingface.co/google/gnm-v4)). Its fields are [`setHead`](#sethead)'s,
expressions, animations and textures included, and `getState` gives them in `items[].body`. Ignored for
anything else, as `setHead` is for a body. See also the [GNM guide](https://github.com/s-esposito/3DView/blob/main/docs/gnm.md).

```json
{ "type": "setBody", "id": "body", "expressions": { "happy": 0.8 }, "head": [0, 20, 0], "identitySeed": 7 }
```

What differs from a head:

| Field | |
|-------|-|
| `identity` | GNM Body's 352 coefficients: 61 bone lengths, then build, face, teeth, hands and eyes. A head's do not fit a body |
| `joints` | the other joints' rotations, by GNM's names: `{ "left_elbow": [0, 90, 0] }`. Replaces the whole pose; `{}` is the rest pose. A name the body does not have is ignored |
| `identitySeed` | draws those, the bone lengths together as GNM does, so that limbs keep human proportions |
| `animation` | `rotations` are (frames, 64, 3), each joint's in its bone's own frame, as GNM takes them; `identity` is (352) or (frames, 352) |
| `textures` | tile `1001` is the skin of the whole body, laid out otherwise than a head's; the others are the same |

A joint's rotation is GNM's own, in degrees: an axis-angle vector (its direction the axis, its length the
angle, each number `-180`–`180`) along the axes of the joint's bone, the third of which is the bone itself.
Left and right mirror each other: the same numbers on both sides make a symmetric pose.

| Joints | First number | Second | Third |
|--------|--------------|--------|-------|
| `spine_1`, `spine_2`, `spine_3` | lean right | bend forward | turn left |
| `left_arm`, `right_arm` | lower the arm | swing it forward | twist |
| `left_elbow`, `right_elbow` | | bend | twist the forearm |
| `left_leg`, `right_leg` | out | backward | twist |
| `left_knee`, `right_knee` | | bend | twist the shin |

The others: `hips` (the whole body), and for each side `shoulder`, `hand`, `foot`, `toe_base` and
`hand_{thumb,index,middle,ring,pinky}_{1..4}` (their second number curls a finger).

It stands on the floor in GNM's rest pose, the arms held away from the sides. The hips stay where they are
when the legs are posed: move the item to put its feet back on the floor.

#### `setClip`

```json
{ "type": "setClip", "id": "robot", "clip": 1 }
```

API 8. A glTF with animations (skinned, morph-target or node ones) plays one of them on the item's timeline,
as a sequence plays its frames: frame k is the animation at k / `playbackFps` seconds, so it runs in real
time at any rate (between frames with [`interpolate`](#configuration)), and [`setFrame`](#setframe),
[`setPlaying`](#setplaying) and `linkTimelines` apply. The first one is on it when the file opens;
`setClip` puts another (an index into `items[].clips`) in its place, the timeline staying where it is.
Ignored for anything else.

#### `setFacing`

```json
{ "type": "setFacing", "id": "tree", "facing": "vertical" }
```

API 16. Which way a [picture or a video](#pictures-and-videos) faces: `"fixed"` as it is placed (the default), `"vertical"`
turned to the camera about its own vertical (a tree, a person), `"camera"` always facing the camera (an icon). Place and
scale stay the item's. One that turns takes no part in the physics. Ignored for anything else.

#### `selectItem`

```json
{ "type": "selectItem", "id": "mug" }
```

Selects an item and opens its Inspector; `"id": null` selects nothing. Answered by `selected`
when the selection changes.

API 21. With `ids` it selects several, which a person then moves, groups, copies or removes together; `id` is the last of
them, the one that `getState` calls `selected`: `{ "type": "selectItem", "id": "mug", "ids": ["table", "mug"] }`.

#### `setTransform`

```json
{ "type": "setTransform", "id": "mug", "matrix": [1,0,0,0.5, 0,1,0,0, 0,0,1,2, 0,0,0,1] }
```

Places an item by a 4x4 matrix (rotation, translation, scale), **row-major**, in the
[scene's frame](#the-scenes-frame), or, of an [attached](#attached-items-and-groups) item, in that of what it is attached to. `node`, optional, names a node inside a glTF item to place
instead. Cheap to resend: an unchanged matrix costs nothing, so a page may stream poses. A GNM head or body is stood
up as it loads, unless you place it: the identity matrix leaves it in GNM's own frame.

#### `setFrame`

```json
{ "type": "setFrame", "id": "run", "frame": 3 }
```

Shows a sequence's frame (0-based, clamped), or the animation's of a head, a body or a glTF (API 8); every sequence's with
[`linkTimelines`](#configuration).

#### `setPlaying`

```json
{ "type": "setPlaying", "id": "run", "playing": true }
```

Plays a sequence (it loops), or a head's, a body's or a glTF's animation (API 8), or pauses it; every one with
[`linkTimelines`](#configuration).

### Camera and look

#### `setView`

```json
{ "type": "setView", "position": [0, -1, -4], "target": [0, 0, 0] }
```

The camera at `position`, looking at `target`, in the [scene's frame](#the-scenes-frame). It
becomes the home view, where Reset view and fitting the scene go back to. It may arrive
before any item. With `"once": true` (API 11) the camera only starts there: Reset view fits the scene.

#### `setStandardView`

```json
{ "type": "setStandardView", "view": "top" }
```

API 3. Look along an axis, at the point the camera looks at now: `"front"`, `"back"`, `"right"`,
`"left"`, `"top"` or `"bottom"`.

#### `resetView`

```json
{ "type": "resetView" }
{ "type": "resetView", "id": "mug" }
```

API 3. Go back to the home view: `setView`'s, else one that shows the whole scene. With an `id`,
frame that item instead, from the current direction.

#### `frameItems`

```json
{ "type": "frameItems", "items": ["vase", "lamp"], "camera": "front" }
{ "type": "frameItems", "camera": "film", "from": [0, -0.3, -1], "turn": true }
```

API 22. Place a [camera](#addcamera), or without `camera` the view, so that items just fill its picture. It keeps its lens and its
picture's size. In a [manifest](#a-demo-scene-as-a-manifest), put it after what places the items.

| Field | Default | |
|---|---|---|
| `items` | all of the scene that shows | the ids of those to be in the picture; what is attached to them is too |
| `camera` | the view | the id of the camera to place. One that looks at something (`lookAt`) goes on doing so, and only comes nearer or goes farther |
| `from` | as it looks now | from which side: the direction from them to the camera, in the [scene's frame](#the-scenes-frame): `[0, 0, -1]` from the front, `[0, -1, 0]` from above |
| `turn` | `false` | they also stay in the picture for a whole turn about the upright axis through their middle, as for a turntable |
| `margin` | `0.05` | what stays free on each side, as a share of the picture (0 to 0.45) |

It goes by the points of meshes, clouds and splats (their centres, without the few far away), else by the item's box: a sequence's, a moving
glTF's. Held until the items are in; an unknown one is ignored.

#### `configure`

```json
{ "type": "configure", "theme": "light", "show": { "grid": false }, "ui": { "panels": ["scene", "display"] } }
```

Any [Configuration](#configuration) fields; they merge into the current configuration.

### The scene's timeline

API 12, experimental: the format may still change in a 2.x release. One timeline for the whole scene: it moves,
lights, fades and switches items, plays their animations, and moves the camera. It changes what is **drawn**, not
the items themselves: `getState`, undo and a saved scene have them as they were set, and `setTimeline` with
`null` leaves the scene as it was. (Only `progress` really moves an item in its own animation.)
So does the physics: things collide with an item where it was set, not where the timeline draws it.

#### `setTimeline`

```json
{ "type": "setTimeline", "timeline": {
  "duration": 12,
  "camera": "film",
  "tracks": [
    { "property": "reveal", "items": ["garland"], "keys": [{ "t": 0, "value": 0 }, { "t": 3, "value": 1 }] },
    { "property": "intensity", "items": ["garland"], "pattern": { "kind": "pulse", "period": 2, "spread": 1 } },
    { "property": "visible", "items": ["gift"], "keys": [{ "t": 0, "value": false }, { "t": 4, "value": true }] },
    { "property": "orbit", "items": ["film"], "center": [0, 0, 0], "keys": [{ "t": 0, "value": 0, "ease": "linear" }, { "t": 12, "value": 360 }] }
  ] } }
```

Gives the scene this `timeline`, at its start and paused: [`timeline`](#timeline) plays it. `null` takes it away.
One that says something wrong is refused as a whole, with the reason in the status line, and the scene keeps the
one it had.

- `duration`: seconds. `loop` (default `true`): start again at the end; let the last keys give what the first
  ones do, and there is no seam.
- `camera` (API 18): the id of a [camera](#addcamera) that the view goes with: its place, what it looks at, its lens and
  blur, moved by the tracks that name it in `items`. Its picture fills the view, by its height (looked through with
  [`lookThrough`](#lookthrough), it is framed whole instead). An id that is not in the scene (yet) counts as none.
  To cut between several cameras, give a `camera` track instead (below), which wins over it.
- `tracks`: each animates one `property`, of all the `items` named. An id that is not in the scene (yet) is
  skipped, and so is an item without that property.

A track has `keys`, a `pattern`, or both.

| `property` | Of | Value |
|------------|----|-------|
| `position` | any item but an environment | `[x, y, z]`, in the frame the item is placed in, as [`setTransform`](#settransform)'s: the [scene's](#the-scenes-frame), or that of what it is [attached](#attached-items-and-groups) to |
| `rotation` | the same | `[x, y, z]`: Euler XYZ degrees; between keys, the short way round |
| `scale` | the same, but lights, texts and cameras | `[x, y, z]`; a group's is made even |
| `orbit` | the same | degrees about a vertical axis, from where the item is, clockwise seen from above; the track's `center` is a point on the axis, in the frame of `position` (default: the scene's centre; the origin of what the item is [attached](#attached-items-and-groups) to) |
| `visible` | the same | `true` or `false`; an item that is hidden (`setItemVisible`) stays hidden |
| `intensity` | lights, strings of lights | a number, as in [`addLight`](#addlight) and [`addLightString`](#addlightstring) |
| `color` | the same | a CSS colour |
| `reveal`, `shift` | strings of lights | a number, as in [`addLightString`](#addlightstring) |
| `progress` | what has frames of its own: a sequence, an animated head, body or glTF, a video | `0` its first frame, `1` its last. The item then follows the scene's timeline alone: `setPlaying` and `linkTimelines` do nothing to it |
| `physics` | items that move in the [physics](#setphysicsmode) (`"dynamic"`) | what happens to it then (API 24, below): `"release"`, `"explode"` or `"crumble"` |
| `lookAt` | cameras that look at a point | `[x, y, z]` (API 18), as in [`addCamera`](#addcamera) |
| `focus`, `fov`, `blur` | perspective cameras (`focus`: without `autofocus`) | a number (API 18), as in [`addCamera`](#addcamera) |
| `ambient` | the scene (no `items`) | a number, as `configure`'s |
| `camera` | the scene | the `id` of a [camera](#addcamera) that the view goes with from then on (API 23): a cut at each key |
| `cameraPosition`, `cameraTarget` | the scene | `[x, y, z]`, as in [`setView`](#setview). These and `cameraOrbit` move the view itself, for scenes without a `camera` for their timeline: rather give it one |
| `cameraOrbit` | the scene | degrees around what the camera looks at, from where it is |

**Physics** (API 24). With a `physics` track, the simulation follows the timeline: it is run once from the start and kept, so it is
the same at a time however often it is played, looped or sought, and it is in captures and videos.
- `"release"` lets an item go. Until then it is held where it is, or moved by its keys, and then keeps its speed.
- `"explode"`: a blast in the item's middle. `"crumble"`: the glue of a breakable item is gone. Both let go too.
- A dynamic item without a `"release"` is free from the start. One that keys move, or a group that it is in, pushes what it meets, and is not
  pushed itself; so does a `"static"` one, such as a lift. Once an item was let go, its keys no longer move it.
- An item breaks as it lands if it is let go with a `shatterSpeed` ([`setPhysics`](#setphysics)).
- The simulation then has no clock of its own: [`physics`](#physics)'s actions, `speed`, *Shoot* and *Blast* do nothing.

**Keys** give the value at a time. The value holds before the first key and after the last.
- `t`: seconds. `value`: as in the table.
- `ease` (default `"smooth"`): how it goes from this key to the next. `"linear"`: at one speed; `"smooth"`:
  gently at both ends; `"in"`: gently at the start; `"out"`: gently at the end; `"hold"`: it stays, and jumps at
  the next key; `[x1, y1, x2, y2]`: CSS's `cubic-bezier`.
- `ease` `"through"` (API 13; for values `[x, y, z]` other than `rotation`): the way goes in one curve through the
  keys that have it, without a stop or a corner at each, as a camera flight wants. It starts and ends at rest, unless
  it covers a looping timeline from its start to its end and comes back to its first value: then it just goes on.
- For a jump in the middle of a movement, give two keys the same `t`. `visible` always jumps.

**Cuts** (API 23): a `camera` track makes one film of several cameras, each of which the other tracks may move:

```json
{ "property": "camera", "keys": [{ "t": 0, "value": "wide" }, { "t": 4, "value": "close" }] }
```

The first camera has the view before its key too. The shot of a camera that is not in the scene (yet) stays with the camera
before it. There is no way from one camera to the next but a cut: `ease`, if given, is `"hold"`. A viewer older than API 23
refuses a timeline with cuts.

A **pattern** scales a number over and over: the keys' value, or without keys, the value the item has.

| Field | Default | |
|-------|---------|-|
| `kind` | | `"pulse"` (fades and swells), `"blink"` (switches) or `"flicker"` (uneven, as a flame) |
| `period` | `2` | seconds to come round, `0.4` or more (faster flashes can harm people); in a loop, fitted to a whole number of times |
| `depth` | `1` | how much of the value it takes away at the most (0–1) |
| `spread` | `0` | how many periods the last of the `items`, or of a string's bulbs, is behind the first: `1` sends one wave along them |
| `duty` | `0.5` | the share of a blink's period that is lit (0–1) |

Of two tracks with keys on the same property of an item, the later one counts; patterns multiply.

A person plays, pauses and scrubs it in the bar at the bottom of the view (`configure`'s `ui.timeline`; the
`presentation` preset has none), which its button on the rail shows and hides. Where they may edit
(`interaction.edit`, API 13), the bar unfolds into an editor of its tracks and keys, and in a scene without a
timeline the button begins one. `getState` and the scene manifest have the timeline as they left it.

The editor's **Shots** row has a block for each cut's camera (**Cut to** adds one at the playhead, with a camera that is there or a
new one that sees what the view shows), and the key between two blocks moves the cut.

In the editor, keys are dragged one or several at a time (Shift-click, or a box around them) and stop at other keys and the
playhead; copied and pasted; and eased by one of the names above or a curve drawn by its two handles. The **?** list has its keys.

There, changing a setting that has keys, in the panel or with the gizmo, writes its key at the playhead instead of changing the
item; and turning the view while the timeline moves the camera goes on freely from there, until **Back to camera** or play
(`timeline`'s `view`).
Your own messages (`setTransform`, `setLight`…) always change the item itself, which shows once nothing animates it.

#### `timeline`

```json
{ "type": "timeline", "action": "play", "time": 0 }
```

Play or pause the scene's timeline (`action`: `"play"` or `"pause"`), go to a `time` in it, in seconds, or both.
Without a timeline nothing happens.

`view` (API 13), for a timeline that moves the camera: `"free"` lets the view go its own way from where the camera is, as a
person does by turning it (while the bar is shown, to go back with), and `"camera"` goes back, as playing does. A video is
always the camera's. Your own `setView`, `setStandardView` and `resetView` do not free it: while the timeline has the
camera, they show only once the view is `"free"`.

### Physics

The physics is experimental. Items are not in it by default, except breakable `.npz` objects.

#### `setPhysicsMode`

```json
{ "type": "setPhysicsMode", "id": "mug", "mode": "dynamic" }
```

- `"off"`: not in the physics.
- `"static"`: a fixed body that others land on.
- `"dynamic"`: it falls, collides and can be hit.

`getState()` lists the modes each item can take: reconstructions are `off` / `static`, breakable
objects `off` / `dynamic`, and sequences, tracks, GNM heads and bodies, and what is [attached](#attached-items-and-groups) to an item other than a group none. A floor sits at the scene's bottom; the
person can turn it off in the Physics panel.

#### `physics`

```json
{ "type": "physics", "action": "play" }
```

`"play"` runs the simulation (once the items still loading that are to join it are in), `"pause"` stops it, `"restoreAll"` puts every object back where it
started. Optional `clickMode` activates a click tool once a physics object is ready: `"select"` picks
the item clicked, `"shoot"` fires a bullet that punches a hole through a breakable object (and shoves a
solid one), `"blast"` sets off an explosion that blows it apart.

With an `id`, an action on one item in the physics (API 3), and the simulation runs:

```json
{ "type": "physics", "action": "drop", "id": "mug", "height": 1.5 }
```

- `"reset"`: back where it started.
- `"drop"`: let it fall from `height` metres (default 3).
- `"shatter"`, `"explode"`, `"volley"`, `"crumble"`: break a breakable object, from rest: a 3 m drop
  as if brittle, a blast at its middle, five shots from the camera, its glue gone.

#### `setPhysics`

```json
{ "type": "setPhysics", "id": "vase", "strength": 4, "shatterSpeed": 3, "shape": true }
```

API 3. How an item behaves in the physics: the fields given merge in. Ignored while it is not in the
physics.

| Field | Default | |
|-------|---------|-|
| `strength` | `10` | a breakable object's glue (`0.1`–`1000`): each weld breaks at this many times the load it carries at rest |
| `shatterSpeed` | `null` | a piece hit faster than this (m/s) comes loose; `null`: never |
| `shape` | `false` | draw the item's collision shape, as a wireframe |

### Requests

Each answers with a reply carrying the same `requestId` (a string or a number of your choice).

#### `getState`

```json
{ "type": "getState", "requestId": 1 }
```

Answered by [`state`](#state).

#### `getReport`

API 22. Ask what is in the scene's items, or in those of `ids`, and what is wrong with them:

```json
{ "type": "getReport", "requestId": 2, "ids": ["mesh"] }
```

Answered by [`report`](#report). The first time it reads all of their geometry, which takes a moment for large files. Ask once
they are loaded ([`itemLoaded`](#itemloaded)).

#### `capture`

```json
{ "type": "capture", "requestId": "shot", "scale": 2, "transparent": false }
```

A PNG of the current view at `scale` times the view's size (default 1). It is transparent unless
`transparent` is `false`, which keeps the viewport's background. A split view is captured as it is
shown, without the pane numbers. Answered by [`captured`](#captured). Several asked at once are drawn one after another.

From API 17 also:

```json
{ "type": "capture", "requestId": "front", "camera": "front", "scale": 2 }
```

- `camera`: the [camera](#addcamera) it is taken with, by its `id`, or a [photo of a reconstruction](#lookthrough), where the [timeline](#the-scenes-timeline) has it now. It is
  the same picture whatever the window's size: points, lines and texts have their sizes in pixels of the camera's
  `size`, times `scale`. In a split view each pane has that size.
- `width`, `height`: its size at `scale` 1, in pixels; default: the camera's `size`, or the view's. One alone keeps
  the proportions. Without a `camera` the view is as tall in it as in the window.
- `pane`: with a `camera`, only this pane of the split view (`1` to `4`), at that size, and whole where the panes are slices.
- `samples` (API 18): how many drawings the picture is the mean of (1–1024). More of them make its edges, and a camera's `blur`,
  smoother, and take longer. Default `1`, or `64` with a camera that blurs, also where the view goes with one.

#### `renderVideo`

```json
{ "type": "renderVideo", "requestId": "fly", "id": "garden", "framesPerCamera": 4, "fps": 24, "loop": false, "scale": 1, "fov": 60 }
```

API 3. A video flying through the cameras of reconstruction `id`, in the order of their image names.
All but `id` is optional; the values above are the defaults, but for `fov`:
- `framesPerCamera`: frames from one camera to the next; `1` renders the cameras' own views.
- `fps`: frames per second.
- `loop`: close the path back to the first camera.
- `scale`: size, as a multiple of the first camera's image. In a split view every pane has that size.
- `fov`: vertical field of view for every frame, in degrees; left out, each camera's own.

It needs a browser with WebCodecs, and renders one video at a time. Reported by
[`videoProgress`](#videoprogress), answered by [`videoRendered`](#videorendered).

#### `renderTimeline`

```json
{ "type": "renderTimeline", "requestId": "clip", "width": 1080, "height": 1920, "fps": 30 }
```

API 12, experimental. A video of the scene's [timeline](#the-scenes-timeline), once from start to end; that of a looping one
repeats without a stop. `width` and `height` are in pixels, `fps` in frames per second; the values above are the
defaults. It is filmed with the timeline's [`camera`](#settimeline) (API 18), at that one's `size` unless given another, and cuts as that does (API 23), all at the size of the first camera. Without one, the
view is the current one, as tall in the video as in the window, moved by the timeline's camera tracks if it has any. With `camera` (API 17) it is filmed with that [camera](#addcamera) instead, which the timeline may
move, at its `size` unless given another. `samples` (API 18) is as in [`capture`](#capture), for each frame; default `1`, or `16` with
a camera that blurs. The physics stands still in it, unless the timeline has a `physics` track. Like `renderVideo`, it needs WebCodecs, runs one at a time,
is reported by [`videoProgress`](#videoprogress) and answered by [`videoRendered`](#videorendered).

#### `cancelVideo`

```json
{ "type": "cancelVideo" }
```

API 3. Stop the video being rendered; its `videoRendered` then carries an `error`.

#### `exportManifest`

```json
{ "type": "exportManifest", "requestId": 2 }
```

API 3. The scene as a [manifest](#a-demo-scene-as-a-manifest), answered by [`manifest`](#manifest).

`"files": true` (API 20) gives the scene with its files too, as one `.zip`: a `scene.json`, and in the folder `files` a
copy of everything that it names, with what those name in turn (an `.obj`'s materials and textures, a glTF's buffers, a
reconstruction's photos). Unzipped on a web server, it is an ordinary scene. A file that cannot be read, such as one on a site
that does not allow it (CORS), keeps its link. Up to 4 GB.

#### `openScene`

```json
{ "type": "openScene", "requestId": 3, "url": "https://example.org/scenes/street.zip" }
{ "type": "openScene", "manifest": { "version": 2, "sources": [] } }
```

API 20. Opens a scene in place of the one there; answered by [`sceneOpened`](#sceneopened).

| Field | Default | |
|-------|---------|-|
| `url` | | a manifest JSON, or a `.zip` of a scene with its files |
| `manifest` | | or the manifest itself; its relative URIs count from `url`, or from the viewer's page. One with no `sources` gives an empty scene |
| `name` | the file's | what the Scene panel calls it |
| `add` | `false` | `true`: its items join the scene instead, whose view and settings stay. An item whose `id` is taken gets another. Its timeline comes along if the scene has none, and its environments are out of use if the scene has one |

The scene starts from the default settings, then has those of the manifest, so nothing of the scene before it stays; what
belongs to the page (`ui`, `interaction`) does. Messages sent after it wait until it is read.

#### `openFiles`

```js
input.onchange = () => viewer.openFiles(input.files); // the SDK
frame.contentWindow.postMessage({ type: "openFiles", requestId: 4, files: [{ path: "chair.obj", file }, { path: "chair.mtl", file: other }] }, "*");
```

API 25. Opens files that your page has, as if a person had dropped them on the viewer: for an upload button of your own.
Nothing is uploaded, and no URL is needed. Answered by [`sceneOpened`](#sceneopened).

| Field | Default | |
|-------|---------|-|
| `files` | | a list of `{ path, file }`: `file` is a `File` or `Blob`; `path` its name, with its folders if it has any (`webkitRelativePath`). Send what belongs together at once: an `.obj` with its `.mtl` and textures, a COLMAP model with its photos |
| `requestId` | | comes back in the answer |
| `add` | asks the person | for a scene (a `scene.json` or a `.zip`): `true` adds its items to the scene there, `false` replaces it. Anything else always joins what is there |
| `handle` | | the `FileSystemFileHandle` of the one file, so that **Save** writes a scene over it: only from a page of the viewer's own origin |

The items get ids of their own: read them from [`itemAdded`](#item-life-cycle). Several files that can be the frames of one
sequence ask the person which they are, as a drop does.

## Events and replies

Viewer → page: posted to `window.parent` by embed.html, delivered to `__viewerHost.postMessage` in
your own page, and to `on(type, …)` in the SDK.

### Item life cycle

Every add is answered by `itemAdded` once the item is in the Scene list, then `itemLoaded` when
all of it is drawn. If it cannot be loaded, `itemFailed` comes instead of `itemLoaded`, and an
item that was in the Scene list is then removed, so `removed` follows. A COLMAP model or a
sequence joins the Scene list only once fetched, so its `itemFailed` may come with no
`itemAdded` before it. An item removed before it was added is answered by `removed` alone.

#### `ready`

```json
{ "type": "ready", "version": "2.0.0", "apiVersion": 1 }
```

The viewer listens from now on (see [Before `ready`](#before-ready)).

#### `itemAdded`

```json
{ "type": "itemAdded", "id": "mug", "label": "Mug" }
```

#### `itemLoaded`

```json
{ "type": "itemLoaded", "id": "mug", "bounds": { "min": [-0.3, -0.2, -0.5], "max": [0.3, 0.2, 0.5] } }
```

`bounds`: the item's box in the [scene's frame](#the-scenes-frame), its placement included
(`null` when it has nothing to measure).

#### `itemFailed`

```json
{ "type": "itemFailed", "id": "mug", "message": "fetch for \"https://x.org/mug.glb\" responded with 404: Not Found" }
```

#### `removed`

```json
{ "type": "removed", "id": "mug" }
```

An item left the scene: removed by the page, by the person, or after failing to load.

#### `selected`

```json
{ "type": "selected", "id": "mug", "ids": ["mug"] }
```

The selection changed: by a click, by `selectItem`, or to `null` when the selected item was removed.
By a click in a [split view](#setitempanes), it also has the `pane` clicked, from 1 to 4 (API 3). `ids` are all that are
selected, `id` the last of them (API 21).

#### `state`

```json
{ "type": "state", "requestId": 1, "state": {
  "version": "2.0.0", "apiVersion": 1,
  "items": [ { "id": "mug", "label": "Mug", "type": "mesh", "visible": true,
               "panes": [1,2,3,4], "matrix": [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1],
               "bounds": { "min": [-0.3, -0.2, -0.5], "max": [0.3, 0.2, 0.5] },
               "frameCount": 0, "frame": 0, "playing": false,
               "physics": { "mode": "off", "modes": ["off", "static", "dynamic"] } } ],
  "selected": null, "selection": [],
  "camera": { "position": [0, -1, -4], "target": [0, 0, 0], "fov": 60 },
  "config": { "theme": "dark", "background": null, "show": { "grid": true, "...": "every switch" },
              "upright": true, "splatMode": "splatting", "ui": { "panels": ["scene", "display", "physics", "capture"], "...": "every field but open" },
              "interaction": { "select": true, "edit": true, "physics": true } },
  "physics": null } }
```

The reply to `getState`.
- `items[].type`: `reconstruction`, `sequence`, `mesh`, `splats`, `points`, `tracks`, `physics` (a breakable
  object), `light`, `environment`, `head` (a GNM head, API 8), `body` (a GNM body, API 10), `lightString` (API 12), `text` (API 14), `voxels` (API 15), `image` or `video` (API 16), `camera` (API 17), `group` (API 19), `section` (API 23).
- `items[].head`: a GNM head's [`setHead`](#sethead) fields that differ from the neutral head (API 8).
- `items[].body`: a GNM body's [`setBody`](#setbody) fields, likewise (API 10).
- `items[].lightString`: a string of lights' [`addLightString`](#addlightstring) fields that are not at their default (API 12).
- `items[].text`: a text's [`addText`](#addtext) fields: what it says, and those that are not at their default (API 14).
- `items[].camera`: a camera's [`addCamera`](#addcamera) fields, every one but `position` and `target`: its `matrix` places it (API 17).
- `items[].section`: a section's [`addSection`](#addsection) fields; its `matrix` places it (API 23).
- `items[].clips`, `items[].clip`: a glTF's animations by name, and the one on its timeline (API 8).
- `items[].duration`: how long a glTF's animation or a video plays, in seconds, from its first frame to its last (API 16).
- `items[].facing`: which way a picture or a video faces, as [`setFacing`](#setfacing) takes it (API 16).
- `items[].panes`: the panes it is in, as [`setItemPanes`](#setitempanes) takes them (API 3).
- `items[].matrix`: row-major, as `setTransform` takes it.
- `items[].parent`: the item it is [attached](#attached-items-and-groups) to; absent: none. `items[].sceneMatrix`: then its place in the scene's frame (API 19).
- `items[].appearance`: how the item is drawn, the [`setAppearance`](#setappearance) fields that apply to it (API 3).
- `items[].values`: the values that it can be coloured by, as `colorBy` of [`setAppearance`](#setappearance) names them; absent: none. `items[].valuesFile`: the file of those that [`setValues`](#setvalues) gave (API 23).
- `items[].physics`: `null` for an item that cannot take part.
- `lookingThrough`: the camera the view looks through, as [`lookThrough`](#lookthrough) names it; `null` also once a person has turned the view (API 17).
- `camera`: in the [scene's frame](#the-scenes-frame), as `setView` takes it.
- `physics`: `{ "running": boolean }`, or `null` while no item is in the physics.
- `timeline`: the scene's, as [`setTimeline`](#settimeline) takes it, with the `time` it is at and whether it is
  `playing`; `null` without one (API 12). While it moves the camera, `view` says whether that has the view (`"camera"`) or it
  is `"free"` (API 13).

While an item takes part, `items[].physics` also has its `shape` and, for a breakable object, its
`strength` and `shatterSpeed`, as [`setPhysics`](#setphysics) takes them (API 3).

`items[]` also carries `light: { color, intensity, kind?, castShadow?, angle?, penumbra?, shadowSoftness? }` (a field at its default left out) on `"light"` items and `material: { wrap, relight?, roughness?, metalness? }`
on lit and relit splat items (API 2; the last two, where set, API 9), `primitive: { shape }` and `material: { color, roughness?, metalness?, opacity?,
shadowOnly?, shadowStrength? }` (a field at its default left out) on primitives (API 7), `material: { color?, roughness?,
metalness?, opacity?, textures? }` on meshes, heads and bodies (what `setMaterial` changed, absent when nothing; API 9), and `environment: { source, name?, rotation }` on `"environment"` items, whose
`visible` says which one is in use (API 3). `config` includes `show.studio`, `ambient` and `toneMapping`.

#### `report`

```json
{ "type": "report", "requestId": 2, "items": [
  { "id": "mesh", "label": "mesh.ply", "type": "mesh", "visible": true,
    "bounds": { "min": [-0.3, -0.2, -0.5], "max": [0.3, 0.2, 0.5] },
    "contents": { "triangles": 5120, "vertices": 2562 },
    "problems": [ { "kind": "notFinite", "message": "3 of its 2562 vertices are NaN or infinite" } ] } ] }
```

The reply to [`getReport`](#getreport) (API 22), in the Scene list's order.
- `contents`: what applies of `triangles`, `vertices`, `points`, `splats`, `tracks`, `voxels`, `photos`; of a sequence, in the frame it shows.
- `bounds`: in the [scene's frame](#the-scenes-frame); of the positions that are numbers. `null`: it has none.
- `problems`, each with a `message` to read and a `kind`: `empty`; `notFinite`, positions that are NaN or infinite; `insideOut`, a closed mesh whose
  faces look inwards (as they should in a room to be seen from within); `farOff`, far away from all the others, of four items or more.
- `photos`: of a reconstruction, where each was taken and which way it looks, in the scene's frame: `{ image, position, direction }`.
- `parent`: the item it is [attached](#attached-items-and-groups) to, if any.

#### `captured`

```json
{ "type": "captured", "requestId": "shot", "data": "data:image/png;base64,iVBOR..." }
{ "type": "captured", "requestId": "shot", "error": "Image too large (80000×50000px); max 32768px per side — try a lower scale." }
```

The reply to `capture`: `data` (a PNG data URL), or `error` when the view could not be drawn.

#### `videoProgress`

```json
{ "type": "videoProgress", "requestId": "fly", "frame": 12, "frames": 96 }
```

API 3. `frame` of `frames` are rendered.

#### `videoRendered`

```json
{ "type": "videoRendered", "requestId": "fly", "data": "data:video/mp4;base64,AAAA...", "extension": "mp4" }
{ "type": "videoRendered", "requestId": "fly", "error": "The video was cancelled." }
```

API 3. The reply to `renderVideo` and `renderTimeline`: `data` (the file, a data URL) and its `extension` (`mp4` or `webm`,
whichever the browser can encode), or `error` when there is none.

#### `manifest`

```json
{ "type": "manifest", "requestId": 2, "manifest": { "version": 2, "sources": [ { "type": "configure", "theme": "dark" } ] } }
```

API 3. The reply to `exportManifest`: save `manifest` as a JSON file, and `?manifest=` or the SDK's
`manifest` option opens the scene again. Items are named by the URL they came from; one that came from
a dropped or picked file has only its file name, to be put beside the manifest.

Asked for with `files` (API 20), it also has `archive`, the `.zip` as a `Blob`, and `missing`, the names of what could not be
read for it; or `error` when there is no archive.

#### `sceneOpened`

```json
{ "type": "sceneOpened", "requestId": 3, "missing": ["textures/wall.png"] }
{ "type": "sceneOpened", "requestId": 3, "missing": [], "error": "404" }
```

API 20. The reply to [`openScene`](#openscene) and [`openFiles`](#openfiles), once the scene's items are on their way in; each of them has its own
[`itemLoaded`](#item-life-cycle). `missing`: the files that it names but did not come with, whose items it is without. With `error`
it could not be read, and the scene there stays as it was.

### IDE host messages

These are part of the protocol, for hosts that own files: the VS Code and PyCharm extensions and
the 3DView web app. A page embedding the viewer does not need them.

| Message / event | Direction | |
|-----------------|-----------|-|
| `loading` `{ message }` | to viewer | shows a busy status line while the host reads files |
| `error` `{ message }` | to viewer | shows an error in the status line |
| `chooseColmap` `{ models }` | to viewer | several COLMAP models found; the viewer lets the person pick |
| `requestAdd` `{ kind }` | to host | the person chose "+" in the Scene panel; the host opens its file picker |
| `openUris` `{ uris }` | to host | files dropped as paths; sent only when the bridge has `opensUris` |
| `saveFile` `{ what?, suggestedName, data }` | to host | a capture to save, or (API 20) with `what: "scene"` the scene, a `.json` or a `.zip`: the host answers with `sceneFile` once it is saved; sent only when the bridge has `savesFiles` |
| `syncLights` `{ lights, environment?, primitives?, split? }` | to host | current scene lights, the environment in use when it is a preset, the primitives as the `addPrimitive`, `setTransform` and `setItemVisible` messages that bring them back (API 7), and the split view as the `configure` and `setItemPanes` messages that bring it back (API 5), to replay on panel recreate; sent only when the bridge has `syncsLights` |
| `syncScene` `{ manifest, name, unsaved, mark? }` | to host | API 11. The whole scene, as [`exportManifest`](#exportmanifest) gives it but with every file named by the URL it was read from, to bring it back later: at most once a second after it changes, never while something loads; sent only when the bridge has `syncsScene`. API 20: `name`, what the scene is called, and `unsaved`, it has changes that are not in its file |
| `askScene` `{ mark? }` | to viewer | API 20. Asks for `syncScene` now, or once what is loading is there. `mark`, a number (API 23), comes back with every `syncScene` from then on: one with an older mark is from before what you sent last |
| `sceneAction` `{ action }` | to host | API 20. `"new"`, `"open"`, `"save"` or `"saveFiles"` was chosen in the Scene panel, or (`"opened"`) another scene was dropped in this one's place; sent only when the bridge has `savesScenes`. Without it the viewer does these itself |
| `sceneFile` `{ path, state }` | to viewer | API 20. The file that the host has the scene in (`""`: none), which names it in the panel; `state`: just `"opened"`, `"saved"`, or `"changed"` since |
| `readFile` `{ requestId, url, beside? }` | to viewer | API 20. Asks for a file that only the viewer has (dropped there), by its URL in `syncScene`, or by its name as one that came with the file at the URL `beside` |
| `fileRead` `{ requestId, data? }` | to host | API 20. The answer, an `ArrayBuffer`; without `data` if it cannot be read |

## Recipes

### A gallery: one model at a time, nothing to change

```js
const viewer = await ThreeDView.mount("#viewer", {
  config: { preset: "presentation", theme: "light", background: "#ffffff" },
});
let current = null;
async function show(url, view) {
  if (current) viewer.removeItem(current);
  if (view) viewer.setView(view.position, view.target);
  current = await viewer.add({ url });
}
```

### Two versions side by side

One camera, two panes, a version in each. What both should show, such as a ground truth mesh, gets no
`panes`. Two captures over time stay on the same frame with `linkTimelines`.

```js
const viewer = await ThreeDView.mount("#viewer", {
  config: { split: 2, linkTimelines: true },
  items: [
    { sequence: ["ours/000.ply", "ours/001.ply"], label: "Ours", panes: [1] },
    { sequence: ["baseline/000.ply", "baseline/001.ply"], label: "Baseline", panes: [2] },
  ],
});
```

### A demo scene as a manifest

A whole scene (its look, the viewpoint, the content, the lights) fits in one JSON file: the
messages that build it, in order, under `sources`. Open it directly with
`embed.html?manifest=<url>` or `ThreeDView.mount("#viewer", { manifest: "scenes/marble.json" })`,
or play it yourself one message at a time:

```json
{
  "sources": [
    { "type": "configure", "id": "look", "theme": "dark", "background": "#000000",
      "show": { "shaded": true }, "ambient": 0.1, "toneMapping": "aces" },
    { "type": "setView", "id": "view", "position": [0, 0, -1.05], "target": [0, 0, -0.15] },
    { "type": "addAsset", "id": "marble", "label": "Marble",
      "asset": { "uri": "marble.ply", "name": "marble.ply" } },
    { "type": "setMaterial", "id": "marble", "wrap": 0.42 },
    { "type": "addLight", "id": "key", "label": "Key light", "position": [-0.21, -0.12, -0.5],
      "color": "#ffc98b", "intensity": 1.3 }
  ]
}
```

```js
const viewer = await ThreeDView.mount("#viewer");
const { sources } = await (await fetch("scenes/marble.json")).json();
for (const msg of sources) viewer.send(msg);   // or window.postMessage(msg, "*") with the bundle
```

- **Any message goes**: every entry is one of the [Messages](#messages), exactly as posted.
  Put `configure` and `setView` first: the first item to load is framed by that view.
- **Every entry has an `id`**. Items need one anyway; on `configure` and `setView` the viewer
  ignores it, but it lets a page that re-reads the file post only the entries it has not posted
  yet, so a scene can GROW while it is shown (a computation appending its results), without
  reloading the viewer or losing the viewpoint a person set.
- **URIs** resolve against the **manifest's** URL when loaded via `manifest=` / `mount({ manifest })`
  (so a scene JSON and its files side by side stay portable), or against the page when posted
  manually ([Files and CORS](#files-and-cors)).
- A scene using lights needs API 2 (check `apiVersion`).

### A turntable, as a video

The camera goes once around the model, and the light swells as it does. Needs API 12.

```js
const viewer = await ThreeDView.mount("#viewer", {
  config: { preset: "presentation", show: { shaded: true } },
});
await viewer.add({ url: "models/mug.glb" });
viewer.addLight("key", { castShadow: true });
viewer.setTimeline({
  duration: 8,
  tracks: [
    { property: "cameraOrbit", keys: [{ t: 0, value: 0, ease: "linear" }, { t: 8, value: 360 }] },
    { property: "intensity", items: ["key"], pattern: { kind: "pulse", period: 4, depth: 0.6 } },
  ],
});
viewer.timeline("play");

const { data, extension } = await viewer.renderTimeline({ width: 1080, height: 1080 });
const link = Object.assign(document.createElement("a"), { href: data, download: `turntable.${extension}` });
link.click();
```

### Live poses from a computation

```js
// Each update: the object's pose as a row-major 4x4 matrix in the scene's frame.
socket.onmessage = (e) => {
  const { id, matrix } = JSON.parse(e.data);
  viewer.setTransform(id, matrix);   // unchanged matrices cost nothing
};
```

### Thumbnails

```js
const id = await viewer.add({ url: "models/mug.glb" });
const png = await viewer.capture();   // the view's size, transparent background
document.querySelector("img").src = png;
```

### Reacting to a click

```js
viewer.configure({ interaction: { select: true } });   // only needed after the presentation preset
viewer.on("selected", async ({ id }) => {
  if (!id) return;
  const { items } = await viewer.getState();
  console.log(items.find((i) => i.id === id));
});
```

## Migrating from 1.x

1.x pages loaded `/dist/webview.js` and changed the viewer through its DOM and keys. Those pages
keep working on `/v1/dist/webview.js`, which stays the last 1.x release. Moving to 2.x:

| 1.x hack | 2.x |
|----------|-----|
| synthetic keys `b` `g` `a` (`p`) to hide the box, grid, axes (points) | `config.show: { box: false, grid: false, axes: false }`; the `presentation` preset hides the first three |
| clicking the theme switcher | `config.theme` |
| hiding a panel with CSS | `config.ui.panels` (`false` for none) |
| polling the DOM for `.viewer-scene-item` to know an item loaded | the `itemLoaded` event, or `await viewer.add(…)` |
| clicking checkbox rows / an item's eye or Remove button | `configure({ show })`, `setItemVisible`, `removeItem` |
| reading `#status` for errors | `itemFailed` |
| listening for `saveImage` | `capture` → `captured`, or `saveFile` with `savesFiles` |
