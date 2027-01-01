# 3DView

**An interactive 3D viewer for Gaussian splats, COLMAP reconstructions, meshes and point clouds — in the browser, in your editor, or inside your own web page.**

Open captures and models together in one scene. Light them with shadow-casting lights and environment maps, compare them side by side in split views, play back 4D sequences and animations, break splat objects apart with physics, and export images, video or a replayable scene file. Everything is read and rendered on your device, with **WebGPU** or **WebGL2**: no upload, no server.

The same viewer runs as a **web app**, an **embeddable iframe / JS SDK**, a **VS Code extension** and a **PyCharm / JetBrains plugin**.

**[Live Web Demo](https://s-esposito.github.io/3DView/)** · **[Releases](https://github.com/s-esposito/3DView/releases)** · **[Embedding Reference](https://s-esposito.github.io/3DView/v2/embedding.md)**

---

## Interactive Demos

Click any scene below to open it live in the browser (no install required):

<table>
  <tr>
    <td width="50%" align="center" valign="top"><a href="https://s-esposito.github.io/3DView/?example=christmas"><img src="docs/teasers/christmas.jpg" alt="Christmas Tree"></a><br><a href="https://s-esposito.github.io/3DView/?example=christmas">Christmas Tree</a> — One timeline for a whole scene: a camera circles a fir as its star lights up, 700 bulbs come on one after another, twinkle and chase, and snow falls under northern lights; unfold its bar to edit every key, or save it as a video, upright, square or wide</td>
    <td width="50%" align="center" valign="top"><a href="https://s-esposito.github.io/3DView/?example=bust"><img src="docs/teasers/bust.jpg" alt="Marble Bust"></a><br><a href="https://s-esposito.github.io/3DView/?example=bust">Marble Bust</a> — Material 3DGS (<code>roughness</code> + <code>sss</code>) on a plinth among shapes of gold, copper and plastic, over a shadows-only floor; split in slices: environment light only on the left, a soft-shadowed spot and sun on the right; drag the line. Press <strong>0</strong> to look through its portrait camera: the face sharp, the rest blurred</td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><a href="https://s-esposito.github.io/3DView/?example=helmet"><img src="docs/teasers/helmet.jpg" alt="Damaged Helmet, Four Skies"></a><br><a href="https://s-esposito.github.io/3DView/?example=helmet">Damaged Helmet, Four Skies</a> — PBR <code>.glb</code> mesh in a split view under four environments (an <code>.hdr</code> sky and three presets), each with its own light, named by a text label and grounded by one shadow-catching floor</td>
    <td width="50%" align="center" valign="top"><a href="https://s-esposito.github.io/3DView/?example=garden"><img src="docs/teasers/garden.jpg" alt="Garden (COLMAP)"></a><br><a href="https://s-esposito.github.io/3DView/?example=garden">Garden (COLMAP)</a> — A sparse cloud and its 185 photos on the left; on the right its points colored by height, a section rising through them layer by layer. Click a frustum to look through that photo's camera, the photo laid over the points; or take pictures with the three cameras saved in the scene (a wide shot, a plan from above, and one as photographed): Capture → Cameras</td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><a href="https://s-esposito.github.io/3DView/?example=sloth"><img src="docs/teasers/sloth.jpg" alt="Breakable Sloth"></a><br><a href="https://s-esposito.github.io/3DView/?example=sloth">Breakable Sloth</a> — Interactive 3DGS physics (Shoot, Blast, Drop) with live shadows</td>
    <td width="50%" align="center" valign="top"><a href="https://s-esposito.github.io/3DView/?example=camel"><img src="docs/teasers/camel.jpg" alt="Walking Camel"></a><br><a href="https://s-esposito.github.io/3DView/?example=camel">Walking Camel</a> — Dynamic 4DGS <code>.spz</code> sequence, reconstructed from a video with <a href="https://facebookresearch.github.io/GenIA/">GenIA</a>: frozen mid-step by the timeline while the camera circles it; a warm lamp and a cool spot dim, brighten, change color and cast sharp and soft shadows</td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><a href="https://s-esposito.github.io/3DView/?example=body"><img src="docs/teasers/body.jpg" alt="Living Bronze (GNM Body)"></a><br><a href="https://s-esposito.github.io/3DView/?example=body">Living Bronze (GNM Body)</a> — Google's parametric GNM Body (<code>.npz</code>) as a bronze statue come alive: an eight-second loop of face, hands and body in step with moving lights and camera, its soft shadow on the wall; repose, reshape or recast it in the Inspector (Pose, Expression, Identity, Material)</td>
    <td width="50%" align="center" valign="top"><a href="https://s-esposito.github.io/3DView/?example=street"><img src="docs/teasers/street.jpg" alt="Voxel Street"></a><br><a href="https://s-esposito.github.io/3DView/?example=street">Voxel Street</a> — Voxel grids (<code>.npz</code>, 320,000 cells): a city block in its colors on the left and by semantic class on the right; drag the line. A film of three shots, cut on the timeline: over the block, along with the taxi, and into the crates on its lane, the physics playing with the timeline, so it is the same every time. Turn the view to walk off the set and see through the walls of the house</td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><a href="https://s-esposito.github.io/3DView/?example=face"><img src="docs/teasers/face.jpg" alt="Face Tracking (GNM Head)"></a><br><a href="https://s-esposito.github.io/3DView/?example=face">Face Tracking (GNM Head)</a> — A video on a plane and, in front of it, the GNM Head tracked to it, frame for frame: only the video on the left, the head over it on the right; drag the line, or turn the view to see the face from the side. <a href="docs/gnm.md#track-a-face-in-a-video">Make one</a> from your own clip. The clip, of a person who does not exist, is from the <a href="https://github.com/google/GNM">GNM team</a> (Google, Apache-2.0)</td>
  </tr>
</table>

---

## Quick Start & Install

### Web App (No Install)
Open **[s-esposito.github.io/3DView](https://s-esposito.github.io/3DView/)** and drag-and-drop any supported file, COLMAP folder/zip, or `scene.json` directly onto the viewport. Works on desktop and mobile. Installed as an app (your browser's *Install* or *Add to Home screen*), it also opens files from **Open with** on a computer and from the **Share** menu on Android.

### VS Code Extension
Install the latest release in one command:

```bash
curl -fsSL https://github.com/s-esposito/3DView/releases/download/v2.29.0/3dview-2.29.0.vsix -o /tmp/3dview.vsix && code --install-extension /tmp/3dview.vsix --force && rm /tmp/3dview.vsix
```

Click a `.glb`, `.splat`, `.spz` or `.ksplat` in the Explorer and it opens in 3DView. For the other formats, right-click → **Open in 3DView**, or make 3DView their default viewer with *3DView: Set as Default Viewer for…* in the Command Palette. You can also open files from the **3DView** Activity Bar icon or by drag-and-drop (**hold Shift** when dragging from VS Code's own Explorer). Scenes come back when VS Code restarts, and files reload when they change on disk. **Open Asset Folder** opens every asset inside a directory at once — useful for 4D sequences and Remote-SSH windows where multi-file dialogs aren't available.

### PyCharm / JetBrains Plugin
1. Download `colmapview-pycharm-<version>.zip` from the [latest release](https://github.com/s-esposito/3DView/releases/latest). Do not unzip it.
2. In the IDE: **Settings → Plugins → ⚙ → Install Plugin from Disk…**, pick the zip, and restart.

It needs version 2024.3 or newer. A **3D Viewer** tool window appears on the right, and **Tools** gains *3DView: Open Reconstruction…* and *Open Asset…*. To build it from source, see [jetbrains/README.md](jetbrains/README.md).

### Embed in a Web Page
Drop a model into any page with a single `<iframe>` (zero JavaScript):

```html
<iframe src="https://s-esposito.github.io/3DView/v2/embed.html?asset=https://example.org/mug.glb&preset=presentation"
        style="width: 640px; height: 480px; border: 0"></iframe>
```

Or drive the viewer programmatically with the JS SDK (`/v2/dist/embed.js`: `ThreeDView.mount(el, { config, items, manifest })`) or a replayable `scene.json` manifest (`embed.html?manifest=https://example.org/scene.json`). See the full API & manifest reference in [docs/embedding.md](docs/embedding.md) (also live at [s-esposito.github.io/3DView/v2/embedding.md](https://s-esposito.github.io/3DView/v2/embedding.md)).

---

## Supported Formats

| Type | Formats | Notes |
|---|---|---|
| **COLMAP reconstructions** | `.bin`, `.txt`, `.zip` (web) | Colored sparse cloud + textured camera frustums; click any frustum to look through that photo's camera, the photo laid over the view. Multi-model folders (`sparse/0`, `sparse/1`, …) offer a picker or 4D grouping. |
| **3D Gaussian Splats** | `.ply`, `.splat`, `.spz`, `.ksplat` | Decoded via [Spark](https://sparkjs.dev), rendered via [Radix](https://sparkjs.dev/radix/) (incl. SuperSplat compressed `.ply`). Switch between **Splats**, **Ellipsoids**, and **Points** (`E`). |
| **Material 3DGS (Relightable)** | `.ply` (`roughness` / `metallic` + `nx ny nz`, optional `sss`) | Full PBR shading (GGX specular, wrapped diffuse, subsurface scattering, PMREM IBL) synced with scene lights and tone mapping. |
| **3D Meshes** | `.glb`, `.gltf`, `.obj`, `.ply` | Unlit albedo by default (incl. embedded textures, and an `.obj`'s `.mtl` textures), with lit PBR (`Shift+S`) and wireframe (`W`) modes. A glTF's animations (skinned, morph-target or node) play on its timeline; pick one in the Inspector. |
| **GNM Head** | `.npz` ([GNM](https://github.com/google/GNM)'s `gnm_head.npz`) | Google's parametric head: shape its **Expression** (20 named ones, mixed), **Pose** and **Identity** in the Inspector, play an **Animation** (GNM's parameters per frame, in an `.npz`; [track a face in a video](docs/gnm.md#track-a-face-in-a-video) to get one) on its timeline, and give it **Textures** (GNM's UDIM tiles). See the [guide](docs/gnm.md). |
| **GNM Body** | `.npz` ([GNM v4](https://huggingface.co/google/gnm-v4)'s `gnm_body.npz`) | Google's parametric body, with the head's face and controls: **Expression**, **Pose** (ready-made ones, or a slider per movement), random **Identity** in human proportions, **Animation** and **Textures**. See the [guide](docs/gnm.md). |
| **Point Clouds** | `.ply` (without faces/SH) | Auto-detected; uncolored clouds get distinct palette colors per scene item, and each has its own **Point size**. |
| **3D Point Tracks** | `.npz`, `.npy` | `(steps, tracks, 3)` positions + optional `(steps, tracks)` visibility mask; sliders for trail length, opacity, density, pixel width, and temporal smoothing. |
| **Voxel Grids** | `.npz`, `.npy` | Occupancy and semantic grids as cubes: a dense `(X, Y, Z)` array, or the occupied cells `(N, 3)`, with optional colors, class labels, voxel size and origin ([arrays](docs/embedding.md#voxel-grids)). Reads what TRELLIS, SurroundOcc and Occ3D write. |
| **Pictures and Videos** | `.png`, `.jpg`, `.webp`, `.mp4`, `.webm` | On a flat plane in the scene, fixed or facing the camera; a video plays in step with the [timeline](docs/embedding.md#pictures-and-videos), exact to the frame in captures and exported videos (H.264 `.mp4` recommended). |
| **Breakable 3DGS Physics** | `.npz` (`physics_scene` + `physics_splats`) | Voxel-chunked rigid-body splats simulated in [Box3D](https://github.com/erincatto/box3d) WASM (Drop, Shoot, Blast, Shatter, Crumble). |
| **Environment / HDRI** | `.hdr`, `.exr` | Equirectangular environment maps as scene items (drag-and-drop, or **+** → *Environment* → **Load .hdr / .exr…**) plus built-in procedural presets (*Room*, *Studio*, *Day*, *Sunset*), rotation, and **Show skybox**. A scene can hold several and use one at a time, or one in each pane of a split view. |
| **Scenes** | `scene.json` · `.zip` | The whole setup, from the Scene panel's **▾** menu: **Save** (files as links) or **Save with its files…** (one `.zip` that opens anywhere). **Open…** it there, or drop it on the viewer. |

---

## Capabilities

- **Unified Relighting, Environments & Tone Mapping** — Meshes, ellipsoids, material 3DGS, and opt-in **Relight** plain 3DGS/4DGS share one lighting pipeline: built-in **Studio lights** (hemisphere + key), up to 4 movable **Point**, **Directional / Sun** and **Spot** lights (**+** → *Point light* / *Sun light* / *Spot light*, with a spot's cone angle and edge, **R** to aim a sun or spot, hold **L** to place/aim at pointer, **Cast shadows** for every kind with a **Shadow softness** slider, optional **Light markers** toggle), **Environments** (**+** → *Environment*: the presets *Room*, *Studio*, *Day*, *Sunset* or custom **`.hdr` / `.exr`** maps) with rotation & **Show skybox**, scene-wide **Ambient** IBL, per-asset **Translucency** (`wrap`), editable **Materials** (color, roughness, metalness, the *Matte / Plastic / Metal / Chrome* presets, textures on or off) on meshes, shapes and GNM heads, with roughness and metalness on lit 3DGS too, and **None / ACES** tone mapping. Lighting is off by default: turn on **Shaded** (**Shift+S**).
- **Shapes** — **+** → *Plane*, *Box*, *Sphere*, *Cylinder* or *Cone*: one unit, sized with **S**, a plane placed under the scene and the others standing on it; each with its own **Color**, **Roughness** and **Metalness**, or **Shadows only**: a shadow catcher that grounds a capture with no floor of its own, hiding what is below it.
- **Attached Items & Groups** — Attach any item to another (*Attached to* in its Inspector): a camera on a car, a light in a hand. It goes along by hand, on a timeline and in the physics. A **group** moves, turns, resizes, shows and hides all that is in it, and the Scene list folds.
- **Text Labels** — **+** → *Text*: a label at a point of the scene, or on the selected item, which it then follows (by hand, on a timeline, in the physics). It keeps its size on screen, is in captures and videos, and can name the panes of a split view.
- **Cameras** — **+** → *Camera*: keeps the current view as a shot, with a lens (in mm) and a picture size of its own. **Look through it** (**0**) and its picture is framed: turn the view and *Set to this view* moves the camera there. It can keep looking at a point or an item, and **blur** what is out of focus. It is saved with the scene, and can be moved, turned and animated like any item. The photos of a COLMAP model are cameras too: look through one and fade between photo and scene ([guide](docs/photography.md)).
- **Sections** — **+** → *Section*: a box or a plane that cuts the scene open, to look inside a capture or take away what is around it. Of everything, or of the items you choose; moved, turned and sized like any item, and animated on the timeline.
- **Colors by Data** — *Color by* in an item's Appearance: its depth, its height, the way its surface faces, or a value in its file (a PLY's own properties, COLMAP's reprojection error, classes) or in an `.npy` / `.npz` beside it (drop one while the item is selected), on splats, meshes and points alike. The range is measured, shared between items to compare them, or your own, and a legend in each pane says what the colors stand for.
- **4D Temporal Sequences** — Load a multi-file selection or folder as a single timeline item (`⏱ N`) to scrub or play back reconstructions, meshes, clouds, or fast-swapping 3DGS frames with shared **Playback FPS** and **Loop / Bounce** modes. A glTF's animations and a GNM Head's play on the same timeline, and **Interpolate** draws them between frames.
- **Timeline (Experimental)** — Animate a whole scene from one timeline: items move, turn, orbit and appear, lights change strength, color and place, sequences and animations play, a camera flies, and the film cuts from one camera to another (**Cut to**). Keys with eases, jumps, and *pulse* / *blink* / *flicker* patterns; items in the physics are released, explode or crumble at a set moment, or are rammed by one that moves, the same each time and in the video too; make them in its editor (unfold the **Timeline bar**: drag, copy and ease keys, key the view, turn a setting's diamond on; its **?** says what each sign means), or write it in `scene.json` or over the [embedding API](docs/embedding.md#the-scenes-timeline).
- **Strings of Lights (Experimental)** — **+** → *String of lights*: up to 5000 glowing bulbs along a path, with their own colors, size and glow, lit one after another or as a wave by the timeline.
- **Split View** — Compare up to four panes under one camera (**V**, or the **Split view** panel; the **✕** at a pane's number closes it). The numbers beside each item in the Scene list say which panes show it (**Shift**-click: only that one), lights and environments included; **Link timelines** keeps sequences on the same frame. With **A slice**, the panes are parts of one full-window view instead, with lines you can drag: a before / after comparison. Captures and videos show the split.
- **Multi-Source Scene Composition** — Combine reconstructions, splats, meshes, tracks, and lights in one scene. Each item has visibility, rename, remove, Inspector controls, and a Blender-style transform gizmo (**G** / **R** / **S**) to align sources across coordinate frames.
- **Interactive Physics (Experimental)** — Any mesh, point cloud, splat, or reconstruction can join the Box3D physics as **Static** or **Dynamic** (voxelized into boxes automatically), alongside breakable `.npz` 3DGS objects. Click tools: **Shoot** fires a bullet that punches a hole, **Blast** blows the object apart, **Select** picks an item. In a split view each pane runs its own simulation. Gravity, floor and scene unit are adjustable.
- **Capture & Export** — Save transparent **1× / 2× / 4× PNGs** (with adaptive **Fill point gaps**), of the view or with every **camera** you kept, render **Camera fly-through videos** (MP4 / WebM) along COLMAP poses or the scene's **Timeline** as a seamless loop (9:16, 1:1 or 16:9).
- **Save & Open Scenes** — **New**, **Open** and **Save** (**Ctrl+S**) in the Scene panel, with a mark for unsaved changes: a small `scene.json` that links to its files, or one `.zip` with all of them, to share or to keep. In VS Code, an open `scene.json` follows what a script or an agent writes to it, and your unsaved changes stay. Drop a scene on another to open it or add its items. In VS Code a `scene.json` is edited in its own tab; the web app offers your last scene back.
- **Render from the Command Line** — `node scripts/render.mjs scene.json -o figure.png` (or `.mp4`) draws a scene without a window, so figures can be made again when their data changes; `--turntable 6` films a turn about it, `--report` says what is in the files and which are broken ([guide](docs/render.md)).
- **Built for Large Scenes** — WebGPU compute sorting (with WebGL2 worker fallback), on-demand rendering, streaming download progress bars, lazy downscaled frustum textures (256 resident), and Light / Dark / Dim glassmorphic themes.

---

## Controls & Shortcuts

Press **`?`** anywhere in the viewer (or click **`?`** in the footer) for the live in-app cheat sheet.

### Camera & Navigation (Blender-Parity)

| Action | Input |
|---|---|
| Orbit / Pan / Zoom | **MMB** (or **LMB**) drag / **Shift+MMB** (or **RMB**) drag / **Ctrl+MMB** or scroll |
| Axis-snap orbit to nearest cardinal | hold **Alt** while orbiting |
| Front · Right · Top (opposite with **Ctrl**) / Flip 180° | **1** · **3** · **7** (**Ctrl+** opposite) / **9** (Numpad or top row) |
| Look through the selected camera, or the last one, and back | **0** |
| Step-orbit 15° / Roll ±15° / Zoom step | **2** · **4** · **6** · **8** / **Shift+4** · **6** / **+** · **−** |
| Perspective ↔ Orthographic / Frame selected / Fit all | **5** / **.** / **Home** |
| View pie menu / Walk & Fly mode (WASD + Q/E) | **`** / **Shift+`** |
| Look through a COLMAP photo's camera / Back, or cancel render | click frustum / **Esc** |

### Scene, Editing & Display

| Action | Input |
|---|---|
| Select item / Shoot / Blast (physics bar) | click in viewport (**Esc** returns to Select) |
| Select several items: one more · up to one, in the Scene list · in the view | **Ctrl+click** · **Shift+click** · **Shift+click** |
| Move / Rotate / Scale gizmo on what is selected | **G** / **R** / **S** |
| Timeline: play / pause · step the playhead · next / previous key · add a key | **Space** · **←** / **→** (**Shift**: finer) · **↑** / **↓** · **K** |
| Save the scene / Open one | **Ctrl+S** / **Ctrl+O** |
| Put an item elsewhere in the Scene list, or on another to attach it · one up or down | **Drag its row** · **Alt+↑ / ↓** |
| Duplicate what is selected, with what is attached to it · remove it | **Ctrl+D** · **Delete** |
| Undo / Redo any change of the scene: items added, removed, moved or edited, and the timeline | **Ctrl+Z** / **Ctrl+Shift+Z** |
| Move point light (or aim sun light) to pointer | hold **L** |
| Cycle Gaussians (Splats → Ellipsoids → Points) | **E** |
| Toggle Shaded / Wireframe / Bounding Box | **Shift+S** / **W** / **B** |
| Toggle Points / Frustums / Images | **P** / **F** / **I** |
| Toggle Grid / Axes / Upright (Y-up) | **Shift+G** / **A** / **U** |
| Split view (off → 2 → 3 → 4 panes) | **V** |
| Type exact slider value / Reset slider to default | double-click value / double-click label |

---

## Development

Contributions are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) says how, and [AGENTS.md](AGENTS.md) is for coding agents. Work starts from the `dev` branch and needs Node 22 or newer.

```bash
git clone -b dev https://github.com/s-esposito/3DView.git && cd 3DView && npm ci
npm run build && npm run lint && npm test
```

- **VS Code extension:** open the repo in VS Code and press **F5** to debug, `npm run watch` to rebuild on save, or `./vscode_build.sh` to package `vscode/*.vsix`.
- **PyCharm / JetBrains plugin:** `./jetbrains_build.sh` (requires Gradle 8.10+ and JDK 21).
- **Clean build outputs:** `npm run clean`.

## License & Acknowledgments

[MIT License](LICENSE). The licenses of the third-party software in the builds (three.js, Spark, Radix, Box3D, Mediabunny, the GNM expression decoder and what they contain) are in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt). Glassmorphism UI styling adapted from [fooontic's CodePen](https://codepen.io/fooontic/pen/KwpRaGr). Demo assets include [DamagedHelmet](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/DamagedHelmet) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), © 2018 ctxwing, a rebuild of theblueturtle_'s original, © 2016, [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)), [Venice Sunset](https://polyhaven.com/a/venice_sunset) HDRI (CC0, Poly Haven), the Garden scene from the [Mip-NeRF 360](https://jonbarron.info/mipnerf360/) dataset (Barron et al., CVPR 2022), the Marble Bust (made for 3DView from an image generated with Google's Nano Banana 3), the Breakable Sloth (reconstructed with [GenIA](https://facebookresearch.github.io/GenIA/), Esposito et al., 2026, from a capture of [4DPM](https://makezur.github.io/4DPM/), Mazur et al., CVPR 2026), the Walking Camel (from the [GenIA demo](https://huggingface.co/spaces/facebook/GenIA), out of the [DAVIS](https://davischallenge.org/) dataset's `camel` video, Perazzi et al., CVPR 2016; [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)) and the [GNM Body](https://github.com/google/GNM) model (Apache 2.0, Google), loaded from its Hugging Face release. The sloth and the camel are for non-commercial use only. The GNM expression decoder is bundled (Apache 2.0, Google).
