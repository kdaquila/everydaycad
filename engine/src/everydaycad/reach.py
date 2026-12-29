"""Pushes a flat face until something stops it: a face, or whatever part comes next.

It is pushed too far first, then split where it meets what stops it. The piece that is
left starts at the sketch and ends there. Its names are the same as if it had gone by a
distance, so what stopped it made the `top`, or the `bottom` if it went the other way.

Nothing here guesses. Either all of the outline gets there, or it is refused.
"""

from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, replace
from math import atan2, cos, hypot, pi

from build123d import Compound, Edge, Face, GeomType, Plane, Solid, Vector
from nanocct import TopoDS
from nanocct.BRepAdaptor import BRepAdaptor_Surface
from nanocct.BRepAlgoAPI import (
    BRepAlgoAPI_BooleanOperation,
    BRepAlgoAPI_Common,
    BRepAlgoAPI_Cut,
    BRepAlgoAPI_Splitter,
)
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Copy, BRepBuilderAPI_MakeFace
from nanocct.BRepPrimAPI import BRepPrimAPI_MakePrism
from nanocct.BRepTools import BRepTools
from nanocct.gp import gp_Dir, gp_Pln, gp_Pnt, gp_Vec
from nanocct.TopAbs import TopAbs_ShapeEnum

from everydaycad.doubting import WrongResult, check, check_split
from everydaycad.faces import FlatFace
from everydaycad.naming import (
    THINNEST,
    NamedSolid,
    as_face,
    carry_out,
    extrude,
    list_of,
    pass_on,
)

FARTHEST = 100_000
"""In mm. A face that is only met farther away than this counts as never met."""
MISSES = (
    "This cut misses the part. Check where the sketch is, "
    'or make the cut go the opposite way ("reverse").'
)
LEVEL = (
    1e-6  # how much a way may rise from a face, for its length, and still lie along it
)


@dataclass(frozen=True)
class Push:
    """An area of a sketch, and which way it goes."""

    step: str
    flat: FlatFace
    way: Vector
    """1 mm long."""
    reverse: bool
    called: Mapping[str, str]
    """The names that people gave to its lines, by id."""

    @property
    def start(self) -> Face:
        return self.flat.face

    @property
    def near(self) -> str:
        """What the end at the sketch is called."""
        return f"{self.step}/{'top' if self.reverse else 'bottom'}"

    @property
    def far(self) -> str:
        return f"{self.step}/{'bottom' if self.reverse else 'top'}"

    def corners(self, length: float = 0) -> list[Vector]:
        """Of a box around the widest that it gets, seen from the front, when it goes
        this far."""
        return _corners(self.start)

    def toward(self, length: float) -> NamedSolid:
        """This far, unless it closes up before. Then as far as it goes."""
        return self.by(length)

    def closes_before(self, length: float) -> float | None:
        """Where it closes up, if it doesn't get this far."""
        return None

    def by(self, length: float) -> NamedSolid:
        flat = self.flat
        return extrude(
            self.step,
            flat.face,
            flat.edges,
            flat.points,
            self.way * length,
            reverse=self.reverse,
            called=self.called,
        )


type _Work = BRepAlgoAPI_BooleanOperation | BRepAlgoAPI_Splitter


class NotReached(ValueError):
    """What should stop it doesn't, or not everywhere."""


class ClosesUp(NotReached):
    """Its taper leaves nothing of it before it gets there."""


class Misses(NotReached):
    """A cut that doesn't meet the part."""

    def __init__(self) -> None:
        super().__init__(MISSES)


class WrongFace(NotReached):
    """Another face has to be picked."""


def own_copy(face: Face) -> Face:
    """One that shares nothing with the solid it is on."""
    return as_face(BRepBuilderAPI_Copy(face.wrapped).Shape())


def own_edge(edge: Edge) -> Edge:
    """The same for an edge."""
    return Edge(TopoDS.Edge(BRepBuilderAPI_Copy(edge.wrapped).Shape()))


def push_to_face(push: Push, target: Face) -> NamedSolid:
    """Up to a face. A flat or round one goes on past its edges, as far as it takes."""
    start, way, kind = push.start, push.way, target.geom_type
    if kind == GeomType.PLANE:
        length, ends = _all_the_way(push, lambda at: _flat_ends(at, way, target))
    elif kind == GeomType.CYLINDER:
        length, ends = _all_the_way(push, lambda at: _round_ends(at, way, target))
    else:
        length, ends = _length_past(start, way, [target]), [target]
    long = push.toward(length)
    found, cuts, wrong = None, False, None
    try:
        found, cuts = _stopped_by(push, long, ends, target)
    except WrongResult as error:
        wrong = error
    if not found and push.corners(length) != push.corners():
        # Where a leaning side just happens to end on the edge of what stops it, Open
        # CASCADE can miss that they meet. Then going on a bit farther helps.
        longer = push.toward(length * 1.013 + 0.37)
        found, _ = _stopped_by(push, longer, ends, target)
    if found:
        return found
    if wrong:
        raise wrong
    if far := push.closes_before(length):
        message = f"With this taper, it closes up after about {far:.3g} mm, before it "
        raise ClosesUp(message + "gets there. Make the taper smaller.")
    # Which of the two it is only matters for what to say.
    if not any(_touches(long, end) for end in ends):
        raise WrongFace(
            "This never gets to that face. Turn it round, or pick another face."
        )
    if kind == GeomType.PLANE or cuts:
        message = (
            "That face touches the sketch or cuts through it, so there is nowhere "
        )
        message += "to go for some of it. "
        raise WrongFace(message + "Pick another face, or move the sketch.")
    message = "That face doesn't reach across all of this. Make the sketch smaller, "
    raise WrongFace(message + "or pick another face.")


def _stopped_by(
    push: Push, long: NamedSolid, ends: Sequence[Face], target: Face
) -> tuple[NamedSolid | None, bool]:
    """The piece from the sketch to the first of these that stops all of it, and
    whether one of them cut it up."""
    cuts, wrong = False, None
    for end in ends:
        try:
            started = _started(push, long, end)
        except WrongResult as error:
            wrong = error  # Another one can still stop it.
            continue
        if len(started) == 1 and started[0].is_stopped(push.way):
            return started[0].solid, cuts
        cuts = cuts or len(started) > 1
        # Past the near side of a cylinder there is no going on to the far one.
        is_round = target.geom_type == GeomType.CYLINDER
        if is_round and end is not target and _touches(long, end):
            break
    if wrong:
        raise wrong
    return None, cuts


def heights(shape: Face | Solid | Compound, plane: Plane) -> tuple[float, float]:
    """How far below and above a plane it goes."""
    box = shape.moved(plane.location.inverse()).bounding_box()
    return box.min.Z, box.max.Z


def in_the_way(start: Face, way: Vector, solid: Solid | Compound) -> Compound | None:
    """What of a solid is straight ahead of a face, this far."""
    ahead = Solid(
        TopoDS.Solid(BRepPrimAPI_MakePrism(own_copy(start).wrapped, _vec(way)).Shape())
    )
    return common(ahead, solid)


def common(one: Solid | Compound, other: Solid | Compound) -> Compound | None:
    """What is in both of them."""
    work = BRepAlgoAPI_Common()
    _do(work, [one], [other])
    found = _result(work)
    return found if _has_volume(found) else None


def push_to_next(push: Push, parts: Sequence[NamedSolid]) -> list[NamedSolid]:
    """Through the open until it meets one of these parts, everywhere."""
    far = _length_past(push.start, push.way, [part.raw for part in parts])
    long = push.toward(far)
    work = BRepAlgoAPI_Cut()
    _do(work, [long.raw], [part.raw for part in parts])
    check(work, [long.raw], [part.raw for part in parts])
    pieces = _pieces(work, push, long, _faces_of(parts))
    started = [piece for piece in pieces if piece.starts]
    if not started:
        message = "This starts inside a part, so there is no open space to fill. "
        raise NotReached(message + "Move the sketch, or turn it round.")
    if any(it.is_open for it in started) and (closed := push.closes_before(far)):
        message = f"With this taper, it closes up after about {closed:.3g} mm, before "
        raise ClosesUp(message + "something stops it. Make the taper smaller.")
    if any(piece.is_open for piece in started):
        message = "Some of this misses everything, so nothing stops it there. Make the "
        message += "sketch smaller, turn it round, or go up to a flat face, which also "
        raise NotReached(message + "works beside it.")
    if any(piece.goes_back(push.way) for piece in started):
        message = "Something is in the way of only some of this. Pick the face to go "
        raise NotReached(message + "up to, or make the sketch smaller.")
    return [piece.solid for piece in started]


def push_through_next(push: Push, part: NamedSolid) -> list[NamedSolid]:
    """Through the first of the part that it meets, until it is out again."""
    way = push.way
    length = _length_past(push.start, way, [part.raw])
    long = push.toward(length)
    work = BRepAlgoAPI_Common()
    _do(work, [long.raw], [part.raw])
    check(work, [long.raw], [part.raw])
    pieces = list(_pieces(work, push, long, _faces_of([part])))
    if not pieces:
        raise Misses

    def is_behind(piece: _Piece, other: _Piece) -> bool:
        """Whether some of this comes after the other one."""
        shadows = [
            Solid(TopoDS.Solid(shadow.Shape()))
            for cap in other.caps
            for face in _facing(cap, way)
            for shadow in [BRepPrimAPI_MakePrism(face.wrapped, _vec(way * length))]
        ]
        if not shadows:
            return False
        work = BRepAlgoAPI_Common()
        _do(work, [piece.solid.raw], shadows)
        return _has_volume(_result(work))

    first = [
        it for it in pieces if not any(is_behind(it, o) for o in pieces if o != it)
    ]
    if not first or any(is_behind(piece, piece) for piece in first):
        message = "Only some of this comes out of the part and goes in again. Make the "
        raise NotReached(message + "sketch smaller, or cut to a distance or a face.")
    return [piece.solid for piece in first]


class _Piece:
    """One of the solids that a long push was split into."""

    def __init__(
        self, solid: NamedSolid, caps: list[Face], *, starts: bool, is_open: bool
    ) -> None:
        self.solid = solid
        self.caps = caps
        """Its faces that something else made."""
        self.starts = starts
        """Whether it touches the sketch."""
        self.is_open = is_open
        """Whether it goes on to the far end, so that nothing stopped it."""

    def goes_back(self, way: Vector) -> bool:
        """Whether some of it lies behind what stopped it, reached from the side."""
        return any(min(_rises(cap, way)) < -_slack(cap) for cap in self.caps)

    def is_stopped(self, way: Vector) -> bool:
        return bool(self.caps) and not self.is_open and not self.goes_back(way)


def _started(push: Push, long: NamedSolid, end: Face) -> list[_Piece]:
    """What touches the sketch, once a face has split a long push."""
    work = BRepAlgoAPI_Splitter()
    _do(work, [long.raw], [end])
    check_split(work, long.raw, end)
    return [it for it in _pieces(work, push, long, [end]) if it.starts]


def _touches(long: NamedSolid, end: Face) -> bool:
    work = BRepAlgoAPI_Common()
    _do(work, [end], [long.raw])
    return _result(work).area > THINNEST


def _pieces(
    work: _Work,
    push: Push,
    long: NamedSolid,
    stops: Iterable[Face],
) -> Iterator[_Piece]:
    """What is left of a long push, with the names that belong on it."""
    result = _result(work)
    every = result.faces()
    kept = [it for it in long.raw_names.items() if not work.IsDeleted(it[0].wrapped)]
    names = pass_on(kept, every, work.Modified)
    edges = [it for it in long.raw_edges.items() if not work.IsDeleted(it[0].wrapped)]
    edge_names = pass_on(edges, result.edges(), work.Modified)
    stopping = [(it, ["stop"]) for it in stops if not work.IsDeleted(it.wrapped)]
    stopped = pass_on(stopping, every, work.Modified)

    for solid in result.solids():
        if not _has_volume(solid):
            continue
        faces = solid.faces()
        own = {face: [*names[face]] for face in faces}
        starts = any(push.near in each for each in own.values())
        is_open = any(push.far in each for each in own.values())
        caps = [face for face in faces if stopped[face] and not own[face]]
        for face in caps:
            own[face] = [push.far]
        rising = {
            edge: found for edge in solid.edges() if (found := edge_names.get(edge))
        }
        named = replace(long, raw=solid, raw_names=own, raw_edges=rising)
        yield _Piece(named, caps, starts=starts, is_open=is_open)


# What a face is like where it goes on past its edges, and how far to push to get there


def _all_the_way(
    push: Push, find: Callable[[list[Vector]], tuple[float, list[Face]]]
) -> tuple[float, list[Face]]:
    """How far to push, and what is there. What gets wider on the way may have to go
    farther for that, and so gets wider still."""
    length = 0.0
    corners = push.corners()
    while True:
        far, ends = find(corners)
        wider = push.corners(far)
        if far <= length * (1 + 1e-9) or wider == corners:
            return far, ends
        length, corners = far, wider


def _flat_ends(
    corners: list[Vector], way: Vector, target: Face
) -> tuple[float, list[Face]]:
    out = target.normal_at()
    rise = way.dot(out)
    if abs(rise) < LEVEL:
        raise _never()
    middle = target.center()
    far = max((middle - corner).dot(out) / rise for corner in corners)
    if far > FARTHEST:
        raise _never()
    length = _with_room(max(far, 0))
    # Around where the middle of the push goes through it, and wider than all of it.
    size = _size(corners)
    center = _middle(corners)
    at = center + way * ((middle - center).dot(out) / rise)
    reach = 2 * (size + 1) / abs(rise)
    flat = gp_Pln(_pnt(at), gp_Dir(*out))
    made = BRepBuilderAPI_MakeFace(flat, -reach, reach, -reach, reach)
    return length, [Face(made.Face())]


def _round_ends(
    corners: list[Vector], way: Vector, target: Face
) -> tuple[float, list[Face]]:
    """The face itself, then each half of the whole cylinder that it is on one side of:
    the half that is met first, and the one that is met from the inside."""
    surface = BRepAdaptor_Surface(target.wrapped, True).Cylinder()
    axes = surface.Position()
    x, y, along = (
        Vector(it.X(), it.Y(), it.Z())
        for it in (axes.XDirection(), axes.YDirection(), axes.Direction())
    )
    base = Vector(surface.Location())
    across = hypot(way.dot(x), way.dot(y))  # 0 if it goes along the cylinder
    if across < LEVEL:
        raise _never()
    apart = max(
        hypot((corner - base).dot(x), (corner - base).dot(y)) for corner in corners
    )
    length = _with_room((apart + surface.Radius()) / across)
    if length > FARTHEST:
        raise _never()
    heights = [
        (at - base).dot(along)
        for corner in corners
        for at in (corner, corner + way * length)
    ]
    low, high = _with_room(-min(heights)), _with_room(max(heights))
    ahead = atan2(way.dot(y), way.dot(x))  # where on the circle it goes out again

    def half(middle: float) -> Face:
        low_turn, high_turn = middle - pi / 2, middle + pi / 2
        made = BRepBuilderAPI_MakeFace(surface, low_turn, high_turn, -low, high)
        return Face(made.Face())

    # Only the halves that the face is a part of.
    turn_a, turn_b, _, _ = BRepTools.UVBounds_s(target.wrapped)
    count = 24
    turns = [turn_a + (turn_b - turn_a) * (n + 0.5) / count for n in range(count)]
    rises = [cos(turn - ahead) for turn in turns]
    ends = [target]
    if any(rise < -LEVEL for rise in rises):
        ends.append(half(ahead + pi))
    if any(rise > LEVEL for rise in rises):
        ends.append(half(ahead))
    return length, ends


def _length_past(
    start: Face, way: Vector, things: Iterable[Face | Solid | Compound]
) -> float:
    """Far enough to be past all of these."""
    near = min(corner.dot(way) for corner in _corners(start))
    far = max((c.dot(way) for it in things for c in _corners(it)), default=near)
    return _with_room(max(far - near, 0))


def _never() -> WrongFace:
    message = "That face runs along the way this goes, so it never gets there. "
    return WrongFace(message + "Pick another face.")


def _with_room(length: float) -> float:
    return length * 1.01 + 1


# Small things


def _do(
    work: _Work,
    first: Iterable[Face | Solid | Compound],
    others: Iterable[Face | Solid | Compound],
) -> None:
    if not carry_out(work, list_of(first), list_of(others)):
        raise RuntimeError("it can't be split where it should stop")


def _result(work: _Work) -> Compound:
    shape = work.Shape()  # just the solid itself, if nothing splits it
    if shape.ShapeType() == TopAbs_ShapeEnum.TopAbs_COMPOUND:
        return Compound(TopoDS.Compound(shape))
    return Compound(children=[Solid(TopoDS.Solid(shape))])


def _faces_of(parts: Iterable[NamedSolid]) -> list[Face]:
    return [face for part in parts for face in part.raw_names]


SWEPT = (GeomType.CYLINDER, GeomType.EXTRUSION)
"""A curve pushed straight on. Which way it faces only changes along the curve."""


def _is_swept(cap: Face) -> bool:
    if cap.geom_type != GeomType.BSPLINE:
        return cap.geom_type in SWEPT
    # A fillet can leave the side of an extrude as a free surface.
    free = BRepAdaptor_Surface(cap.wrapped).BSpline()
    if free.VDegree() != 1 or free.NbVPoles() != 2 or free.IsURational():
        return False
    over = [
        gp_Vec(free.Pole(number, 1), free.Pole(number, 2))
        for number in range(1, free.NbUPoles() + 1)
    ]
    return all((it - over[0]).Magnitude() < 1e-9 * over[0].Magnitude() for it in over)


def _rises(cap: Face, way: Vector) -> list[float]:
    """How much a face points along this way, all over it."""
    if cap.geom_type == GeomType.PLANE:
        return [cap.normal_at().dot(way)]
    if _is_swept(cap):
        # The face is somewhere on each of these lines, however thin or hollow it is.
        return [_rise(cap, way, step / TURNS) for step in range(TURNS + 1)]
    count = 7
    places = [(n + 0.5) / count for n in range(count)]
    spots = [(u, v) for u in places for v in places]
    inside = [it for it in spots if cap.is_inside(cap.position_at(*it), 1e-5)]
    # When it is too thin to find, all of the surface counts, so it is rather refused.
    return [cap.normal_at(*it).dot(way) for it in inside or spots]


TURNS = 48


HAIR = 1e-6  # of a curve
"""How far from its ends to ask which way a face points. Right at one without a handle
the curve stands still, so nothing tells."""


def _out(cap: Face, along: float) -> Vector:
    """Which way a swept face points there."""
    return cap.normal_at(min(max(along, HAIR), 1 - HAIR), 0.5)


def _rise(cap: Face, way: Vector, along: float) -> float:
    return _out(cap, along).dot(way)


EDGE = 1e-2
"""How much a face has to point along a way to be swept that way. With less, Open
CASCADE can't use the solid. What this leaves out at the edge of a round face is only
as wide as 1/20000 of its radius."""


def _facing(cap: Face, way: Vector) -> list[Face]:
    """The parts of a face that point along this way."""
    rises = _rises(cap, way)
    if not _is_swept(cap):
        return [cap] if max(rises) > _slack(cap) else []
    if min(rises) > EDGE:
        return [cap]
    # Cut straight through where it turns away. What is left has no two places behind
    # each other, so pushing it on makes a sound solid.
    size = 2 * _size(_corners(cap)) + 1
    knives: list[Face] = []
    for step in range(TURNS):
        low, high = step / TURNS, (step + 1) / TURNS
        does_rise = rises[step] > EDGE
        if does_rise == (rises[step + 1] > EDGE):
            continue
        for _ in range(50):
            middle = (low + high) / 2
            if (_rise(cap, way, middle) > EDGE) == does_rise:
                low = middle
            else:
                high = middle
        at, out = cap.position_at(low, 0.5), _out(cap, low)
        across = out.cross(cap.position_at(low, 1) - cap.position_at(low, 0))
        flat = gp_Pln(_pnt(at), gp_Dir(*across))
        made = BRepBuilderAPI_MakeFace(flat, -size, size, -size, size)
        knives.append(Face(made.Face()))
    if not knives:
        return []
    work = BRepAlgoAPI_Splitter()
    _do(work, [cap], knives)
    return [it for it in _result(work).faces() if _rise(it, way, 0.5) > EDGE]


def _slack(cap: Face) -> float:
    """How much of the other way doesn't count, as it is only from rounding. Where a
    round face turns away, a tiny step along it already changes this much."""
    return LEVEL if cap.geom_type == GeomType.PLANE else 1e-3


def _has_volume(shape: Solid | Compound) -> bool:
    return any(2 * abs(it.volume) > THINNEST * it.area for it in shape.solids())


def _corners(shape: Face | Solid | Compound) -> list[Vector]:
    """Of a box around it."""
    box = shape.bounding_box()
    return [
        Vector(x, y, z)
        for x in (box.min.X, box.max.X)
        for y in (box.min.Y, box.max.Y)
        for z in (box.min.Z, box.max.Z)
    ]


def _middle(corners: list[Vector]) -> Vector:
    return (corners[0] + corners[-1]) * 0.5


def _size(corners: list[Vector]) -> float:
    return (corners[-1] - corners[0]).length


def _pnt(at: Vector) -> gp_Pnt:
    return gp_Pnt(at.X, at.Y, at.Z)


def _vec(way: Vector) -> gp_Vec:
    return gp_Vec(way.X, way.Y, way.Z)
