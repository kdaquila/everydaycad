"""Finds the areas that the lines of a sketch close off, and names them.

Lines, arcs, circles and curves may cross and touch in any way. An area is named by the
shapes around its outside, in order, as the file format says. A name is only ever looked
up by what it says. If it doesn't fit exactly one area, it is refused, never guessed.

This is all flat, and doesn't use the CAD libraries. `faces.py` makes faces of it.
"""

import cmath
import math
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass, field, replace
from functools import cached_property
from itertools import pairwise

import numpy as np

from everydaycad.flat import (
    TOUCH,
    Bent,
    Bow,
    Flat,
    Round,
    Straight,
    TooClose,
    box_of,
    cross,
    meet,
    read_shapes,
    turned,
)
from everydaycad.format_types import Circle, Sketch
from everydaycad.relations import Place, SketchError

PIECES = 64  # in a whole circle or a curve, when drawn. The page uses the same number.
MOST_LISTED = 6

type Spot = tuple[float, float]


class AreaLost(ValueError):
    """A name that doesn't fit exactly one area, or areas that make no solid."""


@dataclass(frozen=True)
class Run:
    """A stretch of one shape, along the outside of something."""

    ids: tuple[str, ...]
    """The shape. Several if they lie on top of each other, the first one first."""
    shape: Flat
    t0: float
    """Where it starts, going the way the shape goes."""
    t1: float
    is_backward: bool
    """Whether the outline goes the other way along it."""
    start: int
    """The corner where the outline comes in, as a place in `SketchAreas.corners`."""
    end: int

    @property
    def signed(self) -> str:
        return f"-{self.ids[0]}" if self.is_backward else self.ids[0]

    def points(self) -> list[complex]:
        """Close together, unless it is straight. The two ends are both there."""
        count = 1
        if isinstance(self.shape, Round):
            part = (self.t1 - self.t0) * self.shape.turn / math.tau
            count = max(2, math.ceil(part * PIECES))
        elif isinstance(self.shape, Bent | Bow):
            count = max(4, math.ceil((self.t1 - self.t0) * PIECES))
        step = (self.t1 - self.t0) / count
        points = [self.shape.at(self.t0 + step * i) for i in range(count + 1)]
        return points[::-1] if self.is_backward else points


type Outline = list[Run]
"""All the way round, with the inside on the left."""


@dataclass(frozen=True)
class Region:
    """One piece, with the holes in it."""

    outside: Outline
    holes: list[Outline]


@dataclass(frozen=True)
class SketchArea:
    around: list[str]
    """The shapes around its outside, as the file format names an area."""
    size: float
    """In square mm, without the holes."""
    region: Region
    problem: str | None
    """Why it can't be used, if it can't."""


@dataclass(eq=False)
class _Edge:
    """A stretch between two corners, without anything on it."""

    ids: list[str]
    shape: Flat
    t0: float
    t1: float
    start: int
    end: int

    @property
    def middle(self) -> complex:
        return self.shape.at((self.t0 + self.t1) / 2)


@dataclass(frozen=True)
class _Half:
    """An edge in one direction. What is on its left belongs to it."""

    edge: _Edge
    is_backward: bool

    @property
    def start(self) -> int:
        return self.edge.end if self.is_backward else self.edge.start

    @property
    def end(self) -> int:
        return self.edge.start if self.is_backward else self.edge.end

    @property
    def other(self) -> "_Half":
        return _Half(self.edge, not self.is_backward)

    def at(self, part: float) -> complex:
        t0, t1 = self.edge.t0, self.edge.t1
        part = 1 - part if self.is_backward else part
        return self.edge.shape.at(t0 + (t1 - t0) * part)

    def swept_from(self, place: complex) -> float:
        """The area between this edge and a place."""
        shape, t0, t1 = self.edge.shape, self.edge.t0, self.edge.t1
        size = shape.swept(t0, t1) - cross(place, shape.at(t1) - shape.at(t0)) / 2
        return -size if self.is_backward else size


type _Loop = list[_Half]


@dataclass(frozen=True)
class SketchAreas:
    """Every area of a sketch."""

    areas: list[SketchArea]
    corners: list[complex]
    """Where shapes end, cross or touch."""
    names: dict[int, list[tuple[str, frozenset[str]]]]
    """The sketch points at a corner, with the shapes that end there."""
    flaw: str | None
    """Why the sketch can't be taken as a whole, if it can't."""
    _loops: list[list[_Loop]] = field(repr=False)
    """Of each area, its outside and then its holes."""
    _depths: list[int] = field(repr=False)

    def whole(self) -> list[Region]:
        """The whole sketch, where an outline inside another is a hole.

        Raises `AreaLost` if it isn't plain what that is, as when lines cross.
        """
        if self.flaw:
            raise AreaLost(self.flaw)
        return self._together(sorted(self.in_whole))

    @property
    def in_whole(self) -> set[int]:
        """The areas that `whole` takes."""
        if self.flaw:
            return set()
        return {i for i, depth in enumerate(self._depths) if depth % 2 == 0}

    def pick(self, names: Iterable[Sequence[str]]) -> list[Region]:
        """The areas with these names, joined where they lie side by side."""
        chosen = {self.find(name) for name in names}
        for index in chosen:
            if problem := self.areas[index].problem:
                raise AreaLost(problem)
        return self._together(sorted(chosen))

    def find(self, around: Sequence[str]) -> int:
        """Which area has this name. Raises `AreaLost` unless it is exactly one."""
        name = _plain(around)
        fitting = [
            i for i, area in enumerate(self.areas) if _plain(area.around) == name
        ]
        if len(fitting) == 1:
            return fitting[0]
        said = ", ".join(around)
        if fitting:
            message = f"{len(fitting)} areas have {said} around them, and nothing tells"
            raise AreaLost(f"{message} them apart. Use others, or change the sketch.")
        raise AreaLost(f"There is no area with {said} around it. Pick again.")

    def at(self, spot: Spot) -> int:
        """Which area this place is in. Raises `AreaLost` if it's on a line, or in
        none."""
        place = complex(*spot)
        said = f"({spot[0]:g}, {spot[1]:g}) mm"
        for index, (outside, *holes) in enumerate(self._loops):
            for half in (half for loop in (outside, *holes) for half in loop):
                shape = half.edge.shape
                if abs(shape.at(shape.nearest(place)) - place) < 2 * TOUCH:
                    message = f"{said} is on {half.edge.ids[0]}. Give a place inside"
                    raise AreaLost(f"{message} the area.")
            if _goes_round(outside, place) and not any(
                _goes_round(hole, place) for hole in holes
            ):
                return index
        raise AreaLost(f"{said} isn't inside any area. {self._what_there_is()}")

    def inside(self, index: int) -> Spot | None:
        """A place in this area, away from every line. None if it is too thin."""
        outside, *_ = self._loops[index]
        for half in sorted(outside, key=lambda half: -abs(half.at(1) - half.at(0))):
            for part in (0.5, 0.3, 0.7):
                there = half.at(part)
                way = half.at(part + 0.01) - half.at(part - 0.01)
                size = max(abs(half.at(1) - half.at(0)), abs(way) * 10)
                for off in (0.1, 0.01, 0.001):
                    place = there + way / abs(way) * 1j * size * off
                    spot = place.real, place.imag
                    try:
                        if self.at(spot) == index:
                            return spot
                    except AreaLost:
                        continue
        return None

    def is_made_of(self, index: int, sizes: Iterable[float]) -> bool:
        """Whether areas of these sizes, all inside this one, are all there is of it."""
        # As far off as rounding the places in a file can make it.
        x0, y0, x1, y1 = _box_of(self._loops[index][0])
        slack = 1e-5 * (x1 - x0 + y1 - y0)
        return abs(self.areas[index].size - sum(sizes)) <= slack

    def _what_there_is(self) -> str:
        names = [", ".join(area.around) for area in self.areas[:MOST_LISTED]]
        more = len(self.areas) - len(names)
        names += [f"{more} more"] if more else []
        return f"There is: {'; '.join(names) or 'none'}."

    def _together(self, chosen: Sequence[int]) -> list[Region]:
        """What lies between two chosen areas isn't on the outside of anything."""
        halves = [
            half for index in chosen for loop in self._loops[index] for half in loop
        ]
        there = set(halves)
        outer = [half for half in halves if half.other not in there]
        onward: dict[int, _Half] = {}
        for half in outer:
            if half.start in onward:
                x, y = self.corners[half.start].real, self.corners[half.start].imag
                message = (
                    f"At ({x:g}, {y:g}) mm this only touches itself at one point, "
                )
                raise AreaLost(
                    f"{message}so the solid would have no thickness there. Move or "
                    "resize something a little."
                )
            onward[half.start] = half
        loops: list[_Loop] = []
        while onward:
            half = onward.pop(next(iter(onward)))
            loop = [half]
            while loop[-1].end != half.start:
                loop.append(onward.pop(loop[-1].end))
            loops.append(loop)
        return [
            Region(_runs(outside), [_runs(hole) for hole in holes])
            for outside, holes in _nest(loops)
        ]


def split(
    areas: SketchAreas, region: Region, line: Straight
) -> tuple[SketchAreas, list[Region]]:
    """Cut an area in two or more along a line that goes all the way across it. The new
    sides on the line are of no shape. The new places where it is cut are corners of
    the `SketchAreas` that this gives back.

    Raises `TooClose` if a side of it almost lies on the line.
    """
    corners = _Corners()
    corners.places = [*areas.corners]
    ours = {it for run in _all_runs(region) for it in (run.start, run.end)}
    on_line: dict[int, float] = {}

    def corner_at(place: complex) -> int:
        near = min(ours, key=lambda it: abs(corners.places[it] - place))
        if abs(corners.places[near] - place) > 2 * TOUCH:
            near = len(corners.places)
            corners.places.append(place)
            ours.add(near)
        return near

    def cut(run: Run) -> list[_Half]:
        ends = (run.end, run.start) if run.is_backward else (run.start, run.end)
        cuts = [(run.t0, ends[0])]
        is_whole = isinstance(run.shape, Round) and run.shape.is_whole
        found: list[tuple[float, int]] = []
        for corner in ends:
            t = line.nearest(place := corners.places[corner])
            if abs(line.at(t) - place) <= TOUCH:
                on_line[corner] = t
        for hit in meet(run.shape, line):
            for t in (hit.s - 1, hit.s, hit.s + 1) if is_whole else (hit.s,):
                if run.t0 - 1e-9 <= t <= run.t1 + 1e-9:
                    corner = corner_at(line.at(hit.t))
                    on_line[corner] = hit.t
                    found.append((t, corner))
        for t, corner in [*sorted(found), (run.t1, ends[1])]:
            before = cuts[-1]
            if before[1] == corner and _is_short(run.shape, before[0], t):
                continue
            cuts.append((t, corner))
        # The end itself, where the line only goes through that.
        cuts[-1] = (run.t1, ends[1])
        halves = [
            _Half(_Edge([*run.ids], run.shape, t0, t1, start, end), run.is_backward)
            for (t0, start), (t1, end) in pairwise(cuts)
        ]
        return halves[::-1] if run.is_backward else halves

    outside, *holes = (
        [half for run in outline for half in cut(run)]
        for outline in (region.outside, *region.holes)
    )
    bounds = [half for loop in (outside, *holes) for half in loop]
    edges, inside = [half.edge for half in bounds], {*bounds}
    along = sorted(on_line, key=lambda corner: on_line[corner])
    for start, end in pairwise(along):
        ends = corners.places[start], corners.places[end]
        new = _Edge([], Straight(*ends), 0, 1, start, end)
        if _is_in(new, outside, holes) and not any(
            {edge.start, edge.end} == {start, end} and _lie_together(edge, new)
            for edge in edges
        ):
            edges.append(new)
            inside |= {_Half(new, is_backward=False), _Half(new, is_backward=True)}
    # The line also cuts up nothing outside of the area, and its holes are areas too.
    pieces = [
        Region(_runs(loop), [_runs(hole) for hole in inner])
        for loop, inner in _nest(_trace(edges, corners.places))
        if loop[0] in inside
    ]
    return replace(areas, corners=corners.places), pieces


def _all_runs(region: Region) -> Iterator[Run]:
    for outline in (region.outside, *region.holes):
        yield from outline


@dataclass(frozen=True)
class FlatSketch:
    """A sketch once it is solved, wherever it lies."""

    source: Sketch = field(repr=False)
    solved: Place

    @cached_property
    def areas(self) -> SketchAreas:
        """What its lines close off. Raises `SketchError` if a line has no length."""
        return find_areas(self.source, self.solved)


def _plain(around: Sequence[str]) -> tuple[str, ...]:
    """The same for every place to start from, and without repeats."""
    names = [name for i, name in enumerate(around) if i == 0 or name != around[i - 1]]
    while len(names) > 1 and names[0] == names[-1]:
        names.pop()
    return min(tuple(names[i:] + names[:i]) for i in range(len(names)))


def find_areas(sketch: Sketch, solved: Place) -> SketchAreas:
    """Raises `SketchError` if a shape has no length."""
    shapes = read_shapes(sketch, solved)
    builder = _Builder(sketch, solved, shapes)
    edges = builder.edges()
    corners = builder.corners.places
    flaw = builder.crossing or _find_flaw(edges, builder)

    # A line that only leads somewhere has the same on both sides, and isn't around
    # anything. That goes for loose ends too.
    side_of = {
        half: number
        for number, loop in enumerate(_trace(edges, corners))
        for half in loop
    }
    closed: list[_Edge] = []
    loose: list[_Edge] = []
    for edge in edges:
        half = _Half(edge, is_backward=False)
        bounds = side_of[half] != side_of[half.other]
        (closed if bounds else loose).append(edge)

    nested = _nest(_trace(closed, corners))
    order = {id: number for number, id in enumerate(shapes)}

    def place_of(name: str) -> tuple[int, bool]:
        return order[name.removeprefix("-")], name[0] == "-"

    named = [(_name(outside, place_of), outside, holes) for outside, holes in nested]
    named.sort(key=lambda it: [place_of(name) for name in it[0]])
    stray = _floating(loose, closed)
    alike: dict[tuple[str, ...], int] = {}
    for around, _, _ in named:
        alike[_plain(around)] = alike.get(_plain(around), 0) + 1

    areas: list[SketchArea] = []
    for around, outside, holes in named:
        problem = None
        inside = next((edge for edge in stray if _is_in(edge, outside, holes)), None)
        if alike[_plain(around)] > 1:
            problem = (
                "Another area has the same shapes around it, so nothing tells them "
                "apart. Add a point to the curve between them."
            )
        elif inside:
            problem = (
                f"{inside.ids[0]} is inside this area, but doesn't close anything off. "
                "Close it, delete it, or make it a construction line."
            )
        size = sum(_size_of(loop) for loop in (outside, *holes))
        region = Region(_runs(outside), [_runs(hole) for hole in holes])
        areas.append(SketchArea(around, size, region, problem))
    loops = [[outside, *holes] for _, outside, holes in named]
    return SketchAreas(areas, corners, builder.names(), flaw, loops, _depths(loops))


# Cutting the shapes where they meet


class _Corners:
    """One corner per place, so that what meets there shares it."""

    def __init__(self) -> None:
        self.places: list[complex] = []
        self._near: dict[tuple[int, int], list[int]] = {}

    def at(self, place: complex) -> int:
        size = 2 * TOUCH
        column, row = math.floor(place.real / size), math.floor(place.imag / size)
        there = [
            corner
            for x in range(column - 1, column + 2)
            for y in range(row - 1, row + 2)
            for corner in self._near.get((x, y), ())
            if abs(self.places[corner] - place) <= size
        ]
        if there:
            return min(there, key=lambda corner: abs(self.places[corner] - place))
        self.places.append(place)
        self._near.setdefault((column, row), []).append(len(self.places) - 1)
        return len(self.places) - 1


class _Builder:
    def __init__(self, sketch: Sketch, solved: Place, shapes: dict[str, Flat]) -> None:
        self._shapes = shapes
        self.corners = _Corners()
        self.crossing: str | None = None
        """Says which two shapes cross or touch, if any do."""
        # The sketch's own points come first, so that corners are exactly there.
        self._points: dict[str, tuple[int, set[str]]] = {}
        ends = {
            shape.id: (shape.start, shape.end)
            for shape in sketch.shapes
            if not isinstance(shape, Circle) and shape.id in shapes
        }
        for point in sketch.points:
            using = {id for id, both in ends.items() if point.id in both}
            if using:
                corner = self.corners.at(complex(*solved.points[point.id]))
                self._points[point.id] = corner, using
        self._ends = {
            id: (self._points[start][0], self._points[end][0])
            for id, (start, end) in ends.items()
        }
        self._cuts: dict[str, list[tuple[float, int]]] = {id: [] for id in shapes}
        for id, (start, end) in self._ends.items():
            self._cuts[id] += [(0, start), (1, end)]

    def names(self) -> dict[int, list[tuple[str, frozenset[str]]]]:
        found: dict[int, list[tuple[str, frozenset[str]]]] = {}
        for id, (corner, using) in self._points.items():
            found.setdefault(corner, []).append((id, frozenset(using)))
        return found

    def point_at(self, corner: int) -> str:
        return next(id for id, (at, _) in self._points.items() if at == corner)

    def edges(self) -> list[_Edge]:
        for one, other in self._near():
            try:
                hits = meet(self._shapes[one], self._shapes[other])
            except TooClose:
                raise SketchError(
                    f"{one} and {other} are almost on top of each other. Move one of "
                    "them, or delete it."
                ) from None
            for hit in hits:
                corner = self.corners.at(hit.place)
                self._cuts[one].append((hit.s, corner))
                self._cuts[other].append((hit.t, corner))
                if not all(corner in self._ends.get(id, ()) for id in (one, other)):
                    self._say_they_meet(one, other)
        for id, shape in self._shapes.items():
            if isinstance(shape, Bent) and (twice := shape.meets_itself()):
                corner = self.corners.at(shape.at(twice[0]))
                self._cuts[id] += [(t, corner) for t in twice]
                if twice != (0, 1):
                    self.crossing = self.crossing or (
                        f"{id} crosses itself, so say which areas to use."
                    )
        found: dict[frozenset[int], list[_Edge]] = {}
        for id, shape in self._shapes.items():
            for edge in self._pieces(id, shape):
                same = found.setdefault(frozenset((edge.start, edge.end)), [])
                for known in same:
                    if id not in known.ids and _lie_together(known, edge):
                        known.ids.append(id)
                        self._say_they_meet(known.ids[0], id)
                        break
                else:
                    same.append(edge)
        return [edge for edges in found.values() for edge in edges]

    def _say_they_meet(self, one: str, other: str) -> None:
        self.crossing = self.crossing or (
            f"{one} and {other} touch or cross, so say which areas to use."
        )

    def _near(self) -> Iterator[tuple[str, str]]:
        """The pairs whose boxes touch. Far quicker than an exact test."""
        if not self._shapes:
            return
        ids = list(self._shapes)
        boxes = np.array([box_of(shape) for shape in self._shapes.values()])
        low, high = boxes[:, :2], boxes[:, 2:] + TOUCH
        below = (low[:, None] <= high[None]).all(axis=2)
        for one, other in np.argwhere(np.triu(below & below.T, 1)).tolist():
            yield ids[one], ids[other]

    def _pieces(self, id: str, shape: Flat) -> Iterator[_Edge]:
        is_whole = isinstance(shape, Round) and shape.is_whole
        cuts: list[tuple[float, int]] = []
        for t, corner in sorted(self._cuts[id]):
            if cuts and cuts[-1][1] == corner and _is_short(shape, cuts[-1][0], t):
                continue
            cuts.append((t, corner))
        if is_whole:
            if not cuts:
                cuts = [(0, self.corners.at(shape.at(0)))]
            first = cuts[0]
            again = first[0] + 1, first[1]
            last = cuts[-1]
            if (
                len(cuts) > 1
                and last[1] == first[1]
                and _is_short(shape, last[0], again[0])
            ):
                cuts.pop()
            cuts.append(again)
        for (t0, start), (t1, end) in pairwise(cuts):
            yield _Edge([id], shape, t0, t1, start, end)


def _is_short(shape: Flat, t0: float, t1: float) -> bool:
    """Whether a stretch that ends where it starts is no more than that place."""
    start = shape.at(t0)
    parts = (0.25, 0.5, 0.75)
    return all(abs(shape.at(t0 + (t1 - t0) * p) - start) <= 4 * TOUCH for p in parts)


def _lie_together(a: _Edge, b: _Edge) -> bool:
    """Whether two edges between the same corners are the same all along."""
    if isinstance(a.shape, Straight) and isinstance(b.shape, Straight):
        return True
    for part in (0.5, 0.25, 0.75):
        place = b.shape.at(b.t0 + (b.t1 - b.t0) * part)
        t = a.shape.nearest(place)
        # On a circle, an edge can go on past 1.
        turns = (t, t + 1) if isinstance(a.shape, Round) and a.shape.is_whole else (t,)
        within = (min(max(t, a.t0), a.t1) for t in turns)
        if all(abs(a.shape.at(t) - place) > 2 * TOUCH for t in within):
            return False
    return True


def _find_flaw(edges: list[_Edge], builder: _Builder) -> str | None:
    """What else keeps the sketch from being plain outlines, some inside others."""
    meeting: dict[int, int] = {}
    for edge in edges:
        for corner in (edge.start, edge.end):
            meeting[corner] = meeting.get(corner, 0) + 1
    for corner, count in meeting.items():
        if count == 1:
            point = builder.point_at(corner)
            return f"Point {point} is a loose end. Close the outline there."
    for corner, count in meeting.items():
        if count > 2:
            point = builder.point_at(corner)
            return f"{count} lines meet at {point}, so say which areas to use."
    return None if edges else "This sketch has no closed outline."


# Following the edges round


def _trace(edges: Iterable[_Edge], corners: list[complex]) -> list[_Loop]:
    """Every way round, always taking the sharpest turn to the left."""
    leaving: dict[int, list[_Half]] = {}
    for edge in edges:
        for half in (_Half(edge, is_backward=False), _Half(edge, is_backward=True)):
            leaving.setdefault(half.start, []).append(half)
    onward: dict[_Half, _Half] = {}
    for corner, halves in leaving.items():
        ordered = _in_order(halves, corners[corner])
        # Coming in along one edge, the next to the right of it is the way on.
        for before, half in pairwise([ordered[-1], *ordered]):
            onward[half.other] = before
    loops: list[_Loop] = []
    while onward:
        first, next = onward.popitem()
        loop = [first]
        while next != first:
            loop.append(next)
            next = onward.pop(next)
        loops.append(loop)
    return loops


def _in_order(halves: list[_Half], corner: complex) -> list[_Half]:
    """Counter-clockwise, by where each leaves a small circle around the corner.

    Edges only meet at corners, so that is right for any circle they all get out of,
    also when they start in the same direction.
    """
    if len(halves) < 3:
        return halves
    far = [
        max(abs(half.at(part / 16) - corner) for part in range(1, 17))
        for half in halves
    ]
    radius = min(far) / 2

    def angle(half: _Half) -> float:
        low, high = 0.0, 1.0
        for part in range(1, 65):
            if abs(half.at(part / 64) - corner) >= radius:
                low, high = (part - 1) / 64, part / 64
                break
        for _ in range(50):
            middle = (low + high) / 2
            if abs(half.at(middle) - corner) < radius:
                low = middle
            else:
                high = middle
        return cmath.phase(half.at(high) - corner)

    return sorted(halves, key=angle)


def _nest(loops: list[_Loop]) -> list[tuple[_Loop, list[_Loop]]]:
    """Each outline with the holes in it. One that goes clockwise is a hole, or the
    outside of everything."""
    outside: list[tuple[float, _Loop, list[_Loop]]] = []
    holes: list[_Loop] = []
    for loop in loops:
        size = _size_of(loop)
        if size > 0:
            outside.append((size, loop, []))
        else:
            holes.append(loop)
    outside.sort(key=lambda it: it[0])
    boxes = [_box_of(loop) for _, loop, _ in outside]
    for hole in holes:
        edges = {half.edge for half in hole}
        place = hole[0].edge.middle
        for (_, loop, inside), box in zip(outside, boxes, strict=True):
            if (
                _is_in_box(place, box)
                and not any(half.edge in edges for half in loop)
                and _goes_round(loop, place)
            ):
                inside.append(hole)
                break  # The smallest one that it is in.
    return [(loop, inside) for _, loop, inside in outside]


def _size_of(loop: _Loop) -> float:
    """Below 0 if it goes clockwise. Seen from a place on the loop, as shapes can miss
    each other a little where they meet, and from far away that counts for a lot."""
    place = loop[0].at(0)
    return sum(half.swept_from(place) for half in loop)


def _goes_round(loop: _Loop, place: complex) -> bool:
    turns = 0.0
    for half in loop:
        edge = half.edge
        turn = turned(edge.shape, edge.t0, edge.t1, place)
        turns += -turn if half.is_backward else turn
    return round(turns / math.tau) != 0


def _box_of(loop: _Loop) -> tuple[float, float, float, float]:
    hulls = [half.edge.shape.hull(half.edge.t0, half.edge.t1) for half in loop]
    points = [point for hull in hulls for point in hull]
    x, y = [point.real for point in points], [point.imag for point in points]
    return min(x), min(y), max(x), max(y)


def _is_in_box(place: complex, box: tuple[float, float, float, float]) -> bool:
    return box[0] <= place.real <= box[2] and box[1] <= place.imag <= box[3]


def _is_in(edge: _Edge, outside: _Loop, holes: list[_Loop]) -> bool:
    place = edge.middle
    return _goes_round(outside, place) and not any(
        _goes_round(hole, place) for hole in holes
    )


def _depths(loops: list[list[_Loop]]) -> list[int]:
    """How many outlines each area is inside of, besides its own."""
    above: dict[_Edge, int] = {}
    for index, (_, *holes) in enumerate(loops):
        above |= {half.edge: index for hole in holes for half in hole}
    depths: list[int] = []
    for outside, *_ in loops:
        depth, seen = 0, {id(outside)}
        while (index := above.get(outside[0].edge)) is not None:
            depth, outside = depth + 1, loops[index][0]
            if id(outside) in seen:
                break
            seen.add(id(outside))
        depths.append(depth)
    return depths


def _floating(loose: list[_Edge], closed: list[_Edge]) -> list[_Edge]:
    """The loose edges that don't lead to anything closed."""
    reached = {corner for edge in closed for corner in (edge.start, edge.end)}
    left = list(loose)
    while True:
        near = [edge for edge in left if {edge.start, edge.end} & reached]
        if not near:
            return left
        reached |= {corner for edge in near for corner in (edge.start, edge.end)}
        left = [edge for edge in left if edge not in near]


def _name(loop: _Loop, place_of: Callable[[str], tuple[int, bool]]) -> list[str]:
    signed = [
        f"-{half.edge.ids[0]}" if half.is_backward else half.edge.ids[0]
        for half in loop
    ]
    names = [name for i, name in enumerate(signed) if name != signed[i - 1]]
    names = names or signed[:1]
    ways = [names[i:] + names[:i] for i in range(len(names))]
    return min(ways, key=lambda way: [place_of(name) for name in way])


def _runs(loop: _Loop) -> Outline:
    """Edges that go straight on along the same shape are one."""

    def goes_on(one: _Half, other: _Half) -> bool:
        a, b = one.edge, other.edge
        if a.ids != b.ids or one.is_backward != other.is_backward:
            return False
        end, start = (a.t0, b.t1) if one.is_backward else (a.t1, b.t0)
        whole = isinstance(a.shape, Round) and a.shape.is_whole
        return end == start or (whole and abs(end - start) == 1)

    breaks = [i for i, half in enumerate(loop) if not goes_on(loop[i - 1], half)]
    first = breaks[0] if breaks else 0
    ordered = loop[first:] + loop[:first]
    runs: list[list[_Half]] = []
    for index, half in enumerate(ordered):
        if index and goes_on(ordered[index - 1], half):
            runs[-1].append(half)
        else:
            runs.append([half])
    # From the first corner, so that a file always gives the same solid.
    made = [_run(halves) for halves in runs]
    first = min(range(len(made)), key=lambda i: made[i].start)
    return made[first:] + made[:first]


def _run(halves: list[_Half]) -> Run:
    first, last = halves[0], halves[-1]
    if first.is_backward:
        first, last = last, first
    t0 = first.edge.t0
    t1 = t0 + sum(half.edge.t1 - half.edge.t0 for half in halves)
    if not isinstance(first.edge.shape, Round):
        t1 = last.edge.t1
    return Run(
        tuple(first.edge.ids),
        first.edge.shape,
        t0,
        t1,
        first.is_backward,
        halves[0].start,
        halves[-1].end,
    )
