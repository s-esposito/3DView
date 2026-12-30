#!/usr/bin/env python3
"""The Voxel Street example, made of our own shapes only: `python3.12 scripts/make-street.py <folder>` writes a city
block as voxel grids of 25 cm (the street, the see-through walls of the house in its middle, the traffic, crates and a
ball), each twice: in its colours (*-colors.npz) and by class (*-classes.npz), and scene.json, which shows the ones left
of a line and the others right of it, the traffic going round on a 16 s timeline. A vehicle is a group of its two grids,
and the taxi's has a camera in it. The timeline cuts between three cameras: over the whole block, on the taxi, and at the
crates on its lane as it drives into them (physics), and as the ball is let go over what is left. Needs numpy.

Made z up, x y z being the arrays' axes, and stood up by the items' matrices: the viewer's scenes are y down."""
import json
import sys
from pathlib import Path

import numpy as np

rng = np.random.default_rng(7)
N, HIGH, CELL = 176, 60, 0.25
ISLAND, ROAD = (56, 120), 20  # the middle block, and how wide the road around it is
SQUARE = 160, 116  # the middle of the square in the park
OUT = ISLAND[0] - ROAD, ISLAND[1] + ROAD  # where the blocks around the road begin

# Each class and its colour on the right of the line.
CLASSES = {
    "road": "#6b5b7b", "marking": "#d9c7ea", "sidewalk": "#e58ab8", "building": "#e8b04b", "window": "#f6dc8c",
    "vegetation": "#3fae5a", "trunk": "#8a6a3f", "terrain": "#93c45f", "water": "#3f9fe0", "car": "#ef5a3c", "bus": "#ff8f3f",
    "person": "#d92e63", "furniture": "#5b6ee1", "floor": "#b9bdf0", "object": "#52c7c2",
}
NAMES = list(CLASSES)


def rgb(color):
    return np.array([int(color[i:i + 2], 16) for i in (1, 3, 5)])


class Grid:
    """Cells with a class (0: empty) and a colour."""

    def __init__(self, *shape):
        self.label = np.zeros(shape, np.uint8)
        self.color = np.zeros((*shape, 3), np.uint8)

    def put(self, where, name, color, grain=0.0):
        """Fill the cells of a mask, or of a tuple of (from, to), each a little lighter or darker by `grain`."""
        if isinstance(where, tuple):
            box, where = where, np.zeros(self.label.shape, bool)
            where[tuple(slice(max(a, 0), max(b, 0)) for a, b in box)] = True
        n = int(where.sum())
        self.label[where] = NAMES.index(name) + 1
        self.color[where] = np.clip(rgb(color) * (1 + grain * rng.uniform(-1, 1, (n, 1))), 0, 255)

    def save(self, folder, name, origin):
        cells = np.argwhere(self.label).astype(np.int16)
        at = tuple(cells.T)
        classes = np.array([rgb(c) for c in CLASSES.values()], np.uint8)[self.label[at] - 1]
        for kind, colors in (("colors", self.color[at]), ("classes", classes)):
            np.savez_compressed(folder / f"{name}-{kind}.npz", coords=cells, colors=colors, voxel_size=CELL, origin=np.array(origin, float))
        return len(cells)


X, Y, Z = np.ogrid[:N, :N, :HIGH]


def ball(x, y, z, r, squash=1.0):
    return (X - x) ** 2 + (Y - y) ** 2 + ((Z - z) / squash) ** 2 < r * r


# --- What stands in the street ---------------------------------------------------------------------------

def tree(g, x, y, r, tall, color):
    g.put(((x, x + 2), (y, y + 2), (3, 3 + tall)), "trunk", "#6b4a2f", 0.1)
    crown = np.zeros(g.label.shape, bool)
    for _ in range(7):
        dx, dy, dz = rng.uniform(-0.55, 0.55, 3) * r
        crown |= ball(x + 1 + dx, y + 1 + dy, 3 + tall + r * 0.5 + dz, r * rng.uniform(0.5, 0.75))
    g.put(crown & (rng.random(crown.shape) > 0.06), "vegetation", color, 0.16)


def person(g, x, y, z, shirt):
    g.put(((x, x + 2), (y, y + 1), (z, z + 3)), "person", "#2f3650")
    g.put(((x, x + 2), (y, y + 1), (z + 3, z + 6)), "person", shirt)
    g.put(((x, x + 1), (y, y + 1), (z + 6, z + 7)), "person", "#d9a07c")


def lamp(g, x, y, dx, dy):
    g.put(((x, x + 1), (y, y + 1), (3, 22)), "object", "#3b4048")
    for i in range(1, 5):
        g.put(((x + i * dx, x + i * dx + 1), (y + i * dy, y + i * dy + 1), (21, 22)), "object", "#ffe9a8" if i > 2 else "#3b4048")


def bench(g, x, y, along_x):
    lx, ly = (7, 2) if along_x else (2, 7)
    g.put(((x, x + lx), (y, y + ly), (4, 5)), "object", "#a5682a", 0.08)
    g.put(((x, x + lx), (y, y + 1), (5, 7)) if along_x else ((x, x + 1), (y, y + ly), (5, 7)), "object", "#a5682a", 0.08)


def house(g, x, y, tall, wall, trim, roof, storey=11):
    """A house on x = (from, to), y = (from, to): windows on all sides, and a roof that is flat, or a ridge."""
    g.put((x, y, (3, tall)), "building", wall, 0.05)
    for z in range(3 + storey, tall, storey):
        g.put(((x[0] - 1, x[1] + 1), (y[0] - 1, y[1] + 1), (z - 1, z)), "building", trim)
    for z in range(3, tall - 5, storey):
        low = z + (0 if z == 3 else 3)
        for a in range(x[0] + 3, x[1] - 4, 7):
            for side in ((y[0], y[0] + 1), (y[1] - 1, y[1])):
                g.put(((a, a + 4), side, (low, z + 8)), "window", "#7fb2d6" if rng.random() > 0.25 else "#ffe3a0")
        for a in range(y[0] + 3, y[1] - 4, 7):
            for side in ((x[0], x[0] + 1), (x[1] - 1, x[1])):
                g.put((side, (a, a + 4), (low, z + 8)), "window", "#7fb2d6" if rng.random() > 0.25 else "#ffe3a0")
    if roof:  # a ridge along the longer side
        along_x = x[1] - x[0] >= y[1] - y[0]
        half = (min(x[1] - x[0], y[1] - y[0]) + 1) // 2 + 1
        for i in range(half):
            box = ((x[0] - 1, x[1] + 1), (y[0] - 1 + i, y[1] + 1 - i)) if along_x else ((x[0] - 1 + i, x[1] + 1 - i), (y[0] - 1, y[1] + 1))
            g.put((*box, (tall + i, tall + i + 1)), "building", roof, 0.1)
    else:
        g.put((x, y, (tall, tall + 2)), "building", trim)
        g.put(((x[0] + 1, x[1] - 1), (y[0] + 1, y[1] - 1), (tall, tall + 2)), "building", "#8f8a86", 0.05)
        g.label[x[0] + 1:x[1] - 1, y[0] + 1:y[1] - 1, tall + 1] = 0
        g.put(((x[0] + 4, x[0] + 11), (y[0] + 4, y[0] + 11), (tall, tall + 6)), "object", "#b9c0c6", 0.05)


def street():
    g = Grid(N, N, HIGH)
    all_ = (0, N)
    g.put((all_, all_, (0, 3)), "sidewalk", "#b8b3ab", 0.05)
    a, b = OUT
    ring = np.zeros((N, N, 1), bool)
    ring[a:b, a:b] = True
    ring[ISLAND[0]:ISLAND[1], ISLAND[0]:ISLAND[1]] = False
    g.put(ring & (Z < 2), "road", "#4a4d54", 0.06)
    g.label[ring[:, :, 0], 2] = 0
    mid = ROAD // 2
    for i in range(a + ROAD, b - ROAD, 8):  # the dashes between the lanes
        for c in (a + mid, b - mid - 1):
            g.put(((i, i + 4), (c, c + 1), (1, 2)), "marking", "#f3f1e6")
            g.put(((c, c + 1), (i, i + 4), (1, 2)), "marking", "#f3f1e6")
    for i in range(1, ROAD - 1, 4):  # crossings, one on each side
        g.put(((84, 94), (a + i, a + i + 2), (1, 2)), "marking", "#f3f1e6")
        g.put(((84, 94), (b - ROAD + i, b - ROAD + i + 2), (1, 2)), "marking", "#f3f1e6")
        g.put(((a + i, a + i + 2), (84, 94), (1, 2)), "marking", "#f3f1e6")
        g.put(((b - ROAD + i, b - ROAD + i + 2), (84, 94), (1, 2)), "marking", "#f3f1e6")

    # Behind: two rows of houses, the tallest in the corner.
    house(g, (3, 29), (3, 29), 54, "#c96f4a", "#f0dcc0", None)
    house(g, (3, 27), (34, 58), 36, "#e9d8b4", "#b78a52", "#7d3b2e")
    house(g, (3, 27), (62, 90), 29, "#7fa7b8", "#f4f1e8", None)
    house(g, (3, 27), (95, 119), 25, "#dca24e", "#fff3d6", "#5a4a48")
    house(g, (3, 27), (124, 150), 40, "#b9504a", "#f2d9c4", None)
    house(g, (34, 60), (3, 27), 32, "#8fae7e", "#f3efdc", "#6e4034")
    house(g, (65, 95), (3, 27), 43, "#d8d2c8", "#8c5a44", None)
    house(g, (100, 124), (3, 27), 28, "#c98fa0", "#fff0ea", "#54506a")
    house(g, (129, 155), (3, 27), 34, "#6f8fb5", "#f1ead9", None)

    # In front: a park, with a pond.
    for box in (((b + 4, N), (4, N)), ((4, N), (b + 4, N))):
        g.put((*box, (2, 3)), "terrain", "#7fb055", 0.12)
    path = (np.abs(X - (b + 20) - 5 * np.sin(Y / 13)) < 3) & (Y < b) & (Y > 4) | (np.abs(Y - (b + 20) - 5 * np.sin(X / 13)) < 3) & (X < b) & (X > 4)
    g.put(path & (Z == 2), "sidewalk", "#d8c39a", 0.08)
    pond = ((X - 157) / 15) ** 2 + ((Y - 157) / 13) ** 2 + 0.12 * np.sin(X / 3) < 1
    rim = ((X - 157) / 17) ** 2 + ((Y - 157) / 15) ** 2 + 0.12 * np.sin(X / 3) < 1
    g.put(rim & (Z == 2), "sidewalk", "#cfc8ba", 0.1)
    g.label[(pond & (Z == 2))] = 0
    g.put(pond & (Z == 1), "water", "#4fa3d1", 0.06)
    g.put(((SQUARE[0] - 14, SQUARE[0] + 14), (SQUARE[1] - 14, SQUARE[1] + 14), (2, 3)), "sidewalk", "#d3cabb", 0.07)
    greens = ["#4f8f3f", "#6aa84a", "#3f7f45", "#86ad45"]
    for i, (x, y, r, tall) in enumerate([(150, 14, 7, 8), (168, 34, 6, 7), (149, 55, 6, 6), (168, 78, 7, 8), 
                                         (12, 168, 7, 8), (34, 150, 6, 6), (56, 168, 6, 7), (84, 150, 6, 6), (104, 168, 7, 7), (126, 151, 5, 6)]):
        tree(g, x, y, r, tall, greens[i % 4])
    tree(g, 168, 8, 6, 7, "#d98a3a")
    tree(g, 14, 151, 5, 6, "#d98a3a")
    for x, y, along_x in ((153, 34, False), (174, 113, False), (70, 153, True), (30, 166, True)):
        bench(g, x, y, along_x)
    for x, y, shirt in ((160, 45, "#e4572e"), (161, 48, "#3a86c8"), (155, 90, "#f2c14e"), (48, 158, "#8e5bb5"), (92, 160, "#e4572e"),
                        (60, 111, "#3aa07a"), (115, 74, "#f2c14e"), (88, 32, "#3a86c8"), (31, 70, "#e4572e"), (140, 88, "#8e5bb5"), (141, 91, "#3aa07a")):
        person(g, x, y, 3, shirt)
    for x, y, dx, dy in ((a - 2, 70, 1, 0), (a - 2, 112, 1, 0), (70, a - 2, 0, 1), (112, a - 2, 0, 1), (b + 1, 66, -1, 0), (b + 1, 110, -1, 0),
                         (66, b + 1, 0, -1), (110, b + 1, 0, -1)):
        lamp(g, x, y, dx, dy)
    for x, y in ((59, 59), (115, 59), (59, 115), (115, 115)):  # the island's hedges
        g.put(((x, x + 3), (y, y + 3), (3, 6)), "vegetation", "#4f8f3f", 0.15)
    rooms(g)
    return g


# --- The house in the middle: what is in it, and its walls ------------------------------------------------

HOUSE, STOREY, STOREYS = (66, 110), 11, 4
TOP = 3 + STOREY * STOREYS


def rooms(g):
    a, b = HOUSE[0] + 1, HOUSE[1] - 1
    woods = ["#b98a5a", "#c9a272", "#a97c50", "#c4b29a"]
    for s in range(STOREYS):
        z = 3 + s * STOREY
        g.put(((a, b), (a, b), (z, z + 1)), "floor", woods[s], 0.07)
        if s:  # the stairwell
            g.label[a + 2:a + 14, a + 2:a + 6, z] = 0
        if s < STOREYS - 1:
            for i in range(STOREY):
                g.put(((a + 2 + i, a + 4 + i), (a + 2, a + 6), (z + i, z + i + 1)), "object", "#e8e2d6")
        g.put(((a + 18, a + 19), (a, a + 15), (z + 1, z + 8)), "building", "#efe7da")
        g.put(((a + 18, a + 19), (a + 21, b), (z + 1, z + 8)), "building", "#efe7da")
    f = lambda s, x, y, z, color, name="furniture": g.put(
        tuple((o + p, o + q) for o, (p, q) in zip((a, a, 4 + s * STOREY), (x, y, z))), name, color, 0.04)
    # A café below, then an office, a flat, and a studio under the roof.
    for x, y in ((24, 26), (34, 26), (24, 35), (34, 35)):
        f(0, (x, x + 4), (y, y + 4), (3, 4), "#f4f1ea")
        f(0, (x + 1, x + 3), (y + 1, y + 3), (0, 3), "#6b4a2f")
        f(0, (x - 2, x - 1), (y + 1, y + 3), (0, 2), "#d9482b")
    f(0, (4, 7), (22, 38), (0, 4), "#7a4b2c")
    f(0, (4, 7), (22, 38), (4, 5), "#efe6d8")
    for y in (24, 33):
        for x in (22, 32):
            f(1, (x, x + 7), (y, y + 3), (2, 3), "#e6e2da")
            f(1, (x + 2, x + 5), (y, y + 1), (3, 5), "#26303c")
            f(1, (x + 2, x + 4), (y + 4, y + 6), (0, 3), "#2f8f83")
    f(1, (2, 16), (39, 41), (0, 7), "#d9b23c")
    f(2, (22, 34), (36, 40), (0, 2), "#4a78c2")
    f(2, (22, 34), (39, 41), (2, 4), "#4a78c2")
    f(2, (25, 31), (28, 32), (0, 1), "#e9dcc6")
    f(2, (24, 32), (22, 23), (2, 6), "#20242c")
    f(2, (3, 14), (30, 40), (0, 2), "#f2efe9")
    f(2, (3, 14), (30, 36), (2, 3), "#c8502f")
    f(3, (24, 36), (26, 34), (0, 1), "#c24b4b")
    f(3, (27, 28), (30, 31), (1, 6), "#8a5a34")
    f(3, (25, 31), (30, 31), (3, 7), "#fbf4e4")
    f(3, (36, 41), (4, 12), (0, 3), "#2b2b30")
    f(3, (4, 12), (30, 40), (0, 5), "#8fbf6a", "vegetation")
    for s, x, y, shirt in ((0, 28, 31, "#3a86c8"), (0, 9, 28, "#e4572e"), (0, 38, 33, "#f2c14e"), (1, 24, 29, "#f2c14e"), (1, 34, 38, "#e4572e"),
                           (2, 36, 30, "#8e5bb5"), (2, 21, 12, "#3aa07a"), (3, 33, 30, "#3a86c8")):
        person(g, a + x, a + y, 4 + s * STOREY, shirt)


def walls():
    a, b = HOUSE
    g = Grid(N, N, HIGH)
    g.put(((a, b), (a, b), (3, TOP)), "building", "#f1ede4", 0.03)
    g.label[a + 1:b - 1, a + 1:b - 1] = 0
    for s in range(STOREYS):
        z = 3 + s * STOREY
        for i in range(a + 3, b - 5, 8):
            for side in ((a, a + 1), (b - 1, b)):
                g.put(((i, i + 6), side, (z + 2, z + 9)), "window", "#8cc4e8")
                g.put((side, (i, i + 6), (z + 2, z + 9)), "window", "#8cc4e8")
    g.put(((a - 1, b + 1), (a - 1, b + 1), (TOP, TOP + 1)), "building", "#c96f4a")
    return g


# --- Traffic: driving towards +x ---------------------------------------------------------------------------

def car(body, taxi=False):
    g = Grid(18, 8, 8)
    g.put(((0, 18), (0, 8), (1, 4)), "car", body)
    g.put(((4, 14), (0, 8), (4, 6)), "car", "#2a333d")
    g.put(((5, 13), (0, 8), (6, 7)), "car", body)
    for x in (2, 13):
        for y in ((0, 1), (7, 8)):
            g.put(((x, x + 3), y, (0, 2)), "car", "#17181b")
    g.put(((17, 18), (0, 2), (2, 3)), "car", "#fff6c8")
    g.put(((17, 18), (6, 8), (2, 3)), "car", "#fff6c8")
    g.put(((0, 1), (0, 2), (2, 3)), "car", "#d1201f")
    g.put(((0, 1), (6, 8), (2, 3)), "car", "#d1201f")
    if taxi:
        g.put(((8, 10), (2, 6), (7, 8)), "car", "#f7f3e2")
    return g


def bus():
    g = Grid(34, 8, 13)
    g.put(((0, 34), (0, 8), (1, 13)), "bus", "#cf3a35")
    g.put(((1, 33), (0, 8), (6, 10)), "bus", "#2a3b4a")
    for x in range(1, 34, 6):
        g.put(((x - 1, x), (0, 8), (6, 10)), "bus", "#cf3a35")
    g.put(((33, 34), (1, 7), (5, 11)), "bus", "#2a3b4a")
    g.put(((33, 34), (1, 7), (11, 12)), "bus", "#ffe9a8")
    for x in (4, 25):
        for y in ((0, 1), (7, 8)):
            g.put(((x, x + 4), y, (0, 3)), "bus", "#17181b")
    return g


# --- The crates and the ball: bodies of the physics ----------------------------------------------------------

def crate(wood):
    g = Grid(7, 7, 7)
    g.put(((0, 7), (0, 7), (0, 7)), "object", wood, 0.08)
    x, y, z = np.ogrid[:7, :7, :7]
    edges = sum(((a == 0) | (a == 6)).astype(int) for a in (x, y, z)) >= 2
    g.put(edges, "object", "#7a4b2c", 0.08)
    return g


def striped_ball():
    g = Grid(11, 11, 11)
    x, y, z = np.ogrid[:11, :11, :11]
    ball = (x - 5) ** 2 + (y - 5) ** 2 + (z - 5) ** 2 <= 5.4 ** 2
    for i, color in enumerate(("#e4572e", "#f7f3e2", "#3a86c8", "#f2c14e")):
        g.put(ball & (((np.arctan2(y - 5, x - 5) / np.pi + 1) * 4).astype(int) % 4 == i), "object", color)
    return g


# Each body: its file, its label, and its place from the middle of the square: metres along x, y and up. The crates
# only just stand on each other, and the ball falls on them.
BODIES = [("crate-a", "crate", "Crate 1", (0, 0, 0)), ("crate-b", "crate-2", "Crate 2", (0.1, 0.28, 1.75)),
          ("crate-c", "crate", "Crate 3", (-0.05, 0.8, 3.5)), ("crate-d", "crate-2", "Crate 4", (0.1, 1.3, 5.25)),
          ("ball", "ball", "Ball", (0, 0, 10))]

SECONDS = 16
TAXI = 11.75, 0.08, 1  # its lane, start and way (`lap`)
CRASH, BALL = 8.6, 11.5  # when it is at the crates, and when the ball is let go


def lap(lane, start, way):
    """The keys of one round on a square with round corners, `lane` metres from the middle, from share `start` of it."""
    r, half = 2.6, lane
    line, bend = 2 * (half - r), np.pi / 2 * r
    side = line + bend

    def at(s):
        """Place and heading (degrees) after s metres."""
        k, s = divmod(s, side)
        if s <= line:
            x, y, turn = -half + r + s, -half, 0.0
        else:
            t = (s - line) / r
            x, y, turn = half - r + r * np.sin(t), -half + r - r * np.cos(t), np.degrees(t)
        c, d = round(np.cos(k * np.pi / 2)), round(np.sin(k * np.pi / 2))
        return c * x - d * y, d * x + c * y, turn + 90 * k

    # The ends of the straights, and points on the bends; and where it is as the lap begins, and so ends.
    whole = 4 * side
    stops = [k * side + d for k in range(4) for d in (0, *(line + bend * np.arange(6) / 6))]
    times = sorted({round(((d / whole - start) % 1) * SECONDS, 4) for d in stops} | {0.0, float(SECONDS)})
    place, heading = [], []
    for t in times:
        x, y, turn = at((start + t / SECONDS) % 1 * whole)
        if way < 0:
            x, y, turn = x, -y, -turn
        place.append({"t": t, "value": [round(x, 3), -0.5, round(y, 3)], "ease": "linear"})
        # Stood up, as `stand` does (90 about x), after a turn in the arrays' own ground plane.
        heading.append({"t": t, "value": [90, 0, round(turn % 360, 2)], "ease": "linear"})
    return place, heading


def seat(at, down):
    """A camera's place in a vehicle's own frame (x ahead, z up): looking ahead, `down` degrees."""
    c, s = np.cos(np.radians(down)), np.sin(np.radians(down))
    ahead, below = (c, 0, -s), (-s, 0, -c)
    right = np.cross(below, ahead)
    return [round(float(v), 4) for row in zip(right, below, ahead, at) for v in row] + [0, 0, 0, 1]


def scene():
    def stand(id_, x=0, down=0, z=0):
        """Its z up, at a place in the scene."""
        return {"type": "setTransform", "id": id_, "matrix": [1, 0, 0, x, 0, 0, -1, down, 0, 1, 0, z, 0, 0, 0, 1]}

    sources = [
        {"type": "configure", "theme": "dark", "background": "#b9d6ea", "split": 2, "splitMode": "slices", "ambient": 0.55, "toneMapping": "none",
         "environment": "room", "show": {"grid": False, "axes": False, "box": False, "shaded": True, "studio": False}},
        {"type": "setView", "position": [27.5, -25, 27.5], "target": [1.2, -3.6, 1.2]},
        {"type": "addLight", "id": "sun", "label": "Sun", "kind": "directional", "position": [24, -30, 11], "rotation": [-109.6, -36.5, 0],
         "color": "#fff1d8", "intensity": 1.1, "castShadow": True, "shadowSoftness": 0.25},
    ]
    kinds = (("colors", 1), ("classes", 2))
    traffic = [("car", "Car", 11.75, 0.66, 1), ("taxi", "Taxi", *TAXI), ("van", "White car", 9.25, 0.78, -1), ("bus", "Bus", 9.25, 0.3, -1)]
    tracks = []
    lane, start, way = TAXI
    pile = lap(lane, start + CRASH / SECONDS, way)[0][0]["value"]  # the crates: where the taxi is by then
    for kind, pane in kinds:
        add = lambda id_, label, file: {"type": "addAsset", "id": f"{id_}-{kind}", "label": f"{label}, {kind}", "panes": [pane],
                                        "asset": {"uri": f"{file}-{kind}.npz", "name": f"{file}-{kind}.npz"}}
        for id_, label in (("street", "Street"), ("walls", "Walls")):
            sources += [add(id_, label, id_), stand(f"{id_}-{kind}")]
        sources.append({"type": "setMaterial", "id": f"walls-{kind}", "opacity": 0.25})
        sources += [{**add(id_, label, id_), "label": kind.capitalize()} for id_, label, *_ in traffic]  # in a group of its name
        sources.append({"type": "setPhysicsMode", "id": f"street-{kind}", "mode": "static"})
        # Bodies too: on their keys, they push what is in their way.
        sources += [{"type": "setPhysicsMode", "id": f"{id_}-{kind}", "mode": "dynamic"} for id_, *_ in traffic]
        for id_, file, label, (x, y, up) in BODIES:
            at = [round(v, 3) for v in (pile[0] + x, pile[1] - up, pile[2] + y)]
            sources += [add(id_, label, file), stand(f"{id_}-{kind}", *at),
                        {"type": "setPhysicsMode", "id": f"{id_}-{kind}", "mode": "dynamic"}]
    for id_, label, lane, start, way in traffic:
        place, heading = lap(lane, start, way)
        # Placed as it is at the start, as the timeline would be stopped: the grids in it are as their arrays are.
        sources += [{"type": "groupItems", "id": id_, "label": label, "items": [f"{id_}-{kind}" for kind, _ in kinds]},
                    stand(id_, *place[0]["value"])]
        tracks += [{"property": "position", "items": [id_], "keys": place}, {"property": "rotation", "items": [id_], "keys": heading}]
    sources += [
        {"type": "groupItems", "id": "crates", "label": "Crates and ball", "items": [f"{id_}-{kind}" for kind, _ in kinds for id_, *_ in BODIES]},
        {"type": "addCamera", "id": "taxi-camera", "label": "Taxi's camera", "fov": 55, "size": [1920, 1080]},
        {"type": "setParent", "id": "taxi-camera", "parent": "taxi", "keepPlace": False},
        {"type": "setTransform", "id": "taxi-camera", "matrix": seat((-4.6, 0, 3.5), 14)},
    ]
    # The film: all of it, the ride, and the crash.
    block, crates = [1.2, -3.6, 1.2], [pile[0], -3, pile[2]]
    sources += [
        {"type": "addCamera", "id": "crates-camera", "label": "At the crates", "position": [pile[0] - 13.5, -8, pile[2] - 1.5], "lookAt": crates, "fov": 45, "size": [1920, 1080]},
        {"type": "addCamera", "id": "block-camera", "label": "Over the block", "position": [27.5, -25, 27.5], "lookAt": block, "fov": 50, "size": [1920, 1080]},
    ]
    cuts = [(0, "block-camera"), (3.5, "taxi-camera"), (CRASH - 0.6, "crates-camera")]
    tracks += [
        {"property": "camera", "keys": [{"t": t, "value": camera} for t, camera in cuts]},
        {"property": "visible", "items": ["name-colors", "name-classes"], "keys": [{"t": 0, "value": True}, {"t": cuts[1][0], "value": False}]},
        {"property": "orbit", "items": ["block-camera"], "center": block, "keys": [{"t": 0, "value": -7, "ease": "linear"}, {"t": cuts[1][0], "value": 0}]},
        {"property": "orbit", "items": ["crates-camera"], "center": crates, "keys": [{"t": cuts[2][0], "value": -6, "ease": "linear"}, {"t": SECONDS, "value": 8}]},
        {"property": "physics", "items": [f"ball-{kind}" for kind, _ in kinds], "keys": [{"t": BALL, "value": "release"}]},
    ]
    for id_, text, pane, side in (("name-colors", "Colors", 1, 1), ("name-classes", "Classes", 2, -1)):
        sources.append({"type": "addText", "id": id_, "text": text, "position": [side * 4.2 - 7, -17.5, -side * 4.2 - 7], "size": 24, "panes": [pane]})
    sources += [
        {"type": "setTimeline", "timeline": {"duration": SECONDS, "tracks": tracks}},
        {"type": "timeline", "action": "play"},
    ]
    return {"version": 2, "sources": sources}


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    half = N * CELL / 2
    print("street", street().save(folder, "street", (-half, -half, 0)), "voxels")
    walls().save(folder, "walls", (-half, -half, 0))
    for name, grid in (("car", car("#3a7bd5")), ("taxi", car("#f0b429", True)), ("van", car("#f4f4f0")), ("bus", bus()),
                       ("crate", crate("#c08a4e")), ("crate-2", crate("#d9a866")), ("ball", striped_ball())):
        x, y, _ = grid.label.shape
        grid.save(folder, name, (-x * CELL / 2, -y * CELL / 2, 0))
    (folder / "scene.json").write_text(json.dumps(scene(), separators=(",", ":")))
