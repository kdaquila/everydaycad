"""Draws solids as a PNG: shaded faces, dark edges, in the color of each part.

This is a plain software renderer on numpy, which build123d already needs. It opens no
window and needs no graphics card or driver, so it gives the same picture everywhere.
It is for checking a model, whole, close up or cut open. Blender is for good-looking
pictures.
"""

import math
import struct
import zlib
from collections import Counter
from collections.abc import Callable, Iterable, Iterator, Sequence, Set
from dataclasses import dataclass
from functools import partial
from itertools import pairwise
from typing import Literal, cast, override

import numpy as np
from build123d import Compound, Edge, Face, GeomType, Plane, Solid
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Common
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from numpy.typing import NDArray

from everydaycad.cutaway import AXES, Along, Cut, Opened, cut_away, find_clashes
from everydaycad.flattening import from_its_sides, longest_first
from everydaycad.looks import (
    LIGHTS,
    Lamps,
    Light,
    Look,
    is_dark,
    screen_color,
    to_screen,
)
from everydaycad.measure import Exact, Place, in_place
from everydaycad.mesh_picture import (
    OpenedMesh,
    fill_cap,
    fill_many,
    stroke_many,
    whole_mesh,
)
from everydaycad.meshes import Mesh
from everydaycad.meshing import read_mesh
from everydaycad.overlaps import run
from everydaycad.placing import Placing
from everydaycad.texturing import Texture, texture
from everydaycad.thread_pattern import STEEPEST, lay_threads, lean_at, light_at, uphill
from everydaycad.threads import Mark
from everydaycad.unrolling import Unroller

type Array = NDArray[np.float64]
type _Mesh = tuple[Array, Array, NDArray[np.bool_], Array, Array]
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

# All of this is from docs/mockup, except the edges of a dark part.
BACKGROUND = "#3b4045"
EDGE, EDGE_ON_DARK = "#15181b", "#8d969e"
SKY, GROUND, LAMP = "#ffffff", "#59626b", (-120, -190, 260)
BRIGHTNESS = 0.62

FINER = 2  # drawn this many times larger, then shrunk to smooth the edges
MARGIN = 0.08
SMOOTH = 0.2  # radians of a curve that one flat piece may cover
AROUND = 2.0  # a close-up shows this many times the size of its subject
SMALLEST = 1 / 8  # of the whole model, which a close-up shows unless told otherwise
STRIPE = 14  # pixels from one stripe on a cut face to the next
CLASH = "#e0463a"  # where a cut goes through two parts that overlap
FINEST = 1e-5  # mm that a flat piece may be off. Open CASCADE refuses much less.
# For parts that nobody says a look for, so that they can be told apart.
PART_COLORS = ["#a9bccd", "#d3b184", "#a8c3a0", "#c5a6bd", "#c3c08f"]
SMALLEST_SIZE, LARGEST_SIZE = 10, 10_000  # pixels wide or high
HALF_HIGH = math.tan(math.radians(16))  # of what a camera shows, at 1 mm. As the app.
NEAR = 1 / 100  # of the way to what a camera looks at. Nothing nearer shows.


@dataclass(frozen=True)
class Camera:
    """A place to take a picture from. The file format says what each field is."""

    at: Place
    look_at: Place
    turn: float = 0
    is_flat: bool = False
    """Without perspective."""

    @property
    def distance(self) -> float:
        return math.dist(self.at, self.look_at)


@dataclass(frozen=True)
class _Flat:
    """Puts things in the picture without perspective, so all are at the same scale."""

    axes: Array
    """Right and up in the picture, and towards the viewer."""
    middle: Array
    """What is in the middle, along those."""
    scale: float
    width: int
    height: int

    def to_pixels(self, points: Array) -> Array:
        """Across, down, and how near. All in pixels."""
        moved = (points @ self.axes.T - self.middle) * self.scale
        return moved * (1, -1, 1) + (self.width / 2, self.height / 2, 0)

    def closer[T: (Array, float)](self, near: T, by: float) -> T:
        """How near something is that is this many pixels closer to the viewer."""
        return near + by

    def weight(self, near: Array) -> Array:
        """What a place on a part has to be multiplied with to change evenly across the
        picture. This does so too."""
        return np.ones_like(near)

    def step(self, weight: Array) -> Array:
        """How many mm a pixel covers there."""
        return weight / self.scale

    def is_behind(self, points: Array) -> bool:
        """Whether all of what is among these corners is behind the viewer."""
        return False

    def lines(self, points: Array) -> list[Array]:
        """A row of points as lines in the picture."""
        return [self.to_pixels(points)]

    def pieces(self, lines: Array) -> Array:
        """Many lines at once, with two points each, as lines in the picture."""
        return self.to_pixels(lines.reshape(-1, 3)).reshape(-1, 2, 3)

    def outline(self, lines: Array, way: Array) -> Array:
        """The same for one that goes around something flat, and still does after this.
        `way` is square to that."""
        return self.pieces(lines)

    def on_plane(self, pixels: Array, at: Array, way: Array) -> tuple[Array, Array]:
        """How near a plane is at some pixels, and which places those are."""
        across = (pixels - (self.width / 2, self.height / 2)) * (1, -1) / self.scale
        places = (across + self.middle[:2]) @ self.axes[:2]
        nearer = ((at - places) @ way) / (self.axes[2] @ way)
        places += nearer[:, None] * self.axes[2]
        return (places @ self.axes[2] - self.middle[2]) * self.scale, places

    def triangles(
        self, corners: Array, about: Array, striped: NDArray[np.bool_]
    ) -> tuple[Array, Array, NDArray[np.bool_]]:
        """The same triangles in the picture, by three corners each. `about` has what
        else there is to know of each corner, such as which way it faces."""
        return self.to_pixels(corners).reshape(-1, 3, 3), about, striped


@dataclass(frozen=True)
class _Perspective(_Flat):
    """Puts things in the picture as a camera sees them. `middle` is where that is, and
    `scale` how many pixels 1 mm is when it is 1 mm away."""

    distance: float
    """How far away what it looks at is."""

    @property
    def at(self) -> Array:
        """Where the camera is."""
        return self.middle @ self.axes

    @property
    def nearest(self) -> float:
        return self.distance * NEAR

    def _seen(self, points: Array) -> Array:
        """Right, up, and how far away."""
        return (points @ self.axes.T - self.middle) * (1, 1, -1)

    def _project(self, seen: Array) -> Array:
        away = np.maximum(seen[:, 2:], self.nearest)
        flat = seen[:, :2] * (1, -1) * self.scale / away
        # 1 / away is what stays in proportion between two points of the picture.
        near = self.scale * self.distance / away
        return np.hstack((flat + np.array((self.width, self.height)) / 2, near))

    @override
    def to_pixels(self, points: Array) -> Array:
        return self._project(self._seen(points))

    @override
    def closer[T: (Array, float)](self, near: T, by: float) -> T:
        return near * (1 + by / self.scale)

    @override
    def weight(self, near: Array) -> Array:
        return near

    @override
    def step(self, weight: Array) -> Array:
        return self.distance / weight

    @override
    def is_behind(self, points: Array) -> bool:
        return bool((self._seen(points)[:, 2] < self.nearest).all())

    @override
    def lines(self, points: Array) -> list[Array]:
        seen = self._seen(points)
        ahead = seen[:, 2] >= self.nearest
        if ahead.all():
            return [self._project(seen)]
        found: list[list[Array]] = [[]]
        for index, point in enumerate(seen):
            if index and ahead[index] != ahead[index - 1]:
                found[-1].append(self._crossing(seen[index - 1], point))
                if not ahead[index]:
                    found.append([])
            if ahead[index]:
                found[-1].append(point)
        return [self._project(np.array(line)) for line in found if len(line) > 1]

    @override
    def triangles(
        self, corners: Array, about: Array, striped: NDArray[np.bool_]
    ) -> tuple[Array, Array, NDArray[np.bool_]]:
        wide = 3 + about.shape[1]
        every = np.hstack((self._seen(corners), about)).reshape(-1, 3, wide)
        ahead = (every[:, :, 2] >= self.nearest).sum(axis=1)
        whole = ahead == 3
        kept, marks = [every[whole]], [striped[whole]]
        # What is partly behind the camera is cut off there. That leaves 3 or 4 corners.
        [cut] = np.nonzero((ahead > 0) & ~whole)
        for index in cut:
            left: list[Array] = []
            for start, end in pairwise((*every[index], every[index][0])):
                is_in, goes_in = start[2] >= self.nearest, end[2] >= self.nearest
                if is_in:
                    left.append(start)
                if is_in != goes_in:
                    left.append(self._crossing(start, end))
            fan = [(left[0], *pair) for pair in pairwise(left[1:])]
            kept.append(np.array(fan))
            marks.append(np.full(len(fan), striped[index]))
        points = np.concatenate(kept).reshape(-1, wide)
        pixels = self._project(points[:, :3]).reshape(-1, 3, 3)
        return pixels, points[:, 3:], np.concatenate(marks)

    @override
    def pieces(self, lines: Array) -> Array:
        """Without what is too near."""
        ends = self._seen(lines.reshape(-1, 3)).reshape(-1, 2, 3)
        ends = ends[(ends[:, :, 2] >= self.nearest).any(axis=1)]
        ahead = ends[:, :, 2] >= self.nearest
        meets = self._meets(ends, ~ahead.all(axis=1))
        ends = np.where(ahead[:, :, None], ends, meets[:, None])
        return self._project(ends.reshape(-1, 3)).reshape(-1, 2, 3)

    @override
    def outline(self, lines: Array, way: Array) -> Array:
        """What is too near slides along the flat thing to where that gets far enough.
        So it takes no room there, and the rest stays closed."""
        ends = self._seen(lines.reshape(-1, 3)).reshape(-1, 2, 3)
        ahead = ends[:, :, 2] >= self.nearest
        if ahead.all():
            return self._project(ends.reshape(-1, 3)).reshape(-1, 2, 3)
        square = (self.axes @ way) * (1, 1, -1)
        slide = np.array((0.0, 0, 1)) - square[2] * square
        if slide[2] < 1e-12:  # It is straight ahead, so all of it is as near.
            return np.zeros((0, 2, 3))
        crosses = ahead.any(axis=1) & ~ahead.all(axis=1)
        meets = self._meets(ends, crosses)[crosses]
        halves = [np.stack((ends[crosses, i], meets), axis=1) for i in range(2)]
        ends = np.concatenate((ends[~crosses], *halves))
        short = np.maximum(self.nearest - ends[:, :, 2:], 0)
        ends = ends + short / slide[2] * slide
        return self._project(ends.reshape(-1, 3)).reshape(-1, 2, 3)

    def _meets(self, ends: Array, crosses: NDArray[np.bool_]) -> Array:
        """Where the lines that cross it get too near. For others it says nothing."""
        start, end = ends[:, 0], ends[:, 1]
        rise = np.where(crosses, end[:, 2] - start[:, 2], 1)
        return start + ((self.nearest - start[:, 2]) / rise)[:, None] * (end - start)

    @override
    def on_plane(self, pixels: Array, at: Array, way: Array) -> tuple[Array, Array]:
        across = (pixels - (self.width / 2, self.height / 2)) * (1, -1) / self.scale
        rays = np.column_stack((across, np.full(len(pixels), -1.0))) @ self.axes
        slope = rays @ way
        slope[slope == 0] = 1e-300
        away = ((at - self.at) @ way) / slope
        places = self.at + away[:, None] * rays
        is_ahead = away >= self.nearest * (1 - 1e-9)
        near = self.scale * self.distance / np.where(is_ahead, away, 1)
        return np.where(is_ahead, near, -np.inf), places

    def _crossing(self, start: Array, end: Array) -> Array:
        """Where a line gets too near."""
        part = (self.nearest - start[2]) / (end[2] - start[2])
        return start + part * (end - start)


def draw(
    parts: Sequence[Solid | Compound | Mesh],
    view: View | Place = "corner",
    size: tuple[int, int] = (1200, 900),
    *,
    close_up: Exact | Mesh | Place | None = None,
    across: float | None = None,
    cut: Cut | None = None,
    looks: Sequence[Look] | None = None,
    light: Light | None = None,
    placings: Sequence[Placing] | None = None,
    camera: Camera | None = None,
    threads: Sequence[Sequence[Mark]] | None = None,
) -> bytes:
    """A PNG of the parts, each in its own color, filling the picture.

    `view` can also be the direction from the parts to the viewer. `close_up` is what to
    put in the middle, and `across` how many mm fit from left to right. `cut` takes away
    what is in front of a place on an axis, or of a plane. `looks` says how each part
    looks, instead of taking `PART_COLORS` in order. With a `light` it is as in
    Realistic, and without one as in Shaded. `placings` is how each part was moved from
    where it was drawn, as its texture moves along. With a `camera`, that says where to
    look from, how close and with or without perspective, so `view`, `close_up` and
    `across` are left out. `threads` are those on each part, where it was drawn. Their
    pattern only shows with a `light`.
    """
    if light is not None and light not in LIGHTS:
        raise ValueError(
            f'There is no light "{light}". Pick one of {", ".join(LIGHTS)}.'
        )
    if looks is None:
        looks = [
            Look(color, 0.45, 0, 1, shaded=color)
            for i in range(len(parts))
            for color in [PART_COLORS[i % len(PART_COLORS)]]
        ]
    if camera:
        view = cast("Place", tuple(np.subtract(camera.at, camera.look_at)))
        if camera.is_flat:
            close_up = camera.look_at
            across = 2 * HALF_HIGH * camera.distance * size[0] / size[1]
    toward = _toward(view)
    _check_size(size)
    if across is not None and not across > 0:
        raise ValueError("across has to be more than 0.")
    right = np.cross((0, 0, 1), toward)
    right = _unit(right) if right.any() else np.array((1.0, 0, 0))
    up = np.cross(toward, right)
    if camera and camera.turn:
        turn = math.radians(camera.turn)
        right, up = (
            right * math.cos(turn) + up * math.sin(turn),
            up * math.cos(turn) - right * math.sin(turn),
        )
    axes = np.array((right, up, toward))

    textures = [texture(it.texture) if light and it.texture else None for it in looks]
    unrollers = [
        _Unrolling(part, placing, marks if light else ())
        if pattern or (light and marks)
        else None
        for part, pattern, placing, marks in zip(
            parts,
            textures,
            placings or [Placing()] * len(parts),
            threads or [()] * len(parts),
            strict=True,
        )
    ]
    low, high = _box(parts)
    whole = float(np.linalg.norm(high - low))
    shown: list[Opened | OpenedMesh] = [
        whole_mesh(part) if isinstance(part, Mesh) else Opened(part) for part in parts
    ]
    if cut:
        shown = cut_away(parts, cut, _to_viewer(cut, toward, camera))
    width, height = size[0] * FINER, size[1] * FINER
    detail = whole / 2000
    meshes: list[_Mesh] = []
    if camera and not camera.is_flat:
        lens = _Perspective(
            *(axes, axes @ np.array(camera.at), height / 2 / HALF_HIGH, width, height),
            distance=camera.distance,
        )
    else:
        if close_up is None and across is None:
            # Fit everything in.
            meshes = [
                _triangles(part, detail, unroller=unroller)
                for part, unroller in zip(shown, unrollers, strict=True)
            ]
            seen = np.concatenate([corners for corners, *_ in meshes]) @ axes.T
            start, end = seen.min(axis=0), seen.max(axis=0)
            room = (1 - 2 * MARGIN) * np.array((width, height))
            scale = float(np.min(room / np.maximum(end - start, 1e-9)[:2]))
        else:
            subject = _subject(close_up, low, high) @ axes.T
            start, end = subject.min(axis=0), subject.max(axis=0)
            if across is None:
                wide, tall = np.maximum((end - start)[:2] * AROUND, whole * SMALLEST)
                across = max(float(wide), float(tall) * width / height)
            scale = width / across
        middle = (start + end) / 2
        middle[2] = ((low + high) / 2 @ axes.T)[2]  # how deep doesn't show
        lens = _Flat(axes, middle, scale, width, height)
    to_pixels = lens.to_pixels

    def is_near(thing: Face | Edge) -> bool:
        """Whether any of it can be in the picture."""
        corners = _subject(thing, low, high)
        if lens.is_behind(corners):
            return False
        box = to_pixels(corners)[:, :2]
        return bool((box.max(axis=0) > -1).all() and (box.min(axis=0) < edge).all())

    trim = _all_of
    edge = np.array((width, height)) + 1
    if isinstance(lens, _Perspective):

        def in_sight(face: Face) -> list[Face]:
            return [face] if is_near(face) else []

        trim = in_sight
        for part, unroller in zip(shown, unrollers, strict=True):
            # Fine enough for what is nearest, unless that is right at the camera.
            is_empty = isinstance(part, OpenedMesh) or not part.shape.faces()
            start, end = (low, high) if is_empty else _box([part.shape])
            away = math.dist(np.clip(lens.at, start, end), lens.at)
            scale = lens.scale / max(away, lens.distance / 20)
            fine = max(min(whole / 2000, 0.7 / scale), FINEST)
            meshes.append(_triangles(part, fine, trim, unroller))
    elif not meshes:
        detail = max(min(detail, 0.7 / lens.scale), FINEST)
        # A little more than the picture shows, and as deep as everything.
        wide, tall = (max(pixels / lens.scale * 1.1, 0.1) for pixels in (width, height))
        deep = whole * 4
        corner = (lens.middle - (wide / 2, tall / 2, deep / 2)) @ axes
        place = Plane(tuple(corner), tuple(axes[0]), tuple(toward))
        room = Solid.make_box(wide, tall, deep, place)

        def in_picture(face: Face) -> list[Face]:
            """What is in the picture. The rest would only take time."""
            if not is_near(face):
                return []
            box = to_pixels(_subject(face, low, high))[:, :2]
            if (box.min(axis=0) >= 0).all() and (box.max(axis=0) <= edge).all():
                return [face]
            piece = run(BRepAlgoAPI_Common(), face, room)
            return [face] if piece is None else list(piece.faces())

        trim = in_picture
        meshes = [
            _triangles(part, detail, trim, unroller)
            for part, unroller in zip(shown, unrollers, strict=True)
        ]
    image = np.full((height, width, 3), screen_color(BACKGROUND))
    depth = np.full((height, width), -np.inf)
    # What you can see through comes last, over what is behind it.
    closeness = [float(np.sum(m[0] @ toward)) / (len(m[0]) or 1) for m in meshes]
    clear = [i for i, look in enumerate(looks) if light and look.opacity < 1]
    clear.sort(key=closeness.__getitem__)
    lamps = Lamps(light, toward) if light else None
    solid = depth

    def paint(index: int) -> None:
        nonlocal image, depth
        look, pattern = looks[index], textures[index]
        corners, about, striped, places, turns = meshes[index]
        if len(turns):
            about = np.hstack((about, places, turns))
        elif pattern:
            about = np.hstack((about, places))
        triangles, about, striped = lens.triangles(corners, about, striped)
        opacity = look.opacity if light else 1
        onto, near = image, solid
        if opacity < 1:
            onto, near = image.copy(), solid.copy()
        ab, ac = triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]
        # Below 0 faces the viewer. As y goes down, the usual rule is turned round.
        facing = ab[:, 0] * ac[:, 1] - ab[:, 1] * ac[:, 0] < -1e-9
        facing &= (triangles.max(axis=1)[:, :2] > 0).all(axis=1)
        facing &= (triangles.min(axis=1)[:, :2] < (width, height)).all(axis=1)
        about = about.reshape(-1, 3, about.shape[1])[facing].reshape(-1, about.shape[1])
        normals = about[:, :3]
        finish = None
        if lamps and len(turns):
            weight = lens.weight(triangles[facing].reshape(-1, 3)[:, 2:])
            shades = _on_threads(lamps, look, about, weight)
            finish = partial(_threaded, pattern, lens)
        elif lamps and pattern:
            under = lamps.under_texture(normals, look)
            weight = lens.weight(triangles[facing].reshape(-1, 3)[:, 2:])
            shades = np.hstack((under, about[:, 3:] * weight, weight))
            finish = partial(_textured, pattern, lens)
        elif lamps:
            shades = lamps.on(normals, look)
        else:
            shades = _light(normals) * screen_color(look.shaded)
        # So that two parts beside each other can be told apart.
        leaning = 1 if index % 2 else -1
        part = shown[index]
        if isinstance(part, OpenedMesh):
            colors = shades.reshape(-1, 3, shades.shape[1])
            fill_many(onto, near, triangles[facing], colors, finish)
            for cap in part.caps:
                way = cap.on[1][None]
                shade = (
                    lamps.on(way, look)
                    if lamps
                    else _light(way) * screen_color(look.color)
                )

                def is_striped(
                    x: NDArray[np.int64], y: NDArray[np.int64]
                ) -> NDArray[np.bool_]:
                    return (x + leaning * y) % (STRIPE * FINER) < 2 * FINER

                fill_cap(onto, near, cap, lens, shade[0], is_striped)
            striped = striped[:0]
            triangles, shades, facing = triangles[:0], shades[:0], facing[:0]
        for triangle, shade, stripes in zip(
            triangles[facing],
            shades.reshape(-1, 3, shades.shape[1]),
            striped[facing],
            strict=True,
        ):
            _fill(onto, near, triangle, shade, leaning if stripes else 0, finish)
        if opacity < 1:
            image += (onto - image) * opacity
            depth = np.maximum(depth, near)

    for index in range(len(meshes)):
        if index not in clear:
            paint(index)
    exact = [part for part in shown if isinstance(part, Opened)]
    if len(exact) > 1:
        # Just in front of both parts, which are equally far away there.
        for clash in find_clashes(exact):
            mesh = _mesh(Compound([clash]), frozenset(), detail, trim)
            red = np.tile(screen_color(CLASH), (3, 1))
            triangles, _, _ = lens.triangles(*mesh[:3])
            triangles[:, :, 2] = lens.closer(triangles[:, :, 2], 0.25)
            for triangle in triangles:
                _fill(image, solid, triangle, red, 0)
    for index in clear:
        paint(index)
    depth = np.maximum(depth, solid)
    if np.isneginf(depth).all():
        if camera:
            raise ValueError("The camera sees nothing. Move it, or let it look back.")
        message = "There is nothing to see there. Look at another place"
        raise ValueError(f"{message}, or change how many mm go across.")
    behind = _farthest_near(solid)
    for part, look in zip(shown, looks, strict=True):
        color = look.color if light else look.shaded
        ink = screen_color(EDGE_ON_DARK if is_dark(color) else EDGE)
        if isinstance(part, OpenedMesh):
            ends = [part.lines, *(cap.outline for cap in part.caps if not cap.others)]
            stroke_many(image, behind, np.concatenate(ends), ink, FINER, lens)
            continue
        for line in _edge_lines(part, lens):
            _stroke(image, behind, line, ink, lens)

    small = image.reshape(size[1], FINER, size[0], FINER, 3).mean(axis=(1, 3))
    return color_png((small * 255).round().astype(np.uint8))


def _check_size(size: tuple[int, int]) -> None:
    match size:
        case (int(), int()) if min(size) >= SMALLEST_SIZE and max(size) <= LARGEST_SIZE:
            return
        case _:
            message = "A picture's size is its width and height in whole pixels"
            raise ValueError(
                f"{message}, {SMALLEST_SIZE} to {LARGEST_SIZE} each, as in (1200, 900)."
            )


def _toward(view: View | Place) -> Array:
    if isinstance(view, str):
        if view not in VIEWS:
            message = f'There is no view "{view}". Pick one of {", ".join(VIEWS)}'
            raise ValueError(f"{message}, or give a direction, such as (1, -2, 0.5).")
        view = VIEWS[view]
    try:
        toward = np.array(view, dtype=float)
    except (TypeError, ValueError):
        toward = np.zeros(3)
    if toward.shape != (3,) or not np.isfinite(toward).all() or not toward.any():
        message = "A view's direction is x, y and z, from the model to the viewer"
        raise ValueError(f"{message}, such as (1, -2, 0.5).")
    # Rounding must not turn a view that is straight up or down.
    return _unit(np.where(abs(_unit(toward)) < 1e-9, 0, toward))


def _to_viewer(cut: Cut, toward: Array, camera: Camera | None) -> Place:
    """Where the viewer is, as seen from a cut. With perspective a camera can look past
    a cut that it is behind, so where it is counts, not which way it looks."""
    way = toward.copy()
    if camera and not camera.is_flat:
        if isinstance(cut, Along):
            plane = cut.plane
            way = np.subtract(
                camera.at, tuple(plane.origin + plane.z_dir * cut.distance)
            )
        else:
            for axis, at in cut.items():
                if axis in AXES:  # if not, `cut_away` says so
                    way[AXES.index(axis)] = camera.at[AXES.index(axis)] - at
    x, y, z = way
    return float(x), float(y), float(z)


def _box(parts: Iterable[Exact | Mesh]) -> tuple[Array, Array]:
    ends: list[Array] = []
    for part in parts:
        if isinstance(part, Mesh):
            ends += part.box
        else:
            box = part.bounding_box()
            ends += [np.array(tuple(box.min)), np.array(tuple(box.max))]
    return np.min(ends, axis=0), np.max(ends, axis=0)


def _subject(thing: Exact | Mesh | Place | None, low: Array, high: Array) -> Array:
    """The corners of the box around what to look at, or the one point."""
    if isinstance(thing, tuple):
        return np.array([thing], dtype=float)
    if thing is not None:
        low, high = _box([thing])
    ends = np.array((low, high))
    return np.array([ends[[x, y, z], [0, 1, 2]] for x, y, z in np.ndindex(2, 2, 2)])


def _unit(vector: Array) -> Array:
    return vector / np.linalg.norm(vector)


def _all_of(face: Face) -> list[Face]:
    return [face]


def _triangles(
    part: Opened | OpenedMesh,
    detail: float,
    trim: Callable[[Face], list[Face]] = _all_of,
    unroller: "_Unrolling | None" = None,
) -> _Mesh:
    if isinstance(part, Opened):
        return _mesh(part.shape, part.made, detail, trim, unroller)
    corners, normals = part.corners.reshape(-1, 3), part.normals.reshape(-1, 3)
    places = unroller.lay_out_mesh(corners) if unroller else np.zeros((0, 2))
    none = np.zeros((0, 5))
    return corners, normals, np.zeros(len(part.corners), bool), places, none


def _mesh(
    part: Solid | Compound,
    made: Set[Face],
    detail: float,
    trim: Callable[[Face], list[Face]] = _all_of,
    unroller: "_Unrolling | None" = None,
) -> _Mesh:
    """The corners of every triangle, which way the surface faces at each, whether the
    triangle is on a face that a cut made, where each corner is on a texture, and on a
    thread: see `_Unrolling.on_threads`. `trim` says how much of a face to do."""
    faces = [(piece, face in made) for face in part.faces() for piece in trim(face)]
    none = np.zeros((0, 3))
    nothing = none, none, np.zeros(0, bool), none[:, :2], np.zeros((0, 5))
    if not faces:
        return nothing
    corners: list[Array] = []
    normals: list[Array] = []
    striped: list[NDArray[np.bool_]] = []
    laid_out: list[Array] = []
    turns: list[Array] = []
    # build123d's own way takes `detail` as a share of each edge, not as mm.
    every = Compound([face for face, _ in faces]).wrapped
    BRepMesh_IncrementalMesh(every, detail, False, SMOOTH, True)
    for face, is_made in faces:
        points, triangles = face.tessellate(math.inf, SMOOTH)  # reads what is there
        if not triangles:  # too thin a sliver, or Open CASCADE couldn't
            continue
        places = np.array([tuple(point) for point in points])
        order = np.array(triangles)
        a, b, c = (places[order[:, i]] for i in range(3))
        # Longer for a bigger triangle, so that it counts more.
        facing = np.cross(b - a, c - a)
        smooth = np.zeros_like(places)
        for i in range(3):
            np.add.at(smooth, order[:, i], facing)
        lengths = np.linalg.norm(smooth, axis=1, keepdims=True)
        smooth /= np.maximum(lengths, 1e-30)
        if unroller:
            flat = unroller.lay_out(face)
            if on := unroller.on_threads(face, np.hstack((places, smooth, flat))):
                (places, smooth, flat), order, turn = on
            else:
                turn = np.zeros((len(places), 5))
            laid_out.append(flat[order].reshape(-1, 2))
            turns.append(turn[order].reshape(-1, 5))
        corners.append(places[order].reshape(-1, 3))
        normals.append(smooth[order].reshape(-1, 3))
        striped.append(np.full(len(order), is_made))
    if not corners:
        return nothing
    return (
        np.concatenate(corners),
        np.concatenate(normals),
        np.concatenate(striped),
        np.concatenate(laid_out or [np.zeros((0, 2))]),
        np.concatenate(turns)
        if any(it[:, 0].any() for it in turns)
        else np.zeros((0, 5)),
    )


class _Unrolling:
    """Where a part is on its texture. That goes by how the part was drawn, so it stays
    the same when the part is moved."""

    def __init__(
        self,
        part: Solid | Compound | Mesh,
        placing: Placing,
        marks: Sequence[Mark] = (),
    ) -> None:
        self._placing = placing
        self._marks = marks
        self._back = placing.undone
        self._part = part
        self._unroller = (
            None if isinstance(part, Mesh) else Unroller(in_place(part, self._back))
        )

    def lay_out(self, face: Face) -> Array:
        """For a face of the part, or a piece of one, that has its triangles."""
        face = in_place(face, self._back)
        mesh = read_mesh(face)
        assert mesh is not None and self._unroller  # as it has some
        return self._unroller.lay_out(face, mesh)

    def on_threads(
        self, face: Face, values: Array
    ) -> tuple[list[Array], NDArray[np.int64], Array] | None:
        """The triangles of a face with a thread, or None if it has none. `values` are
        the place, the normal and the texture's u and v of each point, and are given
        back in the same way, as there can be more points. The third are five numbers
        for each point: the turns of the thread there, or 0 without one, how many of
        those go in a mm, and which way they go up."""
        if not self._marks:
            return None
        face = in_place(face, self._back)
        mesh = read_mesh(face)
        assert mesh is not None  # as it has some
        found = lay_threads(face, mesh, values, self._marks)
        if found is None:
            return None
        found.values[:, 3:6] /= np.linalg.norm(found.values[:, 3:6], axis=1)[:, None]
        turns = np.zeros((len(found.values), 5))
        turns[:, 0] = found.places[:, 0]
        for mark, ours in found.marks:
            there = mark.moved(self._placing)
            turns[ours, 1] = 1 / mark.pitch
            turns[ours, 2:] = uphill(there, found.values[ours, :3])
        return np.split(found.values, (3, 6), axis=1), found.triangles, turns

    def lay_out_mesh(self, corners: Array) -> Array:
        """For the corners of the triangles of a mesh, or what a cut left of them."""
        assert isinstance(self._part, Mesh)
        size = self._part.moved(self._back).size
        drawn = corners @ np.array(self._back.matrix).T + self._back.moved
        flat, _ = from_its_sides(drawn.reshape(-1, 3, 3), longest_first(size))
        return flat.reshape(-1, 2)


LEANS = np.linspace(-STEEPEST, STEEPEST, 5)
"""The ways that a thread leans for which the light is worked out. In between, it is
mixed."""


def _on_threads(lamps: Lamps, look: Look, about: Array, weight: Array) -> Array:
    """All that `_threaded` needs for each corner, times its weight: what
    `Lamps.under_texture` gives for each of `LEANS`, u and v on the texture, the turns
    of the thread, how many of those are in a mm, and the weight."""
    normals, places, turns = about[:, :3], about[:, 3:5], about[:, 5:]
    on = turns[:, 0] > 0
    flat = lamps.under_texture(normals, look)
    shades = [flat.copy() for _ in LEANS]
    if on.any():
        out, up = normals[on], turns[on, 2:]
        for shade, by in zip(shades, LEANS, strict=True):
            leaning = out * math.cos(by) + up * math.sin(by)
            shade[on] = lamps.under_texture(leaning, look)
    return np.hstack((*shades, places, turns[:, :2], np.ones_like(weight))) * weight


_ACROSS = np.arange(256) / 256
_SHARES = np.stack(
    [np.interp(lean_at(_ACROSS), LEANS, each) for each in np.eye(len(LEANS))], axis=1
)
_USUAL = (_SHARES * light_at(_ACROSS)[:, None]).mean(axis=0)
"""How much each of `LEANS` adds to a thread that is too far away to see the turns."""


def _threaded(pattern: Texture | None, lens: _Flat, shades: Array) -> Array:
    """The colors for a screen of what `_on_threads` gives."""
    weight = shades[:, -1:]
    step = lens.step(weight[:, 0])
    shades = shades / weight
    turn, dense = shades[:, -3], shades[:, -2]
    places = shades[:, -5:-3]
    each = shades[:, :-5].reshape(len(shades), len(LEANS), 6)
    at = np.floor(turn % 1 * len(_ACROSS)).astype(np.int64) % len(_ACROSS)
    seen = _SHARES[at] * light_at(_ACROSS)[at, None]
    # Where a pixel covers a good part of a turn, the turns run together.
    far = np.clip((step * dense - 0.25) / 0.35, 0, 1)[:, None]
    shares = np.where(
        turn[:, None] > 0.5, seen * (1 - far) + _USUAL * far, 1 / len(LEANS)
    )
    mixed = (each * shares[:, :, None]).sum(axis=1)
    through = pattern.light(places, step)[:, None] if pattern else 1
    return to_screen(mixed[:, :3] + mixed[:, 3:] * through)


def _textured(pattern: Texture, lens: _Flat, shades: Array) -> Array:
    """The colors for a screen of what `Lamps.under_texture` gives, with u and v, both
    times their weight, and that weight."""
    weight = shades[:, 8:]
    through = pattern.light(shades[:, 6:8] / weight, lens.step(weight[:, 0]))[:, None]
    return to_screen(shades[:, :3] + shades[:, 3:6] * through)


def _edge_lines(part: Opened, lens: _Flat) -> Iterator[Array]:
    """Each edge that can be in the picture, as a row of points in pixels."""
    beside = Counter(edge for face in part.shape.faces() for edge in set(face.edges()))
    for edge in part.shape.edges():
        # A seam, where a round face closes, only has that face itself beside it.
        if beside[edge] < 2 or edge in part.split:
            continue

        def places(along: Array, edge: Edge = edge) -> Array:
            points = [tuple(edge.position_at(float(at))) for at in along]
            return np.array(points).reshape(-1, 3)

        straight = edge.geom_type == GeomType.LINE
        along = np.linspace(0, 1, 2 if straight else 65)
        points = places(along)
        line = lens.to_pixels(points)
        # Halve each piece that is in the picture until it is close to the real curve.
        for _ in range(0 if straight else 40):
            low, high = np.minimum(line[:-1], line[1:]), np.maximum(line[:-1], line[1:])
            # How far a curve can be from a piece of it is less than the piece is long.
            wide = np.linalg.norm(line[1:] - line[:-1], axis=1)
            near = (high[:, :2] > -wide[:, None]).all(axis=1)
            near &= (low[:, :2] < (lens.width, lens.height) + wide[:, None]).all(axis=1)
            [pieces] = np.nonzero(near & (wide > 1))
            halfway = (along[pieces] + along[pieces + 1]) / 2
            between = places(halfway)
            middles = lens.to_pixels(between)
            flat = (line[pieces] + line[pieces + 1]) / 2
            off = np.linalg.norm(middles - flat, axis=1) > 0.25
            if not off.any():
                break
            points = np.insert(points, pieces[off] + 1, between[off], axis=0)
            line = np.insert(line, pieces[off] + 1, middles[off], axis=0)
            along = np.insert(along, pieces[off] + 1, halfway[off])
        yield from lens.lines(points)


def _light(normals: Array) -> Array:
    """The mockup's lights: a soft one from the sky, and a lamp."""
    up = normals[:, 2:] / 2 + 0.5
    sky = screen_color(GROUND) * (1 - up) + screen_color(SKY) * up
    lamp = np.maximum(normals @ _unit(np.array(LAMP, dtype=float)), 0)
    return BRIGHTNESS * (sky + lamp[:, None])


def _fill(
    image: Array,
    depth: Array,
    corners: Array,
    colors: Array,
    stripes: int,
    finish: Callable[[Array], Array] | None = None,
) -> None:
    """Draw one triangle, blending its corners' colors, where nothing is in front.
    `finish` makes the colors out of what is blended, if that is something else.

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
    blended = shares[front] @ colors
    image[y, x] = np.clip(finish(blended) if finish else blended, 0, 1)
    if stripes:
        dark = (x + stripes * y) % (STRIPE * FINER) < 2 * FINER
        image[y[dark], x[dark]] *= 0.55


def _farthest_near(depth: Array) -> Array:
    """How far back anything goes within a pixel of each pixel."""
    around = np.pad(depth, 1, mode="edge")
    across = np.minimum(np.minimum(around[:, :-2], around[:, 1:-1]), around[:, 2:])
    return np.minimum(np.minimum(across[:-2], across[1:-1]), across[2:])


def _stroke(
    image: Array, behind: Array, points: Array, ink: Array, lens: _Flat
) -> None:
    """Draw a line along the points, where nothing is in front of it.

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
        front = lens.closer(z, 0.5) > behind[y, x]
        for dx in range(-1, FINER):
            for dy in range(-1, FINER):
                image[y[front] + dy, x[front] + dx] = ink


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


def color_png(pixels: NDArray[np.uint8]) -> bytes:
    """Red, green and blue for each pixel."""
    return _as_png(pixels, 2)


def gray_png(pixels: NDArray[np.uint8]) -> bytes:
    return _as_png(pixels, 0)


def _as_png(pixels: NDArray[np.uint8], colors: int) -> bytes:
    height, width = pixels.shape[:2]

    def chunk(kind: bytes, data: bytes) -> bytes:
        check = zlib.crc32(kind + data)
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", check)

    rows = b"".join(b"\0" + row.tobytes() for row in pixels)
    header = struct.pack(">IIBBBBB", width, height, 8, colors, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )
