# 3DView (VS Code Extension)

An interactive **WebGPU / WebGL2** 3D viewer right inside VS Code for **COLMAP reconstructions**, **3D/4D Gaussian splats**, **meshes**, **point clouds**, **3D point tracks**, and **breakable 3DGS physics** — all composable in one scene.

Try it without installing anything at the **[live web demo](https://s-esposito.github.io/3DView/)**.

## Supported Formats

| Type | Formats | Highlights |
|---|---|---|
| **COLMAP reconstructions** | `.bin`, `.txt` | Sparse point cloud + textured camera frustums; click a frustum to fly to its POV. |
| **3D / 4D Gaussian Splats** | `.ply`, `.splat`, `.spz`, `.ksplat` | Per-view-sorted splats, solid ellipsoids, or bare centers (`E`); supports material relighting (`roughness`/`metallic`/`sss`) and opt-in **Relight** for plain 3DGS. |
| **Meshes** | `.glb`, `.gltf`, `.obj`, `.ply` | Unlit albedo by default (incl. embedded textures, and an `.obj`'s `.mtl` textures), lit PBR (`Shift+S`), and wireframe (`W`); a glTF's animations play on its timeline. |
| **GNM Head** | `.npz` | [GNM](https://github.com/google/GNM)'s parametric head: expression, pose, identity, animations and UDIM textures in the Inspector. |
| **GNM Body** | `.npz` | GNM v4's parametric body, with the same controls. |
| **Point Clouds** | `.ply` | Auto-detected; uncolored clouds get distinct per-item palette colors. |
| **3D Point Tracks** | `.npz`, `.npy` | Colored trajectories with trail length, opacity, density, pixel width, and smoothing sliders. |
| **Temporal (4D) Sequences** | Multi-file / folder | Scrub or play back per-frame captures with shared FPS and **Loop / Bounce** modes. |
| **Physics (Experimental)** | Any item + breakable `.npz` | Static/Dynamic rigid bodies and breakable 3DGS chunks via Box3D WASM (**Shoot** a hole in them, **Blast** them apart). |
| **Environment / HDRI** | `.hdr`, `.exr` | Scene items (**+** → *Environment*, or drag-and-drop): procedural presets (*Room*, *Studio*, *Day*, *Sunset*) or custom HDRI maps, with rotation and **Show skybox**. |
| **Scene Manifests** | `scene.json` | Export from **Capture → Scene manifest** or drag-and-drop back onto the viewer to reload. |

## Usage

- Use the **3DView** icon in the Activity Bar or the Command Palette: *Open Reconstruction*, *Open Asset*, *Open Asset Folder*, or *Open Empty Viewer*.
- Use the Scene panel's **+** button (including **Point light** and **Sun light**) or right-click files/folders in the VS Code Explorer → **Open in 3DView**.
- **Drag & drop** works from your OS file manager or from VS Code's Explorer (**hold Shift** while dropping from Explorer so VS Code routes the drop to the viewer).
- **Open Asset Folder** opens every asset directly inside a directory in one go — ideal for 4D sequences and Remote-SSH windows.
- **Split view** (**V**): up to four panes under one camera. The numbers beside each item in the Scene list say which panes show it. **A slice**: the panes are parts of one full-window view, with lines you can drag.
- **Capture** saves transparent **1× / 2× / 4× PNGs**, **Camera fly-through videos** (MP4 / WebM), and replayable **`scene.json`** manifests.

## Controls & Shortcuts

Press **`?`** in the viewer for the live shortcut sheet.

| Action | Input |
|---|---|
| Orbit / Pan / Zoom | **MMB** (or **LMB**) drag / **Shift+MMB** (or **RMB**) drag / **Ctrl+MMB** or scroll |
| Axis-snap orbit to nearest cardinal | hold **Alt** while orbiting |
| Front · Right · Top (opposite with **Ctrl**) / Flip 180° | **1** · **3** · **7** (**Ctrl+** opposite) / **9** |
| Step-orbit 15° / Roll ±15° / Zoom step | **2** · **4** · **6** · **8** / **Shift+4** · **6** / **+** · **−** |
| Perspective ↔ Orthographic / Frame selected / Fit all | **5** / **.** / **Home** |
| View pie menu / Walk & Fly mode (WASD + Q/E) | **`** / **Shift+`** |
| Fly to camera POV / Exit POV or cancel render | click frustum / **Esc** |
| Move / Rotate / Scale selected item (gizmo) | **G** / **R** / **S** |
| Undo / Redo scene edits | **Ctrl+Z** / **Ctrl+Shift+Z** |
| Move point light (or aim sun light) to pointer | hold **L** |
| Cycle Gaussians (Splats → Ellipsoids → Points) | **E** |
| Toggle Shaded / Wireframe / Bounding Box | **Shift+S** / **W** / **B** |
| Toggle Points / Frustums / Images | **P** / **F** / **I** |
| Toggle Grid / Axes / Upright (Y-up) | **Shift+G** / **A** / **U** |
| Split view (off → 2 → 3 → 4 panes) | **V** |

## Elsewhere

This extension shares its core with the **[web demo](https://s-esposito.github.io/3DView/)**, the **embeddable iframe / JS SDK**, and the **PyCharm / JetBrains plugin**. See the [project README](https://github.com/s-esposito/3DView) for details.

License: MIT. Third-party software in the bundle: see [THIRD_PARTY_LICENSES.txt](https://github.com/s-esposito/3DView/blob/main/THIRD_PARTY_LICENSES.txt).
