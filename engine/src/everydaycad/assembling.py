"""Where the parts of a document are, once its joints hold them together.

The file says where each part was left. If the joints fit there, that is where the parts
are. If they don't, such as after a size changed, the parts are put together starting
from there. That is worked out afresh from the file each time, so it always comes out
the same, and never creeps.
"""

import math
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field

import numpy as np
from build123d import Plane

from everydaycad import format
from everydaycad.format import Problem, Stuck
from everydaycad.format_types import EcadDocument, EcadFile, Joint
from everydaycad.joints import FITS, Frame, Link, Mechanism, Pose, Value
from everydaycad.memory import Memory, key_of
from everydaycad.placing import Placing

type Seats = Mapping[str, tuple[Plane, Plane]]
"""Where each joint sits on its two parts, as those were drawn, by the joint's id."""


@dataclass(frozen=True)
class Loose:
    """What the joints of a document leave free."""

    count: int = 0
    """In how many ways the parts can move that have joints, each apart from the
    others. A hinge has 1."""
    parts: list[str] = field(default_factory=list)
    """The parts with joints that can move."""
    joints: list[str] = field(default_factory=list)
    """The joints that can move."""
    idle: list[str] = field(default_factory=list)
    """The joints that do nothing, as the others hold everything that they hold. Of two
    that do the same, both are here, and only one of them can go."""
    clashing: list[list[str]] = field(default_factory=list)
    """Joints that can't all be met. The last of each doesn't hold anything now."""


@dataclass(frozen=True)
class _Group:
    """Parts that hang together. The grounded ones can be in several."""

    parts: list[str]
    joints: list[Joint]
    """Only those that hold."""
    mechanism: Mechanism
    pose: Pose
    clashing: list[list[str]]
    is_afloat: bool
    """Whether nothing grounds it. Then its first part stays, as something has to."""


class Assembly:
    """The parts and joints of one document."""

    def __init__(
        self,
        document: EcadDocument,
        seats: Seats,
        memory: Memory | None = None,
        hold: str | None = None,
    ) -> None:
        """`hold` is the part that stays, if nothing grounds what it hangs together
        with."""
        self._document = document
        self._hold = hold
        self._memory = memory or Memory()
        self.placings = {it.id: Placing.of(it.place) for it in document.parts}
        """Where each part is, seen from where it was drawn."""
        self.problems: list[Problem] = []
        self._still = set(format.grounded(document))
        self._groups = [
            self._solve(joints, seats) for joints in self._hanging_together(seats)
        ]
        for group in self._groups:
            self.placings |= self._read(group, group.pose)
            self._report(group.clashing)

    def _hanging_together(self, seats: Seats) -> list[list[Joint]]:
        """The joints, by what hangs together. Nothing goes through a grounded part, as
        that never moves."""
        there = [joint for joint in self._document.joints if joint.id in seats]
        root = {id: id for id in self.placings}

        def find(id: str) -> str:
            while root[id] != id:
                root[id] = id = root[root[id]]
            return id

        for joint in there:
            if self._still.isdisjoint(joint.parts):
                a, b = map(find, joint.parts)
                root[a] = b
        found: dict[object, list[Joint]] = {}
        for joint in there:
            loose = [id for id in joint.parts if id not in self._still]
            name = find(loose[0]) if loose else joint.parts
            found.setdefault(name, []).append(joint)
        return list(found.values())

    def _solve(self, joints: list[Joint], seats: Seats) -> _Group:
        own = {id for joint in joints for id in joint.parts}
        parts = [id for id in self.placings if id in own]
        number = {id: at for at, id in enumerate(parts)}
        still = {number[id] for id in own & self._still}
        is_afloat = not still
        if is_afloat:
            still = {number[self._hold] if self._hold in own else 0}
        links = [
            Link(
                joint.id,
                joint.kind,
                number[joint.parts[0]],
                number[joint.parts[1]],
                *map(_frame, seats[joint.id]),
            )
            for joint in joints
        ]
        mechanism = Mechanism(len(parts), links, still)
        start = mechanism.pose([self.placings[id] for id in parts])
        key = key_of(
            tuple(sorted(still)),
            tuple((it.id, it.kind, it.a, it.b) for it in links),
            *(on.at.tobytes() + on.ways.tobytes() for it in links for on in _ons(it)),
            start.at.tobytes(),
            start.turn.tobytes(),
        )
        solved = self._memory.assembled.get(key)
        if solved is None:
            solved = _put_together(mechanism, start)
            self._memory.assembled.put(key, solved)
        pose, holding, clashing = solved
        if clashing:
            joints = [joints[it] for it in holding]
            mechanism = mechanism.only(holding)
        return _Group(parts, joints, mechanism, pose or start, clashing, is_afloat)

    def _read(self, group: _Group, pose: Pose) -> dict[str, Placing]:
        """Where parts are in a pose, as the file would have it. A part that didn't move
        keeps every digit."""
        old = group.mechanism.pose([self.placings[id] for id in group.parts])
        found: dict[str, Placing] = {}
        for at, placing in enumerate(group.mechanism.placings(pose)):
            is_same = (old.at[at] == pose.at[at]).all()
            if not is_same or (old.turn[at] != pose.turn[at]).any():
                found[group.parts[at]] = Placing.of(placing.written())
        return found

    def _report(self, clashing: list[list[str]]) -> None:
        names = {joint.id: joint.name for joint in self._document.joints}
        for clash in clashing:
            *others, last = clash
            message = "The sizes don't fit, so this joint can't be met."
            if others:
                listed = _listed(f'"{names[id]}"' for id in others)
                message = f"This can't be met together with {listed}."
            message += " It holds nothing until one of them is changed or removed."
            where = f"documents/{self._document.id}/joints/{last}"
            self.problems.append(Problem(where, message))

    # Moving

    def _with(self, part: str) -> list[_Group]:
        return [group for group in self._groups if part in group.parts]

    def put(self, part: str, goal: Placing) -> dict[str, Placing]:
        """Where parts are once one of them is somewhere else, and has taken along what
        hangs on it. Raises `Stuck` if the joints don't let it go there."""
        found: dict[str, Placing] = {}
        for group in self._with(part):
            mechanism, number = group.mechanism, group.parts.index(part)
            others = mechanism.still - {number}
            if group.is_afloat or (number in mechanism.still and not others):
                by = self.placings[part].undone.then(goal)
                found |= {id: self.placings[id].then(by) for id in group.parts}
                continue
            if number in mechanism.still:
                placings = {**self.placings, part: goal}
                start = mechanism.pose([placings[id] for id in group.parts])
                pose = mechanism.together(start)
            else:
                pose, off = mechanism.follow(group.pose, number, goal)
                pose = pose if off <= FITS else None
            if pose is None:
                raise Stuck(self._why(part, group))
            found |= {
                id: Placing.of(placing.written())
                for id, placing in zip(
                    group.parts, mechanism.placings(pose), strict=True
                )
            }
        return {**found, part: found.get(part, goal)}

    def _why(self, part: str, group: _Group) -> str:
        holding = [joint for joint in group.joints if part in joint.parts]
        listed = _listed(f'"{joint.name}" ({joint.kind})' for joint in holding)
        message = f'Part "{part}" can\'t go there. It is held by {listed}, and what'
        message += " that leaves free doesn't reach that far."
        return f"{message} Nothing was moved."

    def _joint(self, id: str) -> tuple[_Group, int] | None:
        for group in self._groups:
            for number, joint in enumerate(group.joints):
                if joint.id == id:
                    return group, number
        return None

    def value(self, joint: str, what: Value) -> float | None:
        """In degrees or mm. None if the joint holds nothing now."""
        if not (found := self._joint(joint)):
            return None
        group, number = found
        value = group.mechanism.value(group.pose, number, what)
        return math.degrees(value) if what == "angle" else value

    def drive(self, joint: str, wanted: Mapping[Value, float]) -> dict[str, Placing]:
        """Where parts are once a joint is at an angle, in degrees, or a distance."""
        if not (found := self._joint(joint)):
            raise Stuck(f'Joint "{joint}" has a problem. Fix that first.')
        group, number = found
        values: dict[Value, float] = {
            what: math.radians(value) if what == "angle" else value
            for what, value in wanted.items()
        }
        pose = group.mechanism.drive(group.pose, number, values)
        if pose is None:
            message = f'Joint "{joint}" can\'t get there, as other joints hold it.'
            raise Stuck(f"{message} Nothing was moved.")
        placings = {id: self.placings[id] for id in group.parts}
        return placings | self._read(group, pose)

    # What is free

    def loose(self) -> Loose:
        count = 0
        parts: set[str] = set()
        joints: set[str] = set()
        idle: set[str] = set()
        for group in self._groups:
            freedom = group.mechanism.freedom(group.pose)
            count += freedom.count
            parts.update(group.parts[it] for it in freedom.parts)
            joints.update(group.joints[it].id for it in freedom.links)
            idle.update(group.joints[it].id for it in freedom.idle)
            if group.is_afloat:  # All of it can move, as one.
                count += 6
                parts.update(group.parts)

        def those(ids: Collection[str]) -> list[str]:
            return [it.id for it in self._document.joints if it.id in ids]

        return Loose(
            count,
            [id for id in self.placings if id in parts],
            those(joints),
            those(idle),
            [clash for group in self._groups for clash in group.clashing],
        )

    def together_with(self, part: str) -> set[str]:
        """The parts that hang together with this one, and itself."""
        return {part, *(id for group in self._with(part) for id in group.parts)}


type Solved = tuple[Pose | None, list[int], list[list[str]]]
"""Where the parts go, or None if they stay, which joints hold, and what clashes."""


def _put_together(mechanism: Mechanism, start: Pose) -> Solved:
    holding = list(range(len(mechanism.links)))
    clashing: list[list[str]] = []
    while (pose := mechanism.together(start)) is None:
        numbers = mechanism.clashing(start)
        clashing.append([mechanism.links[it].id for it in numbers])
        left = [it for it in range(len(holding)) if it != numbers[-1]]
        mechanism = mechanism.only(left)
        holding = [holding[it] for it in left]
    return None if pose is start else pose, holding, clashing


def _ons(link: Link) -> tuple[Frame, Frame]:
    return link.on_a, link.on_b


def _frame(plane: Plane) -> Frame:
    at, x, y, z = (
        np.array(tuple(it), dtype=float)
        for it in (plane.origin, plane.x_dir, plane.y_dir, plane.z_dir)
    )
    return Frame(at, np.column_stack([x, y, z]))


def _listed(names: Iterable[str]) -> str:
    *most, last = names
    return f"{', '.join(most)} and {last}" if most else last


def assemblies(
    file: EcadFile, seats: Seats, memory: Memory | None = None
) -> dict[str, Assembly]:
    """That of each document, by the document's id."""
    return {it.id: Assembly(it, seats, memory) for it in file.documents}
