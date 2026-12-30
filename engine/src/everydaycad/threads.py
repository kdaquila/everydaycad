"""Threads that are marked on round faces, and the common sizes of those.

The shape stays a plain cylinder. A `Mark` says where a thread is, and is kept beside
the solid of a part. Every array, mirror, copy and combine takes the marks along. Which
faces of the finished part have one goes by where they are: a face has the thread of a
mark if it lies on the same cylinder, on the same side. So a face that is cut in two
later keeps its thread, and a hole that a threaded rod cuts has none.

`threads.json` has the common sizes, in mm. The page reads the same file. They are the
coarse pitches of ISO 261, which screws have if nothing else is said.
"""

import json
import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Self, override

from build123d import Edge, Face, GeomType, Vector
from nanocct.BRepAdaptor import BRepAdaptor_Surface

from everydaycad.places import is_hollow
from everydaycad.placing import Placing, Triple

NEAR = 1e-5
"""How far off things may be that are at the same place, in mm."""


@dataclass(frozen=True)
class Common:
    """A common size. The width is that of the rod, over the crests."""

    name: str
    width: float
    pitch: float

    def fits(self, diameter: float, is_hole: bool) -> bool:
        """A rod is drawn as wide as the thread, or a little less. A hole is drawn
        anywhere from the drill for the thread up to its full width."""
        less = 1.25 if is_hole else 0.35
        least, most = self.width - less * self.pitch, self.width + 0.1 * self.pitch
        return least - NEAR <= diameter <= most + NEAR

    def usual(self, is_hole: bool) -> float:
        """How wide the round face mostly is. For a hole that is the drill."""
        return self.width - (self.pitch if is_hole else 0)


def _read() -> dict[str, Common]:
    path = Path(__file__).with_name("threads.json")
    table: dict[str, dict[str, float]] = json.loads(path.read_text("utf-8"))
    return {
        name: Common(name, float(row["width"]), float(row["pitch"]))
        for name, row in table.items()
    }


COMMON = _read()


def sizes_for(diameter: float, is_hole: bool) -> list[str]:
    """The common sizes that fit a round face, the most likely one first."""
    fitting = [it for it in COMMON.values() if it.fits(diameter, is_hole)]
    fitting.sort(key=lambda it: abs(it.usual(is_hole) - diameter))
    return [it.name for it in fitting]


@dataclass(frozen=True)
class Round:
    """Where part of a cylinder is."""

    at: Triple
    """On the axis, where the face starts."""
    way: Triple
    """Along the axis, to where it ends."""
    length: float
    radius: float
    is_hole: bool
    toward: Triple
    """From the axis to the middle of the face."""
    half: float
    """How far it goes around to each side of that, in radians."""

    @staticmethod
    def of(face: Face) -> "Round | None":
        if face.geom_type != GeomType.CYLINDER:
            return None
        surface = BRepAdaptor_Surface(face.wrapped)
        low, high = surface.FirstVParameter(), surface.LastVParameter()
        left, right = surface.FirstUParameter(), surface.LastUParameter()
        axis = surface.Cylinder().Axis()
        way = Vector(axis.Direction())
        start = Vector(axis.Location()) + way * low
        out = Vector(surface.Value((left + right) / 2, low)) - start
        return Round(
            _numbers(start),
            _numbers(way),
            high - low,
            surface.Cylinder().Radius(),
            is_hollow(face),
            _numbers(out.normalized()),
            (right - left) / 2,
        )

    def moved(self, placing: Placing) -> Self:
        return replace(
            self,
            at=placing.point(self.at),
            way=placing.way(self.way),
            toward=placing.way(self.toward),
        )

    def height(self, point: Sequence[float]) -> float:
        """How far along the axis a point is."""
        return sum(
            (it - at) * way
            for it, at, way in zip(point, self.at, self.way, strict=True)
        )

    def shared(self, other: "Round") -> tuple[float, float] | None:
        """From where to where both go, as heights of this one. None if they don't lie
        on the same cylinder, or not at the same place on it."""
        if self.is_hole != other.is_hole or abs(self.radius - other.radius) > NEAR:
            return None
        low = self.height(other.at)
        end = [
            at + way * other.length for at, way in zip(other.at, other.way, strict=True)
        ]
        high = self.height(end)
        for point, height in ((other.at, low), (end, high)):
            foot = [
                at + way * height for at, way in zip(self.at, self.way, strict=True)
            ]
            if math.dist(point, foot) > NEAR:
                return None
        turn = sum(a * b for a, b in zip(self.toward, other.toward, strict=True))
        apart = math.acos(max(-1.0, min(1.0, turn)))
        if apart > self.half + other.half - 1e-6:
            return None
        low, high = sorted((low, high))
        low, high = max(low, 0.0), min(high, self.length)
        return (low, high) if high - low > NEAR else None


@dataclass(frozen=True, kw_only=True)
class Mark(Round):
    """A thread, and where it is. It starts at `at`, and goes along `way`."""

    step: str
    """The step that made it, also on a copy."""
    face: str
    """What the face was called then."""
    pitch: float
    size: str | None = None
    is_left: bool = False
    is_whole: bool = True
    """Whether it goes along all of the face."""

    @override
    def moved(self, placing: Placing) -> Self:
        # In a mirror, a right-handed thread is a left-handed one.
        is_left = self.is_left != placing.flipped
        return replace(super().moved(placing), is_left=is_left)

    def along(self, face: Round) -> "Mark":
        """The same thread along all of another face."""
        return replace(
            self,
            at=face.at,
            way=face.way,
            length=face.length,
            radius=face.radius,
            is_hole=face.is_hole,
            toward=face.toward,
            half=face.half,
        )


@dataclass(frozen=True)
class Threaded:
    """A thread on a face of a finished part."""

    mark: Mark
    start: float
    """Where it begins and ends, as heights of the mark."""
    end: float

    @property
    def length(self) -> float:
        return self.end - self.start


def threads_on(face: Face, marks: Iterable[Mark]) -> list[Threaded]:
    """The threads on a face, from the first to the last that was made."""
    marks = tuple(marks)
    if not marks or (own := Round.of(face)) is None:
        return []
    found = [(mark, mark.shared(own)) for mark in marks]
    return [Threaded(mark, *both) for mark, both in found if both]


def add_marks(marks: Iterable[Mark], more: Iterable[Mark]) -> tuple[Mark, ...]:
    """Both, but nothing where there is a thread already. So a rod that is mirrored
    onto itself stays as it was."""
    found = [*marks]
    for mark in more:
        if not any(mark.shared(it) for it in found):
            found.append(mark)
    return tuple(found)


def end_at(face: Round, edges: Iterable[Edge]) -> bool | None:
    """Whether edges around an end of a face are at its start, or else at its end. None
    if they are at neither, or go along all of it."""
    heights = [
        face.height(tuple(edge @ (number / 32)))
        for edge in edges
        for number in range(33)
    ]
    if not heights:
        return None
    near = 0.01 * face.length + NEAR
    at_start = min(heights) < near
    at_end = max(heights) > face.length - near
    return at_start if at_start != at_end else None


def _numbers(vector: Vector) -> Triple:
    return vector.X, vector.Y, vector.Z


def turned_round(mark: Mark) -> Mark:
    """The same, seen from its other end."""
    x, y, z = mark.way
    a, b, c = (
        at + way * mark.length for at, way in zip(mark.at, mark.way, strict=True)
    )
    return replace(mark, at=(a, b, c), way=(-x, -y, -z))
