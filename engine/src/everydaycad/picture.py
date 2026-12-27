"""Draws solids as a PNG: shaded faces, dark edges, in the mockup's colors.

This is a plain software renderer on numpy, which build123d already needs. It opens no
window and needs no graphics card or driver, so it gives the same picture everywhere.
It is for checking a model, whole, close up or cut open. Blender is for good-looking
pictures.
"""

import math
import struct
import zlib
from collections import Counter
from collections.abc import Iterable, Sequence
from itertools import pairwise
from typing import Literal

import numpy as np
from build123d import Compound, Face, GeomType, Solid
from numpy.typing import NDArray

from everydaycad.cutaway import Cut, cut_away
from everydaycad.measure import Exact, Place

type Array = NDArray[np.float64]
type View = Literal["corner", "front", "back", "left", "right", "top", "bottom"]

# Where the viewer stands.
VIEWS: dict[View, tuple[float, float, float]] = {
    "corner": (1, -1.4, 1.1),
    "front": (0, -1, 0),
    "back": (0, 1, 0),
    "left": (-1, 0, 0),
    "right": (1, 0, 0),
    "top": (0, 0, 1),
    "bottom": (0, 0, -1),
}

# All of this is from docs/mockup: each part's color, then the lights.
PART_COLORS = ["#a9bccd", "#d3b184", "#a8c3a0", "#c5a6bd", "#c3c08f"]
BACKGROUND = "#3b4045"
EDGE = "#15181b"
SKY, GROUND, LAMP = "#ffffff", "#59626b", (-120, -190, 260)
BRIGHTNESS = 0.62

FINER = 2  # drawn this many times larger, then shrunk to smooth the edges
MARGIN = 0.08
SMOOTH = 0.2  # radians of a curve that one flat piece may cover
AROUND = 2.0  # a close-up shows this many times the size of its subject
SMALLEST = 1 / 8  # of the whole model, which a close-up shows unless told otherwise
STRIPE = 14  # pixels from one stripe on a cut face to the next


def draw(
    parts: Sequence[Solid | Compound],
    view: View | Place = "corner",
    size: tuple[int, int] = (1200, 900),
    *,
    close_up: Exact | Place | None = None,
    across: float | None = None,
    cut: Cut | None = None,
    colors: Sequence[int] | None = None,
) -> bytes:
    """A PNG of the parts, each in its own color, filling the picture.

    `view` can also be the direction from the parts to the viewer. `close_up` is what to
    put in the middle, and `across` how many mm fit from left to right. `cut` takes away
    what is in front of a place on an axis. `colors` says which of `PART_COLORS` each
    part has, instead of taking them in order.
    """
    toward = _toward(view)
    if min(size) < 1:
        raise ValueError("A picture has to be at least 1 pixel wide and high.")
    if across is not None and not across > 0:
        raise ValueError("across has to be more than 0.")
    right = np.cross((0, 0, 1), toward)
    right = _unit(right) if right.any() else np.array((1.0, 0, 0))
    camera = np.array((right, np.cross(toward, right), toward))

    low, high = _box(parts)
    whole = float(np.linalg.norm(high - low))
    shown = [(part, set[Face]()) for part in parts]
    if cut:
        shown = cut_away(parts, cut, tuple(toward))
    width, height = size[0] * FINER, size[1] * FINER
    detail = whole / 2000
    if close_up is None and across is None:
        # Fit everything in.
        meshes = [_mesh(part, made, detail) for part, made in shown]
        seen = np.concatenate([corners for corners, _, _ in meshes]) @ camera.T
        start, end = seen.min(axis=0), seen.max(axis=0)
        room = (1 - 2 * MARGIN) * np.array((width, height))
        scale = float(np.min(room / np.maximum(end - start, 1e-9)[:2]))
    else:
        subject = _subject(close_up, low, high) @ camera.T
        start, end = subject.min(axis=0), subject.max(axis=0)
        if across is None:
            wide, tall = np.maximum((end - start)[:2] * AROUND, whole * SMALLEST)
            across = max(float(wide), float(tall) * width / height)
        scale = width / across
        detail = min(detail, 0.7 / scale)
        meshes = [_mesh(part, made, detail) for part, made in shown]
    middle = (start + end) / 2

    def to_pixels(points: Array) -> Array:
        moved = (points @ camera.T - middle) * scale
        return moved * (1, -1, 1) + (width / 2, height / 2, 0)

    image = np.full((height, width, 3), _color(BACKGROUND))
    depth = np.full((height, width), -np.inf)
    for index, (corners, normals, striped) in enumerate(meshes):
        color = _color(
            PART_COLORS[(colors or range(len(parts)))[index] % len(PART_COLORS)]
        )
        triangles = to_pixels(corners).reshape(-1, 3, 3)
        shades = _light(normals).reshape(-1, 3, 3) * color
        ab, ac = triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]
        # Below 0 faces the viewer. As y goes down, the usual rule is turned round.
        facing = ab[:, 0] * ac[:, 1] - ab[:, 1] * ac[:, 0] < -1e-9
        facing &= (triangles.max(axis=1)[:, :2] > 0).all(axis=1)
        facing &= (triangles.min(axis=1)[:, :2] < (width, height)).all(axis=1)
        # Parts side by side have stripes that lean opposite ways.
        leaning = 1 if index % 2 else -1
        for triangle, shade, stripes in zip(
            triangles[facing], shades[facing], striped[facing], strict=True
        ):
            _fill(image, depth, triangle, shade, leaning if stripes else 0)
    if np.isneginf(depth).all():
        raise ValueError("There is nothing to see there. Look at another place.")
    behind = _farthest_near(depth)
    for part, _ in shown:
        for line in _edge_lines(part, scale):
            _stroke(image, behind, to_pixels(line))

    small = image.reshape(size[1], FINER, size[0], FINER, 3).mean(axis=(1, 3))
    return _png((small * 255).round().astype(np.uint8))


def _toward(view: View | Place) -> Array:
    if isinstance(view, str):
        if view not in VIEWS:
            message = f'There is no view "{view}". Pick one of {", ".join(VIEWS)}'
            raise ValueError(f"{message}, or give a direction, such as (1, -2, 0.5).")
        view = VIEWS[view]
    toward = np.array(view, dtype=float)
    if toward.shape != (3,) or not np.isfinite(toward).all() or not toward.any():
        message = "A view's direction is x, y and z, from the model to the viewer"
        raise ValueError(f"{message}, such as (1, -2, 0.5).")
    return _unit(toward)


def _box(parts: Iterable[Exact]) -> tuple[Array, Array]:
    boxes = [part.bounding_box() for part in parts]
    low = np.min([tuple(box.min) for box in boxes], axis=0)
    high = np.max([tuple(box.max) for box in boxes], axis=0)
    return low, high


def _subject(thing: Exact | Place | None, low: Array, high: Array) -> Array:
    """The corners of the box around what to look at, or the one point."""
    if isinstance(thing, tuple):
        return np.array([thing], dtype=float)
    if thing is not None:
        low, high = _box([thing])
    ends = np.array((low, high))
    return np.array([ends[[x, y, z], [0, 1, 2]] for x, y, z in np.ndindex(2, 2, 2)])


def _unit(vector: Array) -> Array:
    return vector / np.linalg.norm(vector)


def _color(text: str) -> Array:
    return np.array([int(text[i : i + 2], 16) / 255 for i in (1, 3, 5)])


def _mesh(
    part: Solid | Compound, made: set[Face], detail: float
) -> tuple[Array, Array, NDArray[np.bool_]]:
    """The corners of every triangle, which way the surface faces at each, and whether
    the triangle is on a face that a cut made."""
    if not part.faces():  # a cut took all of it
        return np.zeros((0, 3)), np.zeros((0, 3)), np.zeros(0, bool)
    corners: list[Array] = []
    normals: list[Array] = []
    striped: list[NDArray[np.bool_]] = []
    part.mesh(detail, SMOOTH)
    for face in part.faces():
        points, triangles = face.tessellate(detail, SMOOTH)
        places = np.array([tuple(point) for point in points])
        order = np.array(triangles)
        a, b, c = (places[order[:, i]] for i in range(3))
        facing = np.cross(
            b - a, c - a
        )  # longer for a bigger triangle, so it counts more
        smooth = np.zeros_like(places)
        for i in range(3):
            np.add.at(smooth, order[:, i], facing)
        lengths = np.linalg.norm(smooth, axis=1, keepdims=True)
        corners.append(places[order].reshape(-1, 3))
        normals.append((smooth / np.maximum(lengths, 1e-30))[order].reshape(-1, 3))
        striped.append(np.full(len(order), face in made))
    return np.concatenate(corners), np.concatenate(normals), np.concatenate(striped)


def _edge_lines(part: Solid | Compound, scale: float) -> Iterable[Array]:
    """Each edge as a row of points, without the seam where a round face closes."""
    beside = Counter(edge for face in part.faces() for edge in set(face.edges()))
    for edge in part.edges():
        if beside[edge] > 1:  # a seam only has the round face itself
            # Enough that a circle is never more than about half a pixel off.
            fine = min(2 * math.sqrt(edge.length * scale), 2000)
            steps = 1 if edge.geom_type == GeomType.LINE else max(64, round(fine))
            points = [edge.position_at(i / steps) for i in range(steps + 1)]
            yield np.array([tuple(point) for point in points])


def _light(normals: Array) -> Array:
    """The mockup's lights: a soft one from the sky, and a lamp."""
    up = normals[:, 2:] / 2 + 0.5
    sky = _color(GROUND) * (1 - up) + _color(SKY) * up
    lamp = np.maximum(normals @ _unit(np.array(LAMP, dtype=float)), 0)
    return BRIGHTNESS * (sky + lamp[:, None])


def _fill(
    image: Array, depth: Array, corners: Array, colors: Array, stripes: int
) -> None:
    """Draw one triangle, blending its corners' colors, where nothing is in front.

    `stripes` is 1 or -1 for dark stripes that lean one way or the other, or 0.
    """
    height, width = depth.shape
    # How much each corner counts at a pixel (x, y) is this matrix times (x, y, 1). A
    # pixel is inside the triangle where all three are above 0.
    counts = np.linalg.inv(np.vstack((corners[:, :2].T, np.ones(3))))
    top, bottom = max(corners[:, 1].min(), 0), min(corners[:, 1].max(), height)
    rows = np.arange(np.floor(top), np.ceil(bottom))
    left = np.full(len(rows), max(corners[:, 0].min(), 0))
    right = np.full(len(rows), min(corners[:, 0].max(), width))
    for slope, down, start in counts:
        if abs(slope) > 1e-12:
            edge = -(down * (rows + 0.5) + start) / slope
            if slope > 0:
                left = np.maximum(left, edge)
            else:
                right = np.minimum(right, edge)
    first = np.ceil(left - 0.5 - 1e-6).astype(int)
    lengths = np.maximum(np.floor(right - 0.5 + 1e-6).astype(int) - first + 1, 0)

    # Every pixel of every row, as two long lists.
    y = np.repeat(rows.astype(int), lengths)
    x = np.arange(len(y)) + np.repeat(first - (np.cumsum(lengths) - lengths), lengths)
    shares = np.stack((x + 0.5, y + 0.5, np.ones(len(x))), axis=1) @ counts.T
    z = shares @ corners[:, 2]
    front = z > depth[y, x]
    y, x = y[front], x[front]
    depth[y, x] = z[front]
    image[y, x] = np.clip(shares[front] @ colors, 0, 1)
    if stripes:
        dark = (x + stripes * y) % (STRIPE * FINER) < 2 * FINER
        image[y[dark], x[dark]] *= 0.55


def _farthest_near(depth: Array) -> Array:
    """How far back anything goes within a pixel of each pixel."""
    around = np.pad(depth, 1, mode="edge")
    across = np.minimum(np.minimum(around[:, :-2], around[:, 1:-1]), around[:, 2:])
    return np.minimum(np.minimum(across[:-2], across[1:-1]), across[2:])


def _stroke(image: Array, behind: Array, points: Array) -> None:
    """Draw a dark line along the points, where nothing is in front of it.

    A line lies right where faces meet, so it is compared with the farthest thing beside
    it. That is what keeps a line behind a thin wall from showing through, unless the
    wall is thinner than about a quarter of a pixel. The 0.5 allows for curves being
    drawn as flat pieces.
    """
    height, width = behind.shape
    for start, end in pairwise(points):
        inside = _inside(start, end, width, height)
        if inside is None:
            continue
        start, end = inside
        count = int(np.abs(end - start)[:2].max()) + 2
        dots = start + np.linspace(0, 1, count)[:, None] * (end - start)
        x, y = np.floor(dots[:, :2]).astype(int).T
        # Each dot is drawn a little wider, so it has to stay clear of the border.
        clear = (x >= 1) & (y >= 1) & (x <= width - FINER) & (y <= height - FINER)
        x, y, z = x[clear], y[clear], dots[clear, 2]
        front = z + 0.5 > behind[y, x]
        for dx in range(-1, FINER):
            for dy in range(-1, FINER):
                image[y[front] + dy, x[front] + dx] = _color(EDGE)


def _inside(
    start: Array, end: Array, width: int, height: int
) -> tuple[Array, Array] | None:
    """The piece of a line that is in the picture, if any."""
    first, last = 0.0, 1.0
    for i, most in enumerate((width, height)):
        at, way = float(start[i]), float(end[i] - start[i])
        if way == 0:
            if not 0 <= at <= most:
                return None
            continue
        meets = sorted((-at / way, (most - at) / way))
        first, last = max(first, meets[0]), min(last, meets[1])
    if first > last:
        return None
    return start + first * (end - start), start + last * (end - start)


def _png(pixels: NDArray[np.uint8]) -> bytes:
    height, width, _ = pixels.shape

    def chunk(kind: bytes, data: bytes) -> bytes:
        check = zlib.crc32(kind + data)
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", check)

    rows = b"".join(b"\0" + row.tobytes() for row in pixels)
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )
