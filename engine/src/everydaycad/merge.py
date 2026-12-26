"""Combines two sets of changes that started from the same version.

Every field that only one side changed is taken from that side. Whatever both changed is
a conflict, and so is what only clashes by meaning, such as a sketch that one side
deleted and the other builds on. Then everything that hangs together is one choice, so
that either answer gives a file that makes sense.
"""

import json
import re
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from itertools import chain
from typing import Any, Literal

from everydaycad import format
from everydaycad.changes import LISTS, Change, Key, Snapshot, differences, overlaps
from everydaycad.format_types import EcadFile
from everydaycad.formulas import Formulas

type Side = Literal["ours", "theirs"]
SIDES: tuple[Side, Side] = ("ours", "theirs")

EVERYTHING = "everything"
MISSING = object()
ITEM_NAME = re.compile(r"(?<![a-z0-9/-])([a-z0-9-]+)/([a-z]+[0-9]+)(?![a-z0-9])")


@dataclass(frozen=True)
class Conflict:
    """One choice to make: the changes of one side, or those of the other."""

    key: str
    """What to call it in `choose`."""
    ours: list[Change]
    theirs: list[Change]
    why: list[str] = field(default_factory=list)
    """What would be wrong with a file that has both, when that isn't plain to see."""

    def __str__(self) -> str:
        lines = [self.key, *(f"  {reason}" for reason in self.why)]
        for side, changes in (("ours", self.ours), ("theirs", self.theirs)):
            lines += [f"  {side}: {change}" for change in changes or ["No change."]]
        return "\n".join(lines)


def merge(
    base: EcadFile,
    ours: EcadFile,
    theirs: EcadFile,
    choose: Mapping[str, Side] | None = None,
) -> tuple[EcadFile | None, list[Conflict]]:
    """Both sets of changes in one file, or the conflicts that are still open.

    `choose` settles conflicts by their key.
    """
    return _Merge(base, ours, theirs).result(choose or {})


class _Merge:
    """Works on cells: single fields, by their path.

    A unit is what is taken from one side as a whole: a cell, or a thing with all that
    is in it when one side added it, removed it, or turned it into another kind.
    """

    def __init__(self, base: EcadFile, ours: EcadFile, theirs: EcadFile) -> None:
        self.based_on = ours.based_on
        self.known = {p for file in (ours, theirs) for p in _problems(file)}
        self.base = Snapshot(base)
        self.sides: dict[Side, Snapshot] = {
            "ours": Snapshot(ours),
            "theirs": Snapshot(theirs),
        }
        self.all = [self.base, *self.sides.values()]
        old = self._cells(self.base)
        self.cells = {side: self._cells(file) for side, file in self.sides.items()}
        self.changed = {
            side: {
                cell
                for cell in {**old, **cells}
                if old.get(cell, MISSING) != cells.get(cell, MISSING)
            }
            for side, cells in self.cells.items()
        }
        self.units = {
            cell: self._unit(cell) for side in SIDES for cell in self.changed[side]
        }
        self.mentions = {
            side: {
                cell: set(_mentions(self.sides[side], cell, value))
                for cell, value in cells.items()
            }
            for side, cells in self.cells.items()
        }
        self.ties = {side: list(self._ties(side)) for side in SIDES}

    def _ties(self, side: Side) -> Iterator[tuple[Key, set[Key]]]:
        """What each cell uses that isn't the same kind of thing in all versions.

        A variable that both sides have is the same, whatever its value.
        """
        there = self.sides[SIDES[side == "ours"]].things
        for cell, paths in self.mentions[side].items():
            units = {
                self._unit((*path, ""))
                for path in paths
                if path[0] != "variables" or path not in there
            }
            if things := {unit for unit in units if unit[-1]}:
                yield cell, things

    def _cells(self, file: Snapshot) -> dict[Key, Any]:
        cells: dict[Key, Any] = {
            (*path, name): value
            for path, fields in file.things.items()
            for name, value in fields.items()
        }
        # The order of the steps that all three have is a cell too.
        for path, order in file.orders.items():
            if path[-1] == "steps":
                shared = [
                    id for id in order if all((*path, id) in f.things for f in self.all)
                ]
                cells[*path[:-1], "order"] = shared
        return cells

    def _unit(self, cell: Key) -> Key:
        for length in range(2, len(cell), 2):
            path = cell[:length]
            found = [file.things.get(path) for file in self.all]
            if (
                None in found
                or len({f["kind"] for f in found if f and "kind" in f}) > 1
            ):
                return path
        return cell

    # Finding conflicts

    def result(
        self, choose: Mapping[str, Side]
    ) -> tuple[EcadFile | None, list[Conflict]]:
        groups = self._settle(self._clashes())
        wrong = {
            problem: self._blame(problem)
            for side in SIDES
            for problem in self._build(dict.fromkeys(chain(*groups), side))[1]
        }
        groups = self._settle([*groups, *filter(None, wrong.values())])

        keys = {_key(group) for group in groups}
        if odd := set(choose) - keys - {EVERYTHING}:
            there = ", ".join(sorted(keys)) or "none"
            raise ValueError(
                f"There is no conflict {', '.join(sorted(odd))}. There is: {there}."
            )
        if odd := set(choose.values()) - set(SIDES):
            raise ValueError(f'Choose "ours" or "theirs", not {", ".join(odd)}.')

        everything = set(self.units.values())
        if side := choose.get(EVERYTHING):
            return self._build(dict.fromkeys(everything, side))[0], []
        if still_open := [group for group in groups if _key(group) not in choose]:
            return None, [
                self._conflict(
                    _key(group), group, [p for p in wrong if wrong[p] & group]
                )
                for group in sorted(still_open, key=_key)
            ]
        sides = {unit: choose[_key(group)] for group in groups for unit in group}
        file, left = self._build(sides)
        if left:
            return None, [self._conflict(EVERYTHING, everything, left)]
        return file, []

    def _conflict(
        self, key: str, group: set[Key], why: list[format.Problem]
    ) -> Conflict:
        ours, theirs = (
            [c for c in differences(self.base, self.sides[s]) if overlaps(c, group)]
            for s in SIDES
        )
        return Conflict(key, ours, theirs, [str(problem) for problem in why])

    def _clashes(self) -> Iterator[set[Key]]:
        """What both sides changed, and what one side removed but the other uses."""
        ours, theirs = (
            {self.units[cell] for cell in self.changed[side]} for side in SIDES
        )
        together: dict[tuple[Key, str], set[Key]] = {}
        for unit in ours & theirs:
            if self._content("ours", unit) == self._content("theirs", unit):
                continue
            name = (unit, "")
            if len(unit) == 6 and unit not in self.base.things:
                # Two new things with one id. What came with them hangs together too.
                name = (unit[:4], "new")
            elif unit[-1] == "at" and unit[-3] == "points":
                name = (unit[:4], "moved")
            together.setdefault(name, set()).add(unit)
        yield from together.values()

        for side, other in (SIDES, SIDES[::-1]):
            for cell, things in self.ties[side]:
                removed = things & self.base.things.keys() - self.sides[other].things
                if cell in self.changed[side] and removed:
                    yield {self.units[cell], *removed}

    def _content(self, side: Side, unit: Key) -> dict[Key, Any]:
        cells = self.cells[side]
        return {cell: cells[cell] for cell in cells if cell[: len(unit)] == unit}

    def _settle(self, groups: Iterable[set[Key]]) -> list[set[Key]]:
        """Add what hangs together with each group, and join groups that share any."""
        settled: list[set[Key]] = []
        waiting = [set(group) for group in groups]
        while waiting:
            group = waiting.pop()
            group |= self._needed_with(group)
            sharing = [other for other in settled if other & group]
            settled = [other for other in settled if not other & group]
            if sharing:
                waiting.append(group.union(*sharing))
            else:
                settled.append(group)
        return settled

    def _needed_with(self, group: set[Key]) -> set[Key]:
        found = set(group)
        size = 0
        while size != len(found):
            size = len(found)
            for cell, things in chain(*self.ties.values()):
                # What was added, changed or removed along with something in the
                # group, because it uses that, goes the same way.
                if cell in self.units and things & found:
                    found.add(self.units[cell])
                # Bringing something back needs what it uses, too.
                if any(cell[:length] in found for length in range(2, len(cell) + 1)):
                    found |= things & self.base.things.keys()
        return found

    def _blame(self, problem: format.Problem) -> set[Key]:
        """The changes to the thing that has a problem, and to what it uses."""
        where = tuple(problem.where.split("/"))
        if len(where) == 1:  # an id that is there twice
            return {
                unit
                for unit in self.units.values()
                if len(unit) % 2 == 0 and unit[-1] == where[0]
            }
        known = (where[:n] for n in (6, 4, 2) if self._is_thing(where[:n]))
        thing = next(known, where[:2])
        things = {thing}
        if where[2:3] == ("steps",):
            things.add((*where[:2], "order"))
        for side in SIDES:
            for cell, paths in self.mentions[side].items():
                if cell[: len(thing)] == thing and cell in self.changed[side]:
                    things |= paths
        return {
            unit
            for unit in self.units.values()
            if any(unit[: len(path)] == path for path in things)
        }

    def _is_thing(self, path: Key) -> bool:
        return any(path in file.things for file in self.sides.values())

    # Putting the file together

    def _build(
        self, sides: Mapping[Key, Side]
    ) -> tuple[EcadFile, list[format.Problem]]:
        """The combined file, with these units from these sides, and what is wrong."""
        cells: dict[Key, Any] = {}
        for cell in {**self.cells["ours"], **self.cells["theirs"]}:
            side: Side = "theirs" if cell in self.changed["theirs"] else "ours"
            side = sides.get(self.units.get(cell, cell), side)
            if cell in self.cells[side]:
                cells[cell] = self.cells[side][cell]
        text = json.dumps({"version": 1, **self._data(cells)})
        file, problems = format.parse(text)
        file.based_on = self.based_on
        problems = [p for p in [*problems, *_loops(file)] if p not in self.known]
        return file, problems

    def _data(self, cells: dict[Key, Any]) -> dict[str, Any]:
        """The cells as nested data, in the shape of the file."""
        things: dict[Key, dict[str, Any]] = {(): {}}
        inside: dict[Key, set[str]] = {}
        for (*start, name), value in cells.items():
            path = tuple(start)
            if name == "order":
                continue
            if path not in things:
                id_name = "name" if path[-2] == "variables" else "id"
                things[path] = {id_name: path[-1]}
                inside.setdefault(path[:-1], set()).add(path[-1])
            if value is not None:
                things[path][name] = value
        for path, fields in things.items():
            kind = path[-2] if path else ""
            if kind == "steps" and fields["kind"] != "sketch":
                continue
            for name in LISTS.get(kind, []):
                here = (*path, name)
                order = self._order(here, inside.get(here, set()), cells)
                fields[name] = [things[*here, id] for id in order]
        return things[()]

    def _order(self, path: Key, ids: set[str], cells: dict[Key, Any]) -> list[str]:
        """One side's order, with what only the other has after what it came after."""
        ours, theirs = (self.sides[side].orders.get(path, []) for side in SIDES)
        order = (*path[:-1], "order")
        if path[-1] == "steps" and cells.get(order) != self.cells["ours"].get(order):
            ours, theirs = theirs, ours
        result = [id for id in ours if id in ids]
        place = 0
        for id in theirs:
            if id in result:
                place = result.index(id) + 1
            elif id in ids:
                while place < len(result) and result[place] not in theirs:
                    place += 1
                result.insert(place, id)
                place += 1
        return result


def _key(group: set[Key]) -> str:
    return "/".join(min(group))


def _problems(file: EcadFile) -> list[format.Problem]:
    return [*format.check(file), *_loops(file)]


def _loops(file: EcadFile) -> Iterator[format.Problem]:
    """Variables that don't work out, such as two that each need the other."""
    formulas = Formulas(file.variables)
    for variable in file.variables:
        try:
            formulas.quantity(variable.name)
        except ValueError as error:
            yield format.Problem(f"variables/{variable.name}", str(error))


def _mentions(file: Snapshot, cell: Key, value: Any) -> Iterator[Key]:
    """The things in the same file that a field uses."""
    document = cell[:2]
    for _, key, text in format.strings({cell[-1]: value}):
        found: list[Key] = []
        if key in format.SIZES:
            names: list[str] = format.FORMULA_PART.findall(text)
            found += [("variables", name) for name in names]
        elif key in {"part", "parts"}:
            found.append((*document, "parts", text))
        elif key == "around":
            sketch = file.things[cell[:4]]["sketch"]
            found.append((*document, "steps", sketch, "shapes", text.lstrip("-")))
        elif len(cell) == 7 and key in {"start", "end", "center", "items", "about"}:
            found += [(*cell[:4], name, text) for name in ("points", "shapes")]
        for step in format.steps_used(key, text):
            found.append((*document, "steps", step))
        if key in format.GEOMETRY:  # base/l2 is the side that line l2 made
            for step, item in ITEM_NAME.findall(text):
                sketch = file.things.get((*document, "steps", step), {}).get("sketch")
                for name in ("points", "shapes"):
                    found.append((*document, "steps", sketch or "", name, item))
        yield from (path for path in found if path in file.things)
