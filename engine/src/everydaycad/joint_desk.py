"""Answers the page's messages about parts with joints: what is loose, dragging, and
the slider of a joint.

The page sends the document along, with its parts where the view has them, and where
the engine found the joints. So none of this touches the file, or waits for a build. The
page saves the places that it was sent when a drag ends.
"""

import math
from collections.abc import Mapping, Sequence

import numpy as np
from pydantic import ValidationError

from everydaycad import format
from everydaycad import message_types as mt
from everydaycad.assembling import (
    CANT_STAY,
    Assembly,
    Grip,
    Swing,
    at_zero,
    carried,
    half,
    is_half_round,
    is_nearer_over,
    is_nearer_reversed,
    over,
    shared,
    sharing,
)
from everydaycad.format import FormatError, Problem
from everydaycad.format_types import (
    EcadDocument,
    JointPlace,
    PartPlace,
    Relationship,
)
from everydaycad.freeing import free_in
from everydaycad.joints import Frame, Ranges, Tie, Value, cross
from everydaycad.placing import Placing

type Question = (
    mt.LookJoints
    | mt.MeetJoint
    | mt.TryLink
    | mt.DriveJoint
    | mt.HoldPart
    | mt.PullPart
)
type Reply = (
    mt.JointsLooked | mt.JointMet | mt.JointDriven | mt.PartHeld | mt.PartPulled
)

BUDGET = 0.006
"""Seconds for one pull, or as long as one step takes. A long way takes several, so that
the view shows it going."""


class JointDesk:
    """For one page. It remembers the part that is held, and the joint that was met."""

    def __init__(self) -> None:
        self._grip: Grip | None = None
        self._swing: Swing | None = None

    def answer(self, message: Question) -> Reply:
        """Raises `FormatError` for anything that can't be carried out."""
        match message:
            case mt.LookJoints():
                return _look(message)
            case mt.MeetJoint():
                self._swing = None
                reply, self._swing = _meet(message)
                return reply
            case mt.TryLink():
                self._swing = None
                reply, self._swing = _try_link(message)
                return reply
            case mt.DriveJoint():
                return self._drive(message)
            case mt.HoldPart():
                return self._hold(message)
            case mt.PullPart():
                return self._pull(message)

    def _drive(self, message: mt.DriveJoint) -> mt.JointDriven:
        swing = self._swing
        if swing is None:
            raise _wrong("No joint is open that can move.")
        is_there = swing.to(_wanted(message.to), message.is_play or False)
        return mt.JointDriven(
            kind="joint_driven",
            reply_to=message.id,
            parts=_parts(swing.places),
            at=_at(swing),
            is_there=is_there,
        )

    def _hold(self, message: mt.HoldPart) -> mt.PartHeld:
        last, self._grip = self._grip, None
        assembly = _assembly(message)
        if message.part not in assembly.placings:
            raise _wrong("That part isn't there any more.")
        start = Placing.of(_place(message.start))
        self._grip = assembly.hold(message.part, message.at, start, last)
        return mt.PartHeld(kind="part_held", reply_to=message.id)

    def _pull(self, message: mt.PullPart) -> mt.PartPulled:
        grip = self._grip
        if grip is None:
            raise _wrong("Nothing is held. Hold a part first.")
        is_there = True
        if ray := message.ray:
            if not any(ray.way):
                raise _wrong("That line goes nowhere.")
            is_there = grip.pull(ray.from_, ray.way, BUDGET)
        elif shift := message.shift:
            along = (shift.x, shift.y, shift.z)
            around = shift.around if shift.around and any(shift.around) else None
            is_there = grip.shift(along, around, shift.angle or 0, BUDGET)
        return mt.PartPulled(
            kind="part_pulled",
            reply_to=message.id,
            places=_parts(grip.places),
            off=grip.off,
            is_there=is_there,
        )


def _look(message: mt.LookJoints) -> mt.JointsLooked:
    assembly = _assembly(message)
    loose = assembly.loose()
    return mt.JointsLooked(
        kind="joints_looked",
        reply_to=message.id,
        freedoms=loose.count,
        loose=loose.parts,
        grounded=[id for id in assembly.placings if id in assembly.staying],
    )


def _meet(message: mt.MeetJoint) -> tuple[mt.JointMet, Swing | None]:
    """The answer, and the joint for its slider, if it holds."""
    document = _document(message)
    joint = next((it for it in document.joints if it.id == message.joint), None)
    seats = _seats(message, document)
    if joint is None or joint.id not in seats:
        raise _wrong("That joint has no place yet.")
    limits, rates, ties = _limits(message), _rates(message), _ties(message)
    flips: bool | None = None
    halves: bool | None = None
    at = {it.id: Placing.of(it.place) for it in document.parts}
    both = [at[id] for id in joint.parts]
    is_related = isinstance(joint, Relationship)
    if message.nearest and not is_related and not message.stays:
        a, b = seats[joint.id]
        if flips := is_nearer_over(joint, (a, b), both):
            b = over(joint, b)
        if halves := is_half_round(joint, (a, b), both):
            b = half(joint, b)
        seats[joint.id] = a, b
    elif message.nearest and joint.id in ties:
        tie = ties[joint.id]
        a, b = seats[joint.id]
        if flips := is_nearer_reversed((a, b), tie, both):
            # As `relating` does for one that says so in the file.
            a, b = (_over(a), b) if tie.swaps else (a, _over(b))
            seats[joint.id] = a, b
    places: list[JointPlace] | None = None
    # Two parts that nothing grounds could both move. The first one stays.
    first = joint.parts[0]
    if message.stays:
        on = seats[joint.id]
        # Its limits count from 0, so that stays where it was if the joint allows it.
        rests = [at_zero(_sat(message.was), both)] if message.was else []
        for rest in (*rests, both):
            places = sharing(joint, on, rest)
            seats[joint.id] = on[0], shared(on[0], rest)
            if places and _stays(Assembly(document, seats, {}, hold=first, ties=ties)):
                break
        if places is None:
            raise _wrong(CANT_STAY)
    # What is free stays where it is, so a new joint moves as little as can be.
    met = Assembly(document, seats, limits, None, first, rates, ties)
    # What turns every way has no angle to keep. A relationship takes what it needs.
    is_kept = not is_related and free_in(joint)[1] != "free"
    if message.was and not message.stays and is_kept:
        there = carried(document, joint, _sat(message.was), seats[joint.id])
        kept = Assembly(there, seats, limits, None, first, rates, ties)
        if len(kept.problems) <= len(met.problems):
            met = kept
    together = met.together_with(first)
    found = {id: at.written() for id, at in met.placings.items() if id in together}
    swing = Swing(met, joint.id) if met.holds(joint.id) else None
    if swing and message.to:
        swing.to(_wanted(message.to))
        found |= swing.places
    if message.stays:
        said = {it.id: it.place for it in document.parts}
        if all(Placing.of(said[id]) == Placing.of(at) for id, at in found.items()):
            found.clear()
    left = met.left_between(joint.id)
    reply = mt.JointMet(
        kind="joint_met",
        reply_to=message.id,
        parts=_parts(found),
        places=None
        if places is None
        else [it.model_dump(mode="json", exclude_defaults=True) for it in places],
        problems=[
            mt.Problem(where=it.where, message=it.message) for it in met.problems
        ],
        at=_at(swing) if swing else None,
        left=mt.WaysLeft(slides=left[0], turns=left[1]) if left else None,
        flips=flips,
        halves=halves,
    )
    return reply, swing


def _try_link(message: mt.TryLink) -> tuple[mt.JointMet, Swing | None]:
    """What is wrong with a Motion Link, and a joint of it to play it with: the one that
    turns, if one does."""
    document = _document(message)
    # Of several that contradict each other, the last one is to blame. That has to be
    # the one that is being changed, or OK would break another.
    links = sorted(document.links or [], key=lambda it: it.id == message.link)
    document = document.model_copy(update={"links": links})
    seats, limits = _seats(message, document), _limits(message)
    ties = _ties(message)
    assembly = Assembly(document, seats, limits, rates=_rates(message), ties=ties)
    link = next((it for it in document.links or [] if it.id == message.link), None)
    if link is None:
        raise _wrong("That link isn't there any more.")
    joint = link.joints[link.moves.index("turn") if "turn" in link.moves else 0]
    swing = Swing(assembly, joint) if assembly.holds(joint) else None
    where = f"documents/{document.id}/links/{link.id}"
    reply = mt.JointMet(
        kind="joint_met",
        reply_to=message.id,
        parts=[],
        problems=[
            mt.Problem(where=it.where, message=it.message)
            for it in assembly.problems
            if it.where == where
        ],
        at=_at(swing) if swing else None,
    )
    return reply, swing


def _stays(assembly: Assembly) -> bool:
    """Whether everything is still where the document has it."""
    said = {it.id: Placing.of(it.place) for it in assembly.document.parts}
    return not assembly.problems and assembly.placings == said


def _sat(was: Sequence[mt.SketchPlane]) -> tuple[Frame, Frame]:
    first, second = was
    return _frame(first), _frame(second)


def _wanted(to: mt.JointValues) -> dict[Value, float]:
    both: list[tuple[Value, float | None]] = [
        ("angle", to.angle),
        ("distance", to.distance),
    ]
    return {what: value for what, value in both if value is not None}


def _at(swing: Swing) -> mt.JointValues:
    return mt.JointValues(
        angle=swing.at.get("angle"), distance=swing.at.get("distance")
    )


def _parts(places: Mapping[str, PartPlace | None]) -> list[mt.PartAt]:
    return [mt.PartAt(id=id, place=_told(place)) for id, place in places.items()]


type About = mt.LookJoints | mt.MeetJoint | mt.TryLink | mt.HoldPart


def _document(message: About) -> EcadDocument:
    try:
        return EcadDocument.model_validate(message.document)
    except ValidationError as error:
        raise _wrong(format.explain(error, message.document)) from error


def _seats(message: About, document: EcadDocument) -> dict[str, tuple[Frame, Frame]]:
    there = {part.id for part in document.parts}
    seats = {
        seat.id: (_frame(seat.on[0]), _frame(seat.on[1])) for seat in message.seats
    }
    # What was built can trail behind the document.
    usable = {it.id for it in document.joints if there.issuperset(it.parts)}
    return {id: on for id, on in seats.items() if id in usable}


def _limits(message: About) -> dict[str, Ranges]:
    found: dict[str, Ranges] = {}
    for seat in message.seats:
        both: list[tuple[Value, mt.JointRange | None]] = [
            ("angle", seat.turns),
            ("distance", seat.slides),
        ]
        found[seat.id] = {
            what: (
                -math.inf if ends.min is None else ends.min,
                math.inf if ends.max is None else ends.max,
            )
            for what, ends in both
            if ends
        }
    return found


def _rates(message: About) -> dict[str, float]:
    return {it.id: it.rate for it in message.links or []}


def _ties(message: About) -> dict[str, Tie]:
    return {
        seat.id: Tie(
            seat.tie.holds,
            seat.tie.swaps or False,
            None if seat.tie.lean is None else math.radians(seat.tie.lean),
            seat.tie.away,
            seat.tie.faces or False,
        )
        for seat in message.seats
        if seat.tie
    }


def _assembly(message: mt.LookJoints | mt.HoldPart) -> Assembly:
    document = _document(message)
    seats = _seats(message, document)
    rates, ties = _rates(message), _ties(message)
    return Assembly(document, seats, _limits(message), rates=rates, ties=ties)


def _frame(plane: mt.SketchPlane) -> Frame:
    x, y = np.array(plane.x), np.array(plane.y)
    return Frame(np.array(plane.at), np.column_stack([x, y, cross(x, y)]))


def _over(frame: Frame) -> Frame:
    """Facing the opposite way."""
    return Frame(frame.at, frame.ways * np.array([1, -1, -1]))


def _place(place: mt.PartPlace | None) -> PartPlace | None:
    return PartPlace.model_validate(place.model_dump()) if place else None


def _told(place: PartPlace | None) -> mt.PartPlace | None:
    return mt.PartPlace.model_validate(place.model_dump()) if place else None


def _wrong(message: str) -> FormatError:
    return FormatError(Problem("", message))
