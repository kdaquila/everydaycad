"""Answers the page's messages about a sketch: what is loose, dragging, Rattle and trim.

The page sends the sketch along, so none of this touches the file or waits for a save.
The page saves the places it was sent when a drag ends.
"""

import math
from typing import TYPE_CHECKING

from pydantic import ValidationError

from everydaycad import format
from everydaycad import format_types as ft
from everydaycad import message_types as mt
from everydaycad.format import FormatError, Problem
from everydaycad.formulas import FormulaError, Formulas
from everydaycad.outside import Fixed, Outside
from everydaycad.relations import Place, SketchError, inside

if TYPE_CHECKING:
    from everydaycad.motion import Drag, Motion

type Question = mt.Look | mt.Grab | mt.Pull | mt.Rattle | mt.Sway | mt.WorkOut | mt.Trim
type Reply = (
    mt.Looked
    | mt.Grabbed
    | mt.Pulled
    | mt.Rattled
    | mt.Swayed
    | mt.WorkedOut
    | mt.Trimmed
)


class SketchDesk:
    """For one page. It remembers the drag under way, and what Rattle is playing."""

    def __init__(self) -> None:
        self._drag: Drag | None = None
        self._playing: Motion | None = None

    def answer(self, message: Question) -> Reply:
        """Raises `FormatError` for anything that can't be carried out."""
        try:
            match message:
                case mt.Look():
                    return _look(message)
                case mt.Grab():
                    return self._grab(message)
                case mt.Pull():
                    return self._pull(message)
                case mt.Rattle():
                    return self._rattle(message)
                case mt.Sway():
                    return self._sway(message)
                case mt.WorkOut():
                    return _work_out(message)
                case mt.Trim():
                    return _trim(message)
        except SketchError as error:
            raise FormatError(Problem("", str(error))) from error

    def _grab(self, message: mt.Grab) -> mt.Grabbed:
        self._drag = None  # If this one fails, the last one mustn't go on.
        motion = _motion(message)
        self._drag = drag = motion.grab(message.item, message.at, message.others or [])
        return mt.Grabbed(
            kind="grabbed",
            reply_to=message.id,
            can_move=drag.can_move,
            at=drag.at,
            held_by=drag.held_by,
        )

    def _pull(self, message: mt.Pull) -> mt.Pulled:
        if self._drag is None:
            raise SketchError("Nothing is held. Grab something first.")
        place = self._drag.pull(message.to)
        return mt.Pulled(
            kind="pulled", reply_to=message.id, at=self._drag.at, place=_plain(place)
        )

    def _rattle(self, message: mt.Rattle) -> mt.Rattled:
        self._playing = None
        self._playing = motion = _motion(message)
        freedoms = motion.list_freedoms()
        return mt.Rattled(kind="rattled", reply_to=message.id, freedoms=freedoms)

    def _sway(self, message: mt.Sway) -> mt.Swayed:
        if self._playing is None:
            raise SketchError("Ask for the freedoms first.")
        if not 0 <= message.freedom < self._playing.freedoms:
            raise SketchError(f"There is no freedom {message.freedom}.")
        sway = self._playing.sway(message.freedom)
        frames = [_plain(frame) for frame in sway.frames]
        return mt.Swayed(
            kind="swayed", reply_to=message.id, frames=frames, rest=sway.rest
        )


def _look(message: mt.Look) -> mt.Looked:
    looked = mt.Looked(kind="looked", reply_to=message.id, loose=[], clashing=[])
    from everydaycad.motion import says_nothing_new, try_new

    try:
        sketch, variables, outside = _read(message)
        motion = try_new(sketch, message.new or [], variables, outside)
    except SketchError as error:
        looked.problem = str(error)
        looked.clashing = error.clashing
    else:
        looked.freedoms = motion.freedoms
        looked.loose = motion.loose
        looked.place = _plain(motion.start)
        if message.new:
            looked.adds_nothing = says_nothing_new(
                sketch, message.new, variables, outside
            )
    return looked


def _work_out(message: mt.WorkOut) -> mt.WorkedOut:
    formulas = Formulas(_variables(message.variables))

    def result(formula: str) -> mt.Quantity:
        try:
            found = formulas.quantity(formula)
        except FormulaError as error:
            return mt.Quantity(problem=str(error))
        return mt.Quantity(value=found.value, length=found.length, angle=found.angle)

    results = [result(formula) for formula in message.formulas]
    return mt.WorkedOut(kind="worked_out", reply_to=message.id, results=results)


def _variables(variables: mt.Variables) -> list[ft.Variable]:
    try:
        return [ft.Variable.model_validate(it) for it in variables]
    except ValidationError as error:
        raise SketchError(format.explain(error)) from error


def _trim(message: mt.Trim) -> mt.Trimmed:
    from everydaycad.trim import NewIds, trim

    sketch, variables, outside = _read(message)
    new = message.new_ids
    (start, end), (first, second) = new.points, new.constraints
    ids = NewIds((start, end), new.shape, (first, second))
    x, y = message.at
    found = trim(
        sketch,
        variables,
        outside,
        message.item,
        (x, y),
        ids,
        message.picks,
        bool(message.keep_start),
    )
    if not found:
        return mt.Trimmed(kind="trimmed", reply_to=message.id)
    cut = mt.TrimCut(
        piece=[(place.real, place.imag) for place in found.points()],
        sketch=found.sketch.model_dump(exclude_defaults=True, mode="json"),
        picks=found.picks,
        not_held=len(found.loose),
    )
    return mt.Trimmed(kind="trimmed", reply_to=message.id, cut=cut)


def _motion(message: mt.Grab | mt.Rattle) -> "Motion":
    from everydaycad.motion import look_at

    sketch, variables, outside = _read(message)
    return look_at(sketch, variables, outside)


def _read(
    message: mt.Look | mt.Grab | mt.Rattle | mt.Trim,
) -> tuple[ft.Sketch, list[ft.Variable], Outside]:
    try:
        sketch = ft.Sketch.model_validate(message.sketch)
    except ValidationError as error:
        raise SketchError(format.explain(error)) from error
    variables = _variables(message.variables)
    for name, shape in (message.outside or {}).items():
        numbers = [shape.radius or 0, *(n for at in shape.points for n in at)]
        count = {1, 2} if shape.radius is None else {1}
        if (
            "/" not in name
            or len(shape.points) not in count
            or not all(map(math.isfinite, numbers))
            or (shape.radius is not None and shape.radius <= 0)
        ):
            raise SketchError(f'"{name}" is not something outside that can be used.')
    outside = {
        name: Fixed(shape.points, shape.radius)
        for name, shape in (message.outside or {}).items()
    }
    return sketch, variables, outside


def _plain(place: Place) -> mt.SketchPlace:
    own = inside(place)
    return mt.SketchPlace(points=own.points, radii=own.radii)
