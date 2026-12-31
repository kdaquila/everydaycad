"""Which part a step belongs to.

A sketch on one of the document's own planes is in no part in the file, so that any
part can use it. While only one does, it belongs there, and goes along with that part.
This is worked out from what uses it, and never written down, so it can't be wrong after
a change.

`web/src/state/belonging.ts` works it out in the same way, for the list in the app.
Keep this free of the CAD libraries.
"""

from everydaycad import format
from everydaycad.format_types import EcadDocument, Sketch, Step


def belonging_in(document: EcadDocument) -> dict[str, str]:
    """The sketches in no part that only one part uses, with that part. Another sketch
    that uses one counts for the part that it belongs to itself. What is in no part,
    such as an array of whole parts, keeps it out of all of them."""
    parts = {part.id for part in document.parts}
    found: dict[str, str] = {}
    users: dict[str, set[str | None]] = {}
    # From the end, so that what uses a sketch is known before the sketch itself.
    for step in reversed(document.steps):
        homes = users.get(step.id, set())
        if isinstance(step, Sketch) and step.part is None and len(homes) == 1:
            [home] = homes
            if home in parts:
                found[step.id] = home
        own = step.part or found.get(step.id)
        for id in format.uses(step):
            users.setdefault(id, set()).add(own)
    return found


def home_of(document: EcadDocument, step: Step) -> str | None:
    """The part that a step is in, or belongs to."""
    if step.part is not None or not isinstance(step, Sketch):
        return step.part
    return belonging_in(document).get(step.id)
