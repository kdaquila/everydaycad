"""Finds the faces, edges and corners of a part, and gives each one a lasting name.

- A face is named by the step that made it: `plate/top`.
- An edge is named by the two faces it lies between: `plate/l1 & plate/top`. An edge
  that a sketch point made, between two sides of an extrude, is named after that point:
  `plate/p2`.
- A corner is named by all the faces that meet there: `plate/l1 & plate/l2 & plate/top`.
- When a name fits several things, because a step split one, each is told apart by what
  else it touches: `plate/top[near plate/l4]`.
- What it touches can be a piece as well, and then that says what it touches itself. A
  wide housing cuts the top of a plate in two, and meets both halves. The edge at the
  left half is `plate/top & housing/o1[near plate/top[near plate/l4]]`.
- Edges that touch all the same things are told apart by where they start and end, and
  which way they go: `bar/o1 & bar/top[from cut/l1, to cut/l5, along y]`. See `runs.py`.
- An edge that a seam splits is one edge. What tells it apart has to be true for one of
  its pieces, as it was when each piece had a name.

A name is only ever looked up by what it says, and holds as long as that is true for
exactly one thing. Otherwise it is refused, never guessed.
"""

import re
from collections import Counter
from collections.abc import (
    Callable,
    Collection,
    Iterable,
    Iterator,
    Mapping,
    Sequence,
    Set,
)
from dataclasses import dataclass
from functools import cache, partial
from itertools import product
from typing import Any

from build123d import Edge, Face, Vertex
from nanocct.BRep import BRep_Tool
from nanocct.GeomAPI import GeomAPI_ProjectPointOnSurf
from nanocct.gp import gp_Pnt

from everydaycad.closest import MOST, closest, listing
from everydaycad.format import Age, NotFound, untagged, without_sides
from everydaycad.naming import NamedSolid
from everydaycad.placing import Placing, Triple
from everydaycad.runs import Run, Runs
from everydaycad.told import Told, along, read

AND = " & "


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
    fitting: Callable[[str], list[int]]
    """Which of its pieces a name is true for. The page follows the same rule in
    `fits.ts`."""
    pieces: list[tuple[T, list[int]]]
    """What it is made of, and the faces next to each. Only an edge that seams split has
    more than one."""
    on_seam: bool = False
    """Whether it is a corner that only a seam makes, in the middle of an edge. Those
    are only there for the names in older files."""
    meeting: str = ""
    """The oldest names of its faces."""
    run_as: Callable[[str], Run | None] = lambda _: None
    """For an edge, where it starts and ends with the first of two faces on the left,
    given as in a name, if that is certain. On a copy, it is as on the original."""

    @property
    def run(self) -> Run | None:
        """The same with the first of `faces` on the left."""
        return self.run_as(self.meeting)

    def fits(self, name: str) -> bool:
        return bool(self.fitting(name))


@dataclass(frozen=True)
class Shapes:
    """Everything on the outside of a part that has a name."""

    faces: list[Found[Face]]
    edges: list[Found[Edge]]
    """Without the seam where a round face closes on itself."""
    corners: list[Found[Vertex]]
    """Where edges end, and where a seam splits one. The start of a full circle isn't
    one."""


def find_shapes(solid: NamedSolid, *, by_piece: bool = True) -> Shapes:
    """`by_piece` is whether a name can say near which piece of a face something is."""
    names = _best_first(solid.names)
    edge_names = _best_first(solid.edge_names)
    edges = {edge: faces for edge, faces in solid.beside.items() if len(faces) == 2}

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
    for face, first in solid.first_piece.items():
        next_to[face] = next_to[first]  # Nothing may tell pieces of one side apart.
    onward: dict[Vertex, set[Face]] = {vertex: set() for vertex in around}
    for vertices in ends.values():
        if len(vertices) == 2:
            a, b = vertices
            onward[a] |= around[b]
            onward[b] |= around[a]

    def named[T: (Face, Edge, Vertex)](
        shape: T,
        faces: Iterable[Face],
        pieces: Iterable[tuple[T, Set[Face]]],
        points: list[str],
        *,
        on_seam: bool = False,
        is_shared: bool = True,
        in_pieces: Sequence[Edge] = (),
    ) -> _Unnamed[T]:
        ordered = sorted(
            faces,
            key=lambda face: ([*map(solid.age, solid.names[face])], places[face]),
        )
        own = set(ordered)
        apart = [(piece, beside - own) for piece, beside in pieces]
        run = cache(partial(runs.find, in_pieces, ordered) if in_pieces else _no_run)
        return _Unnamed(shape, ordered, apart, points, on_seam, is_shared, run)

    def at_ends(edge: Edge) -> set[Face]:
        return {face for vertex in ends[edge] for face in around.get(vertex, ())}

    places = {face: place for place, face in enumerate(names)}
    namer = _Namer(solid, names, next_to, by_piece=by_piece)
    runs = Runs(around)

    def of_points(pieces: Sequence[Edge]) -> list[str]:
        found = [name for it in pieces for name in edge_names.get(it, ())]
        if len(found) == len(edge_names.get(pieces[0], ())):
            return found
        return sorted(dict.fromkeys(found), key=solid.age)

    whole = solid.whole_edges
    inside = _inside(pieces for pieces in whole.values() if len(pieces) > 1)
    return Shapes(
        namer.name(
            [named(face, [face], [(face, next_to[face])], []) for face in names]
        ),
        namer.name(
            [
                named(
                    edge,
                    edges[pieces[0]],
                    [(piece, at_ends(piece)) for piece in pieces],
                    of_points(pieces),
                    is_shared=len({(*solid.edge_names.get(it, []),) for it in pieces})
                    == 1,
                    in_pieces=pieces,
                )
                for edge, pieces in whole.items()
            ]
        ),
        namer.name(
            [
                named(v, faces, [(v, onward[v])], [], on_seam=v in inside)
                for v, faces in around.items()
            ]
        ),
    )


def _no_run() -> None:
    return None


def _best_first[T: (Face, Edge)](
    named: Mapping[T, list[str]],
) -> dict[T, tuple[str, ...]]:
    """The names of each thing, with the one to go by first. That is the oldest, as they
    come. But a side of a loft lies between two lines, and has a name from both. If the
    first one makes several sides, and the other only this one, the other is better."""
    count = Counter(name for names in named.values() for name in names)

    def best(names: list[str]) -> tuple[str, ...]:
        if len(names) < 2 or count[names[0]] == 1:
            return tuple(names)
        step, _, item = names[0].partition("/")
        tag = untagged(item)[1]
        for name in names[1:]:
            maker, _, other = name.partition("/")
            its = untagged(other)[1]
            if maker == step and tag and its and its != tag and count[name] == 1:
                return name, *(it for it in names if it != name)
        return tuple(names)

    return {thing: best(names) for thing, names in named.items()}


def _inside(split: Iterable[Sequence[Edge]]) -> set[Vertex]:
    """Where the pieces of an edge meet."""
    count = Counter(
        vertex
        for pieces in split
        for piece in pieces
        for vertex in set(piece.vertices())
    )
    return {vertex for vertex, times in count.items() if times > 1}


@dataclass(frozen=True)
class _Unnamed[T: (Face, Edge, Vertex)]:
    shape: T
    faces: list[Face]
    pieces: list[tuple[T, Set[Face]]]
    points: list[str]
    on_seam: bool
    is_shared: bool
    """Whether all its pieces have the same `points`."""
    run: Callable[[], Run | None]


class _Namer:
    def __init__(
        self,
        solid: NamedSolid,
        names: Mapping[Face, tuple[str, ...]],
        next_to: Mapping[Face, Set[Face]],
        *,
        by_piece: bool,
    ) -> None:
        self._age = solid.age
        self._frame_of = cache(solid.frames.of)
        self._names = names
        self._known_sides: dict[str, str] = {}
        self._places = {face: place for place, face in enumerate(names)}
        self._next_to = next_to
        self._by_piece = by_piece
        self._touching: dict[Face, set[str]] = {}
        self._as_piece: dict[Face, set[str]] = {}
        self._known_around: dict[Face | Edge | Vertex, set[str]] = {}
        self._known_ends: dict[str, dict[tuple[str, str], list[Triple]]] = {}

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
            meeting = AND.join(oldest)
            bases = [*thing.points[:1], meeting][:1]
            if not thing.is_shared:  # What one piece was called doesn't say it all.
                bases = [meeting, *thing.points[:1]]
            ways: list[tuple[str, bool, bool]] = []
            for base in bases:
                # Everything the name would fit, whatever that itself is called.
                alike = set.intersection(
                    *(having.get(name, set()) for name in base.split(AND))
                )
                group = sorted(i for i in alike if self._fits(things[i], base))
                group = group or [index]
                others = [things[i] for i in group if i != index]
                near = self._near(thing, others)
                is_by_seam = near is not None and self._is_by_seam(near, others)
                look = self._by_piece and (near is None or is_by_seam)
                if look and (better := self._near_a_piece(thing, others)):
                    near, is_by_seam = better, False
                if near is not None and "?" not in oldest:
                    told = f"{base}[near {', '.join(near)}]" if near else base
                    ways.append((told, True, is_by_seam))
                else:
                    count = f"({group.index(index) + 1} of {len(group)})"
                    ways.append((f"{base} {count}", False, False))
            best = next((way for way in ways if way[1]), ways[0])
            name, lasting, is_by_seam = best
            look = self._by_piece and (is_by_seam or not lasting)
            if look and (by_ends := self._by_ends(thing, meeting, things, having)):
                name, lasting = str(by_ends), True
            found.append(
                Found(
                    thing.shape,
                    name,
                    lasting,
                    [self._places[face] for face in thing.faces],
                    self._at({face for _, beside in thing.pieces for face in beside}),
                    thing.points,
                    partial(self._fits, thing),
                    [(piece, self._at(beside)) for piece, beside in thing.pieces],
                    thing.on_seam,
                    meeting,
                    partial(self._run_as, thing),
                )
            )
        return found

    def _by_ends(
        self,
        thing: _Unnamed[Any],
        meeting: str,
        things: Sequence[_Unnamed[Any]],
        having: Mapping[str, Set[int]],
    ) -> Told | None:
        """Where it starts and ends, if no other edge between the same faces has the
        same start and end. One that goes back between them has to go another way as
        well. Otherwise it would fit as soon as the two change places."""
        if "?" in meeting.split(AND) or not (run := self._run_as(thing, meeting)):
            return None
        if meeting not in self._known_ends:  # A coil has hundreds that are alike.
            alike = set.intersection(*(set(having[it]) for it in meeting.split(AND)))
            known: dict[tuple[str, str], list[Triple]] = {}
            for index in alike:
                if its := self._run_as(things[index], meeting):
                    for pair in product(*its.ends(self._names)):
                        known.setdefault(pair, []).append(its.way)
            self._known_ends[meeting] = known
        known = self._known_ends[meeting]
        starts, ends = (sorted(it, key=self._age) for it in run.ends(self._names))
        for start, end in product(starts, ends):
            told = Told(meeting, start, end, along(run.way))
            if len(known[start, end]) > 1:
                continue
            if any(told.is_way(way) for way in known.get((end, start), [])):
                continue
            # An imported face can have a name that would be read in another way.
            if read(str(told)) == told:
                return told
        return None

    def _run_as(self, thing: _Unnamed[Any], base: str) -> Run | None:
        """Where it starts and ends, with the first face of this name on the left. On a
        copy, it is as on the original."""
        run = _run_as(thing.run(), base, [self._names[it] for it in thing.faces])
        if run is None or (place := self._frame_of(base)) is None:
            return None
        return run.before(place)

    def _near(
        self, thing: _Unnamed[Any], others: list[_Unnamed[Any]]
    ) -> list[str] | None:
        """What one of its pieces touches, and no piece of the others does."""
        beside = [near for other in others for near in self._beside(other)]
        ways = [
            _tell_apart(sorted(near, key=self._age), beside)
            for near in self._beside(thing)
        ]
        return min((way for way in ways if way is not None), key=len, default=None)

    def _is_by_seam(self, near: list[str], others: list[_Unnamed[Any]]) -> bool:
        """Whether only a seam that splits one of the others makes this tell them apart.
        It could come to mean that one, if the seam comes out elsewhere."""
        whole = [set[str]().union(*self._beside(other)) for other in others]
        return any(one.issuperset(near) for one in whole)

    def _near_a_piece(
        self, thing: _Unnamed[Any], others: list[_Unnamed[Any]]
    ) -> list[str] | None:
        """The same with pieces of faces: `plate/top[near plate/l4]`. Those that it lies
        on come first, as they are the nearest."""
        around = [self._all_around(other) for other in others]
        # A coil has hundreds of faces that are all alike, so this has to be quick.
        if any(one >= self._all_around(thing) for one in around):
            return None
        useless = set[str]().union(*around[:1]).intersection(*around)
        ways = [
            _tell_apart(self._in_order(self._around(thing, at), useless), around)
            for at in range(len(thing.pieces))
        ]
        return min((way for way in ways if way is not None), key=len, default=None)

    def _all_around(self, thing: _Unnamed[Any]) -> set[str]:
        """The same for all of its pieces together."""
        if thing.shape not in self._known_around:
            pieces = range(len(thing.pieces))
            every = {
                it for at in pieces for its in self._around(thing, at) for it in its
            }
            self._known_around[thing.shape] = every
        return self._known_around[thing.shape]

    def _around(self, thing: _Unnamed[Any], at: int) -> tuple[set[str], set[str]]:
        """What `_is_near` is true for, with each single thing that a face touches:
        pieces that it lies on, and others."""
        own = {name for face in thing.faces for name in self._names[face]}
        found = {it for face in thing.faces for it in self._pieces_of(face)}
        others = {it for face in thing.pieces[at][1] for it in self._pieces_of(face)}
        return found, {it for it in others if _split(it)[0] not in own}

    def _in_order(self, around: Iterable[set[str]], useless: Set[str]) -> list[str]:
        return [
            it
            for pieces in around
            for it in sorted(pieces - useless, key=self._age_of_piece)
        ]

    def _is_near(self, thing: _Unnamed[Any], at: int, piece: str) -> bool:
        """Whether one piece of a thing is near this piece of a face. If that is of a
        face that the thing lies on, it has to lie on that very piece. Where two pieces
        only just touch, it can touch the other one as well."""
        base, near = _split(piece)
        own = [face for face in thing.faces if base in self._names[face]]
        there = own or [it for it in thing.pieces[at][1] if base in self._names[it]]
        return any(self._touches(face) >= near for face in there)

    def _age_of_piece(self, piece: str) -> tuple[Age, ...]:
        base, near = _split(piece)
        return self._age(base), *map(self._age, sorted(near))

    def _touches(self, face: Face) -> set[str]:
        """The names of all that is next to a face."""
        if face not in self._touching:
            self._touching[face] = {
                name
                for other in self._next_to[face]
                if other != face
                for name in self._names[other]
            }
        return self._touching[face]

    def _pieces_of(self, face: Face) -> set[str]:
        """What a face can be called as a piece, by each thing that it touches."""
        if face not in self._as_piece:
            self._as_piece[face] = {
                f"{name}[near {near}]"
                for name in self._names[face]
                for near in self._touches(face)
            }
        return self._as_piece[face]

    def _at(self, faces: Iterable[Face]) -> list[int]:
        return sorted(self._places[face] for face in faces)

    def _beside(self, thing: _Unnamed[Any]) -> list[set[str]]:
        """The names beside each piece."""
        return [
            {name for face in beside for name in self._names[face]}
            for _, beside in thing.pieces
        ]

    def _settled(self, name: str) -> str:
        if name not in self._known_sides:
            self._known_sides[name] = without_sides(name, self._names.values())
        return self._known_sides[name]

    def _fits(self, thing: _Unnamed[Any], name: str) -> list[int]:
        name = self._settled(name)
        if told := read(name):
            run = self._run_as(thing, told.base)
            is_it = run is not None and run.fits(told, self._names)
            return [*range(len(thing.pieces))] if is_it else []
        base, near = _split(name)
        if not self._is_called(thing, base):
            return []
        if not near:
            return [*range(len(thing.pieces))]
        plain = {each for each in near if "[" not in each}
        return [
            at
            for at, there in enumerate(self._beside(thing))
            if there >= plain
            and all(self._is_near(thing, at, each) for each in near - plain)
        ]

    def _is_called(self, thing: _Unnamed[Any], base: str) -> bool:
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


def _run_as(run: Run | None, base: str, faces: Sequence[Collection[str]]) -> Run | None:
    """`run` is with the first of these two faces on the left, given by their names.
    This is with the first face of a name there, or None if it isn't clear which is."""
    meeting = base.split(AND)
    if run is None or len(meeting) != 2 or len(faces) != 2:
        return None
    first, second = ([name in face for face in faces] for name in meeting)
    if first == [True, False] and second == [False, True]:
        return run
    return run.back if first == [False, True] and second == [True, False] else None


def _bare(name: str) -> str:
    """Without what tells it apart from others like it."""
    return told.base if (told := read(name)) else _split(name)[0]


def _split(name: str) -> tuple[str, set[str]]:
    """`plate/top[near plate/l4]` is `plate/top`, near `plate/l4`. What it is near can
    say in the same way which piece that is."""
    match = re.fullmatch(r"(.+?)\[near (.+)\]", name)
    if not match:
        return name, set()
    # Not at a comma inside the brackets of a piece.
    return match[1], set(re.split(r", (?![^\[]*\])", match[2]))


def pieces_in(name: str) -> list[str]:
    """The pieces of faces that a name says it is near, such as `plate/top[near
    plate/l4]`."""
    return sorted(each for each in _split(name)[1] if "[" in each)


def find[T: (Face, Edge, Vertex)](
    what: str, name: str, things: Sequence[Found[T]]
) -> int:
    """Where in the list the one thing with this name is. Never a guess."""
    fitting = [index for index, thing in enumerate(things) if thing.fits(name)]
    if len(fitting) == 1:
        return fitting[0]
    plural = {"face": "faces", "edge": "edges", "corner": "corners"}[what]
    if fitting:
        if not any(things[index].lasting for index in fitting):
            message = f'"{name}" is now {len(fitting)} {plural}, and nothing tells them'
            raise NameLost(f"{message} apart. Use another {what}.")
        names = ", ".join(sorted(things[index].name for index in fitting))
        raise NameLost(f'"{name}" is now {len(fitting)} {plural}: {names}. Pick one.')
    counted = _counted(name)
    if counted and (there := [thing for thing in things if thing.fits(counted)]):
        message = f'"{name}" only counts {plural} that nothing tells apart, so it '
        message += "can't be used."
        names = ", ".join(f'"{thing.name}"' for thing in there if thing.lasting)
        if names:
            raise NameLost(f"{message} There is: {names}.")
        raise NameLost(f"{message} Use another {what}.")
    if (told := read(name)) and any(thing.fits(told.base) for thing in things):
        message = f'"{name}" isn\'t there any more, as where such an edge starts and '
        message += "ends, or which way it goes, has changed. Pick the edge again."
        raise NameLost(message)
    raise _missing(what, name, [thing.name for thing in things if thing.lasting])


class EdgeFinder:
    """Finds the edges on copies of what an array repeats, given what the edge on the
    original is called. With hundreds of copies, asking every edge takes too long."""

    def __init__(self, solid: NamedSolid, shapes: Shapes) -> None:
        self._edges = shapes.edges
        self._names = solid.names
        self._at: dict[str, set[int]] = {}
        faces = [solid.names[it.shape] for it in shapes.faces]
        self._faces = [*zip(shapes.faces, faces, strict=True)]
        for index, edge in enumerate(shapes.edges):
            for name in edge.points:
                self._at.setdefault(name, set()).add(index)
            for face in edge.faces:
                for name in faces[face]:
                    self._at.setdefault(name, set()).add(index)

    def on_copy(self, name: str, original: str) -> list[Edge]:
        """The edges with this name. That can be several, as something can split what is
        one edge on the original. The other way around, what tells it apart there can be
        missing here. Then it has to be the only one."""
        name = without_sides(name, self._names.values())
        original = without_sides(original, self._names.values())
        if (told := read(name)) and (was := read(original)):
            return self._going(told, was)
        base, near = _split(name)
        there = [self._at.get(it, set[int]()) for it in base.split(AND)]
        some = sorted(set.intersection(*there))
        found = [it for it in some if self._edges[it].fits(name)]
        if not found and near:
            found = [it for it in some if self._edges[it].fits(base)]
            found = found if len(found) == 1 else []
        return [self._edges[it].shape for it in found]

    def _going(self, told: Told, was: Told) -> list[Edge]:
        """The one that goes the same way on the copy, or its pieces. It can end at
        other faces there, such as at the other side of a plate. But if a face at its
        ends is copied too, it has to be at one that is, or this could be the next edge
        along."""
        there = [self._at.get(it, set[int]()) for it in told.base.split(AND)]
        fitting: list[int] = []
        pieces: list[int] = []
        going: list[int] = []
        for index in sorted(set.intersection(*there)):
            run = self._edges[index].run_as(told.base)
            if run is None or not told.is_way(run.way):
                continue
            going.append(index)
            start, end = run.ends(self._names)
            if told.start in start and told.end in end:
                fitting.append(index)
            elif told.start in start or told.end in end:
                pieces.append(index)
        found = fitting or pieces
        if not found and (told.start, told.end) == (was.start, was.end):
            found = going
        if found != pieces and len(found) != 1:
            return []
        return [self._edges[it].shape for it in found]

    def across(self, original: str, name: str, back: Placing) -> list[Edge]:
        """The same for the other side of a mirror, where the step can meet a face with
        another name: the one that lies where the image of the first one would be.
        `back` puts things on the side of the original."""
        if read(original):  # With another face there, its left isn't certain.
            return []
        base, near = _split(name)
        both = zip(base.split(AND), _split(original)[0].split(AND), strict=True)
        parts = [(it, it != was) for it, was in both]
        there = [self._at.get(it, set[int]()) for it, is_new in parts if is_new]
        met = [
            [face.shape for face, own in self._faces if it in own]
            for it, is_new in parts
            if not is_new
        ]
        if not there or not met:
            return []
        on_copy = [self._edges[at].shape for at in sorted(set.intersection(*there))]
        found = [
            edge
            for edge in on_copy
            if all(any(_would_lie_on(edge, face, back) for face in on) for on in met)
        ]
        return found if not near or len(found) == 1 else []


def _would_lie_on(edge: Edge, face: Face, place: Placing) -> bool:
    """Whether an edge would be on the surface of a face, if it were put there."""
    surface = BRep_Tool.Surface_s(face.wrapped)
    for step in range(5):
        at = gp_Pnt(*place.point(tuple(edge.position_at(step / 4))))
        nearest = GeomAPI_ProjectPointOnSurf(at, surface)
        if not nearest.NbPoints() or nearest.LowerDistance() > 1e-5:
            return False
    return True


def _counted(name: str) -> str | None:
    """`plate/top (1 of 2)` without how many there are."""
    match = re.fullmatch(r"(.+) \(\d+ of \d+\)", name)
    return match and match[1]


def _base(name: str) -> str:
    """Only the name of what it is, without what tells it apart."""
    return _bare(_counted(name) or name)


def find_face(name: str, solids: Iterable[NamedSolid]) -> Face:
    """The one face with this name in any of these parts. Never a guess."""
    solids = list(solids)
    base = _base(name)
    fitting = [
        [face for face, names in solid.names.items() if own in names]
        for solid in solids
        for own in [without_sides(base, solid.names.values())]
    ]
    flat = [face for faces in fitting for face in faces]
    if len(flat) == 1 and base == name:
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
    every: list[Found[Edge]] = []
    faces: list[list[Found[Face]]] = []
    for solid in solids:
        known = {
            each
            for names in (*solid.names.values(), *solid.edge_names.values())
            for each in names
        }
        meeting = without_sides(_base(name), solid.names.values()).split(AND)
        if known.issuperset(
            meeting
        ):  # Only then is it worth finding what touches what.
            shapes = find_shapes(solid)
            every += shapes.edges
            faces += [[shapes.faces[at] for at in e.faces] for e in shapes.edges]
    index = find("edge", name, every)
    found, fitting = every[index], every[index].fitting(name)
    # In files from before, what was built on one piece has to stay as it was.
    # Names with pieces of faces came later, and mean all of it.
    is_older = not any("[" in each for each in _split(name)[1])
    is_piece = is_older and len(fitting) == 1
    edge = found.pieces[fitting[0]][0] if is_piece else found.shape
    return edge, faces[index]


def find_corner(name: str, solids: Iterable[NamedSolid]) -> Vertex:
    """The one corner with this name in any of these parts. Never a guess."""
    every: list[Found[Vertex]] = []
    for solid in solids:
        meeting = without_sides(_base(name), solid.names.values()).split(AND)
        if {each for names in solid.names.values() for each in names}.issuperset(
            meeting
        ):
            every += find_shapes(solid).corners
    return every[find("corner", name, every)].shape


def _names(solids: Iterable[NamedSolid]) -> Iterator[str]:
    for solid in solids:
        for names in solid.names.values():
            yield from names


def _missing(what: str, name: str, there: Iterable[str]) -> NameLost:
    every = sorted(set(there))
    step = name.partition("/")[0] + "/"
    others = [other for other in every if other.startswith(step)] or every
    if others[MOST:]:  # Those that have the most in common with it.
        words = set(name.split())
        others = sorted(others, key=lambda it: -len(words.intersection(it.split())))
    hint = listing(others) if others else "Pick another."
    if near := closest(name, others):
        hint = f'Did you mean "{near}"? {hint}'
    return NameLost(f'There is no {what} "{name}" at this point. {hint}')
