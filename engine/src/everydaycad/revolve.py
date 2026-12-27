"""Turns a flat face around an axis, and names what that makes.

A side is named after its line, arc, circle or curve, such as `vase/l1`, and the edge
between two sides after their point, such as `vase/p1`. `start` is the end at the
sketch, and `end` the other one. A turn that goes both ways starts half of it behind the
sketch. After a full turn there is neither. What lies on the axis makes no side.
"""

import math
from collections.abc import Iterator, Mapping
from dataclasses import dataclass

import numpy as np
from build123d import Axis, Edge, Face, Plane, Solid, Vector
from nanocct import TopoDS
from nanocct.BRep import BRep_Tool
from nanocct.BRepPrimAPI import BRepPrimAPI_MakeRevol
from nanocct.gp import gp_Ax1, gp_Dir, gp_Pnt
from nanocct.TopAbs import TopAbs_ShapeEnum

from everydaycad.areas import Region
from everydaycad.faces import FlatFace
from everydaycad.flat import TOUCH, Bent, Flat, Round, Straight
from everydaycad.naming import NamedSolid, as_face

FULL = 360
ALMOST = 1e-6  # degrees. With less than this missing, a turn is a full one.
LEVEL = 1e-6  # how much an axis may rise from the sketch, for its length, and lie in it


@dataclass(frozen=True)
class FlatAxis:
    """An axis, as seen in the sketch that is turned around it."""

    at: complex
    way: complex
    """1 mm long."""

    def in_space(self, plane: Plane) -> Axis:
        return Axis(
            plane.origin + plane.x_dir * self.at.real + plane.y_dir * self.at.imag,
            plane.x_dir * self.way.real + plane.y_dir * self.way.imag,
        )

    def off(self, place: complex) -> float:
        """How far to the left of the axis something is."""
        return ((place - self.at) * self.way.conjugate()).imag

    # Open CASCADE refuses an outline that goes past the axis by even 0.000001 mm. So
    # this is a `Border` for it.

    def settle(self, place: complex) -> complex:
        off = self.off(place)
        return place - self.way * 1j * off if abs(off) <= TOUCH else place

    def fit(self, shape: Flat, t0: float, t1: float) -> tuple[Flat, float, float]:
        ends = shape.at(t0), shape.at(t1)
        if isinstance(shape, Straight) and all(
            abs(self.off(end)) <= TOUCH for end in ends
        ):  # It lies along the axis.
            return Straight(self.settle(ends[0]), self.settle(ends[1])), 0.0, 1.0
        return shape, self._until(shape, t0), self._until(shape, t1)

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
        if isinstance(shape, Bent):  # There is no more of it than this.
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
    offs = [
        off
        for run in region.outside
        for off in _offs(run.shape, min(run.t0, run.t1), max(run.t0, run.t1), axis)
    ]
    return min(offs) < -TOUCH and max(offs) > TOUCH


def _offs(shape: Flat, t0: float, t1: float, axis: FlatAxis) -> Iterator[float]:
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
    if turn.is_full:
        work = BRepPrimAPI_MakeRevol(flat.face.wrapped, around, False)
    else:
        angle = math.radians(turn.angle)
        work = BRepPrimAPI_MakeRevol(flat.face.wrapped, around, angle, False)
    if not work.IsDone():
        raise RuntimeError("this can't be turned around that axis")
    solid = Solid(TopoDS.Solid(work.Shape()))
    names: dict[Face, list[str]] = {face: [] for face in solid.faces()}
    if not turn.is_full:
        names[as_face(work.FirstShape())].append(f"{step}/start")
        names[as_face(work.LastShape())].append(f"{step}/end")

    def circles(edge: Edge) -> set[Edge]:
        """What the ends of a line made. An end on the axis makes nothing."""
        return {made for end in edge.vertices() for made in _edges(work, end.wrapped)}

    missing: list[tuple[str, Edge]] = []
    for id, edge in flat.edges:
        sides = [
            as_face(side)
            for side in work.Generated(edge.wrapped)
            if side.ShapeType() == TopAbs_ShapeEnum.TopAbs_FACE
        ]
        if not sides and circles(edge):
            missing.append((id, edge))
        for side in sides:
            names[side] += _both(step, id, called)
    # After a full turn, Open CASCADE doesn't say which line made a flat face. But that
    # has the circles that the ends of its line made, and no others.
    unnamed = {
        frozenset(it for it in face.edges() if not _is_point(it.wrapped)): face
        for face, own in names.items()
        if not own
    }
    for id, edge in missing:
        face = unnamed.get(frozenset(circles(edge)))
        if face is None:
            raise RuntimeError(f"{id} makes no side")
        names[face] += _both(step, id, called)

    round = {
        edge: [f"{step}/{id}"]
        for id, point in flat.points.items()
        for edge in _edges(work, point.wrapped)
    }
    return NamedSolid(solid, names, (step,), round)


def _both(step: str, id: str, called: Mapping[str, str] | None) -> list[str]:
    return [f"{step}/{id}"] + (
        [f"{step}/{called[id]}"] if called and id in called else []
    )


def _edges(work: BRepPrimAPI_MakeRevol, point: TopoDS.TopoDS_Shape) -> list[Edge]:
    return [
        Edge(TopoDS.Edge(edge))
        for edge in work.Generated(point)
        if edge.ShapeType() == TopAbs_ShapeEnum.TopAbs_EDGE and not _is_point(edge)
    ]


def _is_point(edge: TopoDS.TopoDS_Shape) -> bool:
    """Whether this is an edge without any length, where a face comes to a point."""
    return BRep_Tool.Degenerated_s(TopoDS.Edge(edge))
