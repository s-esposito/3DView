# GNM Head and GNM Body in 3DView

[GNM](https://github.com/google/GNM) is Google's parametric model of a human head, and since GNM v4 of a
whole body. One file holds every face or body the model can make; 3DView opens it as a live item that you
shape, pose and animate in the viewer. See it move first: the
[Living Bronze](https://s-esposito.github.io/3DView/?example=body) example.

## Open one

1. Download the model from Google's Hugging Face pages:

   | Model | File | Size |
   |---|---|---|
   | GNM Head | [`gnm_head.npz`](https://huggingface.co/google/gnm-v3/resolve/main/v3_0/gnm_head.npz) (v3) | 53 MB |
   | GNM Body, face and hands included | [`gnm_body.npz`](https://huggingface.co/google/gnm-v4/resolve/main/v4_0/gnm_body.npz) (v4) | 79 MB |

2. Drop the file on the viewer, or use **+ → Tracks** (the entry for `.npz` files). In VS Code,
   right-click it and pick **Open in 3DView**.
3. Click the figure, or its row in the Scene list. Its controls are in the Inspector below the list.

The file says which model it is, so its name does not matter. The figure stands upright, in grey, unlit: turn
on **Shaded** (**Shift+S**) to see its form.

## Shape and pose it

| Section | What it does |
|---|---|
| **Body**, **Left / Right arm and leg** (a body) | One click for a whole pose (*Rest*, *T-pose*, *Arms down*, *Wave*, *Walk*), then a slider per movement: bend, lean and turn the torso, raise an arm, bend an elbow, curl the fingers… |
| **Expression** | 20 named expressions. Mix several: their ratios choose the face, their sum how strong it is. *Variation* gives other faces of the same mix. |
| **Pose** (a head), **Head** (a body) | Nod, turn and tilt the head; where the eyes look. |
| **Identity** | *Random* makes another person, *Average* goes back to the model's mean, *Reset* undoes everything set here. |
| **Animation** | Plays a motion file: see [below](#animate-it). |
| **Textures** | Color images for the skin, eyes, teeth and tongue: see [below](#texture-it). |
| **Material** | Color, roughness, metalness, and the *Matte*, *Plastic*, *Metal* and *Chrome* presets. |

**Ctrl+Z** undoes any of it. **Save**, in the Scene panel's ▾ menu, keeps it all.

A body's hips stay where they are when you bend its legs, so its feet can leave the floor or go through it:
move the item (**G**) to put them back. Heads and bodies do not take part in the physics.

## Animate it

An animation is GNM's own parameters, one row per frame, in an `.npz`:

| Array | Head | Body |
|---|---|---|
| `rotations`: each joint's, axis-angle in radians | (frames, 4, 3) | (frames, 64, 3) |
| `expression`: GNM's expression coefficients | (frames, 383) | (frames, 383) |
| `translation`: where the figure is, in meters (optional) | (frames, 3) | (frames, 3) |
| `identity`: one person, or one per frame (optional) | (253) or (frames, 253) | (352) or (frames, 352) |

One of `rotations` and `expression` is enough: the Inspector keeps the rest. This writes a four-second loop
for either model with NumPy alone, a head looking around or a body bending its left elbow:

```python
import sys
import numpy as np

model = np.load(sys.argv[1], allow_pickle=True)  # gnm_head.npz or gnm_body.npz
joints = [str(name) for name in model["joint_names"]]  # 4 for a head, 64 for a body
t = np.linspace(0, 2 * np.pi, 96, endpoint=False)  # 4 s at 24 frames a second

rotations = np.zeros((96, len(joints), 3), np.float32)
if len(joints) == 4:
    rotations[:, joints.index("head"), 1] = np.radians(25) * np.sin(t)
else:
    rotations[:, joints.index("left_elbow"), 1] = np.radians(60) * (1 - np.cos(t))
np.savez("motion.npz", rotations=rotations)
```

Load it with **Animation → Load…** in the Inspector. Do not drop it on the viewer: by itself it is no model.
It plays on the item's timeline; **Playback FPS** sets its speed and **Interpolate** draws between its frames.
To move it in step with lights and the camera, give the scene a [timeline](embedding.md#the-scenes-timeline)
(`progress`), as Living Bronze does.

A head's rotations turn about the head's own axes (nod, turn, tilt). A body's are each in the frame of the
joint's bone, left and right mirrored: the [table of joints](embedding.md#setbody) says which number does what.

[`make-body-performance.py`](../scripts/make-body-performance.py), which wrote the Living Bronze motion, is a
longer example with expressions.

## Track a face in a video

GNM comes with a tracker, which finds the head in every frame of a video. Two scripts of this repository turn what it
finds into a scene: the video on a plane, and the head in front of it, frame for frame, as in the
[Face Tracking](https://s-esposito.github.io/3DView/?example=face) example.

1. Install the tracker, with Python 3.12. The first run downloads about 3.5 GB of models.

   ```bash
   git clone https://github.com/google/GNM.git
   pip install -e "GNM[predict-all]"
   ```

2. Track the clip: one person, the face well in view, and an `.mp4` in H.264, which plays nearly everywhere. Ten seconds
   at 10 frames a second took four minutes on an RTX 4090. Without `--gpu`, a frame can take over a minute.

   ```bash
   python scripts/track-gnm-head.py --gpu face.mp4 face
   ```

   `face.npz` is the head's animation, as [above](#animate-it). `face.json` is the camera it was seen from.

3. Make the scene, with GNM v4's [`gnm_head.npz`](https://huggingface.co/google/gnm-v4/resolve/main/v4_0/gnm_head.npz):

   ```bash
   python scripts/make-face-tracking.py gnm_head.npz face face.mp4 out
   ```

Open `out/scene.json` in VS Code, or drop the folder `out` on the [demo](https://s-esposito.github.io/3DView/). The view is
split in slices: only the video on the left, the head over it on the right. Drag the line between them, or turn the view to
see the head stand in front of its video. The head's grid is GNM's own mesh, drawn into its [textures](#texture-it).

In a scene of your own, leave the head where the tracker has it: give it the identity matrix with
[`setTransform`](embedding.md#settransform), or the viewer stands it up. The tracker's camera is then at the origin of the
[scene's frame](embedding.md#the-scenes-frame), looking along +z.

## Texture it

GNM lays its textures out in UDIM tiles, an image each. Pick them together with **Textures → Load tiles…**;
the number in a file's name says which tile it is (`skin.1001.png`).

| Tile | |
|---|---|
| `1001` | skin: a head's, or a whole body's, laid out differently |
| `1002`, `1003` | left eye: inside, outside |
| `1004`, `1005` | right eye: inside, outside |
| `1006` | teeth and gums |
| `1007` | tongue |

A single image without a number is taken for the skin, and a tile you leave out stays grey. The models come
without textures.

## In a web page

[`setHead`](embedding.md#sethead) and [`setBody`](embedding.md#setbody) do all of this from a page that
embeds the viewer:

```js
const viewer = await ThreeDView.mount("#viewer", {
  config: { show: { shaded: true, studio: true } },
  items: [{ id: "body", url: "https://huggingface.co/google/gnm-v4/resolve/main/v4_0/gnm_body.npz" }],
});
viewer.setBody("body", {
  expressions: { smile_wide: 0.8 },
  head: [0, 20, 0], // degrees: nod, turn, tilt
  joints: { left_elbow: [0, 90, 0] },
  identitySeed: 7,
});
```

## Licenses

The GNM models are Google's, under Apache 2.0. SMPL-X models are not supported.
