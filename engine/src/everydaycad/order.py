"""In which order the steps of a file are built, and which copies of parts can't be.

A step only uses what comes before it in the list of its document, and sees every part
as it is at that place in the list. Copies of parts are the one exception. A copy has
the shape that its original has after all its steps, and those can come later in the
list, or be in another document. So the order goes by what each step needs, and not by
the list, though it stays as close to that as it can.

This goes by single steps, and not by whole parts or documents. Two parts can each use
the other, as long as no copy needs itself in the end.

`web/src/state/order.ts` has the same rules. Keep this free of the CAD libraries.
"""

from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from functools import cached_property

from everydaycad.format import builds, combined, inserts_in, mentions, steps_used
from everydaycad.format_types import (
    Array,
    Combine,
    EcadDocument,
    EcadFile,
    Extrude,
    Insert,
    OpenExtent,
    Step,
)
from everydaycad.repeating import first_part


def named_in(step: Step) -> set[str]:
    """The ids of the steps whose sketches, faces and so on this one goes by. What a
    combine brought is only looked up on the part that it brought it to, so
    `combine-1/from(peg/top)` is about combine-1, and not about peg."""
    return {
        id
        for key, text in mentions(step)
        for id in steps_used(key, _without_brought(text))
    }


def _without_brought(text: str) -> str:
    start = text.find("/from(")
    while start >= 0:
        at, depth = start + len("/from("), 1
        while at < len(text) and depth:
            depth += (text[at] == "(") - (text[at] == ")")
            at += 1
        text = f"{text[: start + 1]}{text[at:]}"
        start = text.find("/from(", start)
    return text


def takes_all(step: Step) -> bool:
    """Whether it goes by every part that is there: a new part that ends at the next
    thing in its way."""
    return (
        isinstance(step, Extrude)
        and step.operation == "new"
        and isinstance(step.extent, OpenExtent)
        and step.extent.kind == "next"
    )


@dataclass
class _Seen:
    """What there is at one place in the list of a document."""

    steps: dict[str, int] = field(default_factory=dict)
    parts: dict[str, int] = field(default_factory=dict)
    """The last step so far that changed each part."""
    wholes: dict[str, str] = field(default_factory=dict)
    """The part that each used one is a piece of."""

    def whole(self, part: str) -> str:
        seen: set[str] = set()  # A file by hand could go around in a circle.
        while part in self.wholes and part not in seen:
            seen.add(part)
            part = self.wholes[part]
        return part


class Order:
    """What each step needs to be built first. Steps go by their number, counted through
    the whole file."""

    def __init__(self, file: EcadFile, originals: Mapping[str, str] | None = None):
        """`originals` are other parts to copy, by the step of each copy, to see what
        would come of that."""
        self.homes: list[EcadDocument] = []
        self.steps: list[Step] = []
        self.starts: list[int] = []
        """The number of the first step of each document."""
        self._needs: list[list[int]] = []
        self._copies: dict[int, int] = {}
        """The last step of the original, for each copy whose original has any."""
        self._beside: dict[int, int] = {}
        """For a copy in an array, the last step of the part whose middle says where
        that array starts."""
        ends: dict[str, int] = {}
        waiting: list[tuple[int, str]] = []
        beside: list[tuple[int, str]] = []
        for home in file.documents:
            self.starts.append(len(self.steps))
            seen = _Seen()
            for step in home.steps:
                number = len(self.steps)
                self.homes.append(home)
                self.steps.append(step)
                self._needs.append(sorted(self._needed(step, seen)))
                if isinstance(step, Insert):
                    original = (originals or {}).get(step.id, step.original)
                    waiting.append((number, original))
                    if step.array and (first := self._first(step.array, seen)):
                        beside.append((number, first))
                self._put(step, number, seen)
            ends |= seen.parts
        for number, original in waiting:
            if original in ends:
                self._copies[number] = ends[original]
        for number, first in beside:
            if number in self._copies and first in ends:
                self._beside[number] = ends[first]

    def _first(self, array: str, seen: _Seen) -> str | None:
        """The part that says where an array of whole parts starts."""
        steps = {id: self.steps[number] for id, number in seen.steps.items()}
        step = steps.get(array)
        return first_part(steps, step) if isinstance(step, Array) else None

    def _needed(self, step: Step, seen: _Seen) -> Iterator[int]:
        parts = [step.part, *combined(step)] if builds(step) else []
        if takes_all(step):
            parts += [it for it in seen.parts if it not in seen.wholes]
        found: set[int] = set()
        for id in named_in(step):
            if (maker := seen.steps.get(id)) is None:
                continue  # `check` found that it isn't there, or comes later.
            found.add(maker)
            made = self.steps[maker]
            if builds(made) and made.part:
                parts.append(seen.whole(made.part))
        found |= {seen.parts[part] for part in parts if part in seen.parts}
        yield from found

    @staticmethod
    def _put(step: Step, number: int, seen: _Seen) -> None:
        seen.steps[step.id] = number
        if not builds(step) or not step.part or step.part in seen.wholes:
            return
        seen.parts[step.part] = number
        if isinstance(step, Combine) and not step.keep:
            for part in combined(step):
                seen.wholes.setdefault(part, step.part)

    def needs(self, number: int) -> list[int]:
        """The steps that this one can't be built without, straight away."""
        found = (self._copies.get(number), self._beside.get(number))
        return self._needs[number] + [it for it in found if it is not None]

    @property
    def has_copies(self) -> bool:
        """Whether anything can be out of the order of the list."""
        return bool(self._copies)

    @cached_property
    def in_circles(self) -> frozenset[int]:
        """The copies that their original needs, straight away or by way of others."""
        found: set[int] = set()
        if not self._copies:
            return frozenset()
        # Groups of steps that all need each other, as Tarjan finds them. It goes
        # through everything once, however many copies there are.
        low = [0] * len(self.steps)
        place = [0] * len(self.steps)
        open_steps: list[int] = []
        is_open = [False] * len(self.steps)
        count = 0
        for start in self._copies:
            if place[start]:
                continue
            work = [(start, iter(self.needs(start)))]
            while work:
                number, others = work[-1]
                if not place[number]:
                    count += 1
                    place[number] = low[number] = count
                    open_steps.append(number)
                    is_open[number] = True
                for other in others:
                    if not place[other]:
                        work.append((other, iter(self.needs(other))))
                        break
                    if is_open[other]:
                        low[number] = min(low[number], low[other])
                else:
                    work.pop()
                    if work:
                        above = work[-1][0]
                        low[above] = min(low[above], low[number])
                    if low[number] != place[number]:
                        continue
                    group: list[int] = []
                    while not group or group[-1] != number:
                        group.append(open_steps.pop())
                        is_open[group[-1]] = False
                    if len(group) > 1 or number in self.needs(number):
                        found.update(it for it in group if it in self._copies)
        return frozenset(found)

    def building(self) -> list[int]:
        """Every step, each after all that it needs. Copies in circles don't wait for
        their original, as they can't be built."""
        circles, found = self.in_circles, list[int]()
        started = [False] * len(self.steps)

        def first(number: int) -> Iterator[int]:
            is_lost = number in circles
            return iter(self._needs[number] if is_lost else self.needs(number))

        for start in range(len(self.steps)):
            if started[start]:
                continue
            started[start] = True
            work = [(start, first(start))]
            while work:
                number, others = work[-1]
                other = next((it for it in others if not started[it]), None)
                if other is None:
                    work.pop()
                    found.append(number)
                else:
                    started[other] = True
                    work.append((other, first(other)))
        return found

    def users(self, number: int) -> set[int]:
        """This step, and all that can't be built without it."""
        found, waiting = {number}, [number]
        while waiting:
            more = [it for it in self._users[waiting.pop()] if it not in found]
            found.update(more)
            waiting += more
        return found

    @cached_property
    def _users(self) -> list[list[int]]:
        found: list[list[int]] = [[] for _ in self.steps]
        for number in range(len(self.steps)):
            for other in self.needs(number):
                found[other].append(number)
        return found

    def _way_round(self, copy: int) -> list[int]:
        """From the last step of the original back to the copy, by the shortest way."""
        start = self._copies[copy]
        came_from = {start: start}
        waiting = [start]
        for number in waiting:
            if number == copy:
                break
            for other in self.needs(number):
                if other not in came_from:
                    came_from[other] = number
                    waiting.append(other)
        way = [copy]
        while way[-1] != start:
            if way[-1] not in came_from:  # Only the array that it is in goes round.
                return []
            way.append(came_from[way[-1]])
        return way[::-1]

    def why_not(self, copy: int) -> str | None:
        """Why this copy can't be built, if its original needs it."""
        if copy not in self.in_circles:
            return None
        way = self._way_round(copy)
        if not way:
            message = (
                "This copy can't be built, as the part that its array starts from "
            )
            return f"{message}needs it. Take one of the two out of the array."
        if self.steps[way[0]].part == self.steps[copy].part:
            return "A part can't be a copy of itself. Pick another one."
        here = self.homes[copy]

        def called(number: int) -> str:
            home, id = self.homes[number], self.steps[number].part
            name = next((it.name for it in home.parts if it.id == id), id)
            return f'"{name}"' if home is here else f'"{name}" in "{home.name}"'

        reasons: list[str] = []
        by = way[0]
        for number in way[1:]:
            if not builds(self.steps[number]):
                continue
            one, other = called(by), called(number)
            if one != other:
                step = self.steps[by]
                reasons.append(
                    f"{one} is a copy of {other}"
                    if isinstance(step, Insert)
                    else f'{one} needs {other} for "{step.name}"'
                )
            by = number
        return (
            f"{called(copy)} can't be a copy of {called(way[0])}, as neither could be "
            f"built first: {', and '.join(reasons)}."
        )


def why_not_copy(file: EcadFile, step: str, original: str) -> str | None:
    """Why the copy that this step makes can't be one of this part, if it can't. A new
    copy always can, as nothing needs it yet."""
    order = Order(file, {step: original})
    return next(
        (
            order.why_not(number)
            for number, it in enumerate(order.steps)
            if it.id == step
        ),
        None,
    )


def circles(file: EcadFile) -> dict[tuple[str, str], str]:
    """What is wrong with each copy that its original needs, by the ids of its document
    and its step."""
    if not inserts_in(file):
        return {}
    order = Order(file)
    return {
        (order.homes[copy].id, order.steps[copy].id): order.why_not(copy) or ""
        for copy in sorted(order.in_circles)
    }
