"""Rounds and bevels the edges of a part, and names the faces that this makes.

`blending.py` calls Open CASCADE, in a process of its own. This decides what to ask it,
carries the names over, and finds out which edge can't be done if it says no.

A new face is named after what was there before: `soft/side(plate/p1)` was the edge
`plate/p1`, and `soft/side(plate/l1+plate/top)` the one between those two faces. So a
name says what it came from, and not what it happens to touch.

It works on `raw`, like every other step, where flush faces are still apart. The lines
between those can be in Open CASCADE's way, though nobody sees them. Then it is done on
the joined shape, and the lines are put back afterwards.
"""

from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from io import BytesIO
from itertools import product
from math import hypot, remainder
from typing import Any, Literal
from weakref import ref

from build123d import Compound, Edge, Face, GeomType, Solid, Vector, Vertex
from nanocct import TopoDS
from nanocct.BinTools import BinTools
from nanocct.BOPTools import BOPTools_AlgoTools3D
from nanocct.BRep import BRep_Tool
from nanocct.BRepAdaptor import BRepAdaptor_Curve
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Splitter
from nanocct.BRepBuilderAPI import BRepBuilderAPI_MakeEdge
from nanocct.BRepLib import BRepLib
from nanocct.BRepLProp import BRepLProp_CLProps
from nanocct.Geom2d import Geom2d_Line
from nanocct.GeomAbs import GeomAbs_CurveType
from nanocct.gp import gp_Dir, gp_Dir2d, gp_Pnt, gp_Pnt2d, gp_Vec
from nanocct.IntTools import IntTools_Context
from nanocct.NCollection import (
    NCollection_IndexedMap__TopoDS_Shape__TopTools_ShapeMapHasher as Numbered,
)
from nanocct.NCollection import NCollection_List
from nanocct.ShapeAnalysis import ShapeAnalysis_Surface
from nanocct.TopAbs import TopAbs_Orientation, TopAbs_ShapeEnum
from nanocct.TopExp import TopExp

from everydaycad.format import is_of_axis
from everydaycad.helper import Budget, Helper, TookTooLong
from everydaycad.naming import NamedSolid, carry_out, pass_on

type Kind = Literal["fillet", "chamfer"]
type Why = Literal[
    "smooth",  # nothing to round, as the faces already run on into each other
    "clash",  # it runs on into an edge with another size
    "twice",  # it has another size already, maybe by another name
    "touching",  # it ends where two walls only just touch
    "failed",
    "broken",  # Open CASCADE made something, but it isn't a sound solid
    "open",
    "loose",
    "crosses",  # a new face runs into another one, such as the inside of a box
    "swallows",  # something that isn't at the edge would be gone, such as a boss
    "unsaved",
    "uneven",  # a bevel that gets wider along its edge
    "crashed",
    "slow",
    "busy",  # the computer had no time for it, so nothing may be wrong
]
CERTAIN = {"smooth", "clash", "twice", "touching"}
"""Those are about one edge, whatever else is in the step."""
STOPPED = {"slow", "busy"}
MAYBE_OTHERWISE = {"failed", "broken", "open", "loose", "crosses", "unsaved"}
"""Those can come from how Open CASCADE goes about it, so another way may do."""

SAME = 1e-5  # mm
SMOOTH, SLIGHT = 0.01, 15  # degrees
SPLINES = {
    GeomAbs_CurveType.GeomAbs_BezierCurve,
    GeomAbs_CurveType.GeomAbs_BSplineCurve,
}
CRAWL = 0.15
"""How much slower than usual a curve is at an end without a handle. With a handle, that
is one twentieth of its length."""
BUDGET = 4  # seconds of work to find out which edge it is
PATIENCE = 8
"""Seconds that it may work on one, and a bit more for a large part. Nearly all take a
few hundredths of a second, but some computers are a lot slower."""


@dataclass(frozen=True)
class Group:
    """Edges of a part that get the same size. Each is one of `whole_edges`."""

    size: float
    edges: list[Edge]


class NotBlended(ValueError):
    """An edge that can't be rounded or bevelled."""

    def __init__(self, why: Why, group: int, edge: int, works: float | None) -> None:
        super().__init__(why)
        self.why = why
        self.group = group
        self.edge = edge
        self.works = works
        """A smaller size that can be done, or None if there may not be one."""
        self.alone = False
        """Whether it would work without the edges before it."""
        self.is_unsure = False
        """Whether it can also be one of the edges before it."""
        self.ran_out_of_time = False
        """Whether it may go better when the computer is less busy."""

    def is_hopeless(self, size: float) -> bool:
        """Whether this edge can have next to nothing of that size, even by itself, and
        nothing else says why."""
        if self.why in {*CERTAIN, *STOPPED, "uneven"} or self.alone or self.is_unsure:
            return False
        return self.works is None or self.works < size / 10


def blend(
    step: str,
    kind: Kind,
    solid: NamedSolid,
    groups: Sequence[Group],
    keep_going: Callable[[], None] = lambda: None,
    stumble: Callable[[], None] = lambda: None,
) -> NamedSolid:
    """Round or bevel these edges, each with those that it runs on into smoothly.

    Raises `NotBlended` if the result wouldn't be a sound solid. Finding out why can
    take seconds, so `keep_going` is called along the way, and can raise to stop it.
    `stumble` is called once if it doesn't work in the usual way. It mostly fails then.
    """
    has_stumbled = False

    def stumble_once() -> None:
        nonlocal has_stumbled
        if not has_stumbled:
            has_stumbled = True
            stumble()

    work = _Blend(step, kind, solid, keep_going)
    done = work.attempt(groups, stumble_once)
    if isinstance(done, NamedSolid):
        return done
    stumble_once()
    try:
        return work.blame(groups, done)
    except NotBlended as error:
        error.ran_out_of_time = error.is_unsure or work.was_slow
        raise


def bend_after(edge: Edge, others: Iterable[tuple[str, Edge]]) -> str:
    """What to say if this edge goes on into another one with a small bend. That is
    easily missed, and leaves hardly any room for a fillet."""
    if edge.is_closed:
        return ""
    ends = [(edge.position_at(at), _way_at(edge, at)) for at in (0, 1)]
    for name, other in others:
        if other.is_same(edge) or other.is_closed:
            continue
        for (place, way), at in product(ends, (0, 1)):
            if (other.position_at(at) - place).length > SAME:
                continue
            bend = way.get_angle(_way_at(other, at))
            bend = min(bend, 180 - bend) if _goes_on(edge, other, place) else 90
            if SMOOTH < bend < SLIGHT:
                return (
                    f' It goes on into "{name}" with a small bend, of {bend:.2g} '
                    "degrees. Where the two meet smoothly, a larger size may work."
                )
    return ""


def sharp_end_after(edge: Edge, others: Iterable[Edge]) -> str:
    """What to say if a curve without a handle ends at this edge, or is this edge. It
    bends sharply there, which often leaves no room for a fillet."""
    ends = [edge.position_at(end) for end in (0, 1)]
    for curve, end in product((edge, *others), (0, 1)):
        place = curve.position_at(end)
        if min((place - it).length for it in ends) <= SAME and _crawls(curve, end):
            return (
                " A curve ends here without a handle, or with a very short one, so it "
                "bends sharply. Making that point smooth in the sketch may help."
            )
    return ""


def _crawls(edge: Edge, end: int) -> bool:
    """Whether a curve is far slower at this end than on average, as one with a handle
    is only if that is very short."""
    curve = BRepAdaptor_Curve(edge.wrapped)
    if curve.GetType() not in SPLINES:
        return False
    is_last = bool(end) != _is_backward(edge)
    t = curve.LastParameter() if is_last else curve.FirstParameter()
    place, way = gp_Pnt(), gp_Vec()
    curve.D1(t, place, way)
    usual = edge.length / (curve.LastParameter() - curve.FirstParameter())
    return way.Magnitude() < CRAWL * usual


def _is_backward(edge: Edge) -> bool:
    return edge.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED


def _way_at(edge: Edge, end: int) -> Vector:
    """Which way it goes at one end. Where a curve has no handle it stands still, so
    `tangent_at` fails there."""
    curve = BRepAdaptor_Curve(edge.wrapped)
    is_last = bool(end) != _is_backward(edge)
    t = curve.LastParameter() if is_last else curve.FirstParameter()
    found, way = BRepLProp_CLProps(curve, t, 2, 1e-9), gp_Dir()
    found.Tangent(way)
    return Vector(way) * (-1 if _is_backward(edge) else 1)


def _goes_on(edge: Edge, other: Edge, place: Vector) -> bool:
    """Whether they leave this place in opposite ways, and not side by side."""
    ways = [
        _way_at(it, 0)
        if (it.position_at(0) - place).length <= SAME
        else -_way_at(it, 1)
        for it in (edge, other)
    ]
    return ways[0].dot(ways[1]) < 0


@dataclass(frozen=True)
class _No:
    why: Why
    edge: Edge | None = None
    """The one it is about, as it was picked, if that is known."""


@dataclass(frozen=True)
class Yes:
    """What came of a solid, and what each face and edge of it became."""

    shape: Compound
    faces: dict[Face, list[Face]]
    edges: dict[Edge, list[Edge]]
    by_edge: list[tuple[Edge, list[Face]]]
    by_corner: list[tuple[Vertex, list[Face]]]
    by_face: list[tuple[Face, list[Face]]] = field(default_factory=list)


class Namer:
    """Carries the names of a solid over to what came of it."""

    WALL = "inside"
    """What the other side of a wall is called."""

    def __init__(self, step: str, solid: NamedSolid) -> None:
        self._step = step
        self._solid = solid
        self._beside: dict[Edge, list[Face]] = {}
        self._around: dict[Vertex, list[Face]] = {}
        for face in solid.raw_names:
            for edge in dict.fromkeys(face.edges()):
                self._beside.setdefault(edge, []).append(face)
            for vertex in dict.fromkeys(face.vertices()):
                self._around.setdefault(vertex, []).append(face)

    def named(self, found: Yes) -> NamedSolid:
        solid = self._solid
        names = _handed_on(solid.raw_names, found.faces, found.shape.faces())
        self.name_new(
            names,
            ((made, [edge]) for edge, made in found.by_edge),
            ((made, vertex) for vertex, made in found.by_corner),
            ((made, [face]) for face, made in found.by_face),
        )
        points: dict[Edge, list[str]] = {}
        for edge, own in solid.raw_edges.items():
            for piece in found.edges[edge]:
                points.setdefault(piece, []).extend(own)
        kept = [piece for edge in solid.kept for piece in found.edges.get(edge, [])]
        return self.finish(found.shape, names, points, kept)

    def name_new(
        self,
        names: dict[Face, list[str]],
        sides: Iterable[tuple[list[Face], list[Edge]]],
        corners: Iterable[tuple[list[Face], Vertex]],
        walls: Iterable[tuple[list[Face], list[Face]]] = (),
    ) -> None:
        """`sides` says which edges of `raw` each new face was, `corners` which corner,
        and `walls` which faces it is the other side of. One that comes from something
        without a name gets none either."""
        for made, edges in sides:
            called = [self._called(edge) for edge in edges]
            self._add(names, made, "side", called)
            for others in product(*map(self._all_called, edges)):
                self._add(names, made, "side", list(others))
        for made, vertex in corners:
            around = [self._oldest(face) for face in self._around.get(vertex, [])]
            self._add(names, made, "corner", around)
            for others in product(*map(self._all_of, self._around.get(vertex, []))):
                self._add(names, made, "corner", list(others))
        for made, faces in walls:
            for face in faces:
                # All of them, as any can be used for the first side too.
                for name in self._solid.raw_names[face]:
                    self._add(names, made, self.WALL, [name])

    def _add(
        self,
        names: dict[Face, list[str]],
        made: list[Face],
        what: str,
        sources: list[str | None],
    ) -> None:
        known = [source for source in dict.fromkeys(sources) if source]
        if not known or None in sources:
            return
        name = f"{self._step}/{what}({'+'.join(sorted(known, key=self._solid.age))})"
        for face in made:
            if name not in names[face]:
                names[face].append(name)

    def _called(self, edge: Edge) -> str | None:
        """What a new face says about the edge it was."""
        if own := self._solid.raw_edges.get(edge):
            return min(own, key=self._solid.age)
        sides = [self._oldest(face) for face in self._beside[edge]]
        named = [side for side in sides if side]
        if len(named) != 2:
            return None
        return "+".join(sorted(named, key=self._solid.age))

    def _all_called(self, edge: Edge) -> list[str]:
        """The same, with all that it is called after a revolve of a full cross section.
        Where both sides of that are one, they can come apart later, and then the new
        face goes by either."""
        if own := self._solid.raw_edges.get(edge):
            return own
        if len(self._beside[edge]) != 2:
            return []
        pairs = product(*map(self._all_of, self._beside[edge]))
        return ["+".join(sorted(pair, key=self._solid.age)) for pair in pairs]

    def _all_of(self, face: Face) -> list[str]:
        first = self._oldest(face)
        if first is None:
            return []
        step = first.rpartition("/")[0]
        every = self._solid.raw_names[face]
        return [first, *(it for it in every if it != first and is_of_axis(it, step))]

    def _oldest(self, face: Face) -> str | None:
        return min(self._solid.raw_names[face], key=self._solid.age, default=None)

    def finish(
        self,
        shape: Compound,
        names: dict[Face, list[str]],
        points: dict[Edge, list[str]],
        kept: Iterable[Edge],
    ) -> NamedSolid:
        solids = shape.solids()
        return NamedSolid(
            solids[0] if len(solids) == 1 else shape,
            names,
            tuple(dict.fromkeys((*self._solid.steps, self._step))),
            points,
            tuple(dict.fromkeys(kept)),
            self._solid.frames,
        )


class _Tried:
    """What didn't work on a part and what did, for finding out why something fails.

    While someone picks one edge after the other, much of that is the same each time.
    Only the last part is known, as it is the one that is worked on."""

    def __init__(self) -> None:
        self._solid: Callable[[], NamedSolid | None] = lambda: None
        self._found: dict[object, _No | None] = {}

    def on(self, solid: NamedSolid) -> "dict[object, _No | None]":
        """By what was tried. None is for what works."""
        if self._solid() is not solid:
            self._solid = ref(solid)
            self._found = {}
        return self._found


_tried = _Tried()


class _Blend(Namer):
    def __init__(
        self,
        step: str,
        kind: Kind,
        solid: NamedSolid,
        keep_going: Callable[[], None],
    ) -> None:
        super().__init__(step, solid)
        self._keep_going = keep_going
        self.was_slow = False
        """Whether anything was stopped for taking too long."""
        self._can_be_otherwise = True
        """Until that crashed or was stopped, as it would for each size after that."""
        self._kind: Kind = kind

    def attempt(
        self, groups: Sequence[Group], stumble: Callable[[], None] = lambda: None
    ) -> NamedSolid | _No:
        found = self._attempt(groups, stumble)
        no = found if isinstance(found, _No) else None
        # What was stopped or crashed can go better the next time.
        is_sure = self._can_be_otherwise and not self.was_slow
        if is_sure and not (no and no.why in {*STOPPED, "crashed"}):
            _tried.on(self._solid)[self._key(groups)] = no
        return found

    def _try(self, groups: Sequence[Group]) -> _No | None:
        """Why not, or None if it works."""
        known, key = _tried.on(self._solid), self._key(groups)
        if key in known:
            self._keep_going()
            return known[key]
        found = self.attempt(groups)
        return found if isinstance(found, _No) else None

    def _key(self, groups: Sequence[Group]) -> object:
        return self._kind, tuple((it.size, tuple(it.edges)) for it in groups)

    def _attempt(
        self, groups: Sequence[Group], stumble: Callable[[], None]
    ) -> NamedSolid | _No:
        solid = self._solid
        whole = solid.whole_edges
        picked, groups = (
            groups,
            [
                Group(
                    it.size,
                    [raw for edge in it.edges for raw in whole.get(edge, [edge])],
                )
                for it in groups
            ],
        )
        under = solid.raw_edges_in
        raw_groups = [
            Group(it.size, [raw for edge in it.edges for raw in under[edge]])
            for it in groups
        ]
        found = self._ask(solid.raw, raw_groups)
        if isinstance(found, Yes):
            return self.named(found)
        if found.edge:
            above = {raw: edge for edge, raws in under.items() for raw in raws}
            edge = _picked_with(above[found.edge], picked, whole)
            found = _No(found.why, edge)
        has_seams = len(solid.raw_names) > len(solid.names)
        # A line between flush faces can leave a corner beside a wall, like a second
        # wall that touches it. Only the joined shape shows whether there is one.
        is_unsure = has_seams and found.why == "touching"
        if found.why in CERTAIN | STOPPED and not is_unsure:
            return found
        joined = self._ask(solid.shape, groups) if has_seams else None
        if isinstance(joined, Yes) and (done := self._put_back(joined)):
            return done
        if is_unsure:
            found = _No("failed", None)
            if isinstance(joined, _No):
                found = _No(joined.why, _picked_with(joined.edge, picked, whole))
            if found.why in CERTAIN | STOPPED:
                return found
        stumble()
        # Only now, so that nothing that works without it has to wait for it.
        if (
            found.why in MAYBE_OTHERWISE
            and self._can_be_otherwise
            and not is_unsure  # It may never finish.
        ):
            other = self._ask(solid.raw, raw_groups, otherwise=True)
            if isinstance(other, Yes):
                return self.named(other)
        if (
            isinstance(joined, _No)
            and joined.why in MAYBE_OTHERWISE
            and self._can_be_otherwise
        ):
            other = self._ask(solid.shape, groups, otherwise=True)
            if isinstance(other, Yes) and (done := self._put_back(other)):
                return done
        return found

    def _put_back(self, joined: Yes) -> NamedSolid | None:
        return Seams(self, self._solid, joined).put_back()

    def _ask(
        self,
        shape: Solid | Compound,
        groups: Sequence[Group],
        *,
        otherwise: bool = False,
    ) -> Yes | _No:
        self._keep_going()
        found = _ask(self._kind, shape, groups, self._keep_going, otherwise=otherwise)
        self.was_slow |= isinstance(found, _No) and found.why in STOPPED
        if otherwise and isinstance(found, _No) and found.why in {*STOPPED, "crashed"}:
            self._can_be_otherwise = False
        return found

    def blame(self, groups: Sequence[Group], no: _No) -> NamedSolid:
        """Raises `NotBlended` about the edge that can't be done."""
        if no.why == "busy":  # Then nothing says that it is about an edge.
            raise NotBlended(no.why, 0, 0, None)
        flat = [(g, e) for g, it in enumerate(groups) for e in range(len(it.edges))]
        if no.edge:
            g, e = next(it for it in flat if groups[it[0]].edges[it[1]] == no.edge)
            raise NotBlended(no.why, g, e, None)

        def only(places: Iterable[tuple[int, int]]) -> list[Group]:
            chosen: dict[int, list[Edge]] = {}
            for g, e in places:
                chosen.setdefault(g, []).append(groups[g].edges[e])
            return [Group(groups[g].size, edges) for g, edges in chosen.items()]

        # The first `low` can be done, and the first `high` can't.
        low, high = 0, len(flat)
        left = budget()
        while high - low > 1 and not left.is_spent:
            middle = (low + high) // 2
            tried = self._try(only(flat[:middle]))
            if tried:
                if tried.why == "busy":
                    raise NotBlended(tried.why, 0, 0, None)
                high, no = middle, tried
            else:
                low = middle
        g, e = flat[high - 1]
        if high - low > 1:
            error = NotBlended(no.why, g, e, None)
            error.is_unsure = True
            raise error
        alone = self._try(only([(g, e)])) if high > 1 else no
        error = NotBlended(no.why, g, e, None)
        if alone is None:
            error.alone = True
            raise error
        if alone.why not in {*STOPPED, "crashed", "uneven"}:
            error.works = self._largest(groups[g].size, groups[g].edges[e])
        raise error

    def _largest(self, size: float, edge: Edge) -> float | None:
        """About the largest size that this edge can have, a little below it."""
        low, high = 0.0, size
        for _ in range(6):
            middle = (low + high) / 2
            tried = self._try([Group(middle, [edge])])
            if tried is None:
                low = middle
            elif tried.why in {*STOPPED, "crashed"}:
                return None
            else:
                high = middle
        return low or None


def _picked_with(
    piece: Edge | None, picked: Iterable[Group], whole: Mapping[Edge, Sequence[Edge]]
) -> Edge | None:
    """The edge that was picked, of which this is a piece."""
    if piece is None:
        return None
    return next(
        edge for it in picked for edge in it.edges if piece in whole.get(edge, [edge])
    )


class Seams:
    """Puts the lines between flush faces back into a joined shape that was blended.

    Without them, a name could end up on the rest of a face after its own piece is cut
    away. If anything about that isn't certain, it isn't done.
    """

    def __init__(
        self,
        namer: Namer,
        solid: NamedSolid,
        found: Yes,
        moved: Collection[Face] = (),
    ) -> None:
        """`moved` are faces of `shape` that are beside where they were by now, so no
        line goes through them. They keep the names of all their pieces."""
        self._namer = namer
        self._solid = solid
        self._found = found
        self._moved = moved

    def put_back(self) -> NamedSolid | None:
        solid, found = self._solid, self._found
        faces_in, edges_in = solid.raw_faces_in, solid.raw_edges_in
        seams = solid.seams
        work = BRepAlgoAPI_Splitter()
        tools = NCollection_List[TopoDS.TopoDS_Shape]()
        for seam in (*seams, *self._onward()):
            tools.Append(seam.wrapped)
        shapes = NCollection_List[TopoDS.TopoDS_Shape]()
        shapes.Append(found.shape.wrapped)
        if not seams or not carry_out(work, shapes, tools):
            return None
        result = Compound(TopoDS.Compound(work.Shape()))
        if not result.is_valid or len(result.solids()) != len(found.shape.solids()):
            return None

        def pieces[T: (Face, Edge)](things: Iterable[T], there: Iterable[T]) -> list[T]:
            marked = pass_on(((it, ["x"]) for it in things), there, work.Modified)
            return [piece for piece, mark in marked.items() if mark]

        news, new_edges = result.faces(), result.edges()
        names: dict[Face, list[str]] = {face: [] for face in news}
        for joined, raws in faces_in.items():
            for piece in pieces(found.faces[joined], news):
                if joined in self._moved:
                    own = [name for raw in raws for name in solid.raw_names[raw]]
                    names[piece] += dict.fromkeys(own)
                    continue
                owner = _owner(piece, raws)
                if owner is None:
                    return None
                names[piece] += solid.raw_names[owner]
        # The lines between flush faces only cut those, and never what is new.
        self._namer.name_new(
            names,
            ((pieces(made, news), edges_in[edge]) for edge, made in found.by_edge),
            (
                (pieces(made, news), self._corner(vertex))
                for vertex, made in found.by_corner
            ),
            ((pieces(made, news), faces_in[face]) for face, made in found.by_face),
        )
        points: dict[Edge, list[str]] = {}
        kept: list[Edge] = []
        for joined, raws in edges_in.items():
            for piece in pieces(found.edges[joined], new_edges):
                owner = _owner_of_edge(piece, raws)
                if owner and owner in solid.raw_edges:
                    points.setdefault(piece, []).extend(solid.raw_edges[owner])
                if owner in solid.kept:
                    kept.append(piece)
        for seam in solid.kept:  # Those that nothing keeps apart any more.
            if seam in seams:
                kept += pieces([seam], new_edges)
        return self._namer.finish(result, names, points, kept)

    def _onward(self) -> list[Edge]:
        """Lines from where a seam now ends inside a face, on to its border.

        Rounding an upright edge uncovers a bit of the face at its foot. A seam that
        went up to the old corner no longer keeps the faces beside it apart then."""
        found: list[Edge] = []
        seams = set(self._solid.seams)
        for joined, raws in self._solid.raw_faces_in.items():
            if len(raws) == 1 or joined in self._moved:
                continue
            border = Compound(joined.edges())
            own = {edge for raw in raws for edge in raw.edges()} & seams
            ends = {end for seam in own for end in seam.vertices()}
            corners = [it for it in ends if it.distance_to(border) < SAME]
            for face in self._found.faces[joined]:
                now = Compound(face.edges())
                for corner in corners:
                    if corner.distance_to(face) < SAME < corner.distance_to(now):
                        _, to = corner.closest_points(now)
                        found += _line_on(face, corner.center(), to)
        return found

    def _corner(self, vertex: Vertex) -> Vertex:
        """The corner of `raw` at the same place."""
        return min(self._solid.raw.vertices(), key=vertex.distance_to)


def _line_on(face: Face, start: Vector, end: Vector) -> list[Edge]:
    """The straight way between two places on a face, if there is one. On a round face
    it goes as a straight line would if that were rolled out."""
    if face.geom_type == GeomType.PLANE:
        return [Edge.make_line(start, end)]
    surface = BRep_Tool.Surface_s(face.wrapped)
    known = ShapeAnalysis_Surface(surface)
    a, b = (known.ValueOfUV(gp_Pnt(*it), SAME) for it in (start, end))
    u, v = b.X() - a.X(), b.Y() - a.Y()
    # The other way round may be shorter.
    if surface.IsUPeriodic():
        u = remainder(u, surface.UPeriod())
    if surface.IsVPeriodic():
        v = remainder(v, surface.VPeriod())
    far = hypot(u, v)
    if far < 1e-9:
        return []
    line = Geom2d_Line(a, gp_Dir2d(u, v))
    work = BRepBuilderAPI_MakeEdge(line, surface, 0, far)
    if not work.IsDone() or not BRepLib.BuildCurves3d_s(work.Edge()):
        return []
    return [Edge(work.Edge())]


def _owner(piece: Face, raws: list[Face]) -> Face | None:
    """The one face that all of a piece lies in, apart from what none of them had
    before. Such a bit is there where the wall beside it was cut back."""
    if len(raws) == 1:
        return raws[0]
    if (middle := _inside(piece)) is None:
        return None
    border = [Vertex(*(edge @ at)) for edge in piece.edges() for at in (0, 0.3, 0.7)]
    there = [
        [face for face in raws if face.distance_to(it) < SAME]
        for it in (middle, *border)
    ]
    # On a seam there are two.
    owner = next((faces[0] for faces in there if len(faces) == 1), None)
    if not owner or not all(owner in faces for faces in there if faces):
        return None
    # One that lies between seams only has no border of its own to go by.
    for other in raws:
        if other != owner:
            its_middle = _inside(other)
            if its_middle is None or piece.distance_to(its_middle) < SAME:
                return None
    return owner


def _inside(face: Face) -> Vertex | None:
    at = gp_Pnt()
    if BOPTools_AlgoTools3D.PointInFace_s(
        face.wrapped, at, gp_Pnt2d(), IntTools_Context()
    ):
        return None
    return Vertex(at.X(), at.Y(), at.Z())


def _owner_of_edge(piece: Edge, raws: list[Edge]) -> Edge | None:
    middle = Vertex(*(piece @ 0.5))
    owners = [edge for edge in raws if edge.distance_to(middle) < SAME]
    return owners[0] if len(owners) == 1 else None


def _handed_on(
    names: Mapping[Face, list[str]],
    became: Mapping[Face, list[Face]],
    news: Iterable[Face],
) -> dict[Face, list[str]]:
    result: dict[Face, list[str]] = {face: [] for face in news}
    for face, own in names.items():
        for piece in became[face]:
            result[piece] += [name for name in own if name not in result[piece]]
    return result


# Asking the other process


_helper = Helper("blending.py", "rounds edges")
prepare = _helper.prepare


def budget() -> Budget:
    """For finding out why something can't be done."""
    return Budget(_helper, BUDGET)


def _ask(
    kind: Kind,
    shape: Solid | Compound,
    groups: Iterable[Group],
    keep_going: Callable[[], None],
    *,
    otherwise: bool = False,
) -> Yes | _No:
    """`otherwise` is another way, for after it failed: see `blending.py`."""
    edges = numbered(shape, TopAbs_ShapeEnum.TopAbs_EDGE, Edge)
    places = {edge: place for place, edge in enumerate(edges)}
    job = {
        "kind": kind,
        "groups": [
            {"size": it.size, "edges": [places[edge] for edge in it.edges]}
            for it in groups
        ],
        "edges": len(edges),
    }
    seconds = PATIENCE + len(edges) / 20
    if otherwise:
        job["is_otherwise"] = True
    found = ask(job, shape, seconds, keep_going)
    if isinstance(found, Yes):
        return found
    if found.get("can_be_soft") and found["why"] not in CERTAIN - {"smooth"}:
        # Two curves that stand still where they meet can look smooth, however sharp the
        # corner is. In a job of its own, a crash doesn't take the reason along.
        soft = ask({**job, "is_soft": True}, shape, seconds, keep_going)
        if isinstance(soft, Yes):
            return soft
        if soft["why"] == "uneven":
            found = soft
    edge = found.get("edge")
    return _No(found["why"], None if edge is None else edges[edge])


def ask(
    job: dict[str, Any],
    shape: Solid | Compound,
    seconds: float,
    keep_going: Callable[[], None] = lambda: None,
) -> Yes | dict[str, Any]:
    """What came of the shape, or `why` not, and what else is known about that.

    `seconds` is how long it may work on it: see `helper.py`."""
    sent = BinTools.Write_s(shape.wrapped)
    job = {**job, "seconds": seconds}
    try:
        try:
            reply, data = _helper.ask(job, sent, keep_going)
        except EOFError:  # Something else may have stopped it. A real crash comes back.
            reply, data = _helper.ask(job, sent, keep_going)
    except TookTooLong as error:
        return {"why": "busy" if error.was_busy else "slow"}
    except EOFError:
        return {"why": "crashed"}
    if "why" in reply:
        return reply

    result = TopoDS.TopoDS_Shape()
    BinTools.Read_s(result, BytesIO(data))
    compound = (
        Compound(TopoDS.Compound(result))
        if result.ShapeType() == TopAbs_ShapeEnum.TopAbs_COMPOUND
        else Compound([Solid(TopoDS.Solid(result))])
    )
    news = numbered(compound, TopAbs_ShapeEnum.TopAbs_FACE, Face)
    new_edges = numbered(compound, TopAbs_ShapeEnum.TopAbs_EDGE, Edge)
    vertices = numbered(shape, TopAbs_ShapeEnum.TopAbs_VERTEX, Vertex)

    def pick[T](things: Sequence[T], at: Iterable[int]) -> list[T]:
        return [things[index] for index in at]

    faces = numbered(shape, TopAbs_ShapeEnum.TopAbs_FACE, Face)
    edges = numbered(shape, TopAbs_ShapeEnum.TopAbs_EDGE, Edge)

    def made[T](things: list[T], by: str) -> list[tuple[T, list[Face]]]:
        return [(things[place], pick(news, at)) for place, at in reply.get(by, [])]

    return Yes(
        compound,
        _paired(faces, reply["faces"], news),
        _paired(edges, reply["edges"], new_edges),
        made(edges, "by_edge"),
        made(vertices, "by_corner"),
        made(faces, "by_face"),
    )


def numbered[T: (Face, Edge, Vertex)](
    shape: Solid | Compound, kind: TopAbs_ShapeEnum, wrap: type[T]
) -> list[T]:
    """As `blending.py` numbers them. build123d leaves out edges without any length."""
    found = Numbered()
    TopExp.MapShapes_s(shape.wrapped, kind, found)
    cast = {Face: TopoDS.Face, Edge: TopoDS.Edge, Vertex: TopoDS.Vertex}[wrap]
    return [wrap(cast(found.FindKey(at))) for at in range(1, found.Extent() + 1)]


def _paired[T: (Face, Edge)](
    olds: list[T], places: list[list[int]], news: list[T]
) -> dict[T, list[T]]:
    """What each face or edge became."""
    return {
        old: [news[place] for place in at] for old, at in zip(olds, places, strict=True)
    }
