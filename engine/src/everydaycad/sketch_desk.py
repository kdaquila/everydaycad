"""Answers the page's messages about a sketch: what is loose, dragging, and Rattle.

The page sends the sketch along, so none of this touches the file or waits for a save.
The page saves the places it was sent when a drag ends.
"""

from typing import TYPE_CHECKING

from pydantic import ValidationError

from everydaycad import format
from everydaycad import format_types as ft
from everydaycad import message_types as mt
from everydaycad.format import FormatError, Problem
from everydaycad.formulas import Formulas
from everydaycad.relations import ORIGIN, Place, SketchError

if TYPE_CHECKING:
    from everydaycad.motion import Drag, Motion

type Question = mt.Look | mt.Grab | mt.Pull | mt.Rattle | mt.Sway
type Reply = mt.Looked | mt.Grabbed | mt.Pulled | mt.Rattled | mt.Swayed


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
        except SketchError as error:
            raise FormatError(Problem("", str(error))) from error

    def _grab(self, message: mt.Grab) -> mt.Grabbed:
        self._drag = None  # If this one fails, the last one mustn't go on.
        self._drag = drag = _motion(message).grab(message.item, message.at)
        return mt.Grabbed(
            kind="grabbed", reply_to=message.id, can_move=drag.can_move, at=drag.at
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
    from everydaycad.solver import check

    sketch, variables = _read(message)
    looked = mt.Looked(kind="looked", reply_to=message.id, loose=[], clashing=[])
    try:
        motion = _motion(message)
        looked.freedoms = check(sketch, Formulas(variables)).freedoms
    except SketchError as error:
        looked.problem = str(error)
        looked.clashing = error.clashing
    else:
        looked.loose = motion.loose
        looked.place = _plain(motion.start)
    return looked


def _motion(message: mt.Look | mt.Grab | mt.Rattle) -> "Motion":
    from everydaycad.motion import look_at

    return look_at(*_read(message))


def _read(
    message: mt.Look | mt.Grab | mt.Rattle,
) -> tuple[ft.Sketch, list[ft.Variable]]:
    try:
        sketch = ft.Sketch.model_validate(message.sketch)
        variables = [ft.Variable.model_validate(it) for it in message.variables]
    except ValidationError as error:
        raise SketchError(format.explain(error)) from error
    return sketch, variables


def _plain(place: Place) -> mt.Place:
    points = {id: at for id, at in place.points.items() if id != ORIGIN}
    return mt.Place(points=points, radii=place.radii)
