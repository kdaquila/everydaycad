"""Works out how wide an extrude is at each place, and pushes an area out that way.

An extrude has three kinds of sections: the one it goes back to, its widths, one after
another from the sketch, and the rest, which starts as the outline is drawn. Its length
is only known once something stops it, so the rest can get as long as it takes.

The rest can lean by an angle, or get to a part of its size at its end. The second needs
to know where the end is, so `settle` finds that when something else stops it.
"""

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from functools import cached_property
from itertools import pairwise
from typing import Literal, override

from build123d import Plane, Vector

from everydaycad.areas import Outline, Region, SketchAreas
from everydaycad.flat import Bow, Round, Straight, cross
from everydaycad.format import BACK, end_size_problem, taper_problem
from everydaycad.format_types import Extrude, Size, Width
from everydaycad.formulas import FormulaError, Formulas
from everydaycad.memory import Wrong
from everydaycad.moved import CantMove, Moving
from everydaycad.naming import NamedSolid
from everydaycad.profile import SAME, Scaling, Section, build
from everydaycad.reach import Misses, NotReached, Push

SHORT = 1e-5  # mm. If less than this is left after the widths, there is no rest.
WITHOUT = 1e-4  # degrees. A taper of less than this is none.
UNCHANGED = 1e-9  # of the size. An end size nearer to 100% than this is none.
SETTLED = 1e-5  # mm. How well an end has to fit where its size was worked out for.
TRIES = 20  # to find that. Nearly always the first one fits.
FARTHER_ON = 6  # times to try that when something is not reached at all
LEAST = 1e-4  # mm. A line that gets shorter than this counts as gone.
FARTHER = 100  # how much smaller than its end size it can get past its end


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
    size: float = 1
    """How big it is at the end, for what is drawn."""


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
    percent = 100.0
    if step.end_size is not None:
        try:
            percent = formulas.number(step.end_size)
        except FormulaError as error:
            raise WrongWidth("end_size", str(error)) from error
        if wrong := end_size_problem(percent):
            raise WrongWidth("end_size", wrong)
    at_end = percent / 100 if abs(percent / 100 - 1) > UNCHANGED else 1
    if whole or pieces or at_end != 1:
        return Shape(whole, pieces, at_end)
    return None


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
        return _box(self.plane, places)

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
        if length < self.depth - SHORT:
            message = f"The widths go {_short(self.depth, up=True)} mm deep together, "
            message += f"and all of this only {_short(length)} mm."
            raise WrongWidth("widths", message)
        sections = [*self.widths, *self._after(length)]
        if self.back:
            sections.insert(0, self._behind())
        return self._made(_upside_down(sections) if self.reverse else sections)

    def _after(self, length: float) -> list[Section]:
        """What comes after the widths, if there is any of it."""
        if length - self.depth <= SHORT:
            return []
        rest = self._rest(length)
        self._check(rest, "", "out")
        return [rest]

    def _behind(self) -> Section:
        """What goes the other way."""
        end = -self.shape.slope * self.back
        end = 0 if abs(end) < SAME else end
        self._check(Section(0, self.back, 0, end), "", "out")
        return Section(-self.back, 0, end, 0, BACK, BACK)

    def _made(
        self, sections: Sequence[Section], scaling: Scaling | None = None
    ) -> NamedSolid:
        # What is scaled can't go wrong. It is as it is drawn where it starts.
        moved = [(it.out_low, it.out_high) for it in sections]
        plan = None
        if not scaling or self.shape.pieces:
            try:
                plan = self._moving.plan(moved)
            except CantMove as error:
                field = "widths" if self.shape.pieces else "taper"
                message = f"{error}. End that width at the size of the sketch, and go "
                raise WrongWidth(field, message + "on with another one.") from error
        return build(
            self.step, self.areas, plan, self.plane, sections, self.called, scaling
        )

    @property
    def sides(self) -> set[str]:
        """The sides that are there if it goes on after its widths."""
        return {f"{self.step}/{run.ids[0]}" for run in self._moving.runs}


@dataclass(frozen=True)
class ScaledPush(TaperedPush):
    """An area that gets to a part of its size, all of it in proportion.

    That is where it ends, and the same on both sides if it goes both ways. After its
    widths it starts as it is drawn.
    """

    about: complex = 0
    """The place that stays where it is, from the sketch on."""
    reach: float = 1
    """How far from the sketch it has its end size."""
    back_reach: float = 1
    """The same, the other way."""
    first: float = 1
    """How big it starts."""

    def _size(self, height: float) -> float:
        """How big it is this far from the sketch. It goes on past its end."""
        if height == self.reach:
            return self.shape.size
        part = (height - self.depth) / (self.reach - self.depth)
        return self.first + (self.shape.size - self.first) * part

    @override
    def _rest(self, length: float) -> Section:
        first, last = self.first, self._size(length)
        return Section(self.depth, length, 0, 0, size_low=first, size_high=last)

    @override
    def farthest(self, length: float) -> float:
        """Not so far that nothing is left of it. Past its end it needn't go far, as
        only what is before that is used."""
        if self.first == self.shape.size:
            return length
        length = min(length, 2 * self.reach + 1)
        least = self.shape.size / FARTHER
        if length <= self.depth or self._size(length) >= least:
            return length
        part = (self.first - least) / (self.first - self.shape.size)
        return self.depth + (self.reach - self.depth) * part

    @override
    def closes_before(self, length: float) -> float | None:
        return None

    @override
    def corners(self, length: float = 0) -> list[Vector]:
        sizes = {self.first, self._size(max(self.farthest(length), self.depth))}
        outline = [
            it for run in self.region.outside for it in run.shape.hull(run.t0, run.t1)
        ]
        places = [
            self.about + (it - self.about) * size for size in sizes for it in outline
        ]
        outs = {out for it in self.widths for out in (it.out_low, it.out_high)}
        places += [place for out in outs for place in self._moving.points(out)]
        return _box(self.plane, places)

    @override
    def _after(self, length: float) -> list[Section]:
        if length - self.depth <= SHORT:
            message = "The widths take up all of this, so nothing is left to get to "
            message += "another size. Make them less deep, or go farther."
            raise WrongWidth("end_size", message)
        self._check_size()
        return [self._rest(length)]

    @override
    def _behind(self) -> Section:
        self._check_size()
        size = 1 + (self.shape.size - 1) * self.back / self.back_reach
        if self.back == self.back_reach:
            size = self.shape.size
        return Section(-self.back, 0, 0, 0, BACK, BACK, size_low=size)

    def _check_size(self) -> None:
        for run in (it for loop in self._outlines for it in loop):
            points = run.points()
            length = sum(abs(b - a) for a, b in pairwise(points))
            if length * self.shape.size < LEAST:
                message = f"Nothing is left of {run.ids[0]} at this size. "
                raise WrongWidth("end_size", message + "Make it more.")

    @property
    def _outlines(self) -> list[Outline]:
        return [self.region.outside, *self.region.holes]

    @override
    def _made(
        self, sections: Sequence[Section], scaling: Scaling | None = None
    ) -> NamedSolid:
        return super()._made(sections, Scaling(self._outlines, self.about))


def settle(
    push: ScaledPush, stop: Callable[[ScaledPush], tuple[float, list[NamedSolid]]]
) -> tuple[ScaledPush, list[NamedSolid]]:
    """Lets something stop it, so that it has its end size right where it ends. That is
    the farthest place of its end, if not all of that is equally far.

    `stop` gives what is left of it then, and how far that goes. Where it ends changes
    with how it leans, but its end always lies in the outline at its end size. So
    pushing that outline straight on already gives the place, unless something is only
    in the way of one of the two.

    A cut can have nothing of the part around its end, such as one that gets narrower
    than a hole that is already there. Then it ends where it would without changing its
    size.
    """
    plain = replace(push.shape, pieces=())
    straight = replace(push, shape=plain, first=push.shape.size, back=0)
    is_free = False
    try:
        reach, _ = stop(straight)
    except NotReached as error:
        is_free = isinstance(error, Misses)
        try:
            reach, _ = stop(replace(straight, shape=replace(plain, size=1), first=1))
        except NotReached:
            raise error from None
    if reach <= push.depth + SHORT:
        raise _nothing_left()
    if is_free:
        there = replace(push, reach=reach)
        return there, stop(there)[1]
    return _settled(push, stop, reach)


def _nothing_left() -> WrongWidth:
    message = "The widths go to where this ends or past it, so nothing is left to get "
    message += "to its end size. Make them less deep, or go farther."
    return WrongWidth("widths", message)


def _settled(
    push: ScaledPush,
    stop: Callable[[ScaledPush], tuple[float, list[NamedSolid]]],
    reach: float,
) -> tuple[ScaledPush, list[NamedSolid]]:
    """Tries this place for its end first, and then what comes out of that."""
    known: list[tuple[float, float]] = []  # where it was to end, and by how much not
    near, far = push.depth, math.inf  # the end is between these
    wrong: list[NotReached] = []
    for _ in range(TRIES):
        there = replace(push, reach=reach)
        try:
            end, made = stop(there)
        except NotReached as error:
            # It got too wide or closed up on the way. Farther on it leans less.
            wrong.append(error)
            if len(wrong) > FARTHER_ON:
                raise wrong[0] from None
            near = reach
            known.clear()
            reach = 2 * reach if far == math.inf else (reach + far) / 2
            continue
        if abs(end - reach) < SETTLED:
            return there, made
        if end <= push.depth + SHORT:
            raise _nothing_left()
        known.append((reach, end - reach))
        near, far = (reach, far) if end > reach else (near, reach)
        reach = end
        if len(known) > 1:
            (a, off_a), (b, off_b) = known[-2:]
            if off_a != off_b:
                reach = b - off_b * (b - a) / (off_b - off_a)
        if not near < reach < far:
            reach = 2 * near if far == math.inf else (near + far) / 2
    message = "Where this ends keeps changing with its size, so its end size can't be "
    raise WrongWidth("end_size", message + "worked out. Go a distance instead.")


def middle(region: Region) -> complex:
    """The middle of an area: the center of gravity of its outline. Holes in it don't
    count, so that one more hole doesn't move it."""
    import numpy as np  # which scripts that scale nothing don't need to load

    places, weights = np.polynomial.legendre.leggauss(8)
    start = region.outside[0].shape.at(region.outside[0].t0)
    area, moment = 0.0, 0j
    for run in region.outside:
        shape = run.shape
        cuts = [run.t0, run.t1]
        if not isinstance(shape, Straight):
            step = (run.t1 - run.t0) / 16
            cuts = [run.t0 + step * n for n in range(17)]
        if isinstance(shape, Bow):
            cuts = sorted({*cuts, *shape.steady(run.t0, run.t1)})
        for low, high in pairwise(cuts):
            half = (high - low) / 2 * (-1 if run.is_backward else 1)
            for place, weight in zip(places.tolist(), weights.tolist(), strict=True):
                t = (low + high) / 2 + (high - low) / 2 * place
                at = shape.at(t) - start
                swept = cross(at, shape.way(t)) * weight * half
                area += swept / 2
                moment += at * swept / 3
    return start + moment / area


def _box(plane: Plane, places: Sequence[complex]) -> list[Vector]:
    """The corners of a box around these places on a plane."""
    x, y = zip(*((it.real, it.imag) for it in places), strict=True)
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


def _upside_down(sections: Sequence[Section]) -> list[Section]:
    """The same going the other way. A ledge keeps the name of the section that is
    nearer to the sketch, or that is behind it."""
    turned = [
        replace(
            it,
            low=-it.high,
            high=-it.low,
            out_low=it.out_high,
            out_high=it.out_low,
            size_low=it.size_high,
            size_high=it.size_low,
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
