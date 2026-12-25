#!/usr/bin/env python3
"""The Christmas example, made of our own shapes only: `python3.12 scripts/make-christmas.py <folder>`
writes tree-2.16.glb (a fir, its baubles, gifts, the snow it stands in), snow.glb (snowfall, an animation that
loops), sky.hdr (the night around it) and scene.json (them, a gift that falls, three strings of lights, four lights and a 20 s timeline). Needs numpy.

The timeline is the gallery's show of what a timeline can do: keep one of each kind of track, ease and pattern in it.

Made y up, in metres, and written y down, as the viewer's scenes are."""
import json
import struct
import sys
from pathlib import Path

import numpy as np

rng = np.random.default_rng(24)
HEIGHT, RADIUS = 2.1, 0.82  # the fir's, without its star
BASE = 0.32  # its lowest branches
TAU = 2 * np.pi
AMBIENT = 0.9, 1.4  # how much the night sky lights the scene, before the lights are on and with them


# --- Shapes: (positions, normals), three rows a triangle ---------------------------------------------

def faceted(tris):
    """Triangles (n, 3, 3) with their own flat normals."""
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    return tris.reshape(-1, 3), np.repeat(n, 3, axis=0)


def surface(f, nu, nv):
    """The smooth surface f(u, v), u and v from 0 to 1."""
    u, v = np.meshgrid(np.linspace(0, 1, nu + 1), np.linspace(0, 1, nv + 1), indexing="ij")
    e = 1e-4
    p = f(u, v)
    n = np.cross(f(u, v + e) - f(u, v - e), f(u + e, v) - f(u - e, v))
    n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-12)
    a, b, c, d = (np.s_[:-1, :-1], np.s_[1:, :-1], np.s_[1:, 1:], np.s_[:-1, 1:])
    grid = lambda x: np.stack([x[a], x[c], x[b], x[a], x[d], x[c]], axis=2).reshape(-1, 3)
    return grid(p), grid(n)


def ball(center, r, nu=20, nv=12):
    def f(u, v):
        a, b = u * TAU, np.clip(v, 0.001, 0.999) * np.pi
        return np.stack([np.cos(a) * np.sin(b), np.cos(b), np.sin(a) * np.sin(b)], -1) * r + center
    return surface(f, nu, nv)


def box(center, size, turn=0.0):
    s = np.array(size) / 2
    tris = []
    for axis in range(3):
        for sign in (-1, 1):
            u, v = np.eye(3)[(axis + 1) % 3], np.eye(3)[(axis + 2) % 3]
            n = np.eye(3)[axis] * sign
            q = [n - sign * u - v, n + sign * u - v, n + sign * u + v, n - sign * u + v]
            tris += [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]
    c, d = np.cos(turn), np.sin(turn)
    return faceted(np.array(tris) * s @ np.array([[c, 0, -d], [0, 1, 0], [d, 0, c]]) + center)


def join(parts):
    return tuple(np.concatenate(x) for x in zip(*parts))


# --- The fir ----------------------------------------------------------------------------------------

def outline(h):
    """How far its branches reach at height h."""
    f = np.clip((h - BASE) / (HEIGHT - BASE), 0, 1)
    return RADIUS * (1 - f) ** 0.92 + 0.02


def twig(p, direction, length, needles, out, colors, wood):
    """A bent twig from p, with needles all around it."""
    t = np.linspace(0, 1, 7)[:, None]
    line = p + direction * length * t + np.array([0, -0.16, 0]) * length * t ** 2 + np.array([0, 0.14, 0]) * length * t ** 4
    wood.append((line[:-1], line[1:]))
    at = rng.random(needles) ** 0.8
    i = np.minimum((at * 6).astype(int), 5)
    start = line[i] + (line[i + 1] - line[i]) * (at * 6 - i)[:, None]
    along = direction
    side = np.cross(along, [0, 1, 0]); side /= np.linalg.norm(side)
    up = np.cross(side, along)
    a = rng.random(needles) * TAU
    around = np.cos(a)[:, None] * side + np.sin(a)[:, None] * up
    d = 0.62 * along + around
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    size = (0.036 + 0.016 * rng.random(needles)) * (1 - 0.35 * at)
    w = np.cross(d, around + rng.normal(0, 0.4, (needles, 3)))
    w /= np.linalg.norm(w, axis=1, keepdims=True)
    tri = np.stack([start - w * 0.0038, start + w * 0.0038, start + d * size[:, None]], 1)
    # Lit as the twig is, not as flat blades: their normals point away from it.
    n = around * 0.8 + np.array([0, 0.45, 0]) + d * 0.3
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    frost = np.clip(np.sin(a) * 1.1 - 0.25 + rng.normal(0, 0.25, needles), 0, 1) * (0.25 + 0.75 * at)
    green = np.array([0.018, 0.085, 0.040]) * (0.65 + 0.8 * rng.random((needles, 1)))
    c = green + (np.array([0.62, 0.72, 0.80]) - green) * (0.5 * frost)[:, None]
    out.append((tri.reshape(-1, 3), np.repeat(n, 3, axis=0)))
    colors.append(np.repeat(c, 3, axis=0))


def fir():
    needles, colors, wood, tips = [], [], [], []
    count = 230
    for k in range(count):
        f = (k + 0.5) / count
        h = BASE + (HEIGHT - 0.06 - BASE) * f ** 1.12
        a = k * 2.39996 + rng.normal(0, 0.15)
        reach = outline(h) * rng.uniform(0.86, 1.06)
        rise = -0.22 + 0.75 * f ** 2
        d = np.array([np.cos(a), rise, np.sin(a)]); d /= np.linalg.norm(d)
        p = np.array([0, h, 0])
        n = int(35 + 230 * reach / RADIUS)
        twig(p, d, reach, n, needles, colors, wood)
        flat = np.array([-np.sin(a), 0, np.cos(a)])
        for s in np.arange(0.3, 0.95, 0.13 if reach > 0.3 else 0.22):
            for side in (-1, 1):
                q = p + d * reach * s + np.array([0, -0.16, 0]) * reach * s ** 2
                e = d * 0.75 + flat * side * 0.8 + np.array([0, 0.05, 0]); e /= np.linalg.norm(e)
                length = reach * (1.02 - s) * 0.55
                if length > 0.03:
                    twig(q, e, length, int(5 + 185 * length), needles, colors, wood)
        tips.append((h, a, reach, p + d * reach * 0.93 + np.array([0, -0.10 * reach, 0])))
    # Wood: the trunk, and a thin three-sided prism along every twig.
    a0 = np.concatenate([w[0] for w in wood]); a1 = np.concatenate([w[1] for w in wood])
    axis = a1 - a0; axis /= np.linalg.norm(axis, axis=1, keepdims=True)
    s = np.cross(axis, [0.3, 1, 0.2]); s /= np.linalg.norm(s, axis=1, keepdims=True)
    t = np.cross(axis, s)
    ring = [0.0035 * (np.cos(q) * s + np.sin(q) * t) for q in (0, TAU / 3, 2 * TAU / 3)]
    tris = np.concatenate([np.stack(x, 1) for i in range(3) for x in (
        (a0 + ring[i], a0 + ring[(i + 1) % 3], a1 + ring[i]), (a0 + ring[(i + 1) % 3], a1 + ring[(i + 1) % 3], a1 + ring[i]))])
    trunk = surface(lambda u, v: np.stack([np.cos(u * TAU) * (0.06 - 0.052 * v), v * (HEIGHT - 0.03), np.sin(u * TAU) * (0.06 - 0.052 * v)], -1), 14, 8)
    return join(needles), np.concatenate(colors), join([faceted(tris), trunk]), tips


def baubles(tips):
    """Hung from branches spread over the tree, by kind."""
    kinds, placed = {"gold": [], "red": [], "silver": []}, []
    order = rng.permutation(len(tips))
    for i in order:
        h, _, reach, tip = tips[i]
        r = 0.036 + 0.012 * rng.random()
        c = tip * [0.97, 1, 0.97] - [0, r + 0.02, 0]
        if reach < 0.12 or c[1] < 0.42 or any(np.linalg.norm(c - q) < 0.2 for q in placed):
            continue
        name = list(kinds)[len(placed) % 3]
        placed.append(c)
        kinds[name] += [ball(c, r), ball(c + [0, r + 0.003, 0], 0.008, 8, 6)]
    return {k: join(v) for k, v in kinds.items()}


def gifts():
    paper = {"red": [], "green": [], "cream": []}
    ribbon = []
    for name, x, z, size, turn in [
        ("red", 0.62, 0.52, (0.34, 0.24, 0.30), 0.4), ("cream", -0.60, 0.60, (0.26, 0.30, 0.26), -0.3),
        ("green", 0.18, 0.86, (0.40, 0.16, 0.26), 0.1), ("cream", 0.80, -0.35, (0.30, 0.20, 0.36), 1.0),
        ("red", -0.75, -0.40, (0.28, 0.26, 0.28), 0.7), ("green", -0.15, -0.85, (0.32, 0.30, 0.30), 0.2)]:
        w, h, d = size
        c = np.array([x, h / 2 + 0.01, z])
        paper[name].append(box(c, size, turn))
        ribbon += [box(c, (w + 0.006, h + 0.006, 0.032), turn), box(c, (0.032, h + 0.006, d + 0.006), turn)]
        for k in range(4):  # a bow: four loops
            q = turn + k * TAU / 4 + 0.6
            o = np.array([np.cos(q), 0, np.sin(q)])
            loop = lambda u, v, o=o, c=c, h=h: (c + [0, h / 2 + 0.004, 0]
                + o * (0.045 * (1 - np.cos(u * TAU)))[..., None] + np.array([0, 1, 0]) * (0.030 * np.sin(u * TAU) + 0.014 * (1 - np.cos(u * TAU)))[..., None]
                + np.cross(o, [0, 1, 0]) * ((v - 0.5) * 0.03)[..., None])
            ribbon.append(surface(loop, 16, 1))
    return {k: join(v) for k, v in paper.items()}, join(ribbon)


def bumps(x, z):
    r = np.hypot(x, z)
    return (0.05 * np.sin(1.3 * x + 0.5) * np.cos(1.1 * z) + 0.02 * np.sin(3.1 * x + z) + 0.02 * np.cos(2.7 * z - 1.4 * x)) * np.clip((r - 0.9) / 1.5, 0, 1) \
        + 0.05 * np.exp(-(r / 0.35) ** 2)


def ground(radius=11):
    def f(u, v):
        r, a = radius * np.clip(v, 0, 1) ** 1.6, u * TAU
        x, z = r * np.cos(a), r * np.sin(a)
        return np.stack([x, bumps(x, z), z], -1)
    p, n = surface(f, 72, 48)
    near = np.linalg.norm(p[:, [0, 2]], axis=1) < 1e-3
    n[near] = [0, 1, 0]
    return p, n * np.sign(n[:, 1:2] + 1e-9)


def forest():
    """Firs far off, as silhouettes: a trunk in the snow, and boughs that hang down to it."""
    rng = np.random.default_rng(3)
    cone = lambda rim, top: faceted(np.stack([rim, np.repeat(top[None], len(rim), 0), np.roll(rim, -1, 0)], 1))
    parts = []
    for k in range(34):
        a, r = k / 34 * TAU + rng.normal(0, 0.05), rng.uniform(5.0, 6.3)
        h, wide, tiers = rng.uniform(1.4, 3.1), rng.uniform(0.19, 0.25), rng.integers(8, 11)
        x, z = r * np.cos(a), r * np.sin(a)
        foot = np.array([x, bumps(x, z) - 0.05 * h, z])  # its lowest boughs under the snow
        q = np.arange(6) / 6 * TAU
        parts.append(cone(foot + np.stack([0.028 * h * np.cos(q), np.zeros(6), 0.028 * h * np.sin(q)], 1), foot + [0, 0.8 * h, 0]))
        for t in range(tiers):
            f = t / tiers
            n = 18
            q = np.arange(n) / n * TAU + rng.uniform(0, 1)
            tip = np.arange(n) % 2 == 0  # a bough's, or the gap to the next one
            w = h * wide * (1 - f) ** 0.85 * np.where(tip, rng.uniform(0.85, 1.12, n), rng.uniform(0.55, 0.7, n))
            y = h * (0.045 + 0.9 * f) + np.where(tip, -h * 0.035 * rng.uniform(0.6, 1.5, n), h * 0.02)
            parts.append(cone(foot + np.stack([w * np.cos(q), y, w * np.sin(q)], 1), foot + [0, min(h, h * (0.045 + 0.9 * f + 0.23)), 0]))
    return join(parts)


def far_forest(radius, count, seed):
    """Firs behind those, flat: from the clearing nobody sees their side."""
    rng = np.random.default_rng(seed)
    tris = []
    for k in range(count):
        a, r = (k + rng.uniform(-0.35, 0.35)) / count * TAU, radius + rng.uniform(-0.4, 0.4)
        x, z = r * np.cos(a), r * np.sin(a)
        h, wide, tiers = rng.uniform(1.5, 3.2), rng.uniform(0.17, 0.24), rng.integers(8, 12)
        across, foot = np.array([-np.sin(a), 0, np.cos(a)]), np.array([x, bumps(x, z) - 0.05 * h, z])
        for t in range(tiers):
            f = t / tiers
            left, right = h * wide * (1 - f) ** 0.85 * rng.uniform(0.8, 1.15, 2)
            low = foot + [0, h * 0.95 * f, 0]
            tris.append([low - across * left - [0, h * 0.03, 0], low + across * right - [0, h * 0.03, 0], foot + [0, h * min(1, 0.95 * f + 0.25), 0]])
    return faceted(np.array(tris))


def star_body(center, r):
    """A five-pointed star, raised in the middle, front and back."""
    q = np.pi / 2 + np.arange(11) * TAU / 10
    rr = np.where(np.arange(11) % 2 == 0, r, 0.45 * r)
    rim = np.stack([rr * np.cos(q), rr * np.sin(q), np.zeros(11)], 1)
    tris = [[[0, 0, z], a, b][:: 1 if z > 0 else -1] for z in (0.035, -0.035) for a, b in zip(rim, rim[1:])]
    return faceted(np.array([[np.array(v, float) for v in t] for t in tris]) + center)


# --- glTF -------------------------------------------------------------------------------------------

class Glb:
    def __init__(self):
        self.bin = b""
        self.d = dict(asset={"version": "2.0", "generator": "3DView make-christmas.py"}, scene=0, scenes=[{"nodes": []}],
                      nodes=[], meshes=[], materials=[], accessors=[], bufferViews=[], extensionsUsed=[])

    def data(self, x, kind, component, target=None, **more):
        raw = x.tobytes()
        self.d["bufferViews"].append(dict(buffer=0, byteOffset=len(self.bin), byteLength=len(raw), **({"target": target} if target else {})))
        self.bin += raw + b"\0" * (-len(raw) % 4)
        self.d["accessors"].append(dict(bufferView=len(self.d["bufferViews"]) - 1, componentType=component, count=len(x), type=kind, **more))
        return len(self.d["accessors"]) - 1

    def material(self, name, color, rough=0.8, metal=0.0, unlit=False, both=False):
        self.d["materials"].append(dict(name=name, doubleSided=both, pbrMetallicRoughness=dict(
            baseColorFactor=[*color, 1], roughnessFactor=rough, metallicFactor=metal), **({"extensions": {"KHR_materials_unlit": {}}} if unlit else {})))
        if unlit and "KHR_materials_unlit" not in self.d["extensionsUsed"]:
            self.d["extensionsUsed"].append("KHR_materials_unlit")
        return len(self.d["materials"]) - 1

    def mesh(self, name, shape, material, color=None):
        p, n = (x * [1, -1, -1] for x in shape)  # y down, as the viewer's scenes are (a turn, so faces keep their side)
        # Every triangle faces the way it is lit: a double-sided material turns the normals of the others over.
        t, m = p.reshape(-1, 3, 3), n.reshape(-1, 3, 3)
        away = np.einsum("ij,ij->i", np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]), m.sum(1)) < 0
        for x in (t, m) if color is None else (t, m, color.reshape(-1, 3, 3)):
            x[away] = x[away][:, ::-1]
        p = p.astype("<f4")
        attributes = dict(POSITION=self.data(p, "VEC3", 5126, 34962, min=p.min(0).tolist(), max=p.max(0).tolist()))
        small = np.zeros((len(n), 4), "i1"); small[:, :3] = np.round(n * 127)  # a signed byte each: KHR_mesh_quantization
        attributes["NORMAL"] = self.data(small, "VEC3", 5120, 34962, normalized=True)
        self.d["bufferViews"][-1]["byteStride"] = 4
        if "KHR_mesh_quantization" not in self.d["extensionsUsed"]:
            self.d["extensionsUsed"].append("KHR_mesh_quantization")
            self.d["extensionsRequired"] = ["KHR_mesh_quantization"]
        if color is not None:
            c = np.full((len(color), 4), 255, "u1"); c[:, :3] = np.round(np.clip(color, 0, 1) * 255)
            attributes["COLOR_0"] = self.data(c, "VEC4", 5121, 34962, normalized=True)
        self.d["meshes"].append(dict(name=name, primitives=[dict(attributes=attributes, material=material)]))
        self.d["nodes"].append(dict(name=name, mesh=len(self.d["meshes"]) - 1))
        self.d["scenes"][0]["nodes"].append(len(self.d["nodes"]) - 1)
        return len(self.d["nodes"]) - 1

    def save(self, path):
        self.d["buffers"] = [{"byteLength": len(self.bin)}]
        d = {k: v for k, v in self.d.items() if v != []}
        text = json.dumps(d, separators=(",", ":")).encode()
        text += b" " * (-len(text) % 4)
        path.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(self.bin)) + struct.pack("<I4s", len(text), b"JSON") + text
                         + struct.pack("<I4s", len(self.bin), b"BIN\0") + self.bin)
        print(f"{path}: {path.stat().st_size / 1e6:.1f} MB")


def tree_glb(path, tips, needles, colors, wood):
    g = Glb()
    g.mesh("needles", needles, g.material("needles", (1, 1, 1), 0.75, both=True), colors)
    g.mesh("wood", wood, g.material("wood", (0.10, 0.055, 0.03), 0.9))
    looks = {"gold": ((1.0, 0.62, 0.20), 0.18, 1), "red": ((0.62, 0.02, 0.03), 0.22, 0.6), "silver": ((0.85, 0.88, 0.95), 0.15, 1)}
    for name, shape in baubles(tips).items():
        g.mesh(f"baubles {name}", shape, g.material(name, *looks[name]))
    papers, ribbon = gifts()
    for name, color in {"red": (0.50, 0.03, 0.04), "green": (0.03, 0.20, 0.10), "cream": (0.75, 0.66, 0.50)}.items():
        g.mesh(f"gifts {name}", papers[name], g.material(f"paper {name}", color, 0.45))
    g.mesh("star", star_body(np.array([0, HEIGHT + 0.10, 0]), 0.115), g.material("star", (1.0, 0.60, 0.16), 0.3, 1))
    g.mesh("ribbons", ribbon, g.material("ribbon", (1.0, 0.66, 0.24), 0.3, 0.8, both=True))
    g.mesh("snow", ground(), g.material("snow", (0.62, 0.70, 0.84), 0.95, both=True))
    g.mesh("forest", forest(), g.material("forest", (0.006, 0.012, 0.026), unlit=True, both=True))
    for row, (radius, count, color) in enumerate([(7.9, 46, (0.015, 0.031, 0.058)), (9.8, 60, (0.027, 0.054, 0.092))]):  # paler the farther
        g.mesh(f"far forest {row + 1}", far_forest(radius, count, row), g.material(f"far forest {row + 1}", color, unlit=True, both=True))
    g.save(path)


def snow_glb(path, seconds=10, cell=4.0, radius=3.5):
    """Flakes in cells one above the other, which sink by whole cells: the end is the start again."""
    g = Glb()
    flake = ball(np.zeros(3), 1, 6, 3)[0].reshape(-1, 3, 3)
    material = g.material("flakes", (0.72, 0.80, 0.95), unlit=True)
    channels, samplers = [], []
    times = g.data(np.array([0, seconds], "<f4"), "SCALAR", 5126, min=[0], max=[seconds])
    for n, (count, cells, size) in enumerate([(380, 1, 0.006), (240, 2, 0.008)]):
        r, a = radius * np.sqrt(rng.random(count)), rng.random(count) * TAU
        c = np.stack([r * np.cos(a), rng.random(count) * cell, r * np.sin(a)], 1)
        c = c[r > 0.25]
        stack = np.concatenate([c + [0, cell * k, 0] for k in range(cells + 1)])
        tris = (stack[:, None, None] + flake * size).reshape(-1, 3, 3)
        node = g.mesh(f"flakes {n + 1}", faceted(tris), material)
        path_ = g.data(np.array([[0, 0, 0], [0, cell * cells, 0]], "<f4"), "VEC3", 5126)  # y down: +y is down
        samplers.append(dict(input=times, output=path_, interpolation="LINEAR"))
        channels.append(dict(sampler=n, target=dict(node=node, path="translation")))
    g.d["animations"] = [dict(name="snowfall", channels=channels, samplers=samplers)]
    g.save(path)


# --- The scene --------------------------------------------------------------------------------------

def points(p):
    return [[round(float(x), 4), round(float(-y), 4), round(float(-z), 4)] for x, y, z in p]


def coil(turns, start, stretch, lo=0.46, hi=HEIGHT - 0.1, n=180):
    f = np.linspace(0, 1, n)
    a = start + turns * TAU * f ** 0.9
    h = lo + (hi - lo) * f
    r = outline(h) * stretch + 0.012
    return points(np.stack([r * np.cos(a), h + 0.012 * np.sin(9 * a), r * np.sin(a)], 1))


def star(center, r):
    """A five-pointed star's outline, closed; twice each corner's neighbourhood, so it stays sharp."""
    q = np.pi / 2 + np.arange(11) * TAU / 10
    rr = np.where(np.arange(11) % 2 == 0, r, 0.45 * r)
    corners = np.stack([rr * np.cos(q), rr * np.sin(q), np.zeros(11)], 1) + center
    line = np.concatenate([a + (b - a) * np.linspace(0, 1, 6)[:-1, None] for a, b in zip(corners, corners[1:])] + [corners[-1:]])
    return points(line)


def keys(*rows):
    return [dict(t=r[0], value=r[1], **({"ease": r[2]} if len(r) > 2 else {})) for r in rows]


def track(prop, items=None, k=None, **more):
    return dict(property=prop, **({"items": items} if items else {}), **({"keys": k} if k else {}), **more)


def aim(position):
    """The Euler angles that turn a light at `position` (y up) toward the scene."""
    x, y, z = -np.array(points([position])[0]) / np.linalg.norm(position)
    return [round(float(v), 2) for v in np.degrees([np.arctan2(-y, z), np.arcsin(x), 0])]


def scene():
    top = HEIGHT + 0.10
    out = [18, 19.6]  # everything goes dark, and it starts again
    flight = [(0, 0.5, 2.1, -1.9), (3, 1.9, 1.9, -1.7), (7.5, 2.7, 0.9, 1.5), (12, -1.2, 1.3, 3.9), (16, -4.3, 1.5, -0.6), (20, 0.5, 2.1, -1.9)]
    spot = lambda up: [0.42, round(-0.13 - up, 3), 1.02]
    gift = ["gift", "ribbon-1", "ribbon-2"]
    timeline = dict(duration=20, camera="film", tracks=[
        # The star, then the garland from the bottom up, then the little lights; the night takes them back.
        track("intensity", ["star"], keys((0.6, 0, [0.3, 0, 0.35, 2.2]), (2, 1.4), (out[0], 1.4), (out[1], 0))),  # up beyond, and back
        track("intensity", ["star-light"], keys((0.6, 0), (1.3, 0.1), (2.2, 0.04), (out[0], 0.04), (out[1], 0))),
        track("reveal", ["garland"], keys((2, 0, "linear"), (7, 1))),
        track("intensity", ["garland"], keys((out[0] - 0.6, 2.2), (out[1] - 0.3, 0)), pattern=dict(kind="pulse", period=2, depth=0.7, spread=5)),
        track("shift", ["garland"], keys((7, 0, "linear"), (17, 25))),
        track("intensity", ["twinkle"], keys((6.5, 0), (8.5, 1.3), (out[0] - 0.3, 1.3), (out[1], 0)), pattern=dict(kind="flicker", period=1, depth=0.95)),
        # What they light: the snow around, in the garland's colours, and a warm glow at the height of it.
        track("intensity", ["glow"], keys((2, 0), (7, 0.2), (12.5, 0.2), (14.5, 0.42), (17, 0.42), (out[1], 0))),
        track("color", ["glow"], keys((7, "#ff9a4a"), (8.5, "#ff4a4a"), (10, "#4a8cff"), (11.5, "#48e08a"), (13.5, "#ffb060"))),
        track("intensity", ["fire"], keys((3, 0), (8, 0.06), (12.5, 0.06), (14.5, 0.2), (17, 0.2), (out[1], 0)), pattern=dict(kind="flicker", period=1.5, depth=0.2)),
        track("progress", ["snowfall"], keys((0, 0, "linear"), (10, 1), (10, 0, "linear"), (20, 1))),
        track("ambient", None, keys((2, AMBIENT[0]), (8, AMBIENT[1]), (out[0], AMBIENT[1]), (out[1], AMBIENT[0]))),
        # A gift falls into the snow, and bounces: its three parts on the same tracks.
        track("visible", gift, keys((0, False), (9.6, True), (out[1], False))),
        track("position", gift, keys((9.6, spot(2.6), "in"), (10.4, spot(0), "out"), (10.65, spot(0.22), "in"), (10.9, spot(0), "out"),
                                     (11.02, spot(0.05), "in"), (11.14, spot(0)))),
        track("rotation", gift, keys((9.6, [25, -60, 15], "out"), (10.4, [0, 20, 0], "out"), (11.14, [0, 34, 0]))),
        # One flight round the tree without a stop: by the star as it lights, down along the garland, out to all of it.
        track("position", ["film"], keys(*((t, [x, -y, z], "through") for t, x, y, z in flight))),
        track("lookAt", ["film"], keys(*((t, [0, -y, 0], "through") for t, y in ((0, 2.0), (3, 1.75), (7.5, 0.8), (12, 1.05), (16, 1.12), (20, 2.0))))),
    ])
    light = lambda id, label, position, **more: dict(type="addLight", id=id, label=label, position=points([position])[0], **more)
    def part(id, label, size, color, **more):
        x, y, z = spot(0)
        return [dict(type="addPrimitive", id=id, label=label, shape="box", color=color, **more),
                dict(type="setTransform", id=id, matrix=[size[0], 0, 0, x, 0, size[1], 0, y, 0, 0, size[2], z, 0, 0, 0, 1])]
    return dict(version=2, sources=[
        dict(type="configure", theme="dark", background="#0a1230", show=dict(grid=False, axes=False, box=False, shaded=True, lightMarkers=False, skybox=True),
             upright=True, ambient=AMBIENT[0], toneMapping="aces", interpolate=True, camera=dict(fov=40)),
        dict(type="setView", position=[0, -1.35, -4.5], target=[0, -1.12, 0]),
        dict(type="addEnvironment", id="sky", label="Night sky", source="sky.hdr"),
        dict(type="addAsset", id="tree", label="Fir", asset=dict(uri="tree-2.16.glb", name="tree-2.16.glb")),
        dict(type="addAsset", id="snowfall", label="Snowfall", asset=dict(uri="snow.glb", name="snow.glb")),
        *part("gift", "Gift", (0.26, 0.26, 0.26), "#2446a8", roughness=0.45),
        *part("ribbon-1", "Gift ribbon", (0.266, 0.266, 0.04), "#ffc25a", roughness=0.3, metalness=0.8),
        *part("ribbon-2", "Gift ribbon, across", (0.04, 0.266, 0.266), "#ffc25a", roughness=0.3, metalness=0.8),
        dict(type="addLightString", id="garland", label="Garland", points=coil(8, 0.4, 0.86), count=230, size=0.022, glow=6,
             colors=["#ff3b30", "#ffb02e", "#34c759", "#2f7bff", "#ff4fd8"], intensity=1.5, wire="#0c1c12"),
        dict(type="addLightString", id="twinkle", label="Little lights", points=coil(13, 2.0, 0.84), count=420, size=0.009, glow=7,
             colors=["#ffd9a0"], intensity=1.3, wire=None),
        dict(type="addLightString", id="star", label="Star", points=star([0, top, 0], 0.12), count=50, size=0.014, glow=5,
             colors=["#ffc658"], intensity=2.2, wire=None),
        light("moon", "Moon", (-3, 5, 2), kind="directional", rotation=aim((-3, 5, 2)), color="#7d9cff", intensity=0.3, castShadow=True, shadowSoftness=0.4),
        light("star-light", "Star light", (0, top + 0.05, 0.35), color="#ffcf80", intensity=0.6),
        light("glow", "Garland glow", (0.9, 1.0, 1.9), color="#ffb060", intensity=1.5, castShadow=True, shadowSoftness=0.6),
        light("fire", "Warm glow", (-1.6, 0.7, -1.5), color="#ff9a48", intensity=0.8),
        dict(type="addCamera", id="film", label="Film camera", position=[0, -1.35, -4.5], lookAt=[0, -1.12, 0], fov=40, size=[1920, 1080]),
        dict(type="setTimeline", timeline=timeline),
        dict(type="timeline", action="play"),
    ])


def sky(width=2048):
    """The night: a glow along the horizon, which the far firs stand out against, an aurora and stars. Linear light,
    an equirectangular picture with up at its top."""
    rng = np.random.default_rng(7)  # of its own: the others' shapes stay as they are
    height = width // 2
    up = (0.5 - (np.arange(height) + 0.5) / height)[:, None] * np.pi  # over the horizon
    a = ((np.arange(width) + 0.5) / width * TAU)[None]
    high = np.clip(up, 0, None)
    rgb = lambda r, g, b: np.array([r, g, b])
    out = rgb(0.005, 0.008, 0.016) + np.exp(-high / 0.4)[..., None] * rgb(0.008, 0.019, 0.042)
    side = 0.75 + 0.25 * np.cos(a - 1.0)  # stronger where the sun went down
    out = out + (np.exp(-high / 0.13) * side)[..., None] * rgb(0.035, 0.085, 0.13) + (np.exp(-high / 0.06) * side**3)[..., None] * rgb(0.10, 0.055, 0.07)
    for foot, tall, k, much in ((0.20, 0.45, 2, 0.17), (0.36, 0.50, 3, 0.12)):  # curtains: a sharp foot, fading upward
        y = up - foot - 0.09 * np.sin(k * a + k) - 0.03 * np.sin(5 * a + 2 * k)
        fold = 0.55 + 0.25 * np.sin(23 * a + 3 * np.sin(4 * a)) + 0.2 * np.sin(61 * a + 2 * np.sin(7 * a))
        curtain = np.where(y > 0, np.exp(-np.clip(y, 0, None) / tall * 3), np.exp(np.clip(y, None, 0) / 0.02)) * fold * (0.5 + 0.5 * np.sin(k * a + 1.3 * k)) ** 1.5
        rise = np.clip(y / tall, 0, 1)[..., None]
        out = out + much * curtain[..., None] * ((1 - rise) * rgb(0.25, 1.0, 0.6) + rise * rgb(0.45, 0.35, 1.0))
    n = 1400
    lat = np.arcsin(rng.uniform(0.12, 1, n))
    row, col = ((0.5 - lat / np.pi) * height).astype(int), rng.integers(0, width, n)
    out = np.broadcast_to(out, (height, width, 3)).copy()
    out[row, col] += (0.12 * rng.pareto(1.8, n).clip(0, 8))[:, None] * rgb(0.85, 0.92, 1.0)
    return out * np.exp(np.clip(up, None, 0) / 0.6)[..., None]  # on under the horizon, which the snow does not reach


def hdr(path, rgb):
    """A Radiance picture (RGBE, run-length encoded)."""
    e = np.ceil(np.log2(np.maximum(rgb.max(-1), 1e-9)) + 1e-9)
    rgbe = np.concatenate([(rgb * 2.0 ** (8 - e)[..., None]).clip(0, 255), (e + 128)[..., None]], -1).astype(np.uint8)
    height, width = rgb.shape[:2]
    out = bytearray(f"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y {height} +X {width}\n".encode())
    for line in rgbe:
        out += bytes((2, 2, width >> 8, width & 255))
        for channel in line.T:
            runs = np.split(channel, np.flatnonzero(np.diff(channel)) + 1)
            loose = bytearray()
            for run in runs + [None]:
                if run is not None and len(run) < 4:
                    loose += run.tobytes()
                    continue
                for i in range(0, len(loose), 128):
                    out += bytes((len(loose[i:i + 128]),)) + loose[i:i + 128]
                loose = bytearray()
                for i in range(0, 0 if run is None else len(run), 127):
                    out += bytes((128 + len(run[i:i + 127]), int(run[0])))
    path.write_bytes(out)


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    needles, colors, wood, tips = fir()
    print(f"{len(needles[0]) // 3} needles")
    tree_glb(folder / "tree-2.16.glb", tips, needles, colors, wood)
    snow_glb(folder / "snow.glb")
    hdr(folder / "sky.hdr", sky())
    (folder / "scene.json").write_text(json.dumps(scene(), indent=1))
