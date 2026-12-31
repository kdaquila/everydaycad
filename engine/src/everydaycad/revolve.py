"""Turns a flat face around an axis, and names what that makes.

A side is named after its line, arc, circle or curve, such as `vase/l1`, and the edge
between two sides after their point, such as `vase/p1`. `start` is the end at the
sketch, and `end` the other one. A turn that goes both ways starts half of it behind the
sketch. After a full turn there is neither. What lies on the axis makes no side.

An area can go across the axis for turns up to 180 degrees. Then what is on each side of
the axis sweeps its own side, and at 180 degrees the two close up. A line that crosses
the axis makes a side on each, and those say where on the line they are:
`knob/l1(start)` and `knob/l1(end)`. `knob/l1` fits both, so it only finds something if
they are one face.
"""

import math
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, replace
from itertools import pairwise

import numpy as np
from build123d import Axis, Edge, Face, Plane, Solid, Vector
from nanocct import TopoDS
from nanocct.BRep import BRep_Builder
from nanocct.BRepSweep import BRepSweep_Revol
from nanocct.gp import gp_Ax1, gp_Dir, gp_Pnt

from everydaycad.areas import FlatSketch, Outline, Region, Run, split
from everydaycad.faces import FlatFace, make_face
from everydaycad.flat import (
    TOUCH,
    Bent,
    Bow,
    Flat,
    Round,
    Straight,
    TooClose,
    read_shapes,
)
from everydaycad.format import tagged, untagged
from everydaycad.naming import NamedSolid, as_face, combine

FULL = 360
HALF = 180  # degrees. How far an area can turn that goes across its axis.
LEANS = math.cos(math.radians(50))  # Not 45, as an axis can lean by just that.
LEAST = 0.001  # degrees. With less, edges get too short to work with.
ALMOST = 1e-6  # degrees. With less than this missing, a turn is a full one.
LEVEL = 1e-6  # how much an axis may rise from the sketch, for its length, and lie in it


@dataclass(frozen=True)
class FlatAxis:
    """An axis, as seen in the sketch that is turned around it."""

    at: complex
    way: complex
    """1 mm long."""
    goes_far: bool = False
    """Whether it is turned around this by more than half a turn."""

    def in_space(self, plane: Plane) -> Axis:
        return Axis(
            plane.origin + plane.x_dir * self.at.real + plane.y_dir * self.at.imag,
            plane.x_dir * self.way.real + plane.y_dir * self.way.imag,
        )

    def past(self, region: Region) -> Straight:
        """A stretch of it that goes all the way past an area."""
        far = [
            ((place - self.at) * self.way.conjugate()).real
            for run in region.outside
            for place in run.shape.hull(min(run.t0, run.t1), max(run.t0, run.t1))
        ]
        room = 1 + max(far) - min(far)
        return Straight(
            self.at + self.way * (min(far) - room),
            self.at + self.way * (max(far) + room),
        )

    def off(self, place: complex) -> float:
        """How far to the left of the axis something is."""
        return ((place - self.at) * self.way.conjugate()).imag

    # An outline that ends a hair off the axis would leave a tiny hole along it, or run
    # into itself. So this is a `Border` for it.

    def settle(self, place: complex) -> complex:
        off = self.off(place)
        return place - self.way * 1j * off if abs(off) <= TOUCH else place

    def fit(self, shape: Flat, t0: float, t1: float) -> tuple[Flat, float, float]:
        if isinstance(shape, Straight):
            ends = shape.at(t0), shape.at(t1)
            if any(abs(self.off(end)) <= TOUCH for end in ends):
                return Straight(self.settle(ends[0]), self.settle(ends[1])), 0.0, 1.0
        return shape, self._until(shape, t0), self._until(shape, t1)

    def cuts(self, shape: Flat, t0: float, t1: float) -> list[float]:
        return []

    def wants_spline(self, shape: Round, t0: float, t1: float) -> bool:
        """If a circle ends on the axis it is turned around, Open CASCADE saves it as
        STEP and then opens something else, such as all that is around a lens. That
        starts somewhere past 280 degrees. The same arc as a spline comes back right. A
        circle around a place on the axis makes a ball, and that is fine as it is."""
        ends = shape.at(t0), shape.at(t1)
        return (
            self.goes_far
            and any(abs(self.off(end)) <= TOUCH for end in ends)
            and abs(self.off(shape.center)) > TOUCH
        )

    def _until(self, shape: Flat, t: float) -> float:
        """Where a shape gets to the axis, if it ends all but there."""
        if abs(self.off(shape.at(t))) > TOUCH:
            return t
        found = t
        for _ in range(4):
            slope = (shape.way(found) * self.way.conjugate()).imag
            if abs(slope) < TOUCH:  # It only just touches, and goes along the axis.
                return t
            found -= self.off(shape.at(found)) / slope
        if isinstance(shape, Bent | Bow):  # There is no more of it than this.
            found = min(max(found, 0.0), 1.0)
        return found if abs(shape.at(found) - shape.at(t)) < 4 * TOUCH else t


def lay_flat(axis: Axis, plane: Plane) -> FlatAxis | None:
    """The axis in the sketch's own x and y, or None if it doesn't lie in there."""
    way, out = axis.direction, plane.z_dir
    if abs(way.dot(out)) > LEVEL:
        return None
    from_origin = axis.position - plane.origin
    if abs(from_origin.dot(out)) > TOUCH:
        return None
    flat = complex(way.dot(plane.x_dir), way.dot(plane.y_dir))
    flat /= abs(flat)
    at = complex(from_origin.dot(plane.x_dir), from_origin.dot(plane.y_dir))
    # The nearest place to 0, 0, however far along the axis it was given.
    return FlatAxis(at - flat * (at * flat.conjugate()).real, flat)


def crosses(region: Region, axis: FlatAxis) -> bool:
    """Whether an area has something on both sides of the axis. Touching it is fine."""
    found = [
        off
        for run in region.outside
        for off in distances(run.shape, min(run.t0, run.t1), max(run.t0, run.t1), axis)
    ]
    return min(found) < -TOUCH and max(found) > TOUCH


def join_along(region: Region, axis: FlatAxis) -> Region:
    """An area whose stretches in a row on the axis are one. Those make no sides, and
    Open CASCADE can't turn a corner between two of them."""

    def is_on(run: Run) -> bool:
        offs = distances(run.shape, min(run.t0, run.t1), max(run.t0, run.t1), axis)
        return all(abs(off) <= TOUCH for off in offs)

    outside = region.outside
    first = next((at for at, run in enumerate(outside) if not is_on(run)), 0)
    joined: Outline = []
    for run in outside[first:] + outside[:first]:
        if joined and is_on(run) and is_on(joined[-1]):
            before = joined.pop()
            line = Straight(_ends(before)[0], _ends(run)[1])
            ids = before.ids + run.ids
            run = Run(ids, line, 0, 1, False, before.start, run.end)
        joined.append(run)
    return Region(joined, region.holes)


def _ends(run: Run) -> tuple[complex, complex]:
    """Where the outline comes in and goes out."""
    ends = run.shape.at(run.t0), run.shape.at(run.t1)
    return ends[::-1] if run.is_backward else ends


def crossings(shape: Flat, t0: float, t1: float, axis: FlatAxis) -> list[float]:
    """Where a stretch goes from one side of the axis to the other, in order. A place
    where it only touches the axis isn't one."""
    ts = np.linspace(t0, t1, 257).tolist()
    offs = [axis.off(shape.at(t)) for t in ts]
    found: list[float] = []
    for (low, high), (a, b) in zip(pairwise(ts), pairwise(offs), strict=True):
        if (a > 0) == (b > 0):
            continue
        for _ in range(60):
            half = (low + high) / 2
            if (axis.off(shape.at(half)) > 0) == (a > 0):
                low = half
            else:
                high = half
        found.append((low + high) / 2)
    return found


def distances(shape: Flat, t0: float, t1: float, axis: FlatAxis) -> Iterator[float]:
    """How far from the axis a stretch is, at its ends and wherever it turns back."""
    yield axis.off(shape.at(t0))
    yield axis.off(shape.at(t1))
    match shape:
        case Straight():
            return
        case Round():
            # Square to the axis, on both sides of the center.
            turns = [
                (math.atan2(way.imag, way.real) - shape.angle) / shape.turn
                for way in (axis.way * 1j, axis.way * -1j)
            ]
            again = math.tau / shape.turn
            places = [t + again * n for t in turns for n in range(-2, 3)]
        case Bent():
            a, b, c, d = (axis.off(pole) for pole in shape.poles)
            slope = [d - a + 3 * (b - c), 2 * (c - 2 * b + a), b - a]
            places = [root.real for root in np.roots(slope) if abs(root.imag) < 1e-9]
        case Bow():
            places = shape.turns(axis.way)
    yield from (axis.off(shape.at(t)) for t in places if t0 < t < t1)


@dataclass(frozen=True)
class Turn:
    """How far to turn, in degrees."""

    angle: float
    both_ways: bool = False
    reverse: bool = False

    @property
    def is_full(self) -> bool:
        return self.angle > FULL - ALMOST

    @property
    def is_half(self) -> bool:
        return abs(self.angle - HALF) < ALMOST

    @property
    def before(self) -> float:
        """How far behind the sketch it starts."""
        return self.angle / 2 if self.both_ways and not self.is_full else 0


def behind(plane: Plane, axis: Axis, turn: Turn) -> Plane:
    """The plane of the sketch, where the turn starts."""
    if not turn.before:
        return plane
    back = Axis(axis.position, axis.direction)

    def turned(way: Vector) -> Vector:
        return way.rotate(Axis((0, 0, 0), back.direction), -turn.before)

    at = axis.position + turned(plane.origin - axis.position)
    return Plane(at, turned(plane.x_dir), turned(plane.z_dir))


def revolve(
    step: str,
    flat: FlatFace,
    axis: Axis,
    turn: Turn,
    called: Mapping[str, str] | None = None,
    half: str = "",
) -> NamedSolid:
    """Turn a flat face around an axis that lies in its plane, by the right-hand rule.
    `called` has the names that people gave to lines, by id. `half` is where it is in
    the sketch, if it is what an area has on one side of the axis."""
    way = axis.direction * (-1 if turn.reverse and not turn.both_ways else 1)
    around = gp_Ax1(gp_Pnt(*axis.position), gp_Dir(*way))
    # Not `BRepPrimAPI_MakeRevol`. That refuses curves that end on the axis without a
    # handle, and circles that go past it by even 0.000001 mm. This makes them right.
    if turn.is_full:
        work = BRepSweep_Revol(flat.face.wrapped, around, False)
    else:
        angle = math.radians(turn.angle)
        work = BRepSweep_Revol(flat.face.wrapped, around, angle, False)
    solid = Solid(TopoDS.Solid(work.Shape()))
    if turn.is_full:
        solid = _with_hollows(solid)
    names: dict[Face, list[str]] = {face: [] for face in solid.faces()}
    if not turn.is_full:
        for end, shape in ("start", work.FirstShape()), ("end", work.LastShape()):
            names[as_face(shape)].extend(_both(step, tagged(end, half), None))
    for id, edge in flat.edges:
        side = work.Shape(edge.wrapped)
        # What lies on the axis makes nothing, or something that isn't in the solid.
        if side and not side.IsNull() and (face := as_face(side)) in names:
            names[face] += _both(step, id, called)
    if not all(names.values()):
        raise RuntimeError("a side goes with no line")

    edges = set(solid.edges())
    round: dict[Edge, list[str]] = {}
    for id, point in flat.points.items():
        made = work.Shape(point.wrapped)
        if made and not made.IsNull() and (edge := Edge(TopoDS.Edge(made))) in edges:
            round.setdefault(edge, []).append(f"{step}/{id}")
    return NamedSolid(solid, names, (step,), round)


def _with_hollows(solid: Solid) -> Solid:
    """After a full turn, an area that touches the axis in two places can close off a
    hollow. Open CASCADE puts that in one shell with the outside, which makes a broken
    solid. Each needs a shell of its own."""
    groups: list[tuple[list[Face], set[Edge]]] = []
    for face in solid.faces():
        faces, edges = [face], set(face.edges())
        apart: list[tuple[list[Face], set[Edge]]] = []
        for group in groups:
            if group[1] & edges:
                faces, edges = group[0] + faces, group[1] | edges
            else:
                apart.append(group)
        groups = [*apart, (faces, edges)]
    if len(groups) == len(solid.shells()):
        return solid
    builder, whole = BRep_Builder(), TopoDS.TopoDS_Solid()
    builder.MakeSolid(whole)
    for faces, _ in groups:
        shell = TopoDS.TopoDS_Shell()
        builder.MakeShell(shell)
        for face in faces:
            builder.Add(shell, face.wrapped)
        shell.Closed(True)
        builder.Add(whole, shell)
    return Solid(whole)


def _both(step: str, id: str, called: Mapping[str, str] | None) -> list[str]:
    """`l1(start)` is also `l1`, as a file can have that from before the line crossed
    the axis. It finds nothing if there are two."""
    plain = untagged(id)[0]
    names = [id, plain, *([called[plain]] if called and plain in called else [])]
    return [f"{step}/{name}" for name in dict.fromkeys(names)]


# What goes across the axis


def half_of(axis: FlatAxis, *, is_left: bool) -> str:
    """Where in the sketch one side of the axis is, as a name says it. That is the same
    whichever way the axis points, as that can turn round."""
    out = axis.way * (1j if is_left else -1j)
    if abs(axis.way.imag) > LEANS:
        return "left" if out.real < 0 else "right"
    return "below" if out.imag < 0 else "above"


def side_of(shape: Flat, place: complex, axis: FlatAxis) -> str:
    """Which side of the axis a place on a shape is on, as a name says it: see `SIDES`.
    Nothing if the shape doesn't cross the axis."""

    def is_beside(t0: float, t1: float) -> bool:
        offs = distances(shape, t0, t1, axis)
        return all(off * side > -TOUCH for off in offs)

    side = math.copysign(1, axis.off(place))
    if is_beside(0, 1):
        return ""
    if isinstance(shape, Round) and shape.is_whole:
        return half_of(axis, is_left=side > 0)
    t = shape.nearest(place)
    if is_beside(0, t):
        return "start"
    return "end" if is_beside(t, 1) else "middle"


def revolve_across(
    step: str,
    sketch: FlatSketch,
    region: Region,
    plane: Plane,
    flat: FlatAxis,
    turn: Turn,
    called: Mapping[str, str] | None = None,
) -> list[NamedSolid]:
    """Turn an area of a sketch that goes across its axis, by 180 degrees at most.
    Raises `TooClose` if a side of it almost lies on the axis."""
    offs = [
        off
        for run in region.outside
        for off in distances(run.shape, min(run.t0, run.t1), max(run.t0, run.t1), flat)
    ]
    if min(max(offs), -min(offs)) < 2.1 * TOUCH:
        raise TooClose  # Its corners there would all be one.
    shapes = read_shapes(sketch.source, sketch.solved)
    areas, pieces = split(sketch.areas, region, flat.past(region))
    pieces = [join_along(piece, flat) for piece in pieces]
    axis = flat.in_space(plane)

    def face(piece: Region, flat: FlatAxis) -> FlatFace:
        made = make_face(areas, piece, plane, flat)
        places = [(id, _middle(run)) for run in _runs(piece) for id in run.ids]
        sides = [
            (tagged(id, side_of(shapes[id], place, flat)), edge)
            for (id, place), (_, edge) in zip(places, made.edges, strict=True)
        ]
        return replace(made, edges=sides)

    if turn.is_half and (pairs := _mirrored(pieces, flat)):
        # Then it is the same as one side all the way round, and nothing has to be
        # joined. So a dome is one face, which it wouldn't be if two halves were.
        whole = replace(flat, goes_far=True)
        return [
            revolve(
                step,
                _with_names_of(face(one, whole), face(other, flat), axis),
                axis,
                Turn(FULL),
                called,
            )
            for one, other in pairs
        ]
    made = [
        revolve(
            step,
            face(it, flat),
            axis,
            turn,
            called,
            half_of(flat, is_left=_is_left(it, flat)),
        )
        for it in pieces
    ]
    if not turn.is_half:
        return made
    joined = combine("add", made[0], made[1:], only_touch=True)
    assert joined
    return [joined]


def _runs(region: Region) -> list[Run]:
    return [run for outline in (region.outside, *region.holes) for run in outline]


def _middle(run: Run) -> complex:
    return run.shape.at((run.t0 + run.t1) / 2)


def _is_left(piece: Region, axis: FlatAxis) -> bool:
    """Of something on one side of the axis."""
    return max((axis.off(_middle(run)) for run in _runs(piece)), key=abs) > 0


def _mirrored(pieces: list[Region], axis: FlatAxis) -> list[tuple[Region, Region]]:
    """Each piece on the right of the axis with the one on the left that is its mirror
    image. Nothing if any has none."""

    def flipped(place: complex) -> complex:
        return place - 2j * axis.way * axis.off(place)

    def places(run: Run) -> list[complex]:
        """Along it, the way the outline goes."""
        if isinstance(run.shape, Round) and run.shape.is_whole:
            return [run.shape.center, run.shape.center + run.shape.radius * axis.way]
        ts = [run.t0 + (run.t1 - run.t0) * part / 8 for part in range(9)]
        return [run.shape.at(t) for t in (ts[::-1] if run.is_backward else ts)]

    def is_image(one: Region, other: Region) -> bool:
        theirs = [(run.shape, places(run)) for run in _runs(other)]
        for run in _runs(one):
            ours = [flipped(it) for it in places(run)]
            if len(ours) > 2:  # In a mirror, it goes the other way.
                ours.reverse()
            fitting = [
                at
                for at, (shape, there) in enumerate(theirs)
                if type(shape) is type(run.shape)
                and len(ours) == len(there)
                and all(abs(a - b) <= TOUCH for a, b in zip(ours, there, strict=True))
            ]
            if not fitting:
                return False
            theirs.pop(fitting[0])
        return not theirs

    left = [it for it in pieces if _is_left(it, axis)]
    pairs: list[tuple[Region, Region]] = []
    for piece in pieces:
        if _is_left(piece, axis):
            continue
        image = next((it for it in left if is_image(piece, it)), None)
        if image is None:
            return []
        left = [it for it in left if it is not image]
        pairs.append((piece, image))
    return [] if left else pairs


def _with_names_of(flat: FlatFace, other: FlatFace, axis: Axis) -> FlatFace:
    """A flat face that also has the names of its mirror image across the axis."""

    def there(place: Vector) -> Vector:
        return (place - axis.position).rotate(
            Axis((0, 0, 0), axis.direction), HALF
        ) + axis.position

    edges = list(flat.edges)
    ours = list(dict.fromkeys(edge for _, edge in flat.edges))
    middles = [edge.position_at(0.5) for edge in ours]
    for id, edge in other.edges:
        place = there(edge.position_at(0.5))
        at = min(range(len(ours)), key=lambda at: (middles[at] - place).length)
        edges.append((id, ours[at]))
    points = dict(flat.points)
    corners = flat.face.vertices()
    for id, point in other.points.items():
        place = there(point.center())
        points[id] = min(corners, key=lambda it: (it.center() - place).length)
    return replace(flat, edges=edges, points=points)
