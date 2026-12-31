"""Joins whole parts, cuts one with another, or keeps only what they share.

A part that is used on another one is put where the file says first. Its faces and edges
keep their names, unless it stays a part of its own as well. Then there would be two of
each, so those here are called `combine-1/from(peg/top)`.

Open CASCADE can give a wrong solid and say nothing. So the parts are used one after
another, and every result is measured against what the two have in common.
"""

from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass, replace
from math import isfinite
from typing import Literal

from build123d import Compound, Edge, Solid
from nanocct import TopoDS
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Transform

from everydaycad.doubting import WrongResult
from everydaycad.format import from_other
from everydaycad.measure import transformation_of, volume
from everydaycad.naming import (
    NamedSolid,
    adds_up,
    as_face,
    combine,
    does_something,
    has_loose_piece,
)
from everydaycad.placing import DRAWN, Placing
from everydaycad.round_faces import measure_from, same_way_around

type Operation = Literal["join", "cut", "intersect"]


@dataclass(frozen=True)
class Other:
    """A part that is used, and what people call it."""

    name: str
    solid: NamedSolid
    """Where it was drawn."""
    place: Placing


class NotCombined(ValueError):
    """Why it can't be done, in words for a person."""

    def __init__(self, other: int, why: str) -> None:
        super().__init__(why)
        self.other = other
        """Which of the others it is about, counted from 0."""


def put(solid: NamedSolid, place: Placing) -> NamedSolid:
    """A solid somewhere else, or its mirror image. It shares nothing with the old one,
    as two copies of one solid can't always be told apart where they meet."""
    where = transformation_of(place)
    work = BRepBuilderAPI_Transform(solid.raw.wrapped, where, True)
    if place.flipped:
        moved = _to_fit(solid, work)
    else:
        moved = _changed(solid, work.Shape(), work.ModifiedShape)
    return replace(moved, frames=solid.frames.moved(place))


def ready_to_mirror(solid: NamedSolid) -> NamedSolid:
    """The same solid, so that its round faces can become one with those of an image."""
    where = transformation_of(DRAWN)
    return _to_fit(solid, BRepBuilderAPI_Transform(solid.raw.wrapped, where, True))


def _to_fit(solid: NamedSolid, work: BRepBuilderAPI_Transform) -> NamedSolid:
    same_way = same_way_around(work.Shape())

    def there(old: TopoDS.TopoDS_Shape) -> TopoDS.TopoDS_Shape:
        return same_way.ModifiedShape(work.ModifiedShape(old))

    for face in solid.raw_names:
        measure_from(TopoDS.Face(there(face.wrapped)), face.wrapped)
    return _changed(solid, same_way.ModifiedShape(work.Shape()), there)


def _changed(
    solid: NamedSolid,
    shape: TopoDS.TopoDS_Shape,
    there: Callable[[TopoDS.TopoDS_Shape], TopoDS.TopoDS_Shape],
) -> NamedSolid:
    """The solid that this shape is now. `there` finds what became of a piece of it."""

    def edge(old: Edge) -> Edge:
        return Edge(TopoDS.Edge(there(old.wrapped)))

    is_one = isinstance(solid.raw, Solid)
    return NamedSolid(
        Solid(TopoDS.Solid(shape)) if is_one else Compound(TopoDS.Compound(shape)),
        {
            as_face(there(face.wrapped)): [*names]
            for face, names in solid.raw_names.items()
        },
        solid.steps,
        {edge(old): [*names] for old, names in solid.raw_edges.items()},
        tuple(map(edge, solid.kept)),
        solid.frames,
    )


def called_from(solid: NamedSolid, step: str, left_out: Collection[str]) -> NamedSolid:
    """The same solid with the names that this step gives a copy. `left_out` are those
    that people gave, as they can change."""

    def names[T](things: dict[T, list[str]]) -> dict[T, list[str]]:
        return {
            thing: [from_other(step, it) for it in own if it not in left_out]
            for thing, own in things.items()
        }

    frames = solid.frames.by_step(solid.steps)
    return replace(
        solid,
        raw_names=names(solid.raw_names),
        raw_edges=names(solid.raw_edges),
        steps=(step,),
        frames=frames.renamed(step, lambda it: f"{step}/from({it}"),
    )


def combine_parts(
    operation: Operation,
    part: NamedSolid,
    others: Sequence[Other],
    *,
    keep_lines: bool = False,
    keep_going: Callable[[], None] = lambda: None,
) -> NamedSolid:
    """Use these on a part, in order. Raises `NotCombined`."""
    now = part
    for number, other in enumerate(others):
        keep_going()
        try:
            now = _use(operation, now, other, part, keep_lines=keep_lines)
        except NotCombined as error:
            raise NotCombined(number, str(error)) from error
        except WrongResult as error:
            message = (
                f"Open CASCADE can't work out where {other.name} meets the part. If "
            )
            message += (
                "one of them has slanted sides, change their taper, widths or size "
            )
            raise NotCombined(number, f"{message}a little.") from error
        except RuntimeError as error:  # Open CASCADE's
            raise NotCombined(number, _unsure(other)) from error
    if operation == "intersect":
        solids = [put(it.solid, it.place) for it in others]
        if not any(does_something(operation, part, [it]) for it in solids):
            names = " and ".join(it.name for it in others)
            message = f"The part is all inside {names}, so this changes nothing."
            raise NotCombined(0, message)
    # Only now, as one can touch the part by way of a later one.
    if operation == "join" and has_loose_piece(now, part):
        loose = [_is_loose(now, other) for other in others]
        number = loose.index(True) if any(loose) else 0
        message = (
            f"Some of {others[number].name} doesn't touch the part, or only at an edge "
            "or a corner, so it can't be joined to it. Move it first."
        )
        raise NotCombined(number, message)
    return now


def _use(
    operation: Operation,
    part: NamedSolid,
    other: Other,
    first: NamedSolid,
    *,
    keep_lines: bool,
) -> NamedSolid:
    """`first` is the part before any of them. What another one did already isn't
    nothing."""
    solid = put(other.solid, other.place)
    solid = replace(solid, frames=solid.frames.by_step(solid.steps))
    changed = combine(
        operation, part, [solid], keep_lines=keep_lines and operation == "join"
    )
    if changed is None:
        if operation == "intersect":
            message = f"The part and {other.name} share nothing, so nothing is left."
            raise NotCombined(0, message)
        if not adds_up(operation, part, [solid], None):
            raise NotCombined(0, _unsure(other))
        raise NotCombined(0, f"{other.name} cuts the whole part away.")
    if not _is_sound(changed) or not adds_up(operation, part, [solid], changed):
        raise NotCombined(0, _unsure(other))
    if operation != "intersect" and not does_something(operation, first, [solid]):
        message = {
            "join": f"{other.name} is all inside the part, so joining it changes "
            "nothing.",
            "cut": f"{other.name} doesn't reach into the part, so there is nothing to "
            "cut.",
        }
        raise NotCombined(0, message[operation])
    return changed


def _is_sound(solid: NamedSolid) -> bool:
    size = volume(solid.raw)
    return solid.raw.is_valid and isfinite(size) and size > 0


def _is_loose(joined: NamedSolid, other: Other) -> bool:
    """Whether a piece of the whole has faces of this part alone."""
    own = {name for names in other.solid.raw_names.values() for name in names}
    return any(
        all(own.issuperset(joined.raw_names[face]) for face in piece.faces())
        for piece in joined.raw.solids()
    )


def _unsure(other: Other) -> str:
    return (
        f"Open CASCADE can't work out where {other.name} meets the part. Move or "
        "resize one of them a little, so that round faces don't just touch."
    )
