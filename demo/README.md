# 3DView Demo

A fully client-side web build of **3DView** — the same host-agnostic three.js
viewer used by the VS Code and PyCharm hosts, running in the browser over a thin
file-picker bridge. Nothing is uploaded; all parsing and rendering happen locally.

**Live demo:** [https://s-esposito.github.io/3DView/](https://s-esposito.github.io/3DView/)

## How to use

Everything loads from the **Scene** panel's **+** ("Add to scene") menu — or by
**dragging & dropping** a file or a COLMAP folder straight onto the viewer:

### COLMAP

Picks a **folder**. Choose your **project root** — the directory that contains
both `sparse/` (the model) and `images/` (the source images) — so the camera
frustums get their textures:

```
my-reconstruction/        ← pick this folder
├── sparse/
│   └── 0/
│       ├── cameras.bin    (or cameras.txt)
│       ├── images.bin     (or images.txt)
│       └── points3D.bin   (or points3D.txt)
└── images/
    ├── image_0.jpg
    └── ...
```

The demo finds **every** directory holding a complete `cameras`/`images`/`points3D`
trio (binary or text), at any depth. Pick a parent that contains several models
(e.g. `sparse/0`, `sparse/1`) and a chooser appears so you can load one, some or all
of them — and loading several at once offers to treat them as the timesteps of one
capture. If you pick only the model folder (e.g. `sparse/0`) without the sibling
`images/`, the point cloud and frustums load but the frustums won't be textured.

### Mesh / Point cloud / 3DGS / Tracks

Each entry picks asset files, filtered to that family:

| Entry | Extensions |
|-------|------------|
| Mesh | `.glb` / `.gltf` (recommended), `.obj`, `.ply` |
| Point cloud | `.ply` without faces |
| 3DGS splat | `.ply`, `.splat`, `.spz`, `.ksplat` |
| 3D point tracks, voxel grids | `.npz`, `.npy` |

The filter only chooses what the dialog shows: what an asset *is* comes from the file
itself, so a `.ply` loads correctly as a mesh, a point cloud or a splat whichever
entry you used. You can select **several files at once**, and the viewer then asks
whether they are separate items or the frames of one temporal (4D) item.

### Asset folder

Picks a **folder** and loads every asset file directly inside it — the quick way to
open a per-frame capture as one scrubbable item.

### COLMAP (zip)

Picks a **zipped COLMAP project** and loads it as if its folder had been picked
(`sparse/` + `images/`, at any depth, with the same chooser when it holds several
models). It is the way to open a project on a phone, whose browser can't pick the
folder the model and its images span — compress the project folder (in the Files
app: long-press → **Compress**) and pick the zip. It is unpacked on the device;
nothing is uploaded. Only the model files and images are read from it, and the
archive is read into memory, so very large ones are better opened on a desktop.
Assets need no zip: they are single files, which any picker can select.

Add as many reconstructions and assets as you like; show/hide, rename or remove each
from the Scene panel.

## Viewer controls

| Action | Control |
|--------|---------|
| Rotate / pan / zoom | left-drag / right-drag (or Cmd+drag) / scroll |
| Fly to a camera's view | click its frustum |
| Exit camera view | `Esc` (or ✕ in the info popup) |
| Reset / fit view | `r` |
| Toggle points / frustums / images | `p` / `f` / `i` |
| Toggle shaded / wireframe / bounding box | `s` / `w` / `b` |
| Toggle grid / axes | `g` / `a` |
| Toggle upright (Y-up) orientation | `u` |
| Cycle Gaussians: splats → ellipsoids → points | `e` |

### On a phone or tablet

The demo works with touch: **one finger** rotates, **two fingers** pinch-zoom and
pan, and **tapping** a frustum flies to that camera (**Reset view** in the 3DView
panel leaves it). Keyboard shortcuts have panel equivalents, and a video render shows
a **Cancel** button. Saved PNGs and videos open the share sheet, so you can save them
to Photos or Files.

Folder picking depends on the browser. Where it isn't available (Android Chrome,
older iOS), **COLMAP** and **Asset folder** open a multi-file picker
instead: select `cameras` / `images` / `points3D` (plus the images, for textured
frustums) or the frame files, all together. Most phone pickers select from one folder
at a time, so for a project whose images sit in another folder use **COLMAP (zip)**.

**Install it as an app:** in Safari tap **Share → Add to Home Screen**; in Chrome
(Android) tap **⋮ → Add to Home screen / Install app**. The installed app runs full
screen and, once opened, works offline. Your files still never leave the device.

**Open files with the installed app:** on a computer, **Open with → 3DView** on a file (Chrome and Edge); on Android,
**Share → 3DView** from another app. Android has no type for some files, such as `.ply`, and may not offer 3DView for them.

## Build & run locally

From the repo root (npm workspaces link the packages):

```bash
npm install
npm run build      # builds @3dview/core, then copies its bundle into demo/dist/
```

The home-screen icons in `icons/` are generated: after changing the art, run
`node scripts/make-icons.mjs` from `demo/`.

Then serve the `demo/` directory with any static server (`index.html` references
`dist/demo.js`, which loads `dist/webview.js` from the same folder):

```bash
cd demo && python3 -m http.server 8000   # → http://localhost:8000
```

Deployed to GitHub Pages by `.github/workflows/deploy-demo.yml` on push to `main`.

## Notes & limitations

- **Client-side only** — files never leave your machine; the host hands the viewer
  `blob:` URLs and the core bundle parses them in-browser.
- **Image matching is by basename**, so frustum textures resolve for the typical
  flat `images/` layout; image names reused across subfolders can collide.
- **Large point clouds** (millions of points) parse and render in the browser, so
  performance depends on your hardware. On-demand rendering and lazy, downscaled
  frustum textures keep things responsive.
- **Black / empty viewer?** Press `r` to re-fit the camera to the scene.

## License

MIT — see the [main repository README](../README.md). Third-party software in the bundles: [THIRD_PARTY_LICENSES.txt](../THIRD_PARTY_LICENSES.txt).
