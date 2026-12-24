#!/usr/bin/env python3
"""Writes the gallery's Face Tracking: a video, and over its right half the GNM Head tracked to it, both on the
scene's timeline.

  python3 make-face-tracking.py <gnm_head.npz, v4> <tracked> <clip.mp4> <out folder>

<tracked>: what track-gnm-head.py wrote (its .npz and .json, without the extension). The clip is one of the
synthetic portraits in GNM's repo (gnm/prediction/fitter/sample_data, made with Google Veo, Apache-2.0).
Needs NumPy and Pillow.
"""
import json
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

MODEL = "https://huggingface.co/google/gnm-v4/resolve/8d61589a34a9d2edbaf29a36bf280421f3aab632/v4_0/gnm_head.npz"
BEHIND = 0.3  # how far the video is behind the head, in metres

model_path, tracked, clip, out = sys.argv[1], sys.argv[2], sys.argv[3], Path(sys.argv[4])
out.mkdir(parents=True, exist_ok=True)

# The textures, one per UDIM tile (docs/gnm.md): the model's own quads drawn as a grid on the skin, light eyes with
# a dark iris, white teeth, a tongue.
model = np.load(model_path)
quads, uvs = model["quads"], model["quad_uvs"]
groups = dict(zip(model["vertex_group_names"].tolist(), model["vertex_groups"] > 1e-4))
quads_in = lambda *names: np.logical_and.reduce([groups[name] for name in names])[quads].all(1)
TILES = {
    1001: ("#2f6fe0", quads_in("skin")),
    1003: ("#f4f5f7", quads_in("left_eye", "eye_exteriors")), 1005: ("#f4f5f7", quads_in("right_eye", "eye_exteriors")),
    1006: ("#f7f5ef", quads_in("upper_teeth_and_gums") | quads_in("lower_teeth_and_gums")), 1007: ("#e58a94", quads_in("tongue")),
}
# GNM's eyes have a clear shell. Drawn solid here, it hides the inner eye (1002, 1004), so it gets the iris behind it.
places = model["template_vertex_positions"]
for side in "left_eye", "right_eye":
    inner, outer = np.flatnonzero(groups[side] & groups["eye_interiors"]), np.flatnonzero(groups[side] & groups["eye_exteriors"])
    behind = inner[np.linalg.norm(places[outer, None] - places[None, inner], axis=-1).argmin(1)]
    groups["irises"][outer] = groups["irises"][behind]
corners = np.stack([uvs[..., 0], 1 - uvs[..., 1]], -1)
for tile, (fill, inside) in TILES.items():
    size = 4096 if tile == 1001 else 1024  # drawn large, then halved: smooth lines
    image = Image.new("RGB", (size, size), fill)
    draw = ImageDraw.Draw(image)
    outlines = lambda which: [[tuple(p) for p in quad] for quad in corners[which] * size]
    for quad in outlines(inside & quads_in("gums")):
        draw.polygon(quad, fill="#d98a90")
    if tile in (1003, 1005):  # round, where the quads are too coarse to be
        rim = corners[inside & quads_in("irises")].reshape(-1, 2)
        middle = (rim.min(0) + rim.max(0)) / 2
        radius = (rim.max(0) - rim.min(0)).max() / 2
        for colour, share in ("#3b6ea8", 1), ("#10131a", 0.42):
            draw.ellipse([*((middle - radius * share) * size), *((middle + radius * share) * size)], fill=colour)
    if tile == 1001:
        for quad in outlines(inside):
            draw.line([*quad, quad[0]], fill="#a9c8ff", width=3)
    image.resize((size // 2, size // 2), Image.LANCZOS).save(out / f"{tile}.png", optimize=True)

shutil.copy(f"{tracked}.npz", out / "tracked.npz")
shutil.copy(clip, out / "clip.mp4")

# The video on a plane behind the head, as large as the camera sees it there: the tracker's camera is at the
# scene's origin and looks along +z, y down, as COLMAP's do.
camera = json.loads(Path(f"{tracked}.json").read_text())
assert np.allclose(camera["worldToCamera"], np.eye(4)), "the tracker's camera is not at the origin"
(width, height), (fx, fy) = camera["imageSize"], camera["focalLength"]
assert np.allclose(camera["principalPoint"], [width / 2, height / 2]), "the picture is not centred on the camera"
translation = np.load(f"{tracked}.npz")["translation"]
depth = round(float(translation[:, 2].max()) + BEHIND, 3)
last = (camera["frames"] - 1) / camera["fps"]
keys = [{"t": 0, "value": 0, "ease": "linear"}, {"t": last, "value": 1}]

scene = {"version": 2, "sources": [
    {"type": "configure", "theme": "dark", "upright": True, "show": {"grid": False, "axes": False, "box": False, "shaded": True, "lightMarkers": False},
     "ambient": 0.55, "camera": {"fov": round(float(np.degrees(2 * np.arctan(height / 2 / fy))), 2)},
     "playbackFps": camera["fps"], "split": 2, "splitMode": "slices"},
    {"type": "setView", "position": [0, 0, 0], "target": [0, 0, depth]},
    {"type": "addAsset", "id": "video", "label": "Video", "asset": {"uri": "clip.mp4", "name": "clip.mp4"}},
    # A picture is one unit high, and as wide as its pixels say.
    {"type": "setTransform", "id": "video", "matrix": [
        depth * height / fx, 0, 0, 0, 0, depth * height / fy, 0, 0, 0, 0, 1, depth, 0, 0, 0, 1]},
    {"type": "addAsset", "id": "head", "label": "Tracked GNM Head", "asset": {"uri": MODEL, "name": "gnm_head.npz"}},
    {"type": "setTransform", "id": "head", "matrix": np.eye(4).ravel().tolist()},
    {"type": "setHead", "id": "head", "animation": "tracked.npz", "textures": {str(tile): f"{tile}.png" for tile in TILES}},
    {"type": "setMaterial", "id": "head", "roughness": 0.55},
    {"type": "addLight", "id": "key", "label": "Key", "position": [-0.4, -0.4, -0.1], "intensity": 0.9},
    {"type": "setItemPanes", "id": "head", "panes": [2]},
    {"type": "setTimeline", "timeline": {"duration": camera["frames"] / camera["fps"], "tracks": [
        {"property": "progress", "items": ["video", "head"], "keys": keys}]}},
    {"type": "timeline", "action": "play"},
]}
(out / "scene.json").write_text(json.dumps(scene, indent=1))
print(f"{out}: the head {translation[:, 2].min():.2f}-{translation[:, 2].max():.2f} m away, the video at {depth} m")
