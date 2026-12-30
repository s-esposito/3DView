# Rendering from the command line

`scripts/render.mjs` turns a scene into a picture or a video without opening a window, so that figures can be made again
when their data changes, on a server or in CI too.

It runs from a clone of this repository, with [Node](https://nodejs.org) 22 or later and Chrome or Chromium installed:

```bash
npm install && npm run build                                # once, and after an update
node scripts/render.mjs figure/scene.json -o figure.png
```

## The scene

- **A `scene.json`**: set the scene up in the viewer, then *Save* in the Scene panel's ▾ menu. Or write one:
  [its format](embedding.md#a-demo-scene-as-a-manifest) is the viewer's messages. Its paths are relative to it.
  One saved as a `.zip`, with its files, is unzipped first.
- **Files**, of any [format](embedding.md#files-and-cors) the viewer opens: `node scripts/render.mjs mesh.glb points.ply -o out.png`.
  They are drawn together, without grid, axes and boxes. Each is an item called as its file: `mesh`, `points`.
- **A folder** with a COLMAP reconstruction, there or in `sparse/0`, and its `images` if there are any:
  `node scripts/render.mjs garden/ -o out.png`. It is an item called as the folder.

**Which way is up.** The viewer takes files as COLMAP writes them, with y pointing down. A `.glb`, most `.obj` files and many meshes have y up, and
come upside down: give `--y-up`, or in a `scene.json` `{ "type": "configure", "upright": false }`. All positions are then in that frame, y up.

A scene may read files from its own folder and those in it. For `../data/mesh.glb`, name a folder that holds both:
`--root ..`. What it gives by `https://` is downloaded.

## Pictures

```bash
node scripts/render.mjs scene.json -o figure.png --size 1600x900 --scale 2 --transparent
node scripts/render.mjs scene.json -o side.png --view 3,-1,0,0,0,0
node scripts/render.mjs scene.json -o late.png --time 4.5
node scripts/render.mjs scene.json -o front.png --camera camera-1 --scale 2
node scripts/render.mjs scene.json -o figures --camera all             # figures/<id>.png with each camera of the scene
```

| Option | Default | |
|--------|---------|-|
| `--camera <id>` | the view | taken with this camera of the scene (**+** → *Camera* keeps the view as one); `all`: with each of them, into the folder `-o`; `garden/DSC07956.JPG`: with the camera of that photo of the reconstruction `garden` |
| `--size <WxH>` | the camera's, or `1280x720` | in pixels |
| `--samples <n>` | `1` | the mean of `n` drawings: smoother edges; `64` with a camera that blurs |
| `--scale <n>` | `1` | `n` times `--size`, with points, lines and texts as large in it as before: for print |
| `--transparent` | | no background |
| `--background <css>` | the scene's | the background's colour |
| `--view <px,py,pz,tx,ty,tz>` | the scene's | the camera's position and the point it looks at, in [the scene's frame](embedding.md#the-scenes-frame) (+y down) |
| `--frame <ids>` | | place the view, or `--camera`, so that these items (`mesh,points`, or `all`) just fill the picture |
| `--from <x,y,z>` | as it looks now | and from which side: the direction from them to the camera. `0,0,-1` from the front, `0,-1,0` from above (y down) |
| `--time <s>` | the scene's, or `0` | where in its [timeline](embedding.md#the-scenes-timeline) |

## Videos

```bash
node scripts/render.mjs scene.json -o clip.mp4 --size 1080x1080 --fps 60     # the scene's timeline, once
node scripts/render.mjs mesh.glb --y-up -o turn.mp4 --turntable 6            # a 6 s turn that loops, always in the picture
node scripts/render.mjs scene.json -o fly.mp4 --cameras garden               # through the cameras of the reconstruction "garden"
```

| Option | Default | |
|--------|---------|-|
| `--camera <id>` | the view | a timeline's video is filmed with this camera of the scene |
| `--size <WxH>` | the camera's, or `1920x1080` | of a timeline's video |
| `--fps <n>` | `30` | frames per second |
| `--turntable <s>` | | one turn about the scene, or the items of `--frame`, this long; `--from` says from how high |
| `--cameras <id>` | | fly through a COLMAP reconstruction's cameras instead, at the size of their images |
| `--samples <n>` | `1` | of the timeline: each frame is the mean of `n` drawings; `16` with a camera that blurs |
| `--scale <n>` | `1` | with `--cameras`: `n` times that size |

Some builds of Chromium cannot write `.mp4`: the video is then a `.webm`, and the command says so.

## Recipes

**Results side by side, from the same camera.** A pane for each, and one camera that fits them all, in `figure.json`:

```json
{ "sources": [
  { "type": "configure", "split": 3, "ui": { "paneLabels": false }, "background": "#ffffff",
    "show": { "grid": false, "axes": false, "box": false } },
  { "type": "addAsset", "id": "baseline", "asset": { "uri": "baseline.ply", "name": "baseline.ply" }, "panes": [1] },
  { "type": "addAsset", "id": "ours", "asset": { "uri": "ours.ply", "name": "ours.ply" }, "panes": [2] },
  { "type": "addAsset", "id": "truth", "asset": { "uri": "truth.ply", "name": "truth.ply" }, "panes": [3] },
  { "type": "addCamera", "id": "figure", "fov": 30, "size": [500, 500] },
  { "type": "frameItems", "camera": "figure", "from": [0.5, -0.3, -1], "margin": 0.1 }
] }
```

```bash
node scripts/render.mjs figure.json --camera figure --scale 2 -o figure.png      # each pane 1000x1000
```

[`frameItems`](embedding.md#frameitems) places the camera, whatever the data's size; [`addText`](embedding.md#addtext) with `panes` labels them.

**The same picture of many files:** `for f in results/*.ply; do node scripts/render.mjs $f --frame all --from 0,-0.3,-1 -o ${f%.ply}.png; done`

**Which results are broken:** `node scripts/render.mjs results/*.ply --report`.

**What a photo of a reconstruction sees:** `node scripts/render.mjs garden/ --camera garden/DSC07956.JPG -o seen.png`.

## What is in a scene

```bash
node scripts/render.mjs results/*.ply --report
node scripts/render.mjs scene.json --report -o report.json
```

No picture: a line for each item, with how much is in it (triangles, points, splats, photos), its box in
[the scene's frame](embedding.md#the-scenes-frame), and what is wrong with it: nothing in it, NaN, a mesh that is inside out,
an item far off all the others, a file that could not be loaded. A `.json` has all of it, as [`report`](embedding.md#report)
does, and with that where each photo of a reconstruction was taken. A picture too warns of items that are empty or hold NaN.

## For both

| Option | Default | |
|--------|---------|-|
| `--root <folder>` | the scene's folder | the folder that the scene may read files from |
| `--gpu` | | draw on the GPU. Without it the processor draws: slower, and the same picture on every machine |
| `--y-up` | | the files given have y up |
| `--timeout <s>` | `300` | give up after this long without a sign of progress; a video tells its frames as it goes |

The path of what was written is printed. If an item cannot be loaded, the command says which and why, writes nothing and
exits with `1`. A camera's image or a texture that is not there is named, and the rest is drawn. The physics stands still, all of it where
it starts, unless the scene's timeline has it (a [`physics` track](embedding.md#settimeline)): then it is as it is at `--time`, and in a video.

Chrome is looked for where it is usually installed; `CHROME_BIN` names another one.
