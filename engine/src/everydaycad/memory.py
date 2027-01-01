"""Remembers what steps made, so that a rebuild only does what changed.

Nothing here is ever marked as out of date. Each result is stored under a key made from
everything it was worked out from: the step as it is in the file, what its variables
come to, where its sketch lies, and the key of the part before it. A change to any of
those gives another key, which isn't here yet. So a result can be missing, but never
old.
"""

from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, field, fields
from hashlib import sha256
from typing import TYPE_CHECKING

from build123d import Axis, Edge, Face, Plane, Vector

from everydaycad.areas import FlatSketch
from everydaycad.naming import NamedSolid
from everydaycad.outside import Fixed
from everydaycad.places import SketchPlace

if TYPE_CHECKING:
    from everydaycad.assembling import Solved
    from everydaycad.loft import MeetingLine
    from everydaycad.threads import Round

FACES = 60_000
"""How many faces all the solids can have together, counting those of each step."""

type Key = bytes
type Plain = str | bytes | int | float | tuple[Plain, ...] | None


def key_of(*things: Plain) -> Key:
    # `repr` tells 0.0 from -0.0, 1 from 1.0, and every two numbers apart.
    return sha256(repr(things).encode()).digest()


def plane_key(plane: Plane) -> Plain:
    ways = (plane.origin, plane.x_dir, plane.y_dir, plane.z_dir)
    return tuple((way.X, way.Y, way.Z) for way in ways)


def axis_key(axis: Axis) -> Plain:
    return tuple((it.X, it.Y, it.Z) for it in (axis.position, axis.direction))


class Shelf[T]:
    """Holds results up to a limit. What wasn't used for the longest goes first."""

    def __init__(self, limit: int, size: Callable[[T], int] = lambda _: 1) -> None:
        self._limit = limit
        self._size = size
        self._things = OrderedDict[Key, tuple[T, int]]()
        self.used = 0

    def get(self, key: Key) -> T | None:
        if key not in self._things:
            return None
        self._things.move_to_end(key)
        return self._things[key][0]

    def put(self, key: Key, thing: T) -> None:
        self.used -= self._things.pop(key, (thing, 0))[1]
        size = self._size(thing)
        self._things[key] = thing, size
        self.used += size
        while self.used > self._limit and len(self._things) > 1:
            _, (_, less) = self._things.popitem(last=False)
            self.used -= less

    def __contains__(self, key: Key) -> bool:
        return key in self._things

    def __len__(self) -> int:
        return len(self._things)


@dataclass(frozen=True)
class Refused:
    """A step or sketch that can't be built, with the reason in plain words."""

    why: str
    field: str = ""
    """The one that needs something else picked, if one does, such as `areas`. The
    problem is listed there then."""
    wrong: "tuple[Wrong, ...]" = ()
    """For a step that can have several such fields. `why` is empty then."""


@dataclass(frozen=True)
class Wrong:
    """One field of a step that has to change."""

    field: str
    why: str
    lost: str = ""
    """The name in it, if that can't be found."""
    about: str = ""
    """The field that is to blame, if another one is the way out."""


@dataclass(frozen=True)
class Candidates:
    """What there is on a part to pick from, when a name is lost."""

    faces: list[tuple[str, list[str]]]
    """The flat ones: the name of each, and all the names it has."""
    edges: list[str]
    """The straight ones."""
    round_faces: list[tuple[str, list[str]]]
    """Those that are part of a cylinder, in the same way."""
    other_faces: list[tuple[str, list[str]]]
    """Those that are neither."""
    round_edges: list[str]
    other_edges: list[str]
    """Those that are neither straight nor part of a circle."""
    corners: list[str]

    def __len__(self) -> int:
        return 1 + sum(len(getattr(self, each.name)) for each in fields(self))


def _count(place: SketchPlace) -> int:
    # Up to 65 points for each edge, in a seventh of the space that a `Spot` takes.
    return 1 + 10 * (place.around.size if place.around else 0)


def _count_flat(flat: FlatSketch | Refused) -> int:
    if isinstance(flat, Refused):
        return 1
    # Its areas are found later, and take several times as much as its points.
    return 1 + len(flat.solved.points) + 8 * len(flat.source.shapes)


@dataclass
class Memory:
    """What one process remembers. Each limit is far above what a big file needs."""

    solids: Shelf[NamedSolid] = field(
        default_factory=lambda: Shelf(FACES, lambda solid: len(solid.raw_names))
    )
    """Every part as it was after each step."""
    made: Shelf[Refused | None] = field(default_factory=lambda: Shelf(200_000))
    """Whether each of those steps could be built. This is small, so it stays when the
    solid has to go, and the steps after it still don't have to be redone."""
    blends: Shelf[tuple[tuple[str, ...], bool]] = field(
        default_factory=lambda: Shelf(200_000)
    )
    """For fillets: which steps before it one has made again with its own, and whether
    it left a corner that isn't smooth. Only those where there is something to say."""
    flat: Shelf[FlatSketch | Refused] = field(
        default_factory=lambda: Shelf(300_000, _count_flat)
    )
    """Each sketch as it was solved, with its areas."""
    places: Shelf[SketchPlace] = field(default_factory=lambda: Shelf(500_000, _count))
    """Where sketches on faces lie."""
    bases: Shelf[Plane] = field(default_factory=lambda: Shelf(100_000))
    """What planes on faces and edges are measured from."""
    targets: Shelf[Face] = field(default_factory=lambda: Shelf(20_000))
    """The faces that extrudes go up to."""
    edges: Shelf[Edge] = field(default_factory=lambda: Shelf(20_000))
    """Those that sweeps go along."""
    ways: Shelf[tuple[Plane | Axis, float]] = field(
        default_factory=lambda: Shelf(100_000)
    )
    """What a face or edge is to the steps that measure from it: a plane if it is flat,
    or else a line, with the radius around it."""
    rounds: "Shelf[Round | Refused]" = field(default_factory=lambda: Shelf(50_000))
    """Where round faces are that threads go on."""
    starts: Shelf[bool] = field(default_factory=lambda: Shelf(50_000))
    """At which end of those the threads start."""
    spots: Shelf[Vector] = field(default_factory=lambda: Shelf(100_000))
    """Where corners, middles and centers are."""
    outside: Shelf[Fixed] = field(default_factory=lambda: Shelf(200_000))
    """Where edges that a sketch is tied to are in it."""
    candidates: Shelf[Candidates] = field(default_factory=lambda: Shelf(400_000, len))
    assembled: "Shelf[Solved]" = field(default_factory=lambda: Shelf(2_000))
    """Where joints put the parts that hang together, from where those were."""
    names: Shelf[tuple[str, ...]] = field(default_factory=lambda: Shelf(200_000))
    """Every name in the texts of a step, which can be a variable."""
    meeting: "Shelf[list[MeetingLine]]" = field(
        default_factory=lambda: Shelf(20_000, lambda lines: len(lines) + 1)
    )
    """Which corners meet in each loft."""
    last: dict[Key, NamedSolid] = field(default_factory=dict)
    """The finished parts of the last build. Those are in use anyway, so they stay,
    however big they are."""

    def forget(self) -> None:
        """Start again with nothing."""
        fresh = Memory()
        for each in fields(self):
            setattr(self, each.name, getattr(fresh, each.name))

    def solid(self, key: Key) -> NamedSolid | None:
        return self.last.get(key) or self.solids.get(key)
