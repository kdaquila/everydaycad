"""Makes a solid that goes from one outline to the next, and names what that makes.

`meeting.py` says which place on one outline meets which on the next. So both are cut in
as many pieces, and Open CASCADE only has to put a side between each two. It could also
match them itself, but it cuts lines up without saying which piece is which.

Each outline has an id. A side is named after a line and the outline that it is in, such
as `vase/l1(s1)`. Where a loft goes straight, the outlines in the middle have a side to
each neighbor, so those are told apart by where they go: `vase/l1(s2-s3)`. The edge that
starts at a corner is named after its point in the same way, and `end(s1)` is the flat
end at an outline. So names don't change if the order does, as long as the same two
outlines are neighbors.

This knows nothing of files. From code, `loft` does it all, and `lines_between` only
says what meets.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import cached_property
from itertools import pairwise, permutations

from build123d import Edge, Face, GeomType, Plane, Solid, Vector
from nanocct import TopoDS
from nanocct.BRep import BRep_Builder, BRep_Tool
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Check
from nanocct.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeVertex
from nanocct.BRepOffsetAPI import BRepOffsetAPI_ThruSections
from nanocct.Geom import Geom_Plane
from nanocct.GeomLib import GeomLib_IsPlanarSurface
from nanocct.gp import gp_Pnt
from nanocct.TopLoc import TopLoc_Location

from everydaycad.areas import Region, SketchAreas
from everydaycad.faces import curve_in_space, place_in_space
from everydaycad.flat import Round
from everydaycad.format import tagged
from everydaycad.measure import volume
from everydaycad.meeting import (
    Loop,
    NotMet,
    Pair,
    Pin,
    Spot,
    Turned,
    carry,
    is_free,
    match,
)
from everydaycad.naming import NamedSolid, as_face, combine

EXACT = 1e-7  # mm, what Open CASCADE takes to be the same place
PRECISE = 1e-6  # mm. How far a smooth side may be off.
SHORTEST = 1e-3  # mm. A shorter piece of an outline makes no side.
LEVEL = 1e-3  # How little a sketch can face the way that a loft goes.
MOST_SECTIONS = 50


class NotLofted(ValueError):
    """Why this can't be lofted, in plain words."""

    def __init__(self, why: str, section: str = "", pin: str = "") -> None:
        super().__init__(why)
        self.section = section
        """The id of the outline that this is about, if it is about one."""
        self.pin = pin
        """The same for a pin."""


@dataclass(frozen=True)
class Section:
    """One outline, with the holes in it."""

    id: str
    called: str
    """What a message calls it."""
    region: Region
    areas: SketchAreas
    plane: Plane
    names: Mapping[str, str]
    """The names that people gave to lines, by id."""

    @cached_property
    def middle(self) -> Vector:
        loop = Loop(self.region.outside, self.areas)
        return place_in_space(loop.middle, self.plane)


@dataclass(frozen=True)
class Tip:
    """A point that a loft starts or ends in."""

    id: str
    called: str
    middle: Vector


@dataclass(frozen=True)
class MeetingLine:
    """Goes from a place on one outline to the one that it meets on the next."""

    sections: tuple[str, str]
    spots: tuple[Spot, Spot]
    places: tuple[Vector, Vector]
    pin: str
    """The id of the pin that says so, if one does."""


@dataclass(frozen=True)
class _Ring:
    """One loop of a section, in space."""

    section: Section
    loop: Loop
    facing: Vector
    """The way that the loft goes through it."""

    def turned(self, other: "_Ring") -> Turned:
        """How a place on this looks on another one, after the least of a turn."""
        plane, there = self.section.plane, other.section.plane
        seen = [
            _leaned(it, self.facing, other.facing) for it in (plane.x_dir, plane.y_dir)
        ]
        x, y = (complex(it.dot(there.x_dir), it.dot(there.y_dir)) for it in seen)
        return x, y

    def at(self, place: float) -> Vector:
        return place_in_space(self.loop.place(place), self.section.plane)


type _Chain = list[_Ring | Tip]


def _leaned(way: Vector, before: Vector, after: Vector) -> Vector:
    """A direction, turned along with the one that `before` turns into."""
    around, along = before.cross(after), before.dot(after)
    if around.length < 1e-9:
        if along > 0:
            return way
        # Half a turn could be around anything. This is the same every time.
        x = min(
            (Vector(1, 0, 0), Vector(0, 1, 0), Vector(0, 0, 1)),
            key=lambda it: abs(it.dot(before)),
        )
        around = before.cross(x).normalized()
        return around * (2 * way.dot(around)) - way
    return (
        way * along
        + around.cross(way)
        + around * (around.dot(way) * (1 - along) / around.length**2)
    )


# What meets


def _lay_out(sections: Sequence[Section | Tip]) -> list[_Chain]:
    """The outline of every section, and the same for each hole."""
    if len(sections) < 2:
        raise NotLofted("A loft needs two outlines, or an outline and a point.")
    if len(sections) > MOST_SECTIONS:
        raise NotLofted(f"A loft can have {MOST_SECTIONS} outlines at most.")
    for section in sections[1:-1]:
        if isinstance(section, Tip):
            message = "A loft can only start or end in a point, and not go through one."
            raise NotLofted(message, section.id)
    first = next((it for it in sections if isinstance(it, Section)), None)
    if first is None:
        raise NotLofted("A loft needs an outline, and not only points.")
    count = len(first.region.holes)
    for section in sections:
        if isinstance(section, Tip):
            if count:
                message = f"{first.called} has a hole in it, and that can't end in a "
                raise NotLofted(message + "point. End in an outline.", section.id)
        elif (own := len(section.region.holes)) != count:
            message = f"{section.called} has {_holes(own)}, and {first.called} has "
            message += f"{_holes(count)}. All outlines need as many, as each hole goes "
            raise NotLofted(message + "all the way through.", section.id)

    ways = _facing(sections)
    chains: list[_Chain] = [[] for _ in range(count + 1)]
    before: list[_Ring] = []
    for section, way in zip(sections, ways, strict=True):
        if isinstance(section, Tip):
            chains[0].append(section)
            continue
        is_turned = way.dot(section.plane.z_dir) < 0
        try:
            rings = [
                _Ring(section, Loop(outline, section.areas, turned=is_turned), way)
                for outline in (section.region.outside, *section.region.holes)
            ]
            # A hole goes round the other way than an outline, and stays on that.
            for ring in rings:
                _ = ring.loop.joints
        except NotMet as error:
            raise NotLofted(str(error), section.id) from error
        if before:
            rings = [rings[0], *_nearest(before, rings)]
        for chain, ring in zip(chains, rings, strict=True):
            chain.append(ring)
        before = rings
    return chains


def _holes(count: int) -> str:
    return {0: "no hole", 1: "1 hole"}.get(count, f"{count} holes")


def _facing(sections: Sequence[Section | Tip]) -> list[Vector]:
    """Which way a loft goes through each section, square to it."""
    found: list[Vector | None] = []
    for index, section in enumerate(sections):
        if isinstance(section, Tip):
            found.append(Vector(0, 0, 1))
            continue
        around = sections[max(index - 1, 0) : index + 2]
        way = around[-1].middle - around[0].middle
        along = way.dot(section.plane.z_dir) / (way.length or 1)
        z = section.plane.z_dir
        found.append(None if abs(along) < LEVEL else z if along > 0 else -z)
    # One that it goes along rather than through goes by the nearest that isn't.
    known = [
        (index, way)
        for index, (way, it) in enumerate(zip(found, sections, strict=True))
        if way is not None and isinstance(it, Section)
    ]
    ways: list[Vector] = []
    for index, (way, section) in enumerate(zip(found, sections, strict=True)):
        if way is None:
            assert isinstance(section, Section)
            z = section.plane.z_dir
            near = min(known, key=lambda it: abs(it[0] - index), default=(0, z))[1]
            way = z if near.dot(z) >= 0 else -z
        ways.append(way)
    return ways


def _nearest(before: Sequence[_Ring], rings: Sequence[_Ring]) -> list[_Ring]:
    """The holes in the order of those that they go on from: where they are in their
    outline, with the least of a move for all together."""
    one, other = before[0], rings[0]
    x, y = one.turned(other)

    def off(hole: _Ring, outline: _Ring) -> complex:
        return (hole.loop.middle - outline.loop.middle) / outline.loop.size

    ours = [off(it, one) for it in before[1:]]
    ours = [x * it.real + y * it.imag for it in ours]
    theirs = [off(it, other) for it in rings[1:]]
    count = len(ours)
    if count <= 6:
        ways = permutations(range(count))
        best = min(
            ways,
            key=lambda way: round(
                sum(abs(a - theirs[it]) ** 2 for a, it in zip(ours, way, strict=True)),
                6,
            ),
        )
        return [rings[1 + it] for it in best]
    left = [*range(count)]
    found: list[_Ring] = []
    for a in ours:
        near = min(left, key=lambda it: round(abs(a - theirs[it]), 6))
        left.remove(near)
        found.append(rings[1 + near])
    return found


def _pins_on(
    pins: Sequence[Pin], chains: Sequence[_Chain]
) -> list[dict[tuple[str, str], dict[str, Pair]]]:
    """For each chain, the pins between every two neighbors. A pin between two that
    aren't neighbors rests."""
    found: list[dict[tuple[str, str], dict[str, Pair]]] = [{} for _ in chains]
    order = {
        it.id if isinstance(it, Tip) else it.section.id: n
        for n, it in enumerate(chains[0])
    }
    for pin in pins:
        ends = sorted(pin.ends, key=lambda it: order.get(it[0], -1))
        ids = ends[0][0], ends[1][0]
        if (
            ids[0] not in order
            or ids[1] not in order
            or order[ids[1]] - order[ids[0]] != 1
        ):
            continue
        where: list[tuple[int, float]] = []
        for section, spot in ends:
            why = ""
            for number, chain in enumerate(chains):
                ring = chain[order[section]]
                if isinstance(ring, Tip):
                    message = f"{ring.called} is a point, so all corners meet there."
                    raise NotLofted(f"{message} Take this out.", pin=pin.id)
                try:
                    where.append((number, ring.loop.find(spot)))
                    break
                except NotMet as error:
                    why = str(error)
            else:
                raise NotLofted(f"{why} Pick another place.", pin=pin.id)
        (one, a), (other, b) = where
        if one != other:
            message = "These two aren't on outlines that go into each other. Pick both "
            message += "on the outside, or on the same hole."
            raise NotLofted(message, pin=pin.id)
        found[one].setdefault(ids, {})[pin.id] = a, b
    return found


def _ids(chain: _Chain) -> list[str]:
    return [it.id if isinstance(it, Tip) else it.section.id for it in chain]


@dataclass(frozen=True)
class _Matched:
    """What meets in one chain, for every two neighbors."""

    chain: _Chain
    pins: Mapping[tuple[str, str], Mapping[str, Pair]]
    pairs: list[list[Pair] | None]
    """None beside a point."""

    def rows(self, index: int) -> list[Pair]:
        """The pairs of two neighbors, or where the corners of one go to a point."""
        if (pairs := self.pairs[index]) is not None:
            return pairs
        for ring in self.chain[index : index + 2]:
            if isinstance(ring, _Ring):
                return [(it.at, it.at) for it in ring.loop.joints] or [(0.0, 0.0)]
        raise AssertionError("two points")


def _match(
    chain: _Chain,
    pins: Mapping[tuple[str, str], Mapping[str, Pair]],
    *,
    smooth: bool,
) -> _Matched:
    ids = _ids(chain)
    # Smooth sides go on through every outline. So what is said about one of them on one
    # side counts on its other side too.
    marks: dict[str, list[float]] = {id: [] for id in ids}
    if smooth:
        for pair, own in pins.items():
            for a, b in own.values():
                marks[pair[0]].append(a)
                marks[pair[1]].append(b)
    found: list[list[Pair] | None] = []
    for (one, other), (a, b) in zip(pairwise(chain), pairwise(ids), strict=True):
        if isinstance(one, Tip) or isinstance(other, Tip):
            found.append(None)
            continue
        try:
            own = pins.get((a, b))
            pairs = match(
                one.loop, other.loop, one.turned(other), own, (marks[a], marks[b])
            )
        except NotMet as error:
            raise NotLofted(str(error), pin=error.pin) from error
        found.append(pairs)
        if smooth and (marks[a] or not is_free(one.loop, other.loop, own)):
            marks[b] += [y for _, y in pairs]
    return _Matched(chain, pins, found)


def lines_between(
    sections: Sequence[Section | Tip], pins: Sequence[Pin], *, smooth: bool
) -> list[MeetingLine]:
    """Which corners meet, to show it. Without places where a line only goes on
    smoothly, as nothing can be seen of those."""
    chains = _lay_out(sections)
    found: list[MeetingLine] = []
    for chain, own in zip(chains, _pins_on(pins, chains), strict=True):
        matched = _match(chain, own, smooth=smooth and len(sections) > 2)
        ids = _ids(chain)
        for index, (one, other) in enumerate(pairwise(chain)):
            if isinstance(one, Tip) or isinstance(other, Tip):
                continue
            here = own.get((ids[index], ids[index + 1]), {})
            pinned = {pair: id for id, pair in here.items()}
            pairs = matched.rows(index)
            sharp = [
                {joint.at for joint in ring.loop.joints if joint.is_sharp}
                for ring in (one, other)
            ]
            shown = [
                it
                for it in pairs
                if it in pinned or it[0] in sharp[0] or it[1] in sharp[1]
            ]
            found += [
                MeetingLine(
                    (ids[index], ids[index + 1]),
                    (one.loop.spot(a), other.loop.spot(b)),
                    (one.at(a), other.at(b)),
                    pinned.get((a, b), ""),
                )
                for a, b in shown or pairs[:1]
            ]
    return found


# Building it


BROKEN = (
    "Open CASCADE can't make this. Move or resize an outline a little, or change which "
    "corners meet."
)
IN_PLANE = (
    "These lie in one plane, so there is nothing between them. Put them on different "
    "planes."
)
CROSSES = (
    "This would run through itself. Change which corners meet, or the order of the "
    "outlines, or give them more room."
)


def loft(
    step: str,
    sections: Sequence[Section | Tip],
    pins: Sequence[Pin] = (),
    *,
    smooth: bool = False,
) -> NamedSolid:
    """Go through all sections, in order, straight from one to the next or smoothly
    through all of them. Between two there is no difference."""
    chains = _lay_out(sections)
    is_smooth = smooth and len(sections) > 2
    made: list[NamedSolid] = []
    for chain, own in zip(chains, _pins_on(pins, chains), strict=True):
        matched = _match(chain, own, smooth=is_smooth)
        made.append(_Builder(step, matched).build(smooth=is_smooth))
    outer, *holes = made
    if not holes:
        return outer
    inside = [volume(hole.raw) for hole in holes]
    want = volume(outer.raw) - sum(inside)
    hollow = combine("cut", outer, holes)
    if (
        hollow is None
        or not hollow.raw.is_valid
        or len(hollow.raw.solids()) != 1
        or len(hollow.raw_names) != sum(len(it.raw_names) - 2 for it in made) + 2
        or abs(volume(hollow.raw) - want) > 1e-4 * abs(want) + 1e-3
    ):
        message = "A hole comes out through the side on the way, or two holes run into "
        message += "each other. Move or resize them, or change which corners meet."
        raise NotLofted(message)
    return hollow


@dataclass
class _Cut:
    """One ring, cut where something meets it."""

    edges: list[TopoDS.TopoDS_Edge]
    ids: list[tuple[str, ...]]
    """The lines that each edge is a part of."""
    points: list[tuple[str, ...]]
    """The sketch points where each edge starts."""
    corners: list[TopoDS.TopoDS_Vertex]


class _Builder:
    def __init__(self, step: str, matched: _Matched) -> None:
        self._step = step
        self._matched = matched
        self._chain = matched.chain
        self._ids = _ids(matched.chain)

    def build(self, *, smooth: bool) -> NamedSolid:
        if smooth:
            made = self._smooth()
        else:
            pieces = [self._straight(index) for index in range(len(self._chain) - 1)]
            made = self._join(pieces)
        return made

    def _straight(self, index: int) -> NamedSolid:
        one, other = self._chain[index : index + 2]
        if _is_flat(one, other):
            raise NotLofted(IN_PLANE)
        rows = self._matched.rows(index)
        both: list[_Cut | Tip] = [
            ring
            if isinstance(ring, Tip)
            else self._cut(ring, [row[side] for row in rows])
            for side, ring in enumerate((one, other))
        ]
        ids = self._ids[index : index + 2]
        return self._through(both, ids, ruled=True)

    def _smooth(self) -> NamedSolid:
        """Every place that has to be cut goes on through all of the outlines."""
        chain, all_rows = self._chain, self._matched.rows
        rings = [place for place, it in enumerate(chain) if isinstance(it, _Ring)]
        first, last = rings[0], rings[-1]
        joints = [
            {joint.at for joint in it.loop.joints}
            for it in chain[first : last + 1]
            if isinstance(it, _Ring)
        ]
        rows = [[a] for a, _ in all_rows(first)]
        for index in range(first, last):
            pairs = all_rows(index)
            onward = dict(pairs)
            for row in rows:
                here = row[-1]
                row.append(onward[here] if here in onward else carry(pairs, here))
            there = {row[-1] for row in rows}
            for at, b in pairs:
                if b in there:
                    continue
                path = [b, at]
                for before in range(index - 1, first - 1, -1):
                    old = sorted((y, x) for x, y in all_rows(before))
                    back = dict(old)
                    here = path[-1]
                    path.append(back[here] if here in back else carry(old, here))
                rows.append(path[::-1])
        # What only says how two circles are turned isn't needed beside a real corner.
        order = {id: place - first for place, id in enumerate(self._ids)}
        pinned = {
            (order[id], at)
            for ids, own in self._matched.pins.items()
            for pair in own.values()
            for id, at in zip(ids, pair, strict=True)
        }
        real = [
            row
            for row in rows
            if any(at in own for at, own in zip(row, joints, strict=True))
            or not pinned.isdisjoint(enumerate(row))
        ]
        rows = sorted(real or rows[:1])
        both: list[_Cut | Tip] = [
            it
            if isinstance(it, Tip)
            else self._cut(it, [row[index - first] for row in rows])
            for index, it in enumerate(chain)
        ]
        return self._through(both, self._ids, ruled=False)

    def _cut(self, ring: _Ring, places: Sequence[float]) -> _Cut:
        """The edges of a ring from each of these places to the next."""
        loop, plane = ring.loop, ring.section.plane
        builder = BRep_Builder()
        joints = {joint.at: joint for joint in loop.joints}
        corners: list[TopoDS.TopoDS_Vertex] = []
        spots: list[complex] = []
        for at in places:
            spot = loop.place(at)
            if at in joints:
                spot = ring.section.areas.corners[joints[at].corner]
            spots.append(spot)
            point = gp_Pnt(*place_in_space(spot, plane))
            corners.append(BRepBuilderAPI_MakeVertex(point).Vertex())
        edges: list[TopoDS.TopoDS_Edge] = []
        ids: list[tuple[str, ...]] = []
        for index, at in enumerate(places):
            after = (index + 1) % len(places)
            piece, t0 = loop.locate(at)
            room = (places[after] - at) % 1 or 1.0
            if room * loop.length < SHORTEST:
                message = "Two corners get to all but the same place on "
                message += f"{ring.section.called}. Change which corners meet."
                raise NotLofted(message, ring.section.id)
            shape = piece.run.shape
            if isinstance(shape, Round) and len(loop.pieces) == 1:
                t1 = t0 + (-room if piece.is_backward else room) * (
                    piece.run.t1 - piece.run.t0
                )
            else:
                t1 = piece.t(piece.off(t0) + room * loop.length)
            curve, along = curve_in_space(shape, plane)
            start, end = along(t0), along(t1)
            if piece.is_backward:
                start, end = (
                    curve.ReversedParameter(start),
                    curve.ReversedParameter(end),
                )
                curve = curve.Reversed()
            for corner, t in ((index, t0), (after, t1)):
                gap = abs(shape.at(t) - spots[corner])
                builder.UpdateVertex(corners[corner], gap * 1.01 + EXACT)
            made = BRepBuilderAPI_MakeEdge(
                curve, corners[index], corners[after], start, end
            )
            if not made.IsDone():
                raise NotLofted(BROKEN, ring.section.id)
            edges.append(made.Edge())
            ids.append(piece.run.ids)
        points = [joints[at].points if at in joints else () for at in places]
        return _Cut(edges, ids, points, corners)

    def _through(
        self, cuts: Sequence[_Cut | Tip], sections: Sequence[str], *, ruled: bool
    ) -> NamedSolid:
        """The sides between these, one for each edge, and what they are called."""
        work = BRepOffsetAPI_ThruSections(True, ruled, PRECISE)
        work.CheckCompatibility(False)  # They are cut in as many edges already.
        builder = BRep_Builder()
        for cut in cuts:
            if isinstance(cut, Tip):
                work.AddVertex(BRepBuilderAPI_MakeVertex(gp_Pnt(*cut.middle)).Vertex())
                continue
            wire = TopoDS.TopoDS_Wire()
            builder.MakeWire(wire)
            for edge in cut.edges:
                builder.Add(wire, edge)
            wire.Closed(True)
            work.AddWire(wire)
        try:
            work.Build()
            if not work.IsDone():
                raise NotLofted(BROKEN)
            solid = Solid(TopoDS.Solid(work.Shape()))
        except RuntimeError as error:  # What Open CASCADE says here is of no use.
            raise NotLofted(BROKEN) from error
        names: dict[Face, list[str]] = {face: [] for face in solid.faces()}
        rising: dict[Edge, list[str]] = {}
        for cut, section, called in self._each(cuts, sections):
            tags = self._tags(section, sections, ruled=ruled)
            for edge, lines in zip(cut.edges, cut.ids, strict=True):
                own = [*lines, *(called[it] for it in lines if it in called)]
                for made in work.Generated(edge):
                    if (face := as_face(made)) in names:
                        names[face] += [
                            f"{self._step}/{tagged(it, tag)}"
                            for it in own
                            for tag in tags
                        ]
            for corner, points in zip(cut.corners, cut.points, strict=True):
                for made in work.Generated(corner):
                    edge = Edge(TopoDS.Edge(made))
                    rising.setdefault(edge, []).extend(
                        f"{self._step}/{tagged(it, tag)}"
                        for it in points[:1]
                        for tag in tags
                    )
        for shape, cut, section in (
            (work.FirstShape(), cuts[0], sections[0]),
            (work.LastShape(), cuts[-1], sections[-1]),
        ):
            if isinstance(cut, _Cut):
                names[as_face(shape)].append(f"{self._step}/{tagged('end', section)}")
        if not all(names.values()):
            raise NotLofted(BROKEN)
        _settle_flat(names)
        return self._checked(
            NamedSolid(
                solid, names, (self._step,), {e: n for e, n in rising.items() if n}
            )
        )

    def _each(self, cuts: Sequence[_Cut | Tip], sections: Sequence[str]):
        rings = {it.section.id: it for it in self._chain if isinstance(it, _Ring)}
        for cut, section in zip(cuts, sections, strict=True):
            if isinstance(cut, _Cut):
                yield cut, section, rings[section].section.names

    @staticmethod
    def _tags(section: str, sections: Sequence[str], *, ruled: bool) -> list[str]:
        """What stands in brackets for a line of this section: itself with each of its
        neighbors. A smooth side goes through all of them, so there it is also on its
        own. A straight one never is, as another outline can come after it later, and
        then that would fit two sides."""
        at = sections.index(section)
        near = [*sections[max(at - 1, 0) : at], *sections[at + 1 : at + 2]]
        both = [f"{section}-{it}" for it in near]
        return both if ruled else [section, *both]

    def _checked(self, made: NamedSolid) -> NamedSolid:
        solid = made.raw
        size = volume(solid)
        if abs(size) <= 1e-6 * solid.area:
            raise NotLofted(IN_PLANE)
        if size < 0:
            solid = Solid(TopoDS.Solid(solid.wrapped.Reversed()))
            made = NamedSolid(
                solid,
                {as_face(f.wrapped.Reversed()): n for f, n in made.raw_names.items()},
                made.steps,
                made.raw_edges,
            )
        # Open CASCADE calls a solid that runs through itself valid.
        look = BRepAlgoAPI_Check()
        look.SetData(solid.wrapped, False, True)
        look.SetRunParallel(True)
        look.Perform()
        if not solid.is_valid or not look.IsValid():
            raise NotLofted(CROSSES)
        return made

    @cached_property
    def _each_on_its_side(self) -> bool:
        """Whether the plane of every outline has all that comes before it on one side,
        and all that comes after it on the other. A straight piece never goes farther
        than its two outlines, so then no two of them share any room."""
        seen = [
            [it.middle]
            if isinstance(it, Tip)
            else [it.at(place / 128) for place in range(128)]
            for it in self._chain
        ]
        for index, ring in enumerate(self._chain[1:-1], 1):
            assert isinstance(ring, _Ring)
            origin = ring.section.plane.origin
            sides = seen[:index], seen[index + 1 :]
            for way, places in zip((-1, 1), sides, strict=True):
                offs = [
                    (at - origin).dot(ring.facing) * way for it in places for at in it
                ]
                if min(offs) < SHORTEST:
                    return False
        return True

    def _join(self, pieces: list[NamedSolid]) -> NamedSolid:
        if len(pieces) == 1:
            return pieces[0]
        whole = combine(
            "join", pieces[0], pieces[1:], only_touch=self._each_on_its_side
        )
        want = sum(volume(it.raw) for it in pieces)
        if whole is None or len(whole.raw.solids()) != 1 or not whole.raw.is_valid:
            raise NotLofted(BROKEN)
        if abs(volume(whole.raw) - want) > 1e-5 * want + 1e-3:
            raise NotLofted(CROSSES)
        return whole


def _is_flat(one: _Ring | Tip, other: _Ring | Tip) -> bool:
    """Whether all of both lies in one plane."""
    if isinstance(one, Tip):
        one, other = other, one
    assert isinstance(one, _Ring)
    if isinstance(other, Tip):
        places = [other.middle]
    else:
        places = [other.at(place / 16) for place in range(16)]
    plane = one.section.plane
    return all(abs((at - plane.origin).dot(plane.z_dir)) < SHORTEST for at in places)


def _settle_flat(faces: Mapping[Face, list[str]]) -> None:
    """Open CASCADE makes a curved surface of every side between two lines. Where that
    is flat this says so, so that a sketch can go on it."""
    builder, here = BRep_Builder(), TopLoc_Location()
    for face in faces:
        if face.geom_type != GeomType.BSPLINE:
            continue
        surface = BRep_Tool.Surface_s(face.wrapped)
        look = GeomLib_IsPlanarSurface(surface, PRECISE)
        if not look.IsPlanar():
            continue
        before = face.normal_at()
        flat = look.Plan()
        builder.UpdateFace(
            face.wrapped,
            Geom_Plane(flat),
            here,
            max(BRep_Tool.Tolerance_s(face.wrapped), PRECISE),
        )
        if as_face(face.wrapped).normal_at().dot(before) < 0:
            place = flat.Position()
            place.ZReverse()
            flat.SetPosition(place)
            builder.UpdateFace(
                face.wrapped,
                Geom_Plane(flat),
                here,
                max(BRep_Tool.Tolerance_s(face.wrapped), PRECISE),
            )
