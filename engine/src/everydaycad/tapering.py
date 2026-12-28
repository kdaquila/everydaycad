"""Works out how wide an extrude is at each place, and pushes an area out that way.

An extrude has three kinds of sections: the one it goes back to, its widths, one after
another from the sketch, and the rest, which starts as the outline is drawn. Its length
is only known once something stops it, so the rest can get as long as it takes.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from functools import cached_property
from typing import Literal, override

from build123d import Plane, Vector

from everydaycad.areas import Region, SketchAreas
from everydaycad.flat import Round
from everydaycad.format import BACK, taper_problem
from everydaycad.format_types import Extrude, Size, Width
from everydaycad.formulas import FormulaError, Formulas
from everydaycad.memory import Wrong
from everydaycad.moved import CantMove, Moving
from everydaycad.naming import NamedSolid
from everydaycad.profile import SAME, Section, build
from everydaycad.reach import Push

SHORT = 1e-5  # mm. If less than this is left after the widths, there is no rest.
WITHOUT = 1e-4  # degrees. A taper of less than this is none.


class WrongWidth(ValueError):
    """One field of the step has to change."""

    def __init__(self, field: str, why: str) -> None:
        super().__init__(why)
        self.wrong = Wrong(field, why)


@dataclass(frozen=True)
class Piece:
    """One width, with its sizes worked out. Nothing here depends on the area yet."""

    id: str
    field: str
    depth: float | None
    out: float
    diameter: float | None
    slope: float
    """How much the outline goes in for each mm, so below 0 it gets wider."""


@dataclass(frozen=True)
class Shape:
    """How the width of an extrude changes."""

    slope: float
    pieces: tuple[Piece, ...]


def read_shape(step: Extrude, formulas: Formulas) -> Shape | None:
    """None if it is as wide everywhere. Raises `WrongWidth`."""

    def size(value: Size, field: str, *, is_angle: bool = False) -> float:
        try:
            return formulas.angle(value) if is_angle else formulas.length(value)
        except FormulaError as error:
            raise WrongWidth(field, str(error)) from error

    def slope(value: Size | None, field: str) -> float:
        angle = size(value or 0, field, is_angle=True)
        if wrong := taper_problem(angle):
            raise WrongWidth(field, wrong)
        return math.tan(math.radians(angle)) if abs(angle) > WITHOUT else 0.0

    def above_zero(value: Size | None, field: str) -> float | None:
        if value is None:
            return None
        found = size(value, field)
        if found <= 0:
            raise WrongWidth(field, "This has to be more than 0.")
        return found

    def piece(width: Width, field: str) -> Piece:
        return Piece(
            width.id,
            field,
            above_zero(width.depth, f"{field}/depth"),
            size(width.out or 0, f"{field}/out"),
            above_zero(width.diameter, f"{field}/diameter"),
            slope(width.taper, f"{field}/taper"),
        )

    pieces = tuple(piece(it, f"widths/{it.id}") for it in step.widths or [])
    whole = slope(step.taper, "taper")
    return Shape(whole, pieces) if whole or pieces else None


@dataclass(frozen=True)
class TaperedPush(Push):
    """An area that gets wider or narrower on the way."""

    areas: SketchAreas
    region: Region
    plane: Plane
    shape: Shape
    back: float = 0
    """How far it also goes the other way."""

    @cached_property
    def _moving(self) -> Moving:
        try:
            return Moving(self.region)
        except CantMove as error:
            field = "widths" if self.shape.pieces else "taper"
            message = f"This outline can't get wider or narrower. {error}"
            raise WrongWidth(field, message) from error

    @cached_property
    def widths(self) -> list[Section]:
        """The sections of its widths, going up from the sketch, all of them checked."""
        found: list[Section] = []
        after = 0.0  # how far out the outline is where the next section starts
        for piece in reversed(self.shape.pieces):
            start = self._start(piece)
            depth = piece.depth
            if depth is None:
                depth = (start - after) / piece.slope if piece.slope else 0.0
                if depth <= SHORT:
                    message = "This taper never gets to the next width. Turn it round, "
                    raise WrongWidth(
                        f"{piece.field}/taper", message + "or give it a depth."
                    )
                end = after
            else:
                end = start - piece.slope * depth
                if abs(end - start) < SAME:
                    end = start
            if abs(end - after) < SAME:  # Then there is no ledge.
                start, end = (after if end == start else start), after
            section = Section(0, depth, start, end, piece.id, piece.id)
            self._check(section, piece.field, "diameter" if piece.diameter else "out")
            found.append(section)
            after = start
        at = 0.0
        for index, section in enumerate(found := found[::-1]):
            found[index] = replace(section, low=at, high=at + section.high)
            at = found[index].high
        return found

    @property
    def depth(self) -> float:
        """How deep all the widths go together."""
        return self.widths[-1].high if self.widths else 0

    def _start(self, piece: Piece) -> float:
        if piece.diameter is None:
            return piece.out
        # A point on a circle can cut it into several runs.
        radii = {
            run.shape.radius
            for run in self.region.outside
            if isinstance(run.shape, Round) and run.shape.is_whole
        }
        is_round = all(
            isinstance(run.shape, Round) and run.shape.is_whole
            for run in self.region.outside
        )
        centers = {
            run.shape.center
            for run in self.region.outside
            if isinstance(run.shape, Round)
        }
        if not is_round or len(centers) > 1 or len(radii) > 1 or self.region.holes:
            message = "Only a circle has a diameter. Say how far out to move the "
            raise WrongWidth(f"{piece.field}/diameter", message + "outline instead.")
        return piece.diameter / 2 - radii.pop()

    def _check(
        self, section: Section, field: str, size: Literal["diameter", "out"]
    ) -> None:
        """Whether the outline can get as wide or narrow as it is in here."""
        start, end = section.out_low, section.out_high
        try:
            self._moving.check(start)
        except CantMove as error:
            way = "out" if start > 0 else "in"
            message = f"Moved {way} by {abs(start):g} mm, {error}."
            if error.works:
                message += f" It can go {way} by about {_short(error.works)} mm."
            raise WrongWidth(f"{field}/{size}", _capital(message)) from error
        try:
            self._moving.check(end)
        except CantMove as error:
            works = math.copysign(error.works, end)
            length = section.high - section.low
            along = max(length * (start - works) / (start - end), 0)
            name = f"{field}/taper" if field else "taper"
            message = f"With this taper, {error} after about {_short(along)} mm. "
            message += "Go less far, or make the taper smaller."
            raise WrongWidth(name, message) from error

    def _rest(self, length: float) -> Section:
        """What comes after the widths, when all of it is this long."""
        length = length - self.depth
        end = -self.shape.slope * length
        return Section(
            self.depth, length + self.depth, 0, 0 if abs(end) < SAME else end
        )

    def farthest(self, length: float) -> float:
        """How far this can go, up to this length, before the outline closes up."""
        rest = self._rest(length)
        if length <= self.depth or rest.is_straight:
            return length
        try:
            self._moving.check(rest.out_high)
        except CantMove as error:
            far = self.depth + error.works / abs(self.shape.slope)
            return far * (1 - 1e-6)
        return length

    @override
    def corners(self, length: float = 0) -> list[Vector]:
        length = max(self.farthest(length), self.depth)
        sections = [*self.widths, self._rest(length)]
        outs = {out for it in sections for out in (it.out_low, it.out_high)}
        places = [place for out in outs for place in self._moving.points(out)]
        x, y = zip(*((it.real, it.imag) for it in places), strict=True)
        plane = self.plane
        spots = [
            plane.origin + plane.x_dir * across + plane.y_dir * up
            for across in (min(x), max(x))
            for up in (min(y), max(y))
        ]
        x, y, z = zip(*((it.X, it.Y, it.Z) for it in spots), strict=True)
        return [
            Vector(a, b, c)
            for a in (min(x), max(x))
            for b in (min(y), max(y))
            for c in (min(z), max(z))
        ]

    @override
    def toward(self, length: float) -> NamedSolid:
        """As far as this, or less if it closes up before."""
        far = self.farthest(max(length, self.depth + 1))
        return self.by(far)

    @override
    def closes_before(self, length: float) -> float | None:
        far = self.farthest(max(length, self.depth + 1))
        return far if far < length else None

    @override
    def by(self, length: float) -> NamedSolid:
        """Exactly this far. Raises `WrongWidth` if it closes up before."""
        sections = [*self.widths]
        if length < self.depth - SHORT:
            message = f"The widths go {_short(self.depth, up=True)} mm deep together, "
            message += f"and all of this only {_short(length)} mm."
            raise WrongWidth("widths", message)
        if length - self.depth > SHORT:
            rest = self._rest(length)
            self._check(rest, "", "out")
            sections.append(rest)
        if self.back:
            end = -self.shape.slope * self.back
            end = 0 if abs(end) < SAME else end
            self._check(Section(0, self.back, 0, end), "", "out")
            sections.insert(0, Section(-self.back, 0, end, 0, BACK, BACK))
        if self.reverse:
            sections = _upside_down(sections)
        try:
            plan = self._moving.plan((it.out_low, it.out_high) for it in sections)
        except CantMove as error:
            field = "widths" if self.shape.pieces else "taper"
            message = f"{error}. End that width at the size of the sketch, and go on "
            raise WrongWidth(field, message + "with another one.") from error
        return build(self.step, self.areas, plan, self.plane, sections, self.called)

    @property
    def sides(self) -> set[str]:
        """The sides that are there if it goes on after its widths."""
        return {f"{self.step}/{run.ids[0]}" for run in self._moving.runs}


def _upside_down(sections: Sequence[Section]) -> list[Section]:
    """The same going the other way. A ledge keeps the name of the section that is
    nearer to the sketch, or that is behind it."""
    turned = [
        replace(
            it, low=-it.high, high=-it.low, out_low=it.out_high, out_high=it.out_low
        )
        for it in sections
    ][::-1]
    return [
        replace(it, ledge=above.ledge) if above else it
        for it, above in zip(turned, [*turned[1:], None], strict=True)
    ]


def _short(size: float, *, up: bool = False) -> str:
    """Rounded down, so that what is said to work does."""
    digits = 10.0 ** (2 - math.floor(math.log10(size))) if size > 0 else 1
    size *= digits
    rounded = math.ceil(size * (1 - 1e-9)) if up else math.floor(size * (1 + 1e-9))
    return f"{rounded / digits:g}"


def _capital(text: str) -> str:
    return text[:1].upper() + text[1:]
