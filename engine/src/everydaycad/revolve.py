"""Turns a flat face around an axis, and names what that makes.

A side is named after its line, arc, circle or curve, such as `vase/l1`, and the edge
between two sides after their point, such as `vase/p1`. `start` is the end at the
sketch, and `end` the other one. A turn that goes both ways starts half of it behind the
sketch. After a full turn there is neither. What lies on the axis makes no side.
"""

import math
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from itertools import pairwise

import numpy as np
from build123d import Axis, Edge, Face, Plane, Solid, Vector
from nanocct import TopoDS
from nanocct.BRep import BRep_Builder
from nanocct.BRepSweep import BRepSweep_Revol
from nanocct.gp import gp_Ax1, gp_Dir, gp_Pnt

from everydaycad.areas import Outline, Region, Run
from everydaycad.faces import FlatFace
from everydaycad.flat import TOUCH, Bent, Bow, Flat, Round, Straight
from everydaycad.naming import NamedSolid, as_face

FULL = 360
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
) -> NamedSolid:
    """Turn a flat face around an axis that lies in its plane, by the right-hand rule.
    `called` has the names that people gave to lines, by id."""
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
        names[as_face(work.FirstShape())].append(f"{step}/start")
        names[as_face(work.LastShape())].append(f"{step}/end")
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
            round[edge] = [f"{step}/{id}"]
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
    return [f"{step}/{id}"] + (
        [f"{step}/{called[id]}"] if called and id in called else []
    )
