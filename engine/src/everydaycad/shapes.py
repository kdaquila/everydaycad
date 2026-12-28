"""Finds the faces, edges and corners of a part, and gives each one a lasting name.

- A face is named by the step that made it: `plate/top`.
- An edge is named by the two faces it lies between: `plate/l1 & plate/top`. An edge
  that a sketch point made, between two sides of an extrude, is named after that point:
  `plate/p2`.
- A corner is named by all the faces that meet there: `plate/l1 & plate/l2 & plate/top`.
- When a name fits several things, because a step split one, each is told apart by what
  else it touches: `plate/top[near plate/l4]`.

A name is only ever looked up by what it says, and holds as long as that is true for
exactly one thing. Otherwise it is refused, never guessed.
"""

import re
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence, Set
from dataclasses import dataclass
from functools import partial
from typing import Any

from build123d import Edge, Face, Vertex

from everydaycad.format import NotFound
from everydaycad.naming import NamedSolid

AND = " & "

MOST_LISTED = 10  # names in one message. An imported part can have hundreds.


class NameLost(NotFound):
    """A name that doesn't fit exactly one face, edge or corner."""


@dataclass(frozen=True)
class Found[T: (Face, Edge, Vertex)]:
    """One face, edge or corner of a part."""

    shape: T
    name: str
    """Different from every other of its kind in the part."""
    lasting: bool
    """Whether the name can be looked up again. It can't if nothing tells the pieces of
    something apart. They are then only counted, as in `plate/top (2 of 3)`."""
    faces: list[int]
    """The face itself, or each face that meets there, as places in `Shapes.faces`."""
    beside: list[int]
    """The faces next to it, in the same way."""
    points: list[str]
    """For an edge, the names it has from the sketch points that made it."""
    fits: Callable[[str], bool]
    """Whether a name is true for it. The page follows the same rule in `fits.ts`."""


@dataclass(frozen=True)
class Shapes:
    """Everything on the outside of a part that has a name."""

    faces: list[Found[Face]]
    edges: list[Found[Edge]]
    """Without the seam where a round face closes on itself."""
    corners: list[Found[Vertex]]
    """Where edges end. The start of a full circle isn't one."""


def find_shapes(solid: NamedSolid) -> Shapes:
    names = {face: tuple(names) for face, names in solid.names.items()}
    beside: dict[Edge, list[Face]] = {}
    for face in names:
        for edge in set(face.edges()):
            beside.setdefault(edge, []).append(face)
    # In the part's own order, so that the same file always gives the same list.
    edges = {
        edge: beside[edge]
        for edge in solid.shape.edges()
        if len(beside.get(edge, [])) == 2
    }

    next_to: dict[Face, set[Face]] = {face: set() for face in names}
    around: dict[Vertex, set[Face]] = {}
    ends: dict[Edge, list[Vertex]] = {}
    for edge, (a, b) in edges.items():
        next_to[a].add(b)
        next_to[b].add(a)
        ends[edge] = list(dict.fromkeys(edge.vertices()))
        if len(ends[edge]) == 2:
            for vertex in ends[edge]:
                around.setdefault(vertex, set()).update((a, b))
    onward: dict[Vertex, set[Face]] = {vertex: set() for vertex in around}
    for vertices in ends.values():
        if len(vertices) == 2:
            a, b = vertices
            onward[a] |= around[b]
            onward[b] |= around[a]

    def named[T: (Face, Edge, Vertex)](
        shape: T, faces: Iterable[Face], beside: Set[Face], points: list[str]
    ) -> _Unnamed[T]:
        ordered = sorted(
            faces, key=lambda face: ([*map(solid.age, names[face])], places[face])
        )
        return _Unnamed(shape, ordered, beside - set(ordered), points)

    def at_ends(edge: Edge) -> set[Face]:
        return {face for vertex in ends[edge] for face in around.get(vertex, ())}

    places = {face: place for place, face in enumerate(names)}
    namer = _Namer(solid, names)
    points = solid.edge_names
    return Shapes(
        namer.name([named(face, [face], next_to[face], []) for face in names]),
        namer.name(
            [
                named(edge, sides, at_ends(edge), points.get(edge, []))
                for edge, sides in edges.items()
            ]
        ),
        namer.name([named(v, faces, onward[v], []) for v, faces in around.items()]),
    )


@dataclass(frozen=True)
class _Unnamed[T: (Face, Edge, Vertex)]:
    shape: T
    faces: list[Face]
    beside: Set[Face]
    points: list[str]


class _Namer:
    def __init__(
        self, solid: NamedSolid, names: Mapping[Face, tuple[str, ...]]
    ) -> None:
        self._age = solid.age
        self._names = names
        self._places = {face: place for place, face in enumerate(names)}

    def name[T: (Face, Edge, Vertex)](
        self, things: list[_Unnamed[T]]
    ) -> list[Found[T]]:
        """Names each thing so that nothing else in the list fits what it is called."""
        # Which things have a face with this name. Trying each name on each thing would
        # take too long.
        having: dict[str, set[int]] = {}
        for index, thing in enumerate(things):
            for face in thing.faces:
                for name in self._names[face]:
                    having.setdefault(name, set()).add(index)
            for name in thing.points:
                having.setdefault(name, set()).add(index)

        found: list[Found[T]] = []
        for index, thing in enumerate(things):
            # The oldest name of each face is the one to go by.
            oldest = [next(iter(self._names[face]), "?") for face in thing.faces]
            base = thing.points[0] if thing.points else AND.join(oldest)
            # Everything the name would fit, whatever that itself is called.
            alike = set.intersection(
                *(having.get(name, set()) for name in base.split(AND))
            )
            group = sorted(i for i in alike if self._fits(things[i], base)) or [index]
            others = [self._beside(things[i]) for i in group if i != index]
            near = _tell_apart(sorted(self._beside(thing), key=self._age), others)
            lasting = near is not None and "?" not in oldest
            if not lasting:
                name = f"{base} ({group.index(index) + 1} of {len(group)})"
            else:
                name = f"{base}[near {', '.join(near)}]" if near else base
            found.append(
                Found(
                    thing.shape,
                    name,
                    lasting,
                    [self._places[face] for face in thing.faces],
                    sorted(self._places[face] for face in thing.beside),
                    thing.points,
                    partial(self._fits, thing),
                )
            )
        return found

    def _beside(self, thing: _Unnamed[Any]) -> set[str]:
        return {name for face in thing.beside for name in self._names[face]}

    def _fits(self, thing: _Unnamed[Any], name: str) -> bool:
        base, near = _split(name)
        if near and not self._beside(thing) >= near:
            return False
        if base in thing.points:
            return True
        meeting = base.split(AND)
        faces = [self._names[face] for face in thing.faces]
        return (
            len(meeting) == len(faces)
            and all(any(name in face for face in faces) for name in meeting)
            and all(any(name in face for name in meeting) for face in faces)
        )


def _tell_apart(beside: list[str], others: list[set[str]]) -> list[str] | None:
    """The fewest of these that no single one of the others is next to as well."""
    near: list[str] = []
    while others:
        best = min(
            beside, key=lambda name: sum(name in one for one in others), default=None
        )
        left = [one for one in others if best in one]
        if best is None or len(left) == len(others):
            return None
        near.append(best)
        others = left
    return near


def _split(name: str) -> tuple[str, set[str]]:
    """`plate/top[near plate/l4]` is `plate/top`, near `plate/l4`."""
    match = re.fullmatch(r"(.+)\[near (.+)\]", name)
    return (match[1], set(match[2].split(", "))) if match else (name, set())


def find[T: (Face, Edge, Vertex)](
    what: str, name: str, things: Sequence[Found[T]]
) -> int:
    """Where in the list the one thing with this name is. Never a guess."""
    fitting = [index for index, thing in enumerate(things) if thing.fits(name)]
    if len(fitting) == 1:
        return fitting[0]
    if fitting:
        plural = {"face": "faces", "edge": "edges", "corner": "corners"}[what]
        if not any(things[index].lasting for index in fitting):
            message = f'"{name}" is now {len(fitting)} {plural}, and nothing tells them'
            raise NameLost(f"{message} apart. Use another {what}.")
        names = ", ".join(sorted(things[index].name for index in fitting))
        raise NameLost(f'"{name}" is now {len(fitting)} {plural}: {names}. Pick one.')
    raise _missing(what, name, [thing.name for thing in things])


def find_face(name: str, solids: Iterable[NamedSolid]) -> Face:
    """The one face with this name in any of these parts. Never a guess."""
    solids = list(solids)
    base, near = _split(name)
    fitting = [
        [face for face, names in solid.names.items() if base in names]
        for solid in solids
    ]
    flat = [face for faces in fitting for face in faces]
    if len(flat) == 1 and not near:
        return flat[0]
    if flat:  # Only now is it worth finding out what touches what.
        owners = [s for s, faces in zip(solids, fitting, strict=True) if faces]
        every = [face for solid in owners for face in find_shapes(solid).faces]
        return every[find("face", name, every)].shape
    raise _missing("face", name, _names(solids))


def find_edge(
    name: str, solids: Iterable[NamedSolid]
) -> tuple[Edge, list[Found[Face]]]:
    """The one edge with this name in any of these parts, and the two faces that meet
    there. Never a guess."""
    meeting = _split(name)[0].split(AND)
    every: list[Found[Edge]] = []
    faces: list[list[Found[Face]]] = []
    for solid in solids:
        known = {
            each
            for names in (*solid.names.values(), *solid.edge_names.values())
            for each in names
        }
        if known.issuperset(
            meeting
        ):  # Only then is it worth finding what touches what.
            shapes = find_shapes(solid)
            every += shapes.edges
            faces += [[shapes.faces[at] for at in e.faces] for e in shapes.edges]
    index = find("edge", name, every)
    return every[index].shape, faces[index]


def find_corner(name: str, solids: Iterable[NamedSolid]) -> Vertex:
    """The one corner with this name in any of these parts. Never a guess."""
    meeting = _split(name)[0].split(AND)
    every: list[Found[Vertex]] = []
    for solid in solids:
        if {each for names in solid.names.values() for each in names}.issuperset(
            meeting
        ):
            every += find_shapes(solid).corners
    return every[find("corner", name, every)].shape


def _names(solids: Iterable[NamedSolid]) -> Iterator[str]:
    for solid in solids:
        for names in solid.names.values():
            yield from names


def and_more(names: Sequence[str], most: int = MOST_LISTED) -> str:
    more = f" and {len(names) - most} more" if names[most:] else ""
    return ", ".join(names[:most]) + more


def _missing(what: str, name: str, there: Iterable[str]) -> NameLost:
    every = sorted(set(there))
    step = name.partition("/")[0] + "/"
    others = [other for other in every if other.startswith(step)] or every
    if others[MOST_LISTED:]:  # Those that have the most in common with it.
        words = set(name.split())
        others = sorted(others, key=lambda it: -len(words.intersection(it.split())))
    hint = f"There is {and_more(others)}." if others else "Pick another."
    return NameLost(f'There is no {what} "{name}" at this point. {hint}')
