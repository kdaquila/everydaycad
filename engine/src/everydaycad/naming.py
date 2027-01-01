"""Solids whose faces have names, and the steps that keep those names.

Edges that a sketch point made have a name too. `shapes.py` names the other edges, and
the corners, after the faces that meet there.

A side whose line has a name of its own has both: `plate/l1` and `plate/felt seat`. The
one with the id always comes first, as it never changes.

Open CASCADE reports what each step made or changed. build123d drops part of that,
so the steps here call it directly. See "Lasting names" in `docs/engine-findings.md`.
"""

from collections.abc import Callable, Collection, Iterable, Mapping, Sequence, Set
from dataclasses import dataclass
from functools import cached_property
from typing import Literal

from build123d import Compound, Edge, Face, GeomType, Solid, Vector, Vertex
from nanocct import TopoDS
from nanocct.BOPAlgo import BOPAlgo_GlueEnum
from nanocct.BRep import BRep_Builder, BRep_Tool
from nanocct.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from nanocct.BRepAlgoAPI import (
    BRepAlgoAPI_BooleanOperation,
    BRepAlgoAPI_Common,
    BRepAlgoAPI_Cut,
    BRepAlgoAPI_Fuse,
    BRepAlgoAPI_Splitter,
)
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Copy
from nanocct.BRepCheck import BRepCheck_Analyzer
from nanocct.BRepPrimAPI import BRepPrimAPI_MakePrism
from nanocct.BRepTools import BRepTools_History
from nanocct.ElSLib import ElSLib
from nanocct.gp import gp_Vec, gp_Vec2d
from nanocct.NCollection import NCollection_List
from nanocct.ShapeFix import ShapeFix_Face
from nanocct.ShapeUpgrade import ShapeUpgrade_UnifySameDomain
from nanocct.Standard import Standard_Failure
from nanocct.TopAbs import TopAbs_Orientation
from nanocct.TopLoc import TopLoc_Location

from everydaycad.doubting import WrongResult, check, is_doubtful
from everydaycad.format import Age, age, on_copy
from everydaycad.frames import AS_DRAWN, Frames
from everydaycad.placing import DRAWN, Placing
from everydaycad.whole import whole_edges

THINNEST = 1e-6  # mm. Anything thinner is only rounding error.


@dataclass(frozen=True)
class Rounded:
    """A fillet or chamfer that was made, to make it again together with others."""

    step: str
    kind: str
    part: "NamedSolid"
    """As it was right before."""
    runs: tuple[tuple[float, tuple[tuple[Edge, ...], ...]], ...]
    """Each size, with the edges that it goes along: all that run on into each other
    smoothly, in a row."""


@dataclass(frozen=True)
class NamedSolid:
    """A part. `shape` and `names` are what to show, measure and export.

    The steps work on `raw`, where faces that lie flush are still apart. Otherwise a
    name could end up on the rest of a face after its own piece is cut away.
    """

    raw: Solid | Compound
    """A compound when the part is in separate pieces."""
    raw_names: dict[Face, list[str]]
    steps: tuple[str, ...]
    """The steps that made it, in order."""
    raw_edges: dict[Edge, list[str]]
    """The edges between two sides of an extrude or a revolve, named after the sketch
    point that made them, such as plate/p2."""
    kept: tuple[Edge, ...] = ()
    """The lines to keep in `shape` between faces that lie flush, as long as they still
    keep two faces apart."""
    frames: Frames = AS_DRAWN
    """Where the copies on it are, or all of it if it is a copy itself."""
    rounded: tuple[Rounded, ...] = ()
    """The last steps, as far back as all of them are fillets, or all are chamfers."""
    made_anew: tuple[str, ...] = ()
    """The steps from before that the last one made again together with its own."""
    is_rough: bool = False
    """Whether the last step left a crease or a notch where it meets another one."""

    @cached_property
    def is_valid(self) -> bool:
        """Whether Open CASCADE finds nothing broken in `raw`."""
        return is_valid(self.raw)

    @cached_property
    def volume(self) -> float:
        """Of `raw`. Quick, but not exact on every part: see `measure.py`."""
        return self.raw.volume

    @cached_property
    def _merged(self) -> "_Merged":
        # Where round faces just touch, joining faces can break the solid. On a cone,
        # Open CASCADE can also give up. Then only edges are joined.
        try:
            merged = self._merge(faces_too=True)
        except Standard_Failure:
            merged = None
        # Looking for that takes longer than joining, and is no use if nothing was.
        if not merged or (
            (merged.history.HasModified() or merged.history.HasRemoved())
            and not is_valid(merged.shape)
        ):
            merged = self._merge(faces_too=False)
        for one in (*merged.names.values(), *merged.edges.values()):
            one.sort(key=self.age)
        return merged

    def _merge(self, *, faces_too: bool) -> "_Merged":
        copy = self.copy()  # Joining can also break the solid that it is given.
        work = _unify(copy.raw, faces_too=faces_too)
        if self.kept and (kept := copy._separating(work.History())):
            places = [copy.kept.index(edge) for edge in kept]
            copy = self.copy()
            work = _unify(copy.raw, [copy.kept[it] for it in places], faces_too)
        merged = self._like_raw(work.Shape())
        for face in merged.faces():
            if not face.wires():
                _outline(face)
            elif face.geom_type == GeomType.CONE:
                _settle_on_cone(face)
        history = work.History()
        return _Merged(
            merged,
            pass_on(copy.raw_names.items(), merged.faces(), history.Modified),
            pass_on(copy.raw_edges.items(), merged.edges(), history.Modified),
            copy,
            history,
        )

    @cached_property
    def raw_faces_in(self) -> dict[Face, list[Face]]:
        """The faces of `raw` that each face of `shape` was joined from."""
        copies = zip(self.raw_names, self._merged.copy.raw_names, strict=True)
        return _joined_from(copies, self.names, self._merged.history)

    @cached_property
    def raw_edges_in(self) -> dict[Edge, list[Edge]]:
        """The same for edges, without the seams."""
        old, copied = self.raw.edges(), self._merged.copy.raw.edges()
        # Open CASCADE can say that a seam became the edge that it was in line with.
        seams = set(self.seams)
        copies = [it for it in zip(old, copied, strict=True) if it[0] not in seams]
        return _joined_from(copies, self.shape.edges(), self._merged.history)

    @cached_property
    def seams(self) -> list[Edge]:
        """The edges of `raw` between two faces that are one in `shape`."""
        joined = {raw: at for at, raws in self.raw_faces_in.items() for raw in raws}
        beside: dict[Edge, list[Face]] = {}
        for face in self.raw_names:
            for edge in dict.fromkeys(face.edges()):
                beside.setdefault(edge, []).append(face)
        return [
            edge
            for edge, faces in beside.items()
            if len(faces) == 2 and joined.get(faces[0]) == joined.get(faces[1])
        ]

    def copy(self) -> "NamedSolid":
        """One that shares nothing with this, so changing it leaves this as it is."""
        work = BRepBuilderAPI_Copy(self.raw.wrapped)

        def edge(old: Edge) -> Edge:
            return Edge(TopoDS.Edge(work.ModifiedShape(old.wrapped)))

        return NamedSolid(
            self._like_raw(work.Shape()),
            {
                as_face(work.ModifiedShape(face.wrapped)): [*names]
                for face, names in self.raw_names.items()
            },
            self.steps,
            {edge(old): [*names] for old, names in self.raw_edges.items()},
            tuple(map(edge, self.kept)),
            self.frames,
        )

    def as_copy(
        self,
        step: str,
        left_out: Collection[str],
        at: TopLoc_Location | None = None,
        place: Placing = DRAWN,
    ) -> "NamedSolid":
        """The same solid, as the part that this step makes a copy of it for. `left_out`
        are names that don't come along. `at` is where it is put, if not at the same
        place, and `place` is the same in numbers."""

        def face(old: Face) -> Face:
            return as_face(old.wrapped.Moved(at)) if at else old

        def edge(old: Edge) -> Edge:
            return Edge(TopoDS.Edge(old.wrapped.Moved(at))) if at else old

        def whole(shape: Solid | Compound) -> Solid | Compound:
            return self._like_raw(shape.wrapped.Moved(at) if at else shape.wrapped)

        def names[T: (Face, Edge)](things: Mapping[T, list[str]]) -> dict[T, list[str]]:
            return {
                thing: [on_copy(step, it) for it in own if it not in left_out]
                for thing, own in things.items()
            }

        steps = (step, *(f"{step}/{it}" for it in self.steps))
        copy = NamedSolid(
            whole(self.raw),
            {face(old): own for old, own in names(self.raw_names).items()},
            steps,
            {edge(old): own for old, own in names(self.raw_edges).items()},
            tuple(map(edge, self.kept)),
            self.frames.renamed(step, lambda it: on_copy(step, it) or f"{step}/").moved(
                place
            ),
        )
        # Working out what is flush takes a while, and it is the same for every copy.
        merged = self._merged
        copy.__dict__["_merged"] = _Merged(
            whole(merged.shape),
            {face(old): own for old, own in names(merged.names).items()},
            {edge(old): own for old, own in names(merged.edges).items()},
            merged.copy,
            merged.history,
        )
        if at:  # What that was joined from only knows the faces where they were.
            copy.__dict__["raw_faces_in"] = {
                face(it): [*map(face, raws)] for it, raws in self.raw_faces_in.items()
            }
            copy.__dict__["raw_edges_in"] = {
                edge(it): [*map(edge, raws)] for it, raws in self.raw_edges_in.items()
            }
        return copy

    def _like_raw(self, shape: TopoDS.TopoDS_Shape) -> Solid | Compound:
        if isinstance(self.raw, Solid):
            return Solid(TopoDS.Solid(shape))
        return Compound(TopoDS.Compound(shape))

    def _separating(self, history: BRepTools_History) -> list[Edge]:
        """The kept lines that have another face on each side, once all else is merged.

        A later step can join the two sides round the end of a line. It would then stop
        in the middle of a face, which Open CASCADE makes a broken solid of. `history`
        is that of merging without any lines, and tells which faces lie flush.
        """

        def whole(face: Face) -> Face:
            pieces = [Face(TopoDS.Face(it)) for it in history.Modified(face.wrapped)]
            return pieces[0] if pieces else face

        flush = {face: whole(face) for face in self.raw_names}
        beside: dict[Edge, list[Face]] = {}
        for face in flush:
            for edge in face.edges():
                beside.setdefault(edge, []).append(face)
        kept = set(self.kept)
        joined: dict[Face, list[Face]] = {face: [] for face in flush}
        for edge, faces in beside.items():
            if (
                edge not in kept
                and len(faces) == 2
                and flush[faces[0]] == flush[faces[1]]
            ):
                joined[faces[0]].append(faces[1])
                joined[faces[1]].append(faces[0])
        group: dict[Face, int] = {}
        for number, start in enumerate(flush):
            waiting = [start]
            while waiting:
                face = waiting.pop()
                if face not in group:
                    group[face] = number
                    waiting += joined[face]
        return [
            edge
            for edge in self.kept
            if len({group[face] for face in beside.get(edge, [])}) > 1
        ]

    def age(self, name: str) -> Age:
        """Sorts names by the step that made them, and those with an id before those
        that people gave. The first is the one to go by, as later steps can only add
        names after it."""
        return age(name, self.steps)

    @property
    def shape(self) -> Solid | Compound:
        return self._merged.shape

    @property
    def names(self) -> dict[Face, list[str]]:
        """The names of every face. Faces that lie flush are one face with all their
        names, and a face that was split passes its name to every piece."""
        return self._merged.names

    @cached_property
    def beside(self) -> dict[Edge, list[Face]]:
        """The faces beside each edge of `shape`. A seam, where a round face closes on
        itself, only has that one. So has one inside a side in several pieces, as of a
        coil. The first of those is there for all of them."""
        beside: dict[Edge, list[Face]] = {}
        for face in self.names:
            for edge in set(face.edges()):
                faces = beside.setdefault(edge, [])
                if (first := self.first_piece[face]) not in faces:
                    faces.append(first)
        # In the part's own order, so that the same file always gives the same list.
        return {edge: beside[edge] for edge in self.shape.edges() if edge in beside}

    @cached_property
    def _edge_boxes(self) -> list[tuple[Edge, Vector, Vector]]:
        boxes = [(edge, edge.bounding_box()) for edge in self.whole_edges]
        room = Vector(1, 1, 1) * 1e-4
        return [(edge, box.min - room, box.max + room) for edge, box in boxes]

    def edges_around(self, places: Sequence[Vector]) -> list[Edge]:
        """Those of `whole_edges` that all of these places can be on."""
        return [
            edge
            for edge, low, high in self._edge_boxes
            if all(
                low.X <= it.X <= high.X
                and low.Y <= it.Y <= high.Y
                and low.Z <= it.Z <= high.Z
                for it in places
            )
        ]

    def edges_near(self, edge: Edge) -> list[Edge]:
        """Those of `whole_edges` whose box meets the one around this edge."""
        box = edge.bounding_box()
        return [
            other
            for other, low, high in self._edge_boxes
            if low.X <= box.max.X and box.min.X <= high.X
            if low.Y <= box.max.Y and box.min.Y <= high.Y
            if low.Z <= box.max.Z and box.min.Z <= high.Z
        ]

    @cached_property
    def first_piece(self) -> dict[Face, Face]:
        """For every face, the first one of its side. They only differ where a side is
        in pieces that run smoothly into each other, and so have the same names: the
        quarter turns of a coil, or what a thread leaves of a round face, which its seam
        cuts in one strip for each turn."""
        between: dict[Edge, list[Face]] = {}
        for face, names in self.names.items():
            if names:
                for edge in set(face.edges()):
                    between.setdefault(edge, []).append(face)
        onward: dict[Face, list[Face]] = {}
        for edge, faces in between.items():
            if len(faces) != 2:
                continue
            a, b = faces
            if self.names[a] != self.names[b] or not _runs_on(edge, a, b):
                continue
            if a.geom_type == GeomType.BSPLINE or _is_seam(edge, a, b):
                onward.setdefault(a, []).append(b)
                onward.setdefault(b, []).append(a)
        first: dict[Face, Face] = {}
        for start in self.names:
            waiting = [start]
            while waiting:
                face = waiting.pop()
                if face not in first:
                    first[face] = start
                    waiting += onward.get(face, [])
        return first

    @cached_property
    def whole_edges(self) -> dict[Edge, tuple[Edge, ...]]:
        """Every edge without the seams, and the edges of `shape` that it is made of.
        That is more than one where a seam comes out in the middle."""
        return whole_edges(self.beside)

    @property
    def edge_names(self) -> dict[Edge, list[str]]:
        """The same for every edge. Most have none of their own."""
        return self._merged.edges


def is_valid(shape: Solid | Compound) -> bool:
    """The same as `is_valid` of build123d. That asks for several cores only once the
    work is done, so it never uses them."""
    return BRepCheck_Analyzer(shape.wrapped, True, True).IsValid()


def _runs_on(edge: Edge, a: Face, b: Face) -> bool:
    """Whether one face goes on smoothly into the other over this edge."""
    middle = edge.position_at(0.5)
    ways = a.normal_at(middle), b.normal_at(middle)
    return ways[0].cross(ways[1]).length < 1e-3 and ways[0].dot(ways[1]) > 0


def _is_seam(edge: Edge, a: Face, b: Face) -> bool:
    """Whether two faces lie on one round surface, and meet where that closes."""
    return all(BRep_Tool.IsClosed_s(edge.wrapped, face.wrapped) for face in (a, b))


@dataclass(frozen=True)
class _Merged:
    """A part with its flush faces joined, and what they were joined from."""

    shape: Solid | Compound
    names: dict[Face, list[str]]
    edges: dict[Edge, list[str]]
    copy: NamedSolid
    history: BRepTools_History
    """From the copy to `shape`."""


def _joined_from[T: (Face, Edge)](
    copies: Iterable[tuple[T, T]], joined: Iterable[T], history: BRepTools_History
) -> dict[T, list[T]]:
    result: dict[T, list[T]] = {thing: [] for thing in joined}
    for old, copied in copies:
        pieces = [type(old)(it) for it in history.Modified(copied.wrapped)]
        for piece in pieces or [copied]:
            if piece in result:
                result[piece].append(old)
    return result


def extrude(
    step: str,
    face: Face,
    edges: Iterable[tuple[str, Edge]],
    points: Mapping[str, Vertex],
    way: Vector,
    *,
    reverse: bool,
    called: Mapping[str, str] | None = None,
) -> NamedSolid:
    """Push a flat face along `way`.

    "top" is the end on the side the sketch faces, whichever way it was pushed. A side
    is named after its line, arc, circle or curve, such as `plate/l1`, and the edge
    between two sides after their point, such as `plate/p1`. `edges` says which is
    which. Several sides can come from one line, and one side from two lines that lie on
    top of each other. `called` has the names that people gave to lines, by id.
    """
    prism = BRepPrimAPI_MakePrism(face.wrapped, gp_Vec(way.X, way.Y, way.Z))
    solid = Solid(TopoDS.Solid(prism.Shape()))
    near, far = as_face(prism.FirstShape()), as_face(prism.LastShape())
    names: dict[Face, list[str]] = {face: [] for face in solid.faces()}
    names[near if reverse else far].append(f"{step}/top")
    names[far if reverse else near].append(f"{step}/bottom")
    for id, edge in edges:
        for side in prism.Generated(edge.wrapped):
            names[as_face(side)].append(f"{step}/{id}")
            if called and id in called:
                names[as_face(side)].append(f"{step}/{called[id]}")
    rising = {
        Edge(TopoDS.Edge(edge)): [f"{step}/{id}"]
        for id, point in points.items()
        for edge in prism.Generated(point.wrapped)
    }
    return NamedSolid(solid, names, (step,), rising)


type Operation = Literal["add", "join", "cut", "intersect"]


def combine(
    operation: Operation,
    first: NamedSolid,
    others: Sequence[NamedSolid],
    *,
    keep_lines: bool = False,
    only_touch: bool = False,
    no_doubt: bool = False,
) -> NamedSolid | None:
    """Join solids, cut the others out of the first, or keep what they share with it.
    None if nothing is left. Raises `WrongResult` if Open CASCADE got it wrong.

    `keep_lines` keeps the lines where the others meet the first, between flush faces.
    `only_touch` is for solids that lie against each other and share no room. That is
    many times faster, and wrong if they do. `no_doubt` takes any doubt as wrong,
    instead of measuring.
    """
    match operation:
        case "add" | "join":
            work = BRepAlgoAPI_Fuse()
        case "cut":
            work = BRepAlgoAPI_Cut()
        case "intersect":
            work = BRepAlgoAPI_Common()
    if only_touch:
        work.SetGlue(BOPAlgo_GlueEnum.BOPAlgo_GlueShift)
    if not carry_out(work, _shapes([first]), _shapes(others)):
        raise RuntimeError("the solids can't be combined")
    raw = [it.raw for it in others]
    if not no_doubt:
        check(work, [first.raw], raw)
    elif is_doubtful(work, [first.raw, *raw]):
        raise WrongResult

    result = Compound(TopoDS.Compound(work.Shape()))

    def gone(thing: Face | Edge) -> bool:
        return work.IsDeleted(thing.wrapped)

    def faces(solids: Iterable[NamedSolid]) -> list[tuple[Face, list[str]]]:
        return [it for one in solids for it in one.raw_names.items() if not gone(it[0])]

    names = pass_on(faces([first]), result.faces(), work.Modified)
    before = {face for face, own in names.items() if own} if keep_lines else set[Face]()
    added = pass_on(faces(others), names, work.Modified, before)
    for face, more in added.items():
        names[face] += [name for name in more if name not in names[face]]

    every = (first, *others)
    edges = [it for one in every for it in one.raw_edges.items() if not gone(it[0])]
    edge_names = pass_on(edges, result.edges(), work.Modified)
    marks = [(edge, ["kept"]) for one in every for edge in one.kept if not gone(edge)]
    kept = pass_on(marks, result.edges(), work.Modified)
    lines = {edge for edge, mark in kept.items() if mark}
    if keep_lines:
        lines |= _edges(before) & _edges(names.keys() - before)

    solids = result.solids()
    if not solids:
        return None
    return NamedSolid(
        solids[0] if len(solids) == 1 else result,
        names,
        tuple(dict.fromkeys(step for solid in every for step in solid.steps)),
        {edge: names for edge, names in edge_names.items() if names},
        tuple(edge for edge in kept if edge in lines),
        first.frames.with_others([it.frames for it in others]),
    )


def does_something(
    operation: Operation, first: NamedSolid, others: Sequence[NamedSolid]
) -> bool:
    """Whether an add has something outside the first solid, a cut something inside, or
    the first solid something outside those that it is to share all of.

    This looks at that piece itself. Next to a big part, a small change in volume can't
    be told from rounding error.
    """
    if operation in {"add", "join"}:
        work, one, other = BRepAlgoAPI_Cut(), others, [first]
    elif operation == "intersect":
        work, one, other = BRepAlgoAPI_Cut(), [first], others
    else:
        work, one, other = BRepAlgoAPI_Common(), [first], others
    if not carry_out(work, _shapes(one), _shapes(other)):
        raise RuntimeError("the solids can't be compared")
    pieces = Compound(TopoDS.Compound(work.Shape())).solids()
    # Twice the volume for its surface is about how thick a thin piece is.
    return any(2 * abs(it.volume) > THINNEST * it.area for it in pieces)


def adds_up(
    operation: Operation,
    first: NamedSolid,
    others: Sequence[NamedSolid],
    changed: NamedSolid | None,
) -> bool:
    """Whether the volume is what it has to be, by what the solids have in common. Open
    CASCADE can miss where they meet, and then gives back one of them, or half of it."""
    from everydaycad.measure import volume

    # What an intersect has to leave is seen from what a cut takes away.
    is_shared = operation == "intersect"
    work = BRepAlgoAPI_Cut() if is_shared else BRepAlgoAPI_Common()
    if not carry_out(work, _shapes([first]), _shapes(others)):
        return False
    shared = Compound(TopoDS.Compound(work.Shape())).solids()
    common = sum(volume(it) for it in shared)
    old, more = volume(first.raw), sum(volume(it.raw) for it in others)
    want = old - common + (more if operation in {"add", "join"} else 0)
    now = volume(changed.raw) if changed else 0.0
    return abs(now - want) <= 1e-3 + 1e-7 * old + 1e-5 * more


def has_loose_piece(changed: NamedSolid, before: NamedSolid) -> bool:
    """Whether a piece has nothing in it of what was there before the last add.

    Counting pieces isn't enough: an add can join two and leave a loose one.
    """

    def is_old(face: Face) -> bool:
        names = changed.raw_names[face]
        return any(name.partition("/")[0] in before.steps for name in names)

    def share_space(piece: Solid, old: Solid) -> bool:
        work = BRepAlgoAPI_Common()
        if not carry_out(work, list_of([piece]), list_of([old])):
            raise RuntimeError("the solids can't be compared")
        return Compound(TopoDS.Compound(work.Shape())).volume > 0

    # An old piece that is all inside the new shape has none of its faces left. Looking
    # for that is slow, so it's only done for pieces without any old face, and only
    # with the old ones that are near.
    new = [it for it in changed.raw.solids() if not any(map(is_old, it.faces()))]
    olds = [(it, it.bounding_box()) for it in before.raw.solids()] if new else []

    def swallowed_some(piece: Solid) -> bool:
        box = piece.bounding_box()
        return any(
            box.intersects(old_box) and share_space(piece, old) for old, old_box in olds
        )

    return not all(map(swallowed_some, new))


def _unify(
    shape: Solid | Compound, kept: Iterable[Edge] = (), faces_too: bool = True
) -> ShapeUpgrade_UnifySameDomain:
    """Make faces that lie flush into one, except across the lines to keep."""
    work = ShapeUpgrade_UnifySameDomain(shape.wrapped, True, faces_too, False)
    for edge in kept:
        work.KeepShape(edge.wrapped)
    work.Build()
    return work


WAYS = TopAbs_Orientation.TopAbs_FORWARD, TopAbs_Orientation.TopAbs_REVERSED


def _outline(face: Face) -> None:
    """A ring made of two halves becomes a face without any edge, not even a seam. STEP
    files leave out such a face, and nothing says so. This gives it a seam, in place."""
    plain = TopoDS.Face(face.wrapped.Oriented(TopAbs_Orientation.TopAbs_FORWARD))
    fix = ShapeFix_Face(plain)
    fix.FixAddNaturalBound()
    plain.Free(True)  # Otherwise it can't change, as it is in a solid.
    for wire in Face(fix.Face()).wires():
        BRep_Builder().Add(plain, wire.wrapped)
    plain.Free(False)


def _settle_on_cone(face: Face) -> None:
    """Joining cones that lie in one line can put edges at the wrong place on the new
    cone: Open CASCADE moves them by what is right along its axis, and not along its
    slope. In space they are right, so nothing shows, but the volume is wrong. This puts
    them where they are in space."""
    cone = BRepAdaptor_Surface(face.wrapped, False).Cone()
    for edge in face.edges():
        for way in WAYS:  # A seam has two lines on the cone.
            turned = TopoDS.Edge(edge.wrapped.Oriented(way))
            line, start, end = BRep_Tool.CurveOnSurface_s(turned, face.wrapped)
            middle = (start + end) / 2
            place = BRepAdaptor_Curve(turned).Value(middle)
            off = ElSLib.Parameters_s(cone, place)[1] - line.Value(middle).Y()
            if abs(off) > 1e-7:
                line.Translate(gp_Vec2d(0, off))


def _edges(faces: Iterable[Face]) -> set[Edge]:
    return {edge for face in faces for edge in face.edges()}


def pass_on[T: (Face, Edge)](
    old: Iterable[tuple[T, list[str]]],
    new: Iterable[T],
    modified: Callable[[TopoDS.TopoDS_Shape], Iterable[TopoDS.TopoDS_Shape]],
    taken: Set[T] = frozenset(),
) -> dict[T, list[str]]:
    """Give each new face or edge the names of the old ones it came from.

    Those that are `taken` only get a name if nothing else can have it.
    """
    result: dict[T, list[str]] = {thing: [] for thing in new}
    for thing, names in old:
        same = [type(thing)(piece) for piece in modified(thing.wrapped)] or [thing]
        there = [piece for piece in same if piece in result]
        for piece in [piece for piece in there if piece not in taken] or there:
            result[piece] += [n for n in names if n not in result[piece]]
    return result


def carry_out(
    work: BRepAlgoAPI_BooleanOperation | BRepAlgoAPI_Splitter,
    first: NCollection_List[TopoDS.TopoDS_Shape],
    others: NCollection_List[TopoDS.TopoDS_Shape],
) -> bool:
    """Whether Open CASCADE could do it."""
    # Otherwise it may change the solids it is given, and later steps, or a later
    # rebuild, use those again.
    work.SetNonDestructive(True)
    work.SetArguments(first)
    work.SetTools(others)
    work.Build()
    return work.IsDone() and not work.HasErrors()


def _shapes(solids: Iterable[NamedSolid]) -> NCollection_List[TopoDS.TopoDS_Shape]:
    return list_of(solid.raw for solid in solids)


def list_of(
    solids: Iterable[Face | Solid | Compound],
) -> NCollection_List[TopoDS.TopoDS_Shape]:
    shapes = NCollection_List[TopoDS.TopoDS_Shape]()
    for solid in solids:
        shapes.Append(solid.wrapped)
    return shapes


def as_face(shape: TopoDS.TopoDS_Shape) -> Face:
    return Face(TopoDS.Face(shape))
