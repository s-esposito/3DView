# 3DView (VS Code Extension)

An interactive **WebGPU / WebGL2** 3D viewer right inside VS Code for **COLMAP reconstructions**, **3D/4D Gaussian splats**, **meshes**, **point clouds**, **3D point tracks**, **voxel grids**, **pictures and videos**, and **breakable 3DGS physics** — all composable in one scene.

Try it without installing anything at the **[live web demo](https://s-esposito.github.io/3DView/)**.

Like it? **[Star 3DView on GitHub](https://github.com/s-esposito/3DView)**. Something broken or missing? **[Open an issue](https://github.com/s-esposito/3DView/issues)**.

## Supported Formats

| Type | Formats | Highlights |
|---|---|---|
| **COLMAP reconstructions** | `.bin`, `.txt` | Sparse point cloud + textured camera frustums; click a frustum to look through that photo's camera, the photo laid over the view. |
| **3D / 4D Gaussian Splats** | `.ply`, `.splat`, `.spz`, `.ksplat` | Per-view-sorted splats, solid ellipsoids, or bare centers (`E`); supports material relighting (`roughness`/`metallic`/`sss`) and opt-in **Relight** for plain 3DGS. |
| **Meshes** | `.glb`, `.gltf`, `.obj`, `.ply` | Unlit albedo by default (incl. embedded textures, and an `.obj`'s `.mtl` textures), lit PBR (`Shift+S`), and wireframe (`W`); a glTF's animations play on its timeline. |
| **GNM Head** | `.npz` | [GNM](https://github.com/google/GNM)'s parametric head: expression, pose, identity, animations and UDIM textures in the Inspector ([guide](https://github.com/s-esposito/3DView/blob/main/docs/gnm.md)). |
| **GNM Body** | `.npz` | GNM v4's parametric body, with the same controls ([guide](https://github.com/s-esposito/3DView/blob/main/docs/gnm.md)). |
| **Point Clouds** | `.ply` | Auto-detected; uncolored clouds get distinct per-item palette colors. |
| **3D Point Tracks** | `.npz`, `.npy` | Colored trajectories with trail length, opacity, density, pixel width, and smoothing sliders. |
| **Voxel Grids** | `.npz`, `.npy` | Occupancy and semantic grids as cubes, dense or as a list of cells ([arrays](https://github.com/s-esposito/3DView/blob/main/docs/embedding.md#voxel-grids)). |
| **Pictures and Videos** | `.png`, `.jpg`, `.webp`, `.mp4`, `.webm` | On a flat plane in the scene, fixed or facing the camera; a video plays in step with the [timeline](https://github.com/s-esposito/3DView/blob/main/docs/embedding.md#pictures-and-videos), exact to the frame in captures and exported videos (H.264 `.mp4` recommended). |
| **Temporal (4D) Sequences** | Multi-file / folder | Scrub or play back per-frame captures with shared FPS and **Loop / Bounce** modes. |
| **Physics (Experimental)** | Any item + breakable `.npz` | Static/Dynamic rigid bodies and breakable 3DGS chunks via Box3D WASM (**Shoot** a hole in them, **Blast** them apart). |
| **Environment / HDRI** | `.hdr`, `.exr` | Scene items (**+** → *Environment*, or drag-and-drop): procedural presets (*Room*, *Studio*, *Day*, *Sunset*) or custom HDRI maps, with rotation and **Show skybox**. |
| **Scenes** | `scene.json`, `.zip` | The whole setup, saved from the Scene panel: its files as links, or with a copy of them all in one `.zip`. |

## Usage

- **Click to open**: a `.glb`, `.splat`, `.spz` or `.ksplat` opens in 3DView, in a tab of its own.
- **Default viewer**: *3DView: Set as Default Viewer for…* in the Command Palette picks which formats open here on a click: also `.gltf`, `.obj`, `.ply`, `.npz`, `.npy` and `scene.json`.
- **Combine files in one scene**: right-click files or folders in the Explorer → **Open in 3DView**. They join the shared 3DView tab, where the Scene panel's **+** adds more.
- The **3DView** icon in the Activity Bar lists what you opened lately; its **+** opens reconstructions, assets, asset folders and scenes.
- **Save scenes**: **Ctrl+S**, or the Scene panel's **▾** menu, writes a `scene.json` that links to its files (what you dropped in from outside goes to a `files` folder beside it). A `scene.json` open in its own tab is edited like any file: a dot while it has changes, **Ctrl+S**, *Revert File*. **Save with its files…** makes one `.zip` to share; opening one unpacks it beside itself first.
- **Scenes come back** when VS Code restarts or the window reloads. **Files reload** when they change on disk (setting `3dview.autoReload`), and the camera stays where it was.
- **Edit a scene from both sides**: when a script, an agent or a text editor writes the open `scene.json`, only what differs changes in the viewer. Your view and your unsaved changes stay; if both changed the same item, 3DView asks whose to use. **Ctrl+Z** takes such a change back. An agent only sees what is saved: with VS Code's *Auto Save* on, that is what you see too.
- **Drag & drop** works from your OS file manager or from VS Code's Explorer (**hold Shift** while dropping from Explorer so VS Code routes the drop to the viewer).
- **Open Asset Folder** opens every asset directly inside a directory in one go — ideal for 4D sequences and Remote-SSH windows.
- **Split view** (**V**): up to four panes under one camera. The numbers beside each item in the Scene list say which panes show it. **A slice**: the panes are parts of one full-window view, with lines you can drag.
- **Attached items and groups**: *Attached to* in an item's Inspector has it go along with another; a group moves, resizes and hides all that is in it.
- **Text labels**: the Scene panel's **+** → *Text* puts one on the selected item, or in the scene; captures and videos have it.
- **Cameras**: **+** → *Camera* keeps the current view as a shot, with its own lens and picture size.
- **Sections**: **+** → *Section* cuts the scene open with a box or a plane, for everything or the items you choose.
- **Colors by data**: *Color by* in an item's Appearance shows its depth, height, surface direction or a value in its file, with a legend. Drop an `.npy` or `.npz` of your own values while the item is selected.
- **Timeline** (experimental): its button on the rail begins one; unfold the bar to add, drag and ease keys for items, lights and the camera. **Cut to** has the film go from one camera to another. It is saved in `scene.json`.
- **Capture** saves transparent **1× / 2× / 4× PNGs** of the view or with every camera you kept, **Camera fly-through** and **Timeline** videos (MP4 / WebM).

## Controls & Shortcuts

Press **`?`** in the viewer for the live shortcut sheet.

| Action | Input |
|---|---|
| Orbit / Pan / Zoom | **MMB** (or **LMB**) drag / **Shift+MMB** (or **RMB**) drag / **Ctrl+MMB** or scroll |
| Axis-snap orbit to nearest cardinal | hold **Alt** while orbiting |
| Front · Right · Top (opposite with **Ctrl**) / Flip 180° | **1** · **3** · **7** (**Ctrl+** opposite) / **9** |
| Look through the selected camera, or the last one, and back | **0** |
| Step-orbit 15° / Roll ±15° / Zoom step | **2** · **4** · **6** · **8** / **Shift+4** · **6** / **+** · **−** |
| Perspective ↔ Orthographic / Frame selected / Fit all | **5** / **.** / **Home** |
| View pie menu / Walk & Fly mode (WASD + Q/E) | **`** / **Shift+`** |
| Look through a photo's camera / Back, or cancel render | click frustum / **Esc** |
| Select one more item · up to one (Scene list) | **Ctrl+click** · **Shift+click** |
| Move / Rotate / Scale what is selected (gizmo) | **G** / **R** / **S** |
| Timeline: play / pause · step · next / previous key · add a key | **Space** · **←** / **→** · **↑** / **↓** · **K** |
| Save the scene | **Ctrl+S** |
| Reorder or attach items (Scene list) | **Drag a row** · **Alt+↑ / ↓** |
| Duplicate · remove what is selected | **Ctrl+D** · **Delete** |
| Undo / Redo any change of the scene | **Ctrl+Z** / **Ctrl+Shift+Z** |
| Move point light (or aim sun light) to pointer | hold **L** |
| Cycle Gaussians (Splats → Ellipsoids → Points) | **E** |
| Toggle Shaded / Wireframe / Bounding Box | **Shift+S** / **W** / **B** |
| Toggle Points / Frustums / Images | **P** / **F** / **I** |
| Toggle Grid / Axes / Upright (Y-up) | **Shift+G** / **A** / **U** |
| Split view (off → 2 → 3 → 4 panes) | **V** |

## Elsewhere

This extension shares its core with the **[web demo](https://s-esposito.github.io/3DView/)**, the **embeddable iframe / JS SDK**, and the **PyCharm / JetBrains plugin**. See the [project README](https://github.com/s-esposito/3DView) for details.

License: MIT. Third-party software in the bundle: see [THIRD_PARTY_LICENSES.txt](https://github.com/s-esposito/3DView/blob/main/THIRD_PARTY_LICENSES.txt).
