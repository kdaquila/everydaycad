"""Draws meshes for `picture.py`, and cuts them open.

A mesh can have hundreds of thousands of triangles, so all of this works on many of them
at once. `picture.py` draws those of a solid one by one.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Protocol

import numpy as np
from numpy.typing import NDArray

from everydaycad.meshes import Mesh

type Array = NDArray[np.float64]
type Slice = tuple[Array, Array]
"""A point that a cut goes through, and the way to the viewer square to it."""

AT_ONCE = 3_000_000
"""How many pixels to look at in one go. Each takes about 100 bytes."""


class Lens(Protocol):
    """Puts things in the picture. `picture.py` has them, and says what each does."""

    def closer(self, near: Array, by: float) -> Array: ...
    def pieces(self, lines: Array) -> Array: ...
    def outline(self, lines: Array, way: Array) -> Array: ...
    def on_plane(self, pixels: Array, at: Array, way: Array) -> tuple[Array, Array]: ...


@dataclass(frozen=True)
class Cap:
    """Where a cut goes through a closed mesh."""

    outline: Array
    """Two points for each piece of it, in no order."""
    on: Slice
    others: Sequence[Slice]
    """The other cuts. Only what is in front of those too is really there."""


@dataclass(frozen=True)
class OpenedMesh:
    """What a picture shows of a mesh."""

    corners: Array
    """Three for each triangle."""
    normals: Array
    lines: Array
    """Two points for each."""
    caps: list[Cap] = field(default_factory=list)


def whole_mesh(mesh: Mesh) -> OpenedMesh:
    points, normals, triangles = mesh.smooth
    return OpenedMesh(points[triangles], normals[triangles], mesh.lines)


def open_mesh(mesh: Mesh, slices: Sequence[Slice]) -> OpenedMesh:
    """Without what is in front of all these cuts."""
    whole = whole_mesh(mesh)
    rest = np.concatenate((whole.corners, whole.normals), axis=2)
    lines = whole.lines
    kept: list[Array] = []
    kept_lines: list[Array] = []
    for on in slices:  # What is behind one of them stays.
        behind, rest, _ = _split(rest, on)
        kept.append(behind)
        behind, lines = _split_lines(lines, on)
        kept_lines.append(behind)
    caps: list[Cap] = []
    if mesh.is_closed:
        for i, on in enumerate(slices):
            _, _, outline = _split(whole.corners, on)
            caps.append(Cap(outline, on, [*slices[:i], *slices[i + 1 :]]))
    found = np.concatenate(kept)
    return OpenedMesh(
        found[:, :, :3], found[:, :, 3:], np.concatenate(kept_lines), caps
    )


def _split(triangles: Array, on: Slice) -> tuple[Array, Array, Array]:
    """What is behind a cut, what is in front, and the lines where they meet. The first
    three numbers of a corner are where it is. Any others change evenly in between."""
    at, way = on
    off = (triangles[:, :, :3] - at) @ way
    in_front = off > 0
    count = in_front.sum(axis=1)
    behind, front = [triangles[count == 0]], [triangles[count == 3]]
    outline = [np.zeros((0, 2, 3))]
    for many, alone_is_front in ((1, True), (2, False)):
        here = count == many
        some, away = triangles[here], off[here]
        # Turned, so that the corner that is alone on its side comes first.
        lone = (in_front[here] == alone_is_front).argmax(axis=1)
        turn = (lone[:, None] + np.arange(3)) % 3
        rows = np.arange(len(some))[:, None]
        some, away = some[rows, turn], away[rows, turn]
        a, b, c = some[:, 0], some[:, 1], some[:, 2]
        p = a + (b - a) * (away[:, 0] / (away[:, 0] - away[:, 1]))[:, None]
        q = a + (c - a) * (away[:, 0] / (away[:, 0] - away[:, 2]))[:, None]
        tip = np.stack((a, p, q), axis=1)
        rest = np.concatenate((np.stack((p, b, c), axis=1), np.stack((p, c, q), 1)))
        (front if alone_is_front else behind).append(tip)
        (behind if alone_is_front else front).append(rest)
        outline.append(np.stack((p, q), axis=1)[:, :, :3])
    return np.concatenate(behind), np.concatenate(front), np.concatenate(outline)


def _split_lines(lines: Array, on: Slice) -> tuple[Array, Array]:
    at, way = on
    off = (lines - at) @ way
    in_front = off > 0
    across = in_front[:, 0] != in_front[:, 1]
    a, b, away = lines[across, 0], lines[across, 1], off[across]
    share = away[:, :1] / (away[:, :1] - away[:, 1:])
    meets = a + (b - a) * share
    is_first = in_front[across, 0][:, None]
    front = np.stack((np.where(is_first, a, b), meets), axis=1)
    behind = np.stack((np.where(is_first, b, a), meets), axis=1)
    return (
        np.concatenate((lines[~in_front.any(axis=1)], behind)),
        np.concatenate((lines[in_front.all(axis=1)], front)),
    )


def fill_many(
    image: Array,
    depth: Array,
    corners: Array,
    colors: Array,
    finish: Callable[[Array], Array] | None = None,
) -> None:
    """Draw triangles, blending the colors of their corners, where nothing is in front.
    Both have three rows for each triangle, and `corners` are in pixels. `finish` makes
    the colors out of what is blended, if that is something else."""
    height, width = depth.shape
    low = np.floor(corners[:, :, :2].min(axis=1)).clip(0).astype(np.int64)
    high = np.ceil(corners[:, :, :2].max(axis=1)).astype(np.int64)
    high = np.minimum(high, (width, height))
    wide, tall = (high - low).clip(0).T
    far = np.r_[0, np.cumsum(wide * tall)]
    start = 0
    while start < len(corners):
        end = int(np.searchsorted(far, far[start] + AT_ONCE, side="right")) - 1
        end = max(end, start + 1)
        some = slice(start, end)
        start = end
        sizes = (wide * tall)[some]
        which = np.repeat(np.arange(len(sizes)), sizes)
        along = np.arange(len(which)) - np.repeat(np.cumsum(sizes) - sizes, sizes)
        across = wide[some][which]
        if not len(which):
            continue
        x = low[some][which, 0] + along % across
        y = low[some][which, 1] + along // across
        a, b, c = np.moveaxis(corners[some], 1, 0)
        whole = _turn(a, b, c)
        at = np.column_stack((x + 0.5, y + 0.5))
        shares = np.column_stack(
            [
                _turn(at, p[which], q[which]) / whole[which]
                for p, q in ((b, c), (c, a), (a, b))
            ]
        )
        # A hair more than nothing, so that there is no gap between two triangles.
        inside = (shares > -1e-9).all(axis=1)
        which, x, y, shares = which[inside], x[inside], y[inside], shares[inside]
        z = (shares * corners[some][which, :, 2]).sum(axis=1)
        front = z > depth[y, x]
        # The nearest comes last, and stays.
        order = np.flatnonzero(front)[np.argsort(z[front], kind="stable")]
        which, x, y, shares = which[order], x[order], y[order], shares[order]
        depth[y, x] = z[order]
        mixed = (shares[:, :, None] * colors[some][which]).sum(axis=1)
        image[y, x] = np.clip(finish(mixed) if finish else mixed, 0, 1)


def _turn(a: Array, b: Array, c: Array) -> Array:
    """Twice the area of a triangle in the picture, below 0 if it runs the other way."""
    return (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (
        c[:, 0] - a[:, 0]
    )


def fill_cap(
    image: Array,
    depth: Array,
    cap: Cap,
    lens: Lens,
    color: Array,
    is_striped: Callable[[NDArray[np.int64], NDArray[np.int64]], NDArray[np.bool_]],
) -> None:
    """Fill where a cut goes through a mesh. A pixel is in it if the outline is crossed
    an odd number of times on the way there, so holes stay open."""
    height, width = depth.shape
    at, way = cap.on
    lines = lens.outline(cap.outline, way)
    # Down each line, and the rows of pixels whose middle it crosses.
    down = lines[:, 0, 1] > lines[:, 1, 1]
    lines[down] = lines[down][:, ::-1]
    top, bottom = lines[:, 0, 1], lines[:, 1, 1]
    first = np.ceil(top - 0.5).clip(0, height).astype(np.int64)
    last = np.ceil(bottom - 0.5).clip(0, height).astype(np.int64)
    counts = (last - first).clip(0)
    which = np.repeat(np.arange(len(lines)), counts)
    rows = first[which] + (
        np.arange(len(which)) - np.repeat(np.cumsum(counts) - counts, counts)
    )
    a, b = lines[which, 0], lines[which, 1]
    share = (rows + 0.5 - a[:, 1]) / (b[:, 1] - a[:, 1])
    meets = a[:, 0] + (b[:, 0] - a[:, 0]) * share
    order = np.lexsort((meets, rows))
    rows, meets = rows[order], meets[order]
    # Each one flips whatever comes after it in its row.
    flips = np.zeros((height, width + 1), np.int64)
    np.add.at(flips, (rows, np.ceil(meets - 0.5).clip(0, width).astype(np.int64)), 1)
    y, x = np.nonzero(np.cumsum(flips, axis=1)[:, :-1] % 2)
    if not len(y):
        return
    z, places = lens.on_plane(np.column_stack((x + 0.5, y + 0.5)), at, way)
    shown = z > depth[y, x]
    for other, its_way in cap.others:
        shown &= (places - other) @ its_way > 0
    x, y = x[shown], y[shown]
    depth[y, x] = z[shown]
    image[y, x] = np.clip(color, 0, 1)
    dark = is_striped(x, y)
    image[y[dark], x[dark]] *= 0.55


def stroke_many(
    image: Array, behind: Array, lines: Array, ink: Array, pen: int, lens: Lens
) -> None:
    """Draw lines where nothing is in front of them, as `_stroke` does."""
    height, width = behind.shape
    lines = lens.pieces(lines)
    # Only those that can be in the picture, and of long ones only that piece.
    a, b = lines[:, 0], lines[:, 1]
    first, last = np.zeros(len(lines)), np.ones(len(lines))
    for axis, most in enumerate((width, height)):
        way = b[:, axis] - a[:, axis]
        still = np.abs(way) < 1e-12
        safe = np.where(still, 1, way)
        one, two = -a[:, axis] / safe, (most - a[:, axis]) / safe
        out = still & ((a[:, axis] < 0) | (a[:, axis] > most))
        first = np.where(still, first, np.maximum(first, np.minimum(one, two)))
        last = np.where(still, last, np.minimum(last, np.maximum(one, two)))
        last = np.where(out, -1, last)
    seen = first <= last
    a, b, first, last = a[seen], b[seen], first[seen, None], last[seen, None]
    a, b = a + first * (b - a), a + last * (b - a)
    counts = np.abs(b - a)[:, :2].max(axis=1, initial=0).astype(np.int64) + 2
    which = np.repeat(np.arange(len(a)), counts)
    along = np.arange(len(which)) - np.repeat(np.cumsum(counts) - counts, counts)
    share = along / (counts[which] - 1)
    dots = a[which] + share[:, None] * (b - a)[which]
    x, y = np.floor(dots[:, :2]).astype(np.int64).T
    clear = (x >= 1) & (y >= 1) & (x <= width - pen) & (y <= height - pen)
    x, y, z = x[clear], y[clear], dots[clear, 2]
    front = lens.closer(z, 0.5) > behind[y, x]
    for dx in range(-1, pen):
        for dy in range(-1, pen):
            image[y[front] + dy, x[front] + dx] = ink
