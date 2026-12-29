"""Which ways to move a joint leaves free, and which kind that makes it.

The directions here are x, y and z of the joint's places. A kind with a name is always
the same way round to the solver: it turns around z. `z_is` and `x_is` of the joint say
which directions of its places those are, so a hinge can also go around x.

The page has the same in `web/src/joint/freeing.ts`.
"""

from collections.abc import Collection
from typing import Literal, NamedTuple, cast

from everydaycad.format_types import (
    CustomJoint,
    Joint,
    JointPlace,
    Relationship,
    Revolute,
    Size,
)

type Way = Literal["x", "y", "z"]
type Turns = Way | Literal["free"] | None
"""The direction that it turns around, every way, or not at all."""

WAYS: tuple[Way, ...] = ("x", "y", "z")
FREE: dict[str, tuple[str, Turns]] = {
    "rigid": ("", None),
    "revolute": ("", "z"),
    "slider": ("z", None),
    "cylindrical": ("z", "z"),
    "pin-slot": ("x", "z"),
    "planar": ("xy", "z"),
    "ball": ("", "free"),
}
"""What each kind with a name slides along, and what it turns around."""


class Named(NamedTuple):
    kind: str
    z_is: Way = "z"
    x_is: Way = "x"


def named(slides: Collection[str], turns: Turns) -> Named | None:
    """The kind that leaves just this free, if that has a name."""
    along = tuple(way for way in WAYS if way in slides)
    if turns == "free":
        return None if along else Named("ball")
    if turns is None:
        if not along:
            return Named("rigid")
        return Named("slider", along[0]) if len(along) == 1 else None
    if not along:
        return Named("revolute", turns)
    if along == (turns,):
        return Named("cylindrical", turns)
    if len(along) == 1:
        return Named("pin-slot", turns, along[0])
    if len(along) == 2 and turns not in along:
        return Named("planar", turns)
    return None


def is_all_free(slides: Collection[str], turns: Turns) -> bool:
    return turns == "free" and set(slides) == {*WAYS}


def free_in(joint: Joint) -> tuple[tuple[Way, ...], Turns]:
    """What a joint slides along and turns around, in the directions of its places."""
    if isinstance(joint, CustomJoint):
        return tuple(
            way for way in WAYS if way in (joint.slides or ())
        ), joint.turns_around
    if isinstance(joint, Relationship):
        raise TypeError("A relationship has no directions.")
    slides, turns = FREE[joint.kind]
    called = dict(zip(WAYS, axes_of(joint), strict=True))
    along = {called[cast(Way, way)] for way in slides}
    around = called[turns] if turns in WAYS else turns
    return tuple(way for way in WAYS if way in along), around


def turned_over(place: JointPlace, turns: Turns) -> JointPlace:
    """The same spot, facing the opposite way. What it turns around has to point the
    other way too, so x only stays if that isn't x."""
    x, y, z = place.offset or (0, 0, 0)
    if turns == "x":
        turn = place.turn
        turn = f"({turn}) + 180" if isinstance(turn, str) else (turn + 180) % 360
        fields = {"turn": turn, "offset": (opposite(x), opposite(y), z)}
    else:
        fields = {
            "reverse": not place.reverse,
            "turn": 180.0 if place.turn == 180 else opposite(place.turn),
            "offset": (x, opposite(y), opposite(z)),
        }
    if place.offset is None:
        del fields["offset"]
    return place.model_copy(update=fields)


def half_round(place: JointPlace, turns: Turns) -> JointPlace:
    """The same spot, half a turn further around x or y, so that z faces the opposite
    way. Its line stays, so this only says where 0 is."""
    if turns not in {"x", "y"}:
        return place
    place = turned_over(place, None)
    return place if turns == "x" else turned_over(place, "x")


def opposite(size: Size) -> Size:
    return f"-({size})" if isinstance(size, str) else -size + 0


def axes_of(joint: Joint) -> tuple[Way, Way, Way]:
    """Which directions of its places x, y and z of the joint are. y can be the opposite
    one, as the three always go by the right-hand rule."""
    z: Way = "z"
    x: Way | None = None
    if isinstance(joint, CustomJoint):
        z = joint.turns_around if joint.turns_around in WAYS else "z"
    elif not isinstance(joint, Relationship):
        z = joint.z_is
        if not isinstance(joint, Revolute) and joint.kind == "pin-slot":
            x = joint.x_is
    if x is None or x == z:
        x = WAYS[(WAYS.index(z) + 1) % 3]
    [y] = {*WAYS} - {x, z}
    return x, y, z
