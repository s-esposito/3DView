# Cameras: figures you can take again

A camera keeps a shot: where it is taken from, its lens and the size of its picture. It is saved with the scene, so the
same figure can be made again next month, at another resolution, or after the data has changed.

## Keep a shot

1. Turn the view until you like it, then **+ → Camera**. It is in the Scene list, like any item.
2. Press **0**, or **Look through it** in its settings. The view shows what the camera sees, its picture framed.
3. To correct it, turn the view and press **Set to this view**. **Back to camera** drops what you turned. **0** or **Esc**
   takes you back to the view from before.

| Setting | |
|---|---|
| **Projection** | *Persp*, or *Ortho*: no perspective, for plans and comparisons |
| **Focal length** | in mm, as on a full-frame camera: 24 is wide, 50 normal, 85 for portraits |
| **Blur**, **Focus distance** | what is nearer or farther than the focus gets blurred, as with a wide lens; 0 is all sharp. The view through the camera shows it once it stands still. **Focus on…**, then a click in the view, puts the focus on what is there: a mesh, a splat, a point, a track or a bulb |
| **Look at** | a point, or an item: the camera keeps turned to it, wherever either of them moves, with its picture upright. **Autofocus** keeps that sharp |
| **Picture**, **Width**, **Height** | the size of its picture in pixels, whatever the size of your window |

A camera can be moved and turned with the gizmo (**G**, **R**), and animated on the [timeline](embedding.md#the-scenes-timeline):
its place, the point it looks at, its focal length, blur and focus distance.

## Film with it

In the timeline's editor, **Key this view** gives the timeline a camera, with a first key: turn the view, move the playhead,
and press it again. The view then goes with that camera while the timeline plays; turn it at any time, and **Back to
camera** returns. It is a camera like the others: select it to change its lens, let it look at an item, or blur what is out of
focus. **Cut to** goes on with another
camera from the playhead, and the *Shots* row says which has the view when; a video of the timeline has the same cuts.
In the timeline's settings you can choose another camera while there are no cuts, or, in a scene from before 2.21, turn its camera's tracks into an item.

**Ctrl+Z** undoes any of it.

## The photos of a COLMAP model

Each photo of a reconstruction is a camera too. Click its frustum to look through it: the photo lies over the view, and
**Photo opacity** fades between the two, to see how well a cloud, a mesh or a splat fits what was photographed.

A photo stays where it was taken. **Add as a camera** makes a copy that you can move or give another lens.

Lens distortion, a principal point away from the middle, and different `fx` and `fy` are left out. With images that COLMAP has
undistorted, the picture fits its photo to the pixel.

## Take the pictures

- **Capture → Cameras** takes one with each camera that is ticked, at 1×, 2× or 4× its size: a `.png`, or several in one
  `.zip`. The photo you look through is in the list. In a split view, **A file per pane** gives each pane's picture on its own.
- What you see in the frame is what you get, without the photo laid over it. To leave the frustums out, turn them off (**F**); the grid and the axes likewise.
- **From the command line**, without opening the viewer ([guide](render.md)):

  ```bash
  node scripts/render.mjs scene.json --camera all -o figures            # figures/<id>.png, one per camera
  node scripts/render.mjs scene.json --camera garden/DSC08124.JPG -o render.png    # to put beside the photo
  node scripts/render.mjs scene.json --camera camera-1 -o clip.mp4      # the timeline, filmed with a camera
  ```

- **From a web page**: [`addCamera`](embedding.md#addcamera), [`lookThrough`](embedding.md#lookthrough) and
  [`capture`](embedding.md#capture).
