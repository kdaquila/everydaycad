"""Combines two sets of changes that started from the same version.

Every field that only one side changed is taken from that side. Whatever both changed is
a conflict, and so is what only clashes by meaning, such as a sketch that one side
deleted and the other builds on. Then everything that hangs together is one choice, so
that either answer gives a file that makes sense.
"""

import json
import math
import re
from collections.abc import Iterable, Iterator, Mapping, Sequence
from copy import copy
from dataclasses import dataclass, field
from functools import cached_property
from itertools import chain, pairwise
from typing import Any, Literal

from everydaycad import format
from everydaycad.apart import DRAWN_ON, ITEM_NAME, set_apart
from everydaycad.changes import (
    LISTS,
    Change,
    Key,
    Snapshot,
    differences,
    overlaps,
    rename_variables,
)
from everydaycad.format_types import (
    Circle,
    Conic,
    Curve,
    EcadFile,
    PartPlace,
    Point,
    Sketch,
)
from everydaycad.formulas import Formulas
from everydaycad.placing import Placing

type Side = Literal["ours", "theirs"]
SIDES: tuple[Side, Side] = ("ours", "theirs")

EVERYTHING = "everything"
MISSING = object()
UNSURE = object()
# The step and the width in a name such as hole/o1(w1).
ON_WIDTH = re.compile(rf"([a-z0-9-]+)/(?:{format.TIP}\()?(?:{format.TAGGED.pattern})")
# Fields that only mean something together. What one side does to the first can make
# nonsense of what the other does to the second.
TOGETHER = {
    "dimensions": {"items", "value", "reverse"},
    "steps": {"sketch", "areas", "open", "walls", "sections", "matches"},
    "rigid_groups": {"parts"},
    "links": {"joints", "moves", "ratio", "reverse"},
    "joints": {
        *("kind", "parts", "sides", "reverse", "offset", "angle"),
        *("slides", "turns_around", "z_is", "x_is"),
    },
    "shapes": {"start", "end", "center", "corner"},
}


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
    base: EcadFile | Sequence[EcadFile],
    ours: EcadFile,
    theirs: EcadFile,
    choose: Mapping[str, Side] | None = None,
    *,
    apart: bool = True,
) -> tuple[EcadFile | None, list[Conflict]]:
    """Both sets of changes in one file, or the conflicts that are still open.

    `choose` settles conflicts by their key. With several bases, whatever they don't
    agree on is a conflict, unless both sides have the same. Different new things with
    the same id are both kept, and ours gets a new one, unless `apart` is off.
    """
    bases = [base] if isinstance(base, EcadFile) else base
    if apart:
        ours, _ = set_apart(bases, ours, theirs)
    return _Merge(*_with_one_image(bases, ours, theirs)).result(choose or {})


def _with_one_image(
    bases: Sequence[EcadFile], ours: EcadFile, theirs: EcadFile
) -> tuple[list[EcadFile], EcadFile, EcadFile]:
    """The same files, all with our handles and types of points for each curve that is a
    mirror image in all of them. Those only follow the original, so they are never a
    change of their own."""
    every = [ours, theirs, *bases]
    if not (shared := set.intersection(*(set(_images(file)) for file in every))):
        return [*bases], ours, theirs
    mine = {
        (sketch.id, item.id): item
        for sketch in _sketches(ours)
        for item in (*sketch.shapes, *sketch.points)
    }
    found = [ours]
    for file in every[1:]:
        file = file.model_copy(deep=True)
        for sketch in _sketches(file):
            for item in (*sketch.shapes, *sketch.points):
                if (key := (sketch.id, item.id)) not in shared:
                    continue
                own = mine[key]
                if isinstance(item, Curve) and isinstance(own, Curve):
                    item.start_handle = own.start_handle
                    item.end_handle = own.end_handle
                elif isinstance(item, Conic) and isinstance(own, Conic):
                    item.rho = own.rho
                elif isinstance(item, Point) and isinstance(own, Point):
                    item.type = own.type
        found.append(file)
    return found[2:], found[0], found[1]


def _sketches(file: EcadFile) -> Iterator[Sketch]:
    for document in file.documents:
        yield from (step for step in document.steps if isinstance(step, Sketch))


def _images(file: EcadFile) -> Iterator[tuple[str, str]]:
    """The curves that mirror another one, and the points that only those have."""
    for sketch in _sketches(file):
        curves = {it.id: it for it in sketch.shapes if isinstance(it, Curve | Conic)}
        images = {
            rule.items[1]
            for rule in sketch.constraints
            if rule.kind == "symmetric" and curves.keys() >= {*rule.items}
        }
        others = {
            point
            for shape in sketch.shapes
            if shape.id not in images and not isinstance(shape, Circle)
            for point in (shape.start, shape.end)
        }
        for id in images:
            ends = {curves[id].start, curves[id].end} - others
            yield from ((sketch.id, item) for item in (id, *ends))


def shared_parts(
    base: EcadFile, ours: EcadFile, theirs: EcadFile, combined: EcadFile
) -> list[str]:
    """A warning for each part where both sides added or moved steps.

    Their order can change the shape, and neither side has seen this one.
    """
    old, a, b, new = (
        {
            (document.id, part.id): [
                step.id
                for step in document.steps
                if step.part == part.id and format.builds(step)
            ]
            for document in file.documents
            for part in document.parts
        }
        for file in (base, ours, theirs, combined)
    )

    def rearranged(before: list[str], after: list[str]) -> bool:
        left = [id for id in before if id in after]
        return after != left

    return [
        f'Both added or moved steps of part "{part}", and the order can change its '
        f"shape. It is now: {', '.join(steps)}. Check the part."
        for (document, part), steps in new.items()
        if (key := (document, part)) in a
        and key in b
        and a[key] != b[key]
        and rearranged(old.get(key, []), a[key])
        and rearranged(old.get(key, []), b[key])
    ]


def _tags(cell: Any) -> set[str]:
    """The ids of widths, of the pieces of a path, or of what a loft goes through."""
    items = cell.get("items") if isinstance(cell, dict) else cell
    return {item["id"] for item in items or []}


class _Merge:
    """Works on cells: single fields, by their path.

    A unit is what is taken from one side as a whole: a cell, or a thing with all that
    is in it when one side added it, removed it, or turned it into another kind.
    """

    def __init__(
        self, bases: Sequence[EcadFile], ours: EcadFile, theirs: EcadFile
    ) -> None:
        self.based_on = ours.based_on
        self.known = {p for file in (ours, theirs) for p in _problems(file)}
        self.base, *more = map(Snapshot, bases)
        self.sides: dict[Side, Snapshot] = {
            "ours": Snapshot(ours),
            "theirs": Snapshot(theirs),
        }
        self.all = [self.base, *self.sides.values()]
        old = self._cells(self.base)
        for other in map(self._cells, more):
            for cell in {**old, **other}:
                if old.get(cell, MISSING) != other.get(cell, MISSING):
                    old[cell] = UNSURE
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

    @cached_property
    def sentences(self) -> dict[Side, list[Change]]:
        found: dict[Side, list[Change]] = {}
        for side, file in self.sides.items():
            base = copy(self.base)
            renamed = list(rename_variables(base, file))
            found[side] = [*renamed, *differences(base, file)]
        return found

    def _key(self, group: set[Key]) -> str:
        """Named after a variable if there is one, ideally one that was there before."""

        def order(unit: Key) -> tuple[bool, bool, int, Key]:
            other = unit[0] != "variables"
            new = unit[:2] not in self.base.things
            # A variable that went, before the value of one that uses it.
            return other, new, len(unit) if not other else 0, unit

        return "/".join(min(group, key=order))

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

        keys = {self._key(group) for group in groups}
        if odd := set(choose) - keys - {EVERYTHING}:
            there = ", ".join(sorted(keys)) or "none"
            raise ValueError(
                f"There is no conflict {', '.join(sorted(odd))}. There is: {there}."
            )
        if odd := set(choose.values()) - set(SIDES):
            raise ValueError(f'Choose "ours" or "theirs", not {", ".join(odd)}.')

        everything = set(self.units.values())
        still_open = [group for group in groups if self._key(group) not in choose]
        sides = {
            unit: choose.get(self._key(group), "ours")
            for group in groups
            for unit in group
        }
        file, left = self._build(sides)
        if EVERYTHING in choose:
            if still_open or not left:
                message = f'There is no conflict "{EVERYTHING}"'
                raise ValueError(f"{message}, as long as the others can be settled.")
            return self._build(dict.fromkeys(everything, choose[EVERYTHING]))[0], []
        if still_open:
            return None, [
                self._conflict(
                    self._key(group), group, [p for p in wrong if wrong[p] & group]
                )
                for group in sorted(still_open, key=self._key)
            ]
        if left:
            return None, [self._conflict(EVERYTHING, everything, left)]
        return file, []

    def _conflict(
        self, key: str, group: set[Key], why: list[format.Problem]
    ) -> Conflict:
        ours, theirs = (
            [change for change in self.sentences[side] if overlaps(change, group)]
            for side in SIDES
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
        yield from self._half_changes()
        yield from self._half_moves()
        yield from self._bent_groups()
        yield from self._two_names()

        for side, other in (SIDES, SIDES[::-1]):
            for cell, things in self.ties[side]:
                removed = things & self.base.things.keys() - self.sides[other].things
                if cell in self.changed[side] and removed:
                    yield {self.units[cell], *removed, *self._made_with(side, cell)}
        yield from self._lost_widths()

    def _made_with(self, side: Side, cell: Key) -> Iterator[Key]:
        """The part that came with a copy. Without the copy it would be left empty."""
        if cell[-1] == "original":
            part = (*cell[:2], "parts", self.cells[side][*cell[:-1], "part"])
            if part not in self.base.things:
                yield part

    def _lost_widths(self) -> Iterator[set[Key]]:
        """A width or a piece of a path that one side took out, and what the other
        builds on its faces.

        All widths of an extrude are one cell, and so is all of a path, so there is no
        thing to tie this to.
        """
        for side, other in (SIDES, SIDES[::-1]):
            for cell in self.changed[side] & self.cells[side].keys():
                if cell[2:3] == ("notes",):
                    continue
                strings = format.strings({cell[-1]: self.cells[side][cell]})
                for _, key, text in strings:
                    if key not in format.GEOMETRY:
                        continue
                    for step, _, tag in ON_WIDTH.findall(text):
                        # On a copy of a part, the step is in another document.
                        for path in self.sides[side].steps_called(step):
                            yield from self._lost_tag(cell, path, tag, side, other)

    def _lost_tag(
        self, cell: Key, step: Key, tag: str, side: Side, other: Side
    ) -> Iterator[set[Key]]:
        for name in ("widths", "path", "sections"):
            tags = (*step, name)
            ours, theirs = (
                _tags(cells.get(tags))
                for cells in (self.cells[side], self.cells[other])
            )
            lost = {*tag.split("-")} & (ours - theirs)
            if lost and tags in self.changed[other]:
                yield {self.units[cell], self.units[tags]}

    def _half_changes(self) -> Iterator[set[Key]]:
        """Fields that belong together, with one changed by each side."""
        differ = {
            cell
            for cell in self.units
            if self.units[cell] == cell
            and self.cells["ours"][cell] != self.cells["theirs"][cell]
        }
        halves: dict[Key, set[Key]] = {}
        for cell in differ:
            if len(cell) > 2 and cell[-1] in TOGETHER.get(cell[-3], ()):
                halves.setdefault(cell[:-1], set()).add(cell)
        for cells in halves.values():
            if all(cells & self.changed[side] for side in SIDES):
                yield cells

    def _half_moves(self) -> Iterator[set[Key]]:
        """Places of parts that joints hold together, with some moved by each side. A
        few from each would fit neither, so it is all of one side's or the other's."""
        moved = [
            cell
            for cell in self.units
            if cell[-1] == "place"
            and cell[-3] == "parts"
            and self.units[cell] == cell
            and self.cells["ours"].get(cell) != self.cells["theirs"].get(cell)
        ]
        if len(moved) < 2:
            return
        things = [self.sides[side].things for side in SIDES]
        # What stays holds others too, but they don't move each other through it.
        still = {
            path
            for path in self.base.things
            if path[-2] == "parts"
            and (*path, "place") not in moved
            and all(self._is_grounded(side, path) for side in SIDES)
        }
        root: dict[Key, Key] = {}

        def find(path: Key) -> Key:
            while (up := root.get(path, path)) != path:
                path = up
            return path

        for path, fields in chain(*(it.items() for it in things)):
            if path[-2] == "joints":
                a, b = ((*path[:2], "parts", id) for id in fields["parts"])
                if not still & {a, b}:
                    root[find(a)] = find(b)
            if path[-2] == "rigid_groups":
                held = [(*path[:2], "parts", id) for id in fields["parts"]]
                for a, b in pairwise(held):
                    root[find(a)] = find(b)
        for there in things:
            for path, fields in there.items():
                if path[-2] != "links":
                    continue
                # What one joint moves, the other moves too.
                joints = [(*path[:2], "joints", id) for id in fields["joints"]]
                parts = {
                    (*path[:2], "parts", id)
                    for joint in joints
                    for id in there.get(joint, {}).get("parts", ())
                } - still
                for part in parts:
                    root[find(part)] = find(min(parts))
        groups: dict[Key, set[Key]] = {}
        for cell in moved:
            groups.setdefault(find(cell[:-1]), set()).add(cell)
        for cells in groups.values():
            if all(cells & self.changed[side] for side in SIDES):
                yield cells

    def _bent_groups(self) -> Iterator[set[Key]]:
        """Rigid groups whose parts would be elsewhere to each other than where the side
        that made the group, or changed it, has them."""

        def apart(cells: Mapping[Key, Any], parts: Sequence[Key]) -> list[Placing]:
            places = [cells.get((*part, "place")) for part in parts]
            first, *others = (
                Placing.of(PartPlace.model_validate(it) if it else None)
                for it in places
            )
            return [it.then(first.undone) for it in others]

        for side, other in (SIDES, SIDES[::-1]):
            for path, fields in self.sides[side].things.items():
                cell = (*path, "parts")
                if path[-2:-1] != ("rigid_groups",) or cell not in self.changed[side]:
                    continue
                there = self.sides[other].things
                parts = [(*path[:2], "parts", id) for id in fields["parts"]]
                parts = [
                    it for it in parts if it in there or it not in self.base.things
                ]
                places = {(*part, "place") for part in parts}
                moved = places & self.changed[other]
                if not moved or len(parts) < 2:
                    continue
                own, both = self.cells[side], dict[Key, Any]()
                for place in places:
                    from_side = other if place in moved else side
                    both[place] = self.cells[from_side].get(place)
                if not all(
                    math.dist(a.point(spot), b.point(spot)) < 1e-6
                    for a, b in zip(apart(own, parts), apart(both, parts), strict=True)
                    for spot in ((0, 0, 0), (100, 0, 0), (0, 100, 0))
                ):
                    mine = places & self.changed[side]
                    yield {self.units[it] for it in {cell, *moved, *mine}}

    def _is_grounded(self, side: Side, part: Key) -> bool:
        """As `format.grounded` says."""
        file = self.sides[side]
        order = file.orders.get(part[:-1], [])
        said = {id: file.things[*part[:-1], id].get("grounded") for id in order}
        if any(said.values()):
            return bool(said.get(part[-1]))
        return order[:1] == [part[-1]] and said[part[-1]] is not False

    def _two_names(self) -> Iterator[set[Key]]:
        """A variable that each side gave another name."""
        ours, theirs = (
            {str(c.before): str(c.after) for c in rename_variables(copy(self.base), f)}
            for f in self.sides.values()
        )
        for name in ours.keys() & theirs.keys():
            names: dict[Side, str] = {"ours": ours[name], "theirs": theirs[name]}
            if names["ours"] == names["theirs"]:
                continue
            found: set[Key] = {("variables", n) for n in (name, *names.values())}
            for side in SIDES:
                new = ("variables", names[side])
                found |= {
                    self.units[cell]
                    for cell, paths in self.mentions[side].items()
                    if new in paths and cell in self.changed[side]
                }
            yield found

    def _content(self, side: Side, unit: Key) -> dict[Key, Any]:
        cells = self.cells[side]
        if unit in cells:
            return {unit: cells[unit]}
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
        if where[-1] == "operation":  # Both sides made the same part.
            things |= {
                cell[:-1]
                for side in SIDES
                for cell, value in self.cells[side].items()
                if cell[:-2] == thing[:-1]
                and (cell[-1], value) == ("operation", "new")
                and self._part_of(side, cell[:-1]) & self._part_of(None, thing)
            }
        for side in SIDES:
            for cell, paths in self.mentions[side].items():
                if cell[: len(thing)] == thing and cell in self.changed[side]:
                    things |= paths
        return {
            unit
            for unit in self.units.values()
            if any(unit[: len(path)] == path for path in things)
        }

    def _part_of(self, side: Side | None, step: Key) -> set[object]:
        """The part that a step works on, on one side or either."""
        return {self.cells[s].get((*step, "part")) for s in SIDES if side in {s, None}}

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
                if order or name not in {"rigid_groups", "links", "notes"}:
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
                place = max(place, result.index(id) + 1)
            elif id in ids:
                while place < len(result) and result[place] not in theirs:
                    place += 1
                result.insert(place, id)
                place += 1
        return result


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


def _on_originals(file: Snapshot, document: Key, text: str) -> Iterator[Key]:
    """The steps, points and lines of an original that a name on a copy mentions."""
    for name in format.NAMED.finditer(text):
        here, step = document, ""
        for place, step in enumerate(name[1][:-1].split("/")):
            if place:
                yield (*here, "steps", step)
            copied = file.things.get((*here, "steps", step), {}).get("original")
            homes = file.parts_called(copied) if copied else []
            if not homes:
                break
            here = homes[0][:2]
        made = file.things.get((*here, "steps", step), {})
        for kind in ("points", "shapes"):
            sketch = _drawn_in(made, name[2], name.string[name.end() :])
            yield (*here, "steps", sketch, kind, name[2])


def _mentions(file: Snapshot, cell: Key, value: Any) -> Iterator[Key]:
    """The things in the same file that a field uses.

    A note only loses its place without them, so it never stands in the way.
    """
    if cell[2:3] == ("notes",):
        return
    document = cell[:2]
    for _, key, text in format.strings({cell[-1]: value}):
        found: list[Key] = []
        if key in format.SIZES:
            names: list[str] = format.FORMULA_PART.findall(text)
            found += [("variables", name) for name in names]
        elif key in {"part", "parts"}:
            found.append((*document, "parts", text))
        elif key == "joints":
            found.append((*document, "joints", text))
        elif key == "original":
            found += file.parts_called(text)
        elif key == "around":
            if sketch := file.things[cell[:4]].get("sketch"):  # A loft is below.
                found.append((*document, "steps", sketch, "shapes", text.lstrip("-")))
        elif len(cell) == 7 and key in DRAWN_ON:
            found += [(*cell[:4], name, text) for name in ("points", "shapes")]
        for step in format.steps_used(key, text):
            found.append((*document, "steps", step))
        if key in format.GEOMETRY and format.is_on_copy(text):
            found += _on_originals(file, document, text)
        if key in format.GEOMETRY:  # base/l2 is the side that line l2 made
            for name in ITEM_NAME.finditer(text):
                step, item = name.groups()
                made = file.things.get((*document, "steps", step), {})
                sketch = _drawn_in(made, item, text[name.end() :])
                # A plane can lean from a line of the sketch itself.
                sketch = step if made.get("kind") == "sketch" else sketch
                for kind in ("points", "shapes"):
                    found.append((*document, "steps", sketch, kind, item))
        yield from (path for path in found if path in file.things)
    if cell[-1] in {"sections", "matches"} and cell[2:3] == ("steps",):
        for sketch, item in _drawn_for_loft(file.things[cell[:4]], cell[-1], value):
            for kind in ("points", "shapes"):
                path = (*document, "steps", sketch, kind, item)
                if path in file.things:
                    yield path


def _drawn_in(made: Mapping[str, Any], item: str, after: str) -> str:
    """The sketch that something on a step is named after, as in `format.drawn_in`.
    `after` is what follows the item in the name, such as `(s1)`."""
    if made.get("kind") != "loft":
        return made.get("sketch") or ""
    tag = re.match(r"\(([a-z]+[0-9]+)", after)
    sketches = {it["id"]: it.get("sketch") for it in made.get("sections") or []}
    return (sketches.get(tag[1]) if tag else None) or ""


def _drawn_for_loft(
    loft: Mapping[str, Any], field: str, value: Any
) -> Iterator[tuple[str, str]]:
    """The sketch and id of each line and point in the areas or matches of a loft."""
    if field == "sections":
        for section in value or []:
            for area in section.get("areas") or []:
                for name in area["around"]:
                    yield section["sketch"], name.lstrip("-")
        return
    sketches = {it["id"]: it.get("sketch") for it in loft.get("sections") or []}
    for match in value or []:
        for place in match["places"]:
            if sketch := sketches.get(place["section"]):
                yield sketch, place["item"]
