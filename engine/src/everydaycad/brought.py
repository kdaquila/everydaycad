"""What later steps call the faces that a combine brought to its part.

While the other part is used up, they keep their names: `peg/top`. If it is kept, that
is its own face, and the one that was brought is `combine-1/from(peg/top)`. So when
that changes, or a part isn't used any more, the names have to follow. Otherwise they
would come to mean another face, without a word. `web/src/state/brought.ts` has the
same rules.

Keep this free of the CAD libraries.
"""

from collections.abc import Callable, Collection, Iterable, Sequence

from everydaycad import format
from everydaycad.apart import change_texts
from everydaycad.format_types import Combine, EcadDocument


def end_of(name: str, start: int) -> int:
    """Where what a step calls something ends, if it starts here."""
    depth, at = 0, start
    while at < len(name):
        sign = name[at]
        if not depth and sign in ")&,[]+":
            break
        depth += (sign == "(") - (sign == ")")
        at += 1
    return start + len(name[start:at].rstrip())


def makers(
    document: EcadDocument, step: Combine, parts: Iterable[str]
) -> tuple[set[str], set[str]]:
    """The steps that made what is on these parts when this step uses them, and all
    steps before it."""
    before: list[format.Step] = []
    for it in document.steps:
        if it.id == step.id:
            break
        before.append(it)
    earlier = document.model_copy(update={"steps": before})
    inside = format.within(earlier)
    own = set[str]().union(*(inside.get(id, set()) for id in parts))
    made = {it.id for it in before if format.builds(it) and it.part in own}
    return made, {it.id for it in before}


def wrapped(
    name: str, step: str, made: Collection[str], before: Collection[str]
) -> str:
    """The same name once the part is kept. What an earlier combine brought elsewhere
    isn't from this one."""
    found, at = "", 0
    while maker := format.MAKER.search(name, at):
        found += name[at : maker.start()]
        first, end = maker[0].partition("/")[0], end_of(name, maker.end())
        if first in made:
            found += format.from_other(step, name[maker.start() : end])
            at = end
        elif first in before and name.startswith("from(", maker.end()):
            found += name[maker.start() : end]
            at = end
        else:
            found += maker[0]
            at = maker.end()
    return found + name[at:]


def unwrapped(name: str, step: str, made: Collection[str]) -> str:
    """The same name once the part is used up."""
    start = f"{step}/from("
    found, at = "", 0
    while (here := name.find(start, at)) >= 0:
        inside, end = here + len(start), end_of(name, here + len(step) + 1)
        is_whole = (
            not here or name[here - 1] not in "abcdefghijklmnopqrstuvwxyz0123456789-/"
        )
        if is_whole and name[inside:end].partition("/")[0] in made:
            found += name[at:here] + name[inside : end - 1]
        else:
            found += name[at:end]
        at = end
    return found + name[at:]


def leaning_on(document: EcadDocument, step: Combine) -> set[str]:
    """The later steps that use a face or edge which this one brought."""
    if step.keep:  # Then its id is in their names.
        return set()
    made, before = makers(document, step, format.combined(step))
    found: set[str] = set()
    is_later = False
    for it in document.steps:
        if is_later and any(
            key in format.GEOMETRY and wrapped(text, step.id, made, before) != text
            for _, key, text in format.strings(it.model_dump(warnings=False))
        ):
            found.add(it.id)
        is_later = is_later or it.id == step.id
    return found


def let_names_follow(
    document: EcadDocument,
    was: Combine,
    now: Combine | None,
    steps: Sequence[str] = (),
) -> None:
    """Change the names of what it brought, after it was changed or taken out.

    The document has all its steps still. Names of what isn't there any more get lost,
    so that they are flagged. `steps` are all of them, from `format.all_steps`."""
    order = steps or [it.id for it in document.steps]

    def change(things: Iterable[object], by: Callable[[str], str]) -> None:
        def other(key: str, text: str) -> str:
            if key not in format.GEOMETRY or (name := by(text)) == text:
                return text
            return format.in_order(name, order)

        for thing in things:
            change_texts(thing, other)  # pyrefly: ignore[bad-argument-type]

    place = next(i for i, it in enumerate(document.steps) if it.id == was.id)
    later = document.steps[place + 1 :]
    there = format.combined(now) if now else []
    if not was.keep:
        gone = [id for id in format.combined(was) if id not in there]
        lost, before = makers(document, was, gone)
        change(later, lambda name: wrapped(name, was.id, lost, before))
        if now and now.keep:
            still = [id for id in format.combined(was) if id in there]
            made, before = makers(document, was, still)
            inside = format.within(document)
            own = set[str]().union(*(inside.get(id, set()) for id in still))
            joints = [it for it in document.joints if own.isdisjoint(it.parts)]
            notes = [it for it in document.notes or [] if it.spot.part not in own]
            things = (*later, *joints, *notes)
            change(things, lambda name: wrapped(name, was.id, made, before))
    if now and not now.keep:
        made, _ = makers(document, now, there)
        things = (*later, *document.joints, *(document.notes or []))
        change(things, lambda name: unwrapped(name, now.id, made))
