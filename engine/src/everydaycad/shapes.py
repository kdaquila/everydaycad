"""Finds the faces, edges and corners of a part, and gives each one a lasting name.

- A face is named by the step that made it: `plate/top`.
- An edge is named by the two faces it lies between: `plate/l1 & plate/top`. Where two
  sides of the same extrude meet, it is named after their sketch point: `plate/p2`.
- A corner is named by all the faces that meet there: `plate/l1 & plate/l2 & plate/top`.
- When a name fits several things, because a step split one, each is told apart by what
  else it touches: `plate/top[near plate/l4]`.

A name is only ever looked up by what it says. If it doesn't fit exactly one thing, it
is refused, never guessed.
"""

import re
from collections.abc import Iterable, Iterator, Sequence, Set
from dataclasses import dataclass

from build123d import Edge, Face, Vertex

from everydaycad.naming import NamedSolid

AND = " & "


class NameLost(ValueError):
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
    faces: tuple[tuple[str, ...], ...]
    """The names of the face itself, or of each face that meets there."""
    touches: Set[str]
    """The names of the faces next to it."""
    point: str | None = None
    """The sketch point that made this edge."""

    def fits(self, name: str) -> bool:
        base, near = _split(name)
        if not self.touches >= near:
            return False
        if base == self.point:
            return True
        meeting = base.split(AND)
        return (
            len(meeting) == len(self.faces)
            and all(any(name in face for face in self.faces) for name in meeting)
            and all(any(name in face for name in meeting) for face in self.faces)
        )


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
    ends: dict[Edge, set[Vertex]] = {}
    for edge, (a, b) in edges.items():
        next_to[a].add(b)
        next_to[b].add(a)
        ends[edge] = set(edge.vertices())
        if len(ends[edge]) == 2:
            for vertex in ends[edge]:
                around.setdefault(vertex, set()).update((a, b))
    onward: dict[Vertex, set[Face]] = {vertex: set() for vertex in around}
    for vertices in ends.values():
        if len(vertices) == 2:
            a, b = vertices
            onward[a] |= around[b]
            onward[b] |= around[a]

    def named(faces: Iterable[Face]) -> tuple[tuple[str, ...], ...]:
        return tuple(
            sorted((names[face] for face in faces), key=lambda n: [*map(solid.age, n)])
        )

    def every(faces: Set[Face]) -> set[str]:
        return {name for face in faces for name in names[face]}

    def point(faces: Sequence[Face]) -> str | None:
        a, b = (names[face] for face in faces)
        pairs = (frozenset((x, y)) for x in a for y in b)
        return next(
            (solid.points[pair] for pair in pairs if pair in solid.points), None
        )

    return Shapes(
        _name(solid, [(f, named([f]), every(next_to[f]), None) for f in names]),
        _name(
            solid,
            [
                (
                    edge,
                    named(sides),
                    every(
                        {f for v in ends[edge] for f in around.get(v, set())}
                        - set(sides)
                    ),
                    point(sides),
                )
                for edge, sides in edges.items()
            ],
        ),
        _name(
            solid,
            [(v, named(f), every(onward[v] - f), None) for v, f in around.items()],
        ),
    )


type _Unnamed[T: (Face, Edge, Vertex)] = tuple[
    T, tuple[tuple[str, ...], ...], set[str], str | None
]


def _name[T: (Face, Edge, Vertex)](
    solid: NamedSolid, things: list[_Unnamed[T]]
) -> list[Found[T]]:
    # The oldest name of each face is the one to go by.
    bases = [
        point or AND.join(names[0] if names else "?" for names in faces)
        for _, faces, _, point in things
    ]
    alike: dict[str, list[int]] = {}
    for index, base in enumerate(bases):
        alike.setdefault(base, []).append(index)

    found: list[Found[T]] = []
    for index, (shape, faces, touches, point) in enumerate(things):
        base = bases[index]
        group = alike[base]
        others = [things[other][2] for other in group if other != index]
        near = _tell_apart(sorted(touches, key=solid.age), others)
        lasting = near is not None and all(faces)
        if not lasting:
            name = f"{base} ({group.index(index) + 1} of {len(group)})"
        else:
            name = f"{base}[near {', '.join(near)}]" if near else base
        found.append(Found(shape, name, lasting, faces, touches, point))
    return found


def _tell_apart(touches: list[str], others: list[set[str]]) -> list[str] | None:
    """The fewest of these that no single one of the others touches too."""
    near: list[str] = []
    while others:
        best = min(
            touches, key=lambda name: sum(name in one for one in others), default=None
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


def _names(solids: Iterable[NamedSolid]) -> Iterator[str]:
    for solid in solids:
        for names in solid.names.values():
            yield from names


def _missing(what: str, name: str, there: Iterable[str]) -> NameLost:
    every = sorted(set(there))
    step = name.partition("/")[0] + "/"
    others = [other for other in every if other.startswith(step)] or every
    hint = f"There is {', '.join(others)}." if others else "Pick another."
    return NameLost(f'There is no {what} "{name}" at this point. {hint}')
