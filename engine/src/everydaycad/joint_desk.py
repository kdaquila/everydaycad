"""Answers the page's messages about parts with joints: what is loose, and dragging.

The page sends the document along, with its parts where the view has them, and where
the engine found the joints. So none of this touches the file, or waits for a build. The
page saves the places that it was sent when a drag ends.
"""

import numpy as np
from pydantic import ValidationError

from everydaycad import format
from everydaycad import message_types as mt
from everydaycad.assembling import CANT_STAY, Assembly, Grip, carried, sharing
from everydaycad.format import FormatError, Problem
from everydaycad.format_types import EcadDocument, PartPlace
from everydaycad.joints import Frame, cross
from everydaycad.placing import Placing

type Question = mt.LookJoints | mt.MeetJoint | mt.HoldPart | mt.PullPart
type Reply = mt.JointsLooked | mt.JointMet | mt.PartHeld | mt.PartPulled

BUDGET = 0.006
"""Seconds for one pull, or as long as one step takes. A long way takes several, so that
the view shows it going."""


class JointDesk:
    """For one page. It remembers the part that is held."""

    def __init__(self) -> None:
        self._grip: Grip | None = None

    def answer(self, message: Question) -> Reply:
        """Raises `FormatError` for anything that can't be carried out."""
        match message:
            case mt.LookJoints():
                return _look(message)
            case mt.MeetJoint():
                return _meet(message)
            case mt.HoldPart():
                return self._hold(message)
            case mt.PullPart():
                return self._pull(message)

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
            places=[
                mt.PartAt(id=id, place=_told(place))
                for id, place in grip.places.items()
            ],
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
        grounded=format.grounded(assembly.document),
    )


def _meet(message: mt.MeetJoint) -> mt.JointMet:
    document = _document(message)
    joint = next((it for it in document.joints if it.id == message.joint), None)
    seats = _seats(message, document)
    if joint is None or joint.id not in seats:
        raise _wrong("That joint has no place yet.")
    if message.stays:
        at = {it.id: Placing.of(it.place) for it in document.parts}
        places = sharing(joint, seats[joint.id], [at[id] for id in joint.parts])
        if places is None:
            raise _wrong(CANT_STAY)
        return mt.JointMet(
            kind="joint_met",
            reply_to=message.id,
            parts=[],
            places=[it.model_dump(mode="json", exclude_defaults=True) for it in places],
            problems=[],
        )
    # Two parts that nothing grounds could both move. The first one stays.
    first = joint.parts[0]
    assembly = Assembly(document, seats, hold=first)
    met = assembly.meeting(joint.id, seats)
    if message.was and joint.kind != "ball":  # That can't slide, and turns anyway.
        was = _frame(message.was[0]), _frame(message.was[1])
        there = carried(document, joint, was, seats[joint.id])
        kept = Assembly(there, seats, hold=first)
        if len(kept.problems) <= len(assembly.problems):
            assembly = met = kept
    together = assembly.together_with(first)
    return mt.JointMet(
        kind="joint_met",
        reply_to=message.id,
        parts=[
            mt.PartAt(id=id, place=_told(met.placings[id].written()))
            for id in met.placings
            if id in together
        ],
        problems=[
            mt.Problem(where=it.where, message=it.message) for it in assembly.problems
        ],
    )


type About = mt.LookJoints | mt.MeetJoint | mt.HoldPart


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


def _assembly(message: mt.LookJoints | mt.HoldPart) -> Assembly:
    document = _document(message)
    return Assembly(document, _seats(message, document))


def _frame(plane: mt.SketchPlane) -> Frame:
    x, y = np.array(plane.x), np.array(plane.y)
    return Frame(np.array(plane.at), np.column_stack([x, y, cross(x, y)]))


def _place(place: mt.PartPlace | None) -> PartPlace | None:
    return PartPlace.model_validate(place.model_dump()) if place else None


def _told(place: PartPlace | None) -> mt.PartPlace | None:
    return mt.PartPlace.model_validate(place.model_dump()) if place else None


def _wrong(message: str) -> FormatError:
    return FormatError(Problem("", message))
