"""Which part a step belongs to.

A sketch on one of the document's own planes is in no part in the file, so that any
part can use it. While only one does, it belongs there, and goes along with that part.
This is worked out from what uses it, and never written down, so it can't be wrong after
a change.

`web/src/state/belonging.ts` works it out in the same way, for the list in the app.
Keep this free of the CAD libraries.
"""

from collections import OrderedDict

from everydaycad import format
from everydaycad.format_types import EcadDocument, Joint, Relationship, Sketch, Step

type Users = dict[str, set[str | None]]

_known: OrderedDict[str, dict[str, str]] = OrderedDict()
"""What was worked out for the last few documents, by all that is in them. A script can
change a step in place, so nothing less says that it is still the same."""

KEPT = 4


def belonging_in(document: EcadDocument) -> dict[str, str]:
    """The sketches in no part that only one part uses, in its steps or on its side of a
    joint, with that part. Another sketch that uses one counts for the part that it
    belongs to itself. What is in no part, such as an array of whole parts, keeps it out
    of all of them."""
    if not any(isinstance(it, Sketch) and it.part is None for it in document.steps):
        return {}
    text = document.model_dump_json(warnings=False)
    if text not in _known:
        _known[text] = _work_out(document)
        while len(_known) > KEPT:
            _known.popitem(last=False)
    _known.move_to_end(text)
    return _known[text]


def _on_joint(joint: Joint) -> Users:
    """The steps that a joint is on, each with the parts that it is there for."""
    places = (joint.sides if isinstance(joint, Relationship) else joint.places) or []
    found: Users = {}
    for number, place in enumerate(places):
        # A joint with only one place has that on both parts.
        on = joint.parts if len(places) == 1 else joint.parts[number : number + 1]
        for _, key, text in format.strings(place.model_dump(warnings=False)):
            for id in format.steps_used(key, text):
                found.setdefault(id, set()).update(on)
    return found


def parts_using(document: EcadDocument, sketch: str) -> set[str]:
    """The parts that use a sketch, in their steps or in what belongs to them, or on
    their side of a joint."""
    belongs = belonging_in(document)
    homes = {
        step.part or belongs.get(step.id)
        for step in document.steps
        if sketch in format.uses(step)
    }
    for joint in document.joints:
        homes |= _on_joint(joint).get(sketch, set())
    return {home for home in homes if home is not None}


def _work_out(document: EcadDocument) -> dict[str, str]:
    parts = {part.id for part in document.parts}
    found: dict[str, str] = {}
    users: Users = {}
    for joint in document.joints:
        for id, on in _on_joint(joint).items():
            users.setdefault(id, set()).update(on)
    in_steps: set[str] = set()
    # From the end, so that what uses a sketch is known before the sketch itself.
    for step in reversed(document.steps):
        homes = users.get(step.id, set())
        if isinstance(step, Sketch) and step.part is None and len(homes) == 1:
            [home] = homes
            if home in parts and step.id in in_steps:
                found[step.id] = home
        own = step.part or found.get(step.id)
        for id in format.uses(step):
            users.setdefault(id, set()).add(own)
            in_steps.add(id)
    return found


def home_of(document: EcadDocument, step: Step) -> str | None:
    """The part that a step is in, or belongs to."""
    if step.part is not None or not isinstance(step, Sketch):
        return step.part
    return belonging_in(document).get(step.id)
