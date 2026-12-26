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
  They are drawn together, without grid, axes and boxes.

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
| `--time <s>` | the scene's, or `0` | where in its [timeline](embedding.md#the-scenes-timeline) |

## Videos

```bash
node scripts/render.mjs scene.json -o clip.mp4 --size 1080x1080 --fps 60     # the scene's timeline, once
node scripts/render.mjs scene.json -o fly.mp4 --cameras garden               # through the cameras of the reconstruction "garden"
```

| Option | Default | |
|--------|---------|-|
| `--camera <id>` | the view | a timeline's video is filmed with this camera of the scene |
| `--size <WxH>` | the camera's, or `1920x1080` | of a timeline's video |
| `--fps <n>` | `30` | frames per second |
| `--cameras <id>` | | fly through a COLMAP reconstruction's cameras instead, at the size of their images |
| `--samples <n>` | `1` | of the timeline: each frame is the mean of `n` drawings; `16` with a camera that blurs |
| `--scale <n>` | `1` | with `--cameras`: `n` times that size |

Some builds of Chromium cannot write `.mp4`: the video is then a `.webm`, and the command says so.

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
| `--timeout <s>` | `300` | give up after this long |

The path of what was written is printed. If an item cannot be loaded, the command says which and why, writes nothing and
exits with `1`. A camera's image or a texture that is not there is named, and the rest is drawn. The physics stands still, all of it where
it starts.

Chrome is looked for where it is usually installed; `CHROME_BIN` names another one.
