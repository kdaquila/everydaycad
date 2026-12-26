"""Draws solids as a PNG: shaded faces, dark edges, in the mockup's colors.

This is a plain software renderer on numpy, which build123d already needs. It opens no
window and needs no graphics card or driver, so it gives the same picture everywhere.
It is for checking a model at a glance. Blender is for good-looking pictures.
"""

import struct
import zlib
from collections.abc import Iterable, Sequence
from itertools import pairwise
from typing import Literal

import numpy as np
from build123d import Compound, Edge, GeomType, Solid
from nanocct.BRep import BRep_Tool
from numpy.typing import NDArray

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


def draw(
    parts: Sequence[Solid | Compound],
    view: View = "corner",
    size: tuple[int, int] = (1200, 900),
) -> bytes:
    """A PNG of the parts, each in its own color, filling the picture."""
    if view not in VIEWS:
        raise ValueError(f'There is no view "{view}". Pick one of {", ".join(VIEWS)}.')
    toward = _unit(np.array(VIEWS[view], dtype=float))
    right = np.cross((0, 0, 1), toward)
    right = _unit(right) if right.any() else np.array((1.0, 0, 0))
    camera = np.array((right, np.cross(toward, right), toward))

    boxes = [part.bounding_box() for part in parts]
    low = np.min([tuple(box.min) for box in boxes], axis=0)
    high = np.max([tuple(box.max) for box in boxes], axis=0)
    detail = float(np.linalg.norm(high - low)) / 2000
    meshes = [_mesh(part, detail) for part in parts]
    lines = [line for part in parts for line in _edge_lines(part)]

    # Fit everything in, in pixels, with y going down.
    seen = np.concatenate([corners for corners, _ in meshes]) @ camera.T
    start, end = seen.min(axis=0), seen.max(axis=0)
    width, height = size[0] * FINER, size[1] * FINER
    room = (1 - 2 * MARGIN) * np.array((width, height))
    scale = float(np.min(room / np.maximum(end - start, 1e-9)[:2]))
    middle = (start + end) / 2

    def to_pixels(points: Array) -> Array:
        moved = (points @ camera.T - middle) * scale
        return moved * (1, -1, 1) + (width / 2, height / 2, 0)

    image = np.full((height, width, 3), _color(BACKGROUND))
    depth = np.full((height, width), -np.inf)
    for index, (corners, normals) in enumerate(meshes):
        color = _color(PART_COLORS[index % len(PART_COLORS)])
        triangles = to_pixels(corners).reshape(-1, 3, 3)
        shades = _light(normals).reshape(-1, 3, 3) * color
        ab, ac = triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]
        # Below 0 faces the viewer. As y goes down, the usual rule is turned round.
        facing = ab[:, 0] * ac[:, 1] - ab[:, 1] * ac[:, 0] < -1e-9
        for triangle, colors in zip(triangles[facing], shades[facing], strict=True):
            _fill(image, depth, triangle, colors)
    behind = _farthest_near(depth)
    for line in lines:
        _stroke(image, behind, to_pixels(line))

    small = image.reshape(size[1], FINER, size[0], FINER, 3).mean(axis=(1, 3))
    return _png((small * 255).round().astype(np.uint8))


def _unit(vector: Array) -> Array:
    return vector / np.linalg.norm(vector)


def _color(text: str) -> Array:
    return np.array([int(text[i : i + 2], 16) / 255 for i in (1, 3, 5)])


def _mesh(part: Solid | Compound, detail: float) -> tuple[Array, Array]:
    """The corners of every triangle, and which way the surface faces at each."""
    corners: list[Array] = []
    normals: list[Array] = []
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
    return np.concatenate(corners), np.concatenate(normals)


def _edge_lines(part: Solid | Compound) -> Iterable[Array]:
    """Each edge as a row of points, without the seam where a round face closes."""
    seams: set[Edge] = {
        edge
        for face in part.faces()
        if face.geom_type != GeomType.PLANE
        for edge in face.edges()
        if BRep_Tool.IsClosed_s(edge.wrapped, face.wrapped)
    }
    for edge in part.edges():
        if edge not in seams:
            steps = 1 if edge.geom_type == GeomType.LINE else 64
            points = [edge.position_at(i / steps) for i in range(steps + 1)]
            yield np.array([tuple(point) for point in points])


def _light(normals: Array) -> Array:
    """The mockup's lights: a soft one from the sky, and a lamp."""
    up = normals[:, 2:] / 2 + 0.5
    sky = _color(GROUND) * (1 - up) + _color(SKY) * up
    lamp = np.maximum(normals @ _unit(np.array(LAMP, dtype=float)), 0)
    return BRIGHTNESS * (sky + lamp[:, None])


def _fill(image: Array, depth: Array, corners: Array, colors: Array) -> None:
    """Draw one triangle, blending its corners' colors, where nothing is in front."""
    # How much each corner counts at a pixel (x, y) is this matrix times (x, y, 1). A
    # pixel is inside the triangle where all three are above 0.
    counts = np.linalg.inv(np.vstack((corners[:, :2].T, np.ones(3))))
    rows = np.arange(np.floor(corners[:, 1].min()), np.ceil(corners[:, 1].max()))
    left = np.full(len(rows), corners[:, 0].min())
    right = np.full(len(rows), corners[:, 0].max())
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


def _farthest_near(depth: Array) -> Array:
    """How far back anything goes within a pixel of each pixel."""
    for axis in (0, 1):
        depth = np.minimum(
            depth, np.minimum(np.roll(depth, 1, axis), np.roll(depth, -1, axis))
        )
    return depth


def _stroke(image: Array, behind: Array, points: Array) -> None:
    """Draw a dark line along the points, where nothing is in front of it.

    A line lies right where faces meet, so it is compared with the farthest thing beside
    it. That is what keeps a line behind a thin wall from showing through, unless the
    wall is thinner than about a quarter of a pixel. The 0.5 allows for curves being
    drawn as flat pieces.
    """
    for start, end in pairwise(points):
        count = int(np.abs(end - start)[:2].max()) + 2
        dots = start + np.linspace(0, 1, count)[:, None] * (end - start)
        x, y = np.floor(dots[:, :2]).astype(int).T
        front = dots[:, 2] + 0.5 > behind[y, x]
        for dx in range(-1, FINER):
            for dy in range(-1, FINER):
                image[y[front] + dy, x[front] + dx] = _color(EDGE)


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
