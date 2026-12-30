"""Writes parts as one 3MF file: triangles, with the unit, and the name, color and
material of each part.

Each part is an object of its own, right where it is in the model. A 3MF file is a ZIP
file with one page of XML that matters, which is described at
https://github.com/3MFConsortium/spec_core.
"""

import math
import re
import zipfile
from collections import defaultdict
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from io import BytesIO
from typing import Any
from xml.sax.saxutils import escape, quoteattr

import numpy as np
from numpy.typing import NDArray

from everydaycad.materials import Dress
from everydaycad.stl import Triangles, without_slivers

type Array = NDArray[Any]

MODEL = "3D/3dmodel.model"
START = '<?xml version="1.0" encoding="UTF-8"?>\n'
CONTENT_TYPES = f"""{START}\
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" \
ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="model" \
ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>
"""
RELATIONSHIPS = f"""{START}\
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="model" Target="/{MODEL}" \
Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
"""

NOT_CHOSEN = "No material"
"""A color can only be in the file as that of a material, and that needs a name."""
MOST_SHARED = 100_000
"""Sides of triangles that are there more than once. Telling more of them apart would
take minutes, and only a huge mesh has that many."""


@dataclass(frozen=True)
class Shown:
    """A part, as it goes in the file."""

    name: str
    dress: Dress
    triangles: Triangles


def to_3mf(title: str, parts: Sequence[Shown]) -> tuple[bytes, int]:
    """The file, and how many triangles are in it. `title` is what to call the parts
    together."""
    meshes = [_joined(part.triangles) for part in parts]
    out = BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as file:
        for name, text in (
            ("[Content_Types].xml", CONTENT_TYPES),
            ("_rels/.rels", RELATIONSHIPS),
            (MODEL, "\n".join(_model(title, parts, meshes))),
        ):
            # Always the same date, so that the same parts give the same file.
            entry = zipfile.ZipInfo(name)
            entry.compress_type = zipfile.ZIP_DEFLATED
            file.writestr(entry, text.encode())
    return out.getvalue(), sum(len(order) for _, order in meshes)


def _model(
    title: str, parts: Sequence[Shown], meshes: Sequence[tuple[Array, Array]]
) -> Iterator[str]:
    core = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
    yield f'{START}<model unit="millimeter" xmlns="{core}">'
    yield f'<metadata name="Title">{escape(_allowed(title))}</metadata>'
    yield '<metadata name="Application">EverydayCAD</metadata>'
    yield "<resources>"
    materials = {part.dress.material: part.dress for part in parts}
    numbers = {id: number for number, id in enumerate(materials)}
    yield '<basematerials id="1">'
    for dress in materials.values():
        called = _quoted(dress.name or NOT_CHOSEN)
        yield f'<base name={called} displaycolor="{_color(dress)}"/>'
    yield "</basematerials>"
    for id, (part, (points, order)) in enumerate(
        zip(parts, meshes, strict=True), start=2
    ):
        kind = "model" if _is_solid(points, order) else "surface"
        look = f'pid="1" pindex="{numbers[part.dress.material]}"'
        yield f'<object id="{id}" type="{kind}" name={_quoted(part.name)} {look}>'
        yield "<mesh><vertices>"
        # The shortest text for each number that is still the same one.
        texts = [it.removesuffix(".0") for it in points.ravel().astype(str).tolist()]
        for x, y, z in zip(texts[::3], texts[1::3], texts[2::3], strict=True):
            yield f'<vertex x="{x}" y="{y}" z="{z}"/>'
        yield "</vertices><triangles>"
        for a, b, c in order.tolist():
            yield f'<triangle v1="{a}" v2="{b}" v3="{c}"/>'
        yield "</triangles></mesh></object>"
    yield "</resources><build>"
    for id in range(2, len(parts) + 2):
        yield f'<item objectid="{id}"/>'
    yield "</build></model>\n"


def _joined(triangles: Triangles) -> tuple[Array, Array]:
    """Every point once, and the numbers of three points for each triangle."""
    corners = without_slivers(triangles).reshape(-1, 3) + 0.0  # so that -0 becomes 0
    points, which = np.unique(corners, axis=0, return_inverse=True)
    return _apart(points, which.reshape(-1, 3))


def _apart(points: Array, order: Array) -> tuple[Array, Array]:
    """A solid can touch itself along an edge, as where two cuts meet at a corner. More
    than two triangles have that edge then, which isn't allowed. So its points are there
    once for each side of the solid that comes together there. If both sides are one at
    both ends of the edge, all but one of them get a point halfway instead."""
    ends = np.roll(order, -1, axis=1)
    sides = order.ravel() * len(points) + ends.ravel()
    known, counts = np.unique(sides, return_counts=True)
    shared = known[counts > 1]
    if not 0 < len(shared) <= MOST_SHARED or _has_twins(order):
        return points, order
    split = np.union1d(shared // len(points), shared % len(points))
    near = np.flatnonzero(np.isin(order, split).any(axis=1)).tolist()

    beside: defaultdict[tuple[int, int], list[int]] = defaultdict(list)
    for triangle in near:
        a, b, c = order[triangle].tolist()
        for side in ((a, b), (b, c), (c, a)):
            beside[side].append(triangle)
    # Corners at one point stay together if a chain of neighbors leads from one to the
    # other.
    groups = {(it, p): (it, p) for it in near for p in order[it].tolist()}

    def first(corner: tuple[int, int]) -> tuple[int, int]:
        while groups[corner] != corner:
            groups[corner] = groups[groups[corner]]
            corner = groups[corner]
        return corner

    pairs: list[tuple[int, int, int, int]] = []
    for (a, b), ones in beside.items():
        others = beside.get((b, a), [])
        for one in ones if others else ():
            other = _across(points, order, (a, b), one, others)
            for p in (a, b):
                groups[first((one, p))] = first((other, p))
            if len(ones) > 1 and a < b:
                pairs.append((a, b, one, other))

    order = order.copy()
    more: list[Array] = []
    numbers: dict[tuple[int, int], int] = {}
    seen: set[int] = set()
    is_split = set(split.tolist())
    for triangle in near:
        for place, p in enumerate(order[triangle].tolist()):
            if p not in is_split:
                continue
            group = first((triangle, p))
            if group not in numbers:
                numbers[group] = len(points) + len(more) if p in seen else p
                if p in seen:
                    more.append(points[p])
                seen.add(p)
            order[triangle, place] = numbers[group]

    taken: set[tuple[int, int]] = set()
    halfway: defaultdict[int, dict[tuple[int, int], int]] = defaultdict(dict)
    for a, b, one, other in pairs:
        side = numbers[first((one, a))], numbers[first((one, b))]
        if side in taken:
            start, end = side
            middle = len(points) + len(more)
            halfway[one][start, end] = halfway[other][end, start] = middle
            more.append((points[a] + points[b]) / 2)
        taken.add(side)
    if halfway:
        cut: list[tuple[int, int, int]] = []
        for one, at in halfway.items():
            a, b, c = order[one].tolist()
            cut += _cut(a, b, c, at)
        order = np.concatenate([np.delete(order, list(halfway), axis=0), cut])
    return np.concatenate([points, np.array(more, points.dtype).reshape(-1, 3)]), order


def _has_twins(order: Array) -> bool:
    """Whether any triangle is there twice. Then nothing says which belong together."""
    return len(np.unique(np.sort(order, axis=1), axis=0)) < len(order)


def _cut(
    a: int, b: int, c: int, halfway: Mapping[tuple[int, int], int]
) -> list[tuple[int, int, int]]:
    """A triangle, cut from the points on its sides to the corners across."""
    for p, q, far in ((a, b, c), (b, c, a), (c, a, b)):
        if (p, q) in halfway:
            middle = halfway[p, q]
            return [*_cut(p, middle, far, halfway), *_cut(middle, q, far, halfway)]
    return [(a, b, c)]


def _across(
    points: Array, order: Array, side: tuple[int, int], one: int, others: list[int]
) -> int:
    """Which of the triangles on the other side of an edge is next to this one: the
    first that you meet when you turn around the edge through the solid."""
    if len(others) == 1:
        return others[0]
    a, b = side
    start = points[a].astype(np.float64)
    along = points[b] - start
    along /= np.linalg.norm(along)

    def away(triangle: int) -> Array:
        """From the edge to the third corner, square to the edge."""
        [far] = [p for p in order[triangle].tolist() if p not in side]
        out = points[far] - start
        return out - (out @ along) * along

    ahead = away(one)
    inward = np.cross(ahead, along)

    def turn(triangle: int) -> float:
        to = away(triangle)
        return math.atan2(to @ inward, to @ ahead) % math.tau or math.tau

    return min(others, key=turn)


def _is_solid(points: Array, order: Array) -> bool:
    """Whether it can be called a model, and not just a surface: each side of a triangle
    has exactly one other beside it, which runs the other way, and it isn't inside out.
    An imported mesh can be anything."""
    start, end = order.ravel(), np.roll(order, -1, axis=1).ravel()
    there = np.sort(start * len(points) + end)
    back = np.sort(end * len(points) + start)
    if not (there == back).all() or (there[1:] == there[:-1]).any():
        return False
    # From near the mesh, as far away most of it would be rounding.
    exact = points.astype(np.float64) - points.min(axis=0)
    a, b, c = np.moveaxis(exact[order], 1, 0)
    return float((a * np.cross(b, c)).sum()) > 0


def _color(dress: Dress) -> str:
    """The one for Shaded, as in STEP: programs show it as it is, without the light that
    the one for Realistic is made for."""
    return f"{dress.look.shaded}{round(dress.look.opacity * 255):02x}".upper()


def _allowed(name: str) -> str:
    """XML has no way at all to write a few letters, such as a null."""
    return re.sub("[^\t\n\r -\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]", "", name)


def _quoted(name: str) -> str:
    return quoteattr(_allowed(name))
