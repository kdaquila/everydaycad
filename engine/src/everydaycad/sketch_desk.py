"""Answers the page's messages about a sketch: what is loose, dragging, Rattle, trim,
and making one point of two or several of one.

The page sends the sketch along, so none of this touches the file or waits for a save.
The page saves the places it was sent when a drag ends.
"""

import math
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, ValidationError

from everydaycad import format
from everydaycad import format_types as ft
from everydaycad import message_types as mt
from everydaycad.format import WHOLE, FormatError, Problem
from everydaycad.formulas import FormulaError, Formulas
from everydaycad.outside import Fixed, Outside
from everydaycad.relations import Place, SketchError, inside

if TYPE_CHECKING:
    from everydaycad.body import Body
    from everydaycad.motion import Drag, Motion

type Question = (
    mt.Look
    | mt.Reshape
    | mt.Grab
    | mt.Pull
    | mt.Shift
    | mt.HoldTurn
    | mt.Turn
    | mt.Rattle
    | mt.Sway
    | mt.WorkOut
    | mt.Trim
    | mt.Join
    | mt.Separate
)
type Reply = (
    mt.Looked
    | mt.Reshaped
    | mt.Grabbed
    | mt.Pulled
    | mt.Shifted
    | mt.TurnHeld
    | mt.Turned
    | mt.Rattled
    | mt.Swayed
    | mt.WorkedOut
    | mt.Trimmed
    | mt.Joined
    | mt.Separated
)


class SketchDesk:
    """For one page. It remembers the drag under way, what is held to turn, and what
    Rattle is playing."""

    def __init__(self) -> None:
        self._drag: Drag | None = None
        self._turning: Body | None = None
        self._playing: Motion | None = None

    def answer(self, message: Question) -> Reply:
        """Raises `FormatError` for anything that can't be carried out."""
        try:
            match message:
                case mt.Look():
                    return _look(message)
                case mt.Reshape():
                    return _reshape(message)
                case mt.Grab():
                    return self._grab(message)
                case mt.Pull():
                    return self._pull(message)
                case mt.Shift():
                    return _shift(message)
                case mt.HoldTurn():
                    return self._hold_turn(message)
                case mt.Turn():
                    return self._turn(message)
                case mt.Rattle():
                    return self._rattle(message)
                case mt.Sway():
                    return self._sway(message)
                case mt.WorkOut():
                    return _work_out(message)
                case mt.Trim():
                    return _trim(message)
                case mt.Join():
                    return _join(message)
                case mt.Separate():
                    return _separate(message)
        except SketchError as error:
            raise FormatError(Problem("", error.plain)) from error

    def _grab(self, message: mt.Grab) -> mt.Grabbed:
        self._drag = None  # If this one fails, the last one mustn't go on.
        motion = _motion(message)
        others = message.others or []
        self._drag = drag = (
            motion.grab_middle(others)
            if message.item is None
            else motion.grab(message.item, message.at, others)
        )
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

    def _hold_turn(self, message: mt.HoldTurn) -> mt.TurnHeld:
        self._turning = None
        self._turning = body = _motion(message).body(message.items)
        held = mt.TurnHeld(
            kind="turn_held",
            reply_to=message.id,
            can_turn=body.can_turn,
            about=body.pivot,
            held_by=body.held_by(),
        )
        if not held.can_turn:
            held.fix = _fix(message)
        return held

    def _turn(self, message: mt.Turn) -> mt.Turned:
        if self._turning is None:
            raise SketchError("Nothing is held. Hold something first.")
        if not math.isfinite(message.angle):
            raise SketchError("That isn't an angle.")
        angle = math.degrees(self._turning.turn(math.radians(message.angle)))
        place = _plain(self._turning.changed)
        return mt.Turned(kind="turned", reply_to=message.id, angle=angle, place=place)

    def _rattle(self, message: mt.Rattle) -> mt.Rattled:
        self._playing = None
        self._playing = motion = _motion(message)
        freedoms = motion.list_freedoms()
        return mt.Rattled(
            kind="rattled",
            reply_to=message.id,
            freedoms=freedoms,
            stuck=motion.list_stuck(),
        )

    def _sway(self, message: mt.Sway) -> mt.Swayed:
        if self._playing is None:
            raise SketchError("Ask for the freedoms first.")
        if not 0 <= message.freedom < len(self._playing.list_freedoms()):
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
        looked.problem = error.plain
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


def _reshape(message: mt.Reshape) -> mt.Reshaped:
    from everydaycad.motion import checked
    from everydaycad.solver import follow

    sketch, variables, outside = _read(message)
    ready = checked(sketch, variables, outside)
    before = _usable(ft.Sketch, message.before)
    place = follow(ready, Formulas(variables), before)
    return mt.Reshaped(kind="reshaped", reply_to=message.id, place=_plain(place))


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
    return [_usable(ft.Variable, it) for it in variables]


def _usable[T: BaseModel](model: type[T], sent: dict[str, Any]) -> T:
    try:
        return model.model_validate(sent)
    except ValidationError as error:
        raise SketchError(format.explain(error, sent)) from error


def _trim(message: mt.Trim) -> mt.Trimmed:
    from everydaycad.trim import NewIds, trim

    sketch, variables, outside = _read(message)
    new = message.new_ids
    a, b, c, d = new.points
    ids = NewIds((a, b, c, d), new.shape, new.constraints)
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
        sketch=_dumped(found.sketch),
        picks=found.picks,
    )
    return mt.Trimmed(kind="trimmed", reply_to=message.id, cut=cut)


def _join(message: mt.Join) -> mt.Joined:
    from everydaycad.joining import join

    reply = mt.Joined(kind="joined", reply_to=message.id, clashing=[])
    try:
        done = join(*_read(message), message.kept, message.gone)
    except SketchError as error:
        reply.problem, reply.clashing = error.plain, error.clashing
    else:
        reply.sketch = _dumped(done.sketch)
    return reply


def _separate(message: mt.Separate) -> mt.Separated:
    from everydaycad.joining import separate

    ids = iter(message.new_ids)
    done = separate(*_read(message), message.point, lambda: next(ids))
    return mt.Separated(
        kind="separated", reply_to=message.id, sketch=_dumped(done.sketch)
    )


def _dumped(sketch: ft.Sketch) -> mt.SketchContent:
    return sketch.model_dump(exclude_defaults=True, mode="json")


def _shift(message: mt.Shift) -> mt.Shifted:
    motion = _motion(message)
    formulas = Formulas(_variables(message.variables))
    try:
        x, y = (formulas.length(size) for size in message.by or (0, 0))
        degrees = formulas.angle(message.turn or 0)
    except FormulaError as error:
        raise SketchError(str(error)) from error
    body = motion.body(message.items)
    # Not moving it is no reason to hold its middle in place while it turns.
    by = (x, y) if message.by and (x or y or not degrees) else None
    angle = math.radians(degrees)
    shifted = mt.Shifted(kind="shifted", reply_to=message.id, held_by=[])
    if body.go(angle, by):
        shifted.place, shifted.angle = _plain(body.changed), degrees
    else:
        shifted.held_by = body.held_by(angle, by)
        if not shifted.held_by:
            shifted.problem = "Something it hangs together with is in the way."
    return shifted


def _fix(message: mt.HoldTurn) -> mt.TurnFix | None:
    from everydaycad.turning import let_turn

    fix = let_turn(*_read(message), items=message.items)
    if fix is None:
        return None
    return mt.TurnFix(
        remove=fix.remove,
        add=[mt.NewTie(kind=tie.kind, items=tie.items) for tie in fix.add],
        change=[
            mt.OtherWay(
                id=size.id, kind=size.kind, items=size.items, reverse=size.reverse
            )
            for size in fix.change
        ],
    )


def _motion(message: mt.Grab | mt.Shift | mt.HoldTurn | mt.Rattle) -> "Motion":
    from everydaycad.motion import look_at

    sketch, variables, outside = _read(message)
    return look_at(sketch, variables, outside)


def _read(
    message: mt.Look
    | mt.Reshape
    | mt.Grab
    | mt.Shift
    | mt.HoldTurn
    | mt.Rattle
    | mt.Trim
    | mt.Join
    | mt.Separate,
) -> tuple[ft.Sketch, list[ft.Variable], Outside]:
    sketch = _usable(ft.Sketch, message.sketch)
    variables = _variables(message.variables)
    for name, shape in (message.outside or {}).items():
        numbers = [shape.radius or 0, *(n for at in shape.points for n in at)]
        is_whole = name.endswith(WHOLE)
        if shape.radius is None:
            count = {2, 4} if is_whole else {1, 2}
            if shape.rho is not None:
                count = {3} if is_whole and 0 < shape.rho < 1 else set[int]()
        else:
            count = {1, 3} if is_whole else {1}
        if (
            "/" not in name
            or len(shape.points) not in count
            or not all(map(math.isfinite, numbers))
            or (shape.radius is not None and shape.radius <= 0)
        ):
            called = name.removesuffix(format.WHOLE)
            wrong = f'"{called}" is not something outside that can be used.'
            raise SketchError(wrong)
    outside = {
        name: Fixed(
            shape.points, shape.radius, shape.rho, shape.axes, bool(shape.endless)
        )
        for name, shape in (message.outside or {}).items()
    }
    return sketch, variables, outside


def _plain(place: Place) -> mt.SketchPlace:
    own = inside(place)
    return mt.SketchPlace(points=own.points, radii=own.radii, rhos=own.rhos or None)
