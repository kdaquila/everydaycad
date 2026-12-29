"""Where the notes are on the finished parts, by the names in the file.

A spot on a face or edge is kept as its distance from what was nearest to it when it was
pinned: a corner, or a full circle around the face. So a spot beside a hole stays beside
it when the part gets longer. If the face turns, the spot turns along with it. If any of
those names no longer fits exactly one thing, or the face doesn't reach that far any
more, the spot is lost. It never moves to a guess.

A spot goes by the part as it was drawn, so moving the part takes its notes along.

The page makes spots by the same rules, in `web/src/notes/spots.ts`.
"""

from collections.abc import Callable, Iterator, Sequence
from typing import Any, Literal

import build123d as cad
from build123d import Vector

from everydaycad.drawing import FLATNESS
from everydaycad.format import Problem, used_up, wrong_spot
from everydaycad.format_types import EcadDocument, NoteSpot
from everydaycad.measure import Corner, Edge, Face, Measured, Place, triple
from everydaycad.places import cylinder_axis, face_plane
from everydaycad.placing import DRAWN, Placing
from everydaycad.shapes import Found, NameLost

type Thing = Face | Edge | Corner

NEAR = 0.01  # mm that a spot may be off, as it is written down rounded
ONE_DEGREE = 0.0175  # how far apart two directions may be and still count as one
SQUARE = 1e-3  # how far from straight above its spot a point may be, for its height


def find_spot(spot: NoteSpot, measured: Measured) -> tuple[Thing, Place]:
    """What a spot is on, and where. Raises `NameLost` if that isn't sure."""
    thing = _only(spot.kind, spot.on, measured)
    if isinstance(thing, Corner):
        return thing, thing.at
    if wrong := wrong_spot(spot):
        raise NameLost(wrong)
    if spot.measured_from is None or spot.offset is None:
        return thing, _anywhere(thing)
    start = _start(spot.measured_from, measured)
    if start is None:
        raise NameLost("The corner or circle it was measured from is gone.")
    lost = NameLost(f"The {spot.kind} it was on doesn't reach that spot any more.")
    if isinstance(thing, Edge):
        place = _along(thing, start, spot.offset[0])
        if place is None:
            place = _along_piece(_found(thing, measured), spot, start)
    else:
        way = _turned(Vector(spot.offset), Vector(spot.facing or (0, 0, 0)), thing)
        if way is None:
            message = "The face it was on has turned too far to tell where it is now."
            raise NameLost(message)
        place = _on(thing, start, start + way, measured)
    if place is None:
        raise lost
    return thing, triple(place)


def make_spot(
    part: str,
    thing: Thing,
    at: Place | None,
    measured: Measured,
    placing: Placing = DRAWN,
) -> NoteSpot:
    """A spot on something, near the point `at`, or all of it. A point that isn't on it
    is refused. `placing` is where all of this is, if the part has been moved."""
    drawn = placing.undone
    if not thing.lasting:
        what = _kind(thing)
        message = f"Nothing tells this {what} apart from another one"
        raise ValueError(f"{message}, so a note couldn't find it again.")
    spot = NoteSpot(part=part, kind=_kind(thing), on=thing.name)
    if at is None:
        return spot
    point = Vector(at)
    _, _, nearest = cad.Vertex(point).distance_to_with_closest_points(thing.exact)
    if (nearest - point).length > NEAR:
        message = f"That point isn't on {thing.name}. The nearest one that is"
        raise ValueError(f"{message} is {triple(nearest)}.")
    if isinstance(thing, Corner):
        return spot
    facing = _facing(thing) if isinstance(thing, Face) else None
    if isinstance(thing, Face) and not facing:
        return spot
    found = _nearest_start(thing, nearest, measured)
    if found is None:
        return spot
    spot.measured_from, start = found
    if isinstance(thing, Edge):
        length = thing.exact.length
        along = thing.exact.param_at_point(nearest) * length
        from_end = (start - thing.exact @ 1).length < (start - thing.exact @ 0).length
        offset = [length - along if from_end else along]
    else:
        offset = [*drawn.way([*(nearest - start)])]
        way = drawn.way([*(facing or Vector())])
        x, y, z = (round(value, 6) + 0.0 for value in way)
        spot.facing = (x, y, z)
    spot.offset = [round(value, 3) + 0.0 for value in offset]
    return spot


def find_notes(
    document: EcadDocument,
    measured: Callable[[str], Measured | None],
    problems: Sequence[Problem],
) -> tuple[dict[str, Place], list[Problem]]:
    """Where each note is, by id, and a problem for each one that has lost its spot.

    `measured` gives a part, if there is one. `problems` are those of the whole file. A
    note that is done has had its use, so nobody has to hear that its spot is gone. One
    on a part that a combine used up rests.
    """
    places: dict[str, Place] = {}
    lost: list[Problem] = []
    used = used_up(document)
    for note in document.notes or []:
        spot = note.spot
        if spot.part in used:
            continue
        try:
            part = measured(spot.part)
            if part is None:
                raise NameLost(f'Part "{spot.part}" isn\'t there.')
            _, places[note.id] = find_spot(spot, part)
        except (NameLost, RuntimeError) as error:  # or Open CASCADE couldn't tell
            if note.done:
                continue
            message = f"{error} Pin the note again."
            if _is_broken(spot.part, document, problems):
                message = f'Part "{spot.part}" has a problem. Fix that first.'
            where = f"documents/{document.id}/notes/{note.id}/spot"
            lost.append(Problem(where, message))
    return places, lost


def _is_broken(part: str, document: EcadDocument, problems: Sequence[Problem]) -> bool:
    """Whether one of its steps isn't built, so that what is lost may come back."""
    here = [
        f"documents/{document.id}/steps/{step.id}/"
        for step in document.steps
        if step.part == part
    ]
    return any(
        f"{problem.where}/".startswith(it) for problem in problems for it in here
    )


def open_view(
    place: Place,
    thing: Thing,
    measured: Measured,
    parts: Sequence[cad.Solid | cad.Compound],
) -> Place:
    """The direction to look from that shows a spot best: as straight at it as it goes
    without anything of these parts in front."""
    from nanocct.gp import gp_Dir, gp_Lin, gp_Pnt
    from nanocct.IntCurvesFace import IntCurvesFace_ShapeIntersector

    point = Vector(place)
    faces = [measured.faces[index] for index in _found(thing, measured).faces]
    straight = Vector()
    for face in faces:
        straight += face.exact.normal_at(point)
    if straight.length < SQUARE:  # The two sides of a very thin edge.
        straight = Vector(faces[0].normal)
    straight = straight.normalized()

    walls: list[IntCurvesFace_ShapeIntersector] = []
    for part in parts:
        wall = IntCurvesFace_ShapeIntersector()
        wall.Load(part.wrapped, 1e-6)
        walls.append(wall)

    def is_open(way: Vector) -> bool:
        line = gp_Lin(gp_Pnt(*point), gp_Dir(*way))
        for wall in walls:
            wall.Perform(line, NEAR, 1e9)
            if wall.NbPnt():
                return False
        return True

    steps = (-1, 0, 1)
    others = [
        Vector(x, y, z) for x in steps for y in steps for z in steps if x or y or z
    ]
    # Seen along a face, there is nothing to see of it.
    leaning = [way for it in others if (way := it.normalized()).dot(straight) > 0.2]
    leaning.sort(key=lambda way: -round(way.dot(straight), 6))
    return triple(next(filter(is_open, [straight, *leaning]), straight))


def _kind(thing: Thing) -> Literal["face", "edge", "corner"]:
    match thing:
        case Face():
            return "face"
        case Edge():
            return "edge"
        case Corner():
            return "corner"


def _pairs(kind: str, measured: Measured) -> Iterator[tuple[Thing, Found[Any]]]:
    """Everything of one kind, with what tells its name and what is around it."""
    shapes = measured.shapes
    match kind:
        case "face":
            yield from zip(measured.faces, shapes.faces, strict=True)
        case "edge":
            yield from zip(measured.edges, shapes.edges, strict=True)
        case _:
            yield from zip(measured.corners, shapes.corners, strict=True)


def _found(thing: Thing, measured: Measured) -> Found[Any]:
    return next(found for it, found in _pairs(_kind(thing), measured) if it is thing)


def _only(kind: str, name: str, measured: Measured) -> Thing:
    fitting = [it for it, found in _pairs(kind, measured) if found.fits(name)]
    if len(fitting) == 1:
        return fitting[0]
    if fitting:
        plural = {"face": "faces", "edge": "edges", "corner": "corners"}[kind]
        message = f"The {kind} it was on is now {len(fitting)} {plural}"
        raise NameLost(f"{message}, and it isn't clear which one is meant.")
    raise NameLost(f"The {kind} it was on is gone.")


def _starts(measured: Measured) -> Iterator[tuple[Thing, Found[Any], Vector]]:
    """What a spot can be measured from: every corner, and the center of each circle."""
    for corner, found in _pairs("corner", measured):
        assert isinstance(corner, Corner)
        yield corner, found, Vector(corner.at)
    for edge, found in _pairs("edge", measured):
        assert isinstance(edge, Edge)
        if edge.center and not edge.ends:
            yield edge, found, Vector(edge.center)


def _start(name: str, measured: Measured) -> Vector | None:
    fitting = [it for it in _starts(measured) if it[1].fits(name)]
    # Notes in older files can be measured from where a seam splits an edge.
    fitting = [it for it in fitting if not it[1].on_seam] or fitting
    return fitting[0][2] if len(fitting) == 1 else None


def _nearest_start(
    thing: Face | Edge, point: Vector, measured: Measured
) -> tuple[str, Vector] | None:
    faces = set(_found(thing, measured).faces)

    def is_at_end(at: Vector) -> bool:
        assert isinstance(thing, Edge)
        return any((Vector(end) - at).length < 1e-5 for end in thing.ends)

    near: list[tuple[float, str, Vector]] = []
    for it, found, at in _starts(measured):
        if not it.lasting or found.on_seam or not faces <= set(found.faces):
            continue
        if isinstance(thing, Edge) and not (isinstance(it, Corner) and is_at_end(at)):
            continue
        near.append((it.exact.distance_to(point), it.name, at))
    for _, name, at in sorted(near, key=lambda each: each[:2]):
        if _start(name, measured) is not None:
            return name, at
    return None


def _facing(face: Face) -> Vector | None:
    """What shows how a face has turned: where a flat one faces, or the axis of a
    cylinder. The page gets the same from `drawing.py`."""
    if face_plane(face.exact):
        return face.exact.normal_at()
    axis = cylinder_axis(face.exact)
    return axis.direction if axis else None


def _turned(way: Vector, was: Vector, face: Face) -> Vector | None:
    """A direction on a face that faced `was`, now that the face has turned. None if
    there is more than one way it can have turned."""
    now = _facing(face)
    if now is None or was.length < 0.5:
        return None
    was = was.normalized()
    if not face_plane(face.exact):
        # An axis has no front, so after a big turn its ends could be swapped.
        now = now if now.dot(was) > 0 else -now
        if now.dot(was) < 0.7:
            return None
    if (was + now).length < 0.01:
        return None

    # The smallest turn is only sure if it is also what comes out by turning around
    # the vertical, like a wall, or by way of level, like a lid.
    up = Vector(0, 0, 1)
    across = up.cross(was)
    along = across.normalized() if across.length > 1e-6 else Vector(1, 0, 0)
    level = up if was.Z + now.Z >= 0 else -up
    others = [_smallest_turn(_smallest_turn(along, was, level), level, now)]
    if across.length > 1e-6 and up.cross(now).length > 1e-6:
        others.append(up.cross(now).normalized())
    turned = _smallest_turn(along, was, now)
    if all((turned - other).length > ONE_DEGREE for other in others):
        return None
    return _smallest_turn(way, was, now)


def _smallest_turn(way: Vector, was: Vector, now: Vector) -> Vector:
    """Turns a direction along, as `was` turns to `now` by the shortest way."""
    both = was + now
    return way - both * (way.dot(both) / (1 + was.dot(now))) + now * (2 * way.dot(was))


def _on(face: Face, start: Vector, point: Vector, measured: Measured) -> Vector | None:
    """The place on a face at a point. None if the face isn't there."""
    _, _, nearest = cad.Vertex(point).distance_to_with_closest_points(face.exact)
    up = point - nearest
    if up.length <= NEAR:
        return nearest
    # A cylinder that changed size is right above or below, seen from its axis.
    axis = cylinder_axis(face.exact)
    if axis and (start - axis.position).cross(axis.direction).length <= NEAR:
        aside = up.cross(face.exact.normal_at(nearest)).length
        if aside <= up.length * SQUARE + NEAR:
            return nearest
    # Curves are drawn with straight pieces, so a click can be just past the real edge.
    # How far goes by the size of the whole part, also for a small rounded corner of it.
    every = [each.exact for each in measured.faces]
    drawn = cad.Compound(every).bounding_box().diagonal * FLATNESS
    return nearest if up.length <= drawn else None


def _along(edge: Edge, start: Vector, distance: float) -> Vector | None:
    """The place on an edge this far from the end where `start` is."""
    return _from_end(edge.exact, start, distance) if edge.ends else None


def _from_end(edge: cad.Edge, start: Vector, distance: float) -> Vector | None:
    length = edge.length
    if not -NEAR <= distance <= length + NEAR:
        return None
    share = min(max(distance / length, 0), 1)
    ends = [(start - edge @ end).length for end in (0, 1)]
    if min(ends) < NEAR:
        return edge @ (share if ends[0] < ends[1] else 1 - share)
    return None


def _along_piece(found: Found[Any], spot: NoteSpot, start: Vector) -> Vector | None:
    """The same for a note from when each piece of a split edge was an edge."""
    pieces = [found.pieces[place][0] for place in found.fitting(spot.on)]
    if len(pieces) != 1 or len(found.pieces) == 1 or spot.offset is None:
        return None
    return _from_end(pieces[0], start, spot.offset[0])


def _anywhere(thing: Face | Edge) -> Place:
    """Somewhere to show a note that is about all of it, near the middle."""
    if isinstance(thing, Edge):
        return triple(thing.exact @ 0.5)
    middle = cad.Vertex(thing.center)
    return triple(middle.distance_to_with_closest_points(thing.exact)[2])
