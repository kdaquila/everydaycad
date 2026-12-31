"""What an array repeats, and what its copies are called.

An array repeats steps of a part, or whole parts. Another array can be among those, and
then all that it makes is repeated too. This goes by the file alone, and doesn't use the
CAD libraries. `web/src/state/repeating.ts` has the same rules.

A name on a copy says which copy it is, and then what the original calls it:
`row/3(peg/top)`. For an edge, that goes for each of its faces that is on what is
repeated: `row/3(peg/l1) & plate/top`.

A mirror goes by the same rules, as an array with one copy, number 2. It repeats steps
of a part, or else all that the part is by then.
"""

import re
from collections.abc import Collection, Iterable, Iterator, Mapping

from everydaycad.format_types import (
    Array,
    Chamfer,
    Combine,
    EcadDocument,
    Extrude,
    Fillet,
    Insert,
    Loft,
    Mirror,
    PointsArray,
    Revolve,
    Sketch,
    Step,
    Sweep,
)
from everydaycad.placing import Placing

REPEATABLE = (Extrude, Revolve, Sweep, Loft, Array, Mirror)

MIRRORED = "2"
"""Which copy the other side of a mirror is. The original is number 1."""

type Repeating = Array | Mirror

COPY = re.compile(r"([0-9]+|[a-z]+[0-9]+)\((.+/.+)\)")
"""What an array calls something on a copy, without its own id: `3(peg/top)`. A sweep
has names such as `p1(s2)`, without another name in there."""


def on_repeat(array: str, copy: str, name: str) -> str:
    """What a copy of an array has instead of a name on the original."""
    return f"{array}/{copy}({name})"


def is_of_parts(step: Step | None) -> bool:
    """Whether this repeats whole parts. Its copies then are parts of their own."""
    return isinstance(step, Array) and step.part is None


def is_of_whole(step: Step | None) -> bool:
    """Whether this mirrors a whole part, and joins the two halves."""
    return isinstance(step, Mirror) and step.repeats is None


def _all_of(steps: Mapping[str, Step], mirror: Mirror) -> set[str]:
    """The steps that a part is made of where this mirrors it, also those of parts that
    combines have used up for it. `steps` are in the order of the document."""
    found: dict[str, set[str]] = {}
    for step in steps.values():
        if step.id == mirror.id:
            break
        if step.part is None:
            continue
        own = found.setdefault(step.part, set())
        own.add(step.id)
        if isinstance(step, Combine) and not step.keep:
            for other in step.others:
                own |= found.pop(other.part, set())
    return found.get(mirror.part, set())


def closure(steps: Mapping[str, Step], array: Repeating) -> set[str]:
    """The steps that an array or a mirror repeats, with those that the arrays in it
    repeat, and those arrays. Every name on an original starts with one of these."""
    if isinstance(array, Mirror) and is_of_whole(array):
        return _all_of(steps, array)
    found: set[str] = set()
    waiting = [*(array.repeats or ())]
    while waiting:
        id = waiting.pop()
        if id in found:
            continue
        found.add(id)
        step = steps.get(id)
        if isinstance(step, (Array, Mirror)):
            waiting += step.repeats or ()
    return found


def originals(document: EcadDocument, array: Array) -> list[str]:
    """The whole parts that an array repeats, with the copies that the arrays in it
    make, in the order of the parts."""
    steps = {step.id: step for step in document.steps}
    inner = closure(steps, array)
    found = {*(array.parts or ())}
    for id in inner:
        if isinstance(step := steps.get(id), Array):
            found.update(step.parts or ())
    found |= {
        step.part
        for step in document.steps
        if isinstance(step, Insert) and step.array in inner
    }
    return [part.id for part in document.parts if part.id in found]


def first_part(steps: Mapping[str, Step], array: Array) -> str | None:
    """The part whose middle says where the original is."""
    seen: set[str] = set()
    while not array.parts:
        inner = steps.get(next(iter(array.repeats or ()), ""))
        if not isinstance(inner, Array) or inner.id in seen:
            return None
        seen.add(inner.id)
        array = inner
    return array.parts[0]


def place_parts(document: EcadDocument, placings: Mapping[str, Placing]) -> None:
    """Put parts in other places. The original leads: the copies that an array makes of
    a part go along with it, and one that was moved by itself stays off by as much."""
    were = {part.id: Placing.of(part.place) for part in document.parts}
    parts = {part.id: part for part in document.parts}
    own = {
        step.part: step.original
        for step in document.steps
        if isinstance(step, Insert) and step.array
    }
    now: dict[str, Placing] = {}

    def look(id: str) -> Placing:
        if id in now:
            return now[id]
        now[id] = were[id]  # A file by hand could go around in a circle.
        given, source = placings.get(id), own.get(id)
        if given is not None and given.written() != were[id].written():
            now[id] = given  # It goes somewhere by itself.
        elif source in parts and (lead := look(source)) is not were[source]:
            if parts[id].place == parts[source].place:
                now[id] = lead
            else:
                now[id] = lead.then(were[source].undone).then(were[id])
        return now[id]

    for id in parts:
        look(id)
    for id, placing in now.items():
        if placing is not were[id] or id in placings:  # which also tidies it up
            parts[id].place = placing.written()


def loose_points(sketch: Sketch) -> list[str]:
    """The points that nothing is drawn with, in the order of the sketch."""
    drawn = {
        text
        for shape in sketch.shapes
        for text in _texts(shape.model_dump(exclude={"id", "name"}, warnings=False))
    }
    return [point.id for point in sketch.points if point.id not in drawn]


def _texts(value: object) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for it in value.values():
            yield from _texts(it)
    elif isinstance(value, (list, tuple)):
        for it in value:
            yield from _texts(it)


def sketch_of(array: Array) -> str | None:
    """The sketch whose points say where the copies go."""
    return array.shape.sketch if isinstance(array.shape, PointsArray) else None


def skipped(array: Repeating) -> set[str]:
    return {str(it) for it in array.skip or ()} if isinstance(array, Array) else set()


# Names


STEPS = re.compile(r"(?<![a-z0-9/-])(?:[a-z0-9-]+/)+")
_AROUND = re.compile(r"(?:side|corner|inside|outside)\(")
_COPY = re.compile(r"[a-z]*[0-9]+\(")


def renamed(text: str, inside: Collection[str], array: str, copy: str) -> str | None:
    """A name on an original as a copy has it, or None if nothing in it is on what is
    repeated. An edge where a copy of it meets something is only there, so that has no
    other one either. `inside` is what `closure` gives. What a fillet made says which
    edge it went on, so that is looked into: `soft/side(peg/l1+peg/top)`.

    What an array or a combine calls something is taken as a whole. The names in there
    are of something else."""
    found, at, is_changed = "", 0, False
    while step := STEPS.search(text, at):
        found += text[at : step.start()]
        around = _AROUND.match(text, step.end())
        # After the step of a copied part come those of its original.
        is_on = step[0].partition("/")[0] in inside
        if not is_on and around:
            end = end_of_name(text, around.end())
            own = renamed(text[around.end() : end], inside, array, copy)
            is_changed = is_changed or own is not None
            found += text[step.start() : around.end()]
            found += text[around.end() : end] if own is None else own
            at = end
            continue
        end = end_of_name(text, step.end())
        name = text[step.start() : end]
        if is_on:
            name, is_changed = on_repeat(array, copy, name), True
        elif (own := _COPY.match(text, step.end())) and renamed(
            text[own.end() : end - 1], inside, array, copy
        ):
            return None
        found += name
        at = end
    return found + text[at:] if is_changed else None


def end_of_name(text: str, at: int) -> int:
    """Where the name that this is in the middle of ends."""
    depth = 0
    while at < len(text):
        sign = text[at]
        if not depth and (sign in ")]+,[" or text.startswith((" & ", " ["), at)):
            break
        depth += (sign == "(") - (sign == ")")
        at += 1
    return at


# What a fillet or chamfer goes on


type Blend = Fillet | Chamfer


def edges_of(blend: Blend) -> list[str]:
    return [edge for group in blend.groups for edge in group.edges]


def spread(
    names: Iterable[str],
    arrays: Iterable[tuple[str, Collection[str], Collection[str]]],
) -> dict[str, str]:
    """All that an edge on an original stands for: the edges by these names, and those
    on every copy, each with the one of `names` that it comes from. `arrays` are those
    to go by, from old to new: the id, what `closure` gives, and the copies."""
    found = {name: name for name in names}
    for array, inside, copies in arrays:
        for name, source in list(found.items()):
            for copy in copies:
                if (other := renamed(name, inside, array, copy)) is None:
                    break
                found.setdefault(other, source)
    return found
