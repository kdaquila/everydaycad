"""Keeps the copies of whole parts as many as their arrays make.

Each copy that an array makes of a whole part is a part of its own, with an insert step
that says which copy it is. How many there have to be can come from a formula, a curve
or a sketch, so that is only known once the file is built. Then this adds the parts that
are missing, and takes out those that aren't there any more.

A copy that has something of its own stays: a joint, a place, a color, or anything built
on it. It then has a problem that says so, and nothing is lost by turning a number down
and up again.

Keep this free of the CAD libraries.
"""

from collections.abc import Collection, Mapping
from dataclasses import dataclass, field
from typing import NamedTuple

from everydaycad import format
from everydaycad.format_types import Array, EcadDocument, EcadFile, Insert, Part
from everydaycad.repeating import is_of_parts, originals, skipped


class AddedPart(NamedTuple):
    after: str
    """The part that it comes after in the list."""
    part: Part


class AddedStep(NamedTuple):
    after: str
    """The step that it comes after in the list."""
    step: Insert


@dataclass
class Synced:
    """What changed in one document, in the order in which to do it."""

    document: str
    removed: list[str] = field(default_factory=list)
    """Parts, each with the one step that makes it."""
    parts: list[AddedPart] = field(default_factory=list)
    steps: list[AddedStep] = field(default_factory=list)

    @property
    def is_empty(self) -> bool:
        return not (self.removed or self.parts or self.steps)


def sync(file: EcadFile, copies: Mapping[str, Collection[str]]) -> list[Synced]:
    """Change the file, in place, so that every array has its copies. `copies` has the
    number of each copy of an array, by the id of its step. One that isn't in there has
    a problem, and stays as it is."""
    if not any(
        is_of_parts(step) for document in file.documents for step in document.steps
    ):
        return []
    found = [_Syncing(file, document, copies).run() for document in file.documents]
    return [it for it in found if not it.is_empty]


class _Syncing:
    def __init__(
        self,
        file: EcadFile,
        document: EcadDocument,
        copies: Mapping[str, Collection[str]],
    ) -> None:
        self._file = file
        self._document = document
        self._copies = copies
        self._done = Synced(document.id)

    def run(self) -> Synced:
        arrays = [
            step
            for step in self._document.steps
            if isinstance(step, Array)
            and is_of_parts(step)
            and self._copies.get(step.id) is not None
        ]
        # An array only repeats arrays that come before it, so once is enough.
        for array in arrays:
            self._sync(array)
        return self._done

    def _sync(self, array: Array) -> None:
        document = self._document
        wanted = [it for it in self._copies[array.id] if it not in skipped(array)]
        parts = originals(document, array)
        if not {part.id for part in document.parts}.issuperset(array.parts or ()):
            return  # That is a problem to fix first.
        there: dict[tuple[str, str], Insert] = {}
        for step in document.steps:
            if isinstance(step, Insert) and step.array == array.id:
                there.setdefault((step.original, str(step.number)), step)
        for (original, number), step in there.items():
            is_wanted = number in wanted and original in parts
            if not is_wanted and not has_its_own(self._file, document, step):
                self._remove(step)
        for number in wanted:
            for original in parts:
                if (original, number) not in there:
                    self._add(array, original, number)

    def _remove(self, step: Insert) -> None:
        document = self._document
        document.steps[:] = [it for it in document.steps if it is not step]
        document.parts[:] = [it for it in document.parts if it.id != step.part]
        self._done.removed.append(step.part)

    def _add(self, array: Array, original: str, number: str) -> None:
        document = self._document
        source = next(it for it in document.parts if it.id == original)
        name, id = self._name(source, number)
        part = Part(id=id, name=name, place=source.place)
        step = Insert(
            id=id,
            name=name,
            kind="insert",
            part=id,
            original=original,
            array=array.id,
            number=int(number) if number.isdecimal() else number,
        )
        own = [
            it
            for it in document.steps
            if it is array
            or (
                isinstance(it, Insert)
                and it.array == array.id
                and _comes_before(it.number, step.number)
            )
        ]
        inserted = {it.part for it in own if isinstance(it, Insert)}
        repeated = {*originals(document, array)}
        parts = [it for it in document.parts if it.id in (inserted or repeated)]
        self._done.parts.append(AddedPart(parts[-1].id, part))
        self._done.steps.append(AddedStep(own[-1].id, step))
        document.parts.insert(document.parts.index(parts[-1]) + 1, part)
        document.steps.insert(document.steps.index(own[-1]) + 1, step)

    def _name(self, source: Part, number: str) -> tuple[str, str]:
        """The name and the id of a copy. Copy 3 of Bolt is Bolt 3, also if 2 is left
        out, unless something else has that name."""
        document = self._document
        first = _first_name(source, document)
        # In a grid, copies of several originals have the same number.
        if first == source.name and number.isdecimal():
            name = f"{format.split_name(first)[0]} {number}"
            id = format.new_copy_id(self._file, name)
            is_free = all(it.name != name for it in document.parts)
            if is_free and id == format.slug(name):
                return name, id
        return format.name_copy(self._file, document, first)


def _comes_before(copy: int | str | None, other: int | str | None) -> bool:
    """So that a copy that is back goes to its old place in the list."""
    both_numbers = isinstance(copy, int) and isinstance(other, int)
    return copy <= other if both_numbers else True


def _first_name(part: Part, document: EcadDocument) -> str:
    """The name to count on from: a copy of Peg 2 in a grid is a Peg too."""
    names = {it.id: it.name for it in document.parts}
    makers = {it.part: it for it in document.steps if isinstance(it, Insert)}
    at, seen = part.id, set[str]()
    while at in makers and makers[at].array and at not in seen:
        seen.add(at)
        at = makers[at].original
    return names.get(at, part.name)


def has_its_own(file: EcadFile, document: EcadDocument, step: Insert) -> bool:
    """Whether a copy has anything that would be lost without it."""
    part = next((it for it in document.parts if it.id == step.part), None)
    if part is None:
        return False
    source = next((it for it in document.parts if it.id == step.original), None)
    if (
        part.material
        or part.color
        or part.description
        or step.description
        or part.grounded
    ):
        return True
    if source and part.place != source.place and part.place is not None:
        return True
    if any(part.id in it.parts for it in document.joints):
        return True
    if any(part.id in it.parts for it in document.rigid_groups or []):
        return True
    for home in file.documents:
        for other in home.steps:
            if other is step:
                continue
            if isinstance(other, Insert) and other.original == part.id:
                # The copies of a copy in a grid go by themselves.
                if other.array is None or has_its_own(file, home, other):
                    return True
                continue
            if (
                other.part == part.id
                or part.id in format.combined(other)
                or (isinstance(other, Array) and part.id in (other.parts or ()))
                or (home is document and step.id in format.uses(other))
            ):
                return True
    return False
