"""Puts the copies of an array on a part.

All copies of a step are added or cut in one go. One by one, a plate with a hundred
holes takes ten times as long, and it gets worse with every hole.

The original leads. A fillet or chamfer on it goes on every copy as well: one from
before the array is made again on the copies by the array itself, and one from after it
goes on all of them in its own step. `Spreading` finds the edges for both, by their
names. Where the shape is different at a copy, such as at the rim of the plate, an edge
can be missing. Then that copy goes without it.

A mirror that repeats steps is made here too, as an array with one copy that is flipped.
"""

from collections.abc import Callable, Collection, Sequence
from contextlib import suppress
from dataclasses import dataclass, replace
from functools import cache

from build123d import Edge

from everydaycad.blend import Group, Kind, NotBlended
from everydaycad.blend_ways import (
    Behind,
    TwinTooSlow,
    Without,
    blend,
    ran_out_of_time,
)
from everydaycad.combining import put, ready_to_mirror
from everydaycad.doubting import WrongResult
from everydaycad.format_types import (
    Chamfer,
    Extrude,
    Fillet,
    FilletGroup,
    Loft,
    Revolve,
    Sweep,
)
from everydaycad.frames import Frame, Frames
from everydaycad.naming import (
    NamedSolid,
    Rounded,
    adds_up,
    combine,
    does_something,
    has_loose_piece,
)
from everydaycad.placing import DRAWN, Placing
from everydaycad.repeating import MIRRORED, on_repeat, renamed, spread
from everydaycad.shapes import EdgeFinder, find_shapes


class NotRepeated(ValueError):
    """Why the copies can't be made, in words for a person."""


@dataclass(frozen=True)
class Within:
    """That something is on a copy of an array."""

    array: str
    copy: str
    placing: Placing


@dataclass(frozen=True)
class Item:
    """One step, as it is somewhere. The original isn't in any array."""

    step: str
    within: tuple[Within, ...] = ()
    """From the inside out."""

    @property
    def placing(self) -> Placing:
        return self.placed_by(lambda _: True)

    def placed_by(self, counts: Callable[[str], bool]) -> Placing:
        """Where it is, going by only some of the arrays."""
        found = DRAWN
        for it in self.within:
            if counts(it.array):
                found = found.then(it.placing)
        return found

    def on(self, within: Within) -> "Item":
        return replace(self, within=(*self.within, within))

    def called(self, name: str) -> str:
        for it in self.within:
            name = on_repeat(it.array, it.copy, name)
        return name

    @property
    def frames(self) -> Frames:
        """For a solid that is only this."""
        [start, _] = self.called("|").split("|")
        within = tuple(f"{it.array}/{it.copy}" for it in reversed(self.within))
        return Frames(by_start={start: Frame(self.placing, within)})


@dataclass(frozen=True)
class Tool:
    """An add or a cut that is repeated."""

    step: Extrude | Revolve | Sweep | Loft
    misses: str
    """What to say if none of it meets the part."""
    is_checked: bool
    """Whether to measure if Open CASCADE did it right."""
    pieces: Callable[[NamedSolid, Item], list[NamedSolid]]
    """What is added or cut there, by the names of the original."""
    closely: Callable[[NamedSolid, Item, list[NamedSolid]], list[NamedSolid] | None]
    """The same, but stopping right where the part ends. None if that can't be. It
    takes what `pieces` gave."""
    wrong: str
    """What to say if Open CASCADE gets it wrong."""


@dataclass(frozen=True)
class Laid:
    """An array whose copies have a place, as fillets and chamfers need it."""

    id: str
    inside: frozenset[str]
    """Every step that it repeats."""
    copies: tuple[str, ...]
    """Those that aren't skipped."""
    placings: tuple[Placing, ...] = ()
    """Where each of those is, seen from the original."""
    flip: Placing | None = None
    """For a mirror, what puts things on the other side."""

    @property
    def for_spread(self) -> tuple[str, Collection[str], Collection[str]]:
        return self.id, self.inside, self.copies


def edges_on_copy(
    finder: EdgeFinder,
    original: str,
    copy: str,
    array: Laid | None,
) -> list[Edge]:
    """The edges on a copy, by the name that they should have. On the other side of a
    mirror, a step can meet another face than it does here: a peg on the left end is on
    the right end there. So then it goes by where that is. `array` is what made the
    copy, if that is all that did."""
    found = finder.on_copy(copy, original)
    if not found and array and array.flip:
        found = finder.across(original, copy, array.flip.undone)
    return found


@dataclass(frozen=True)
class Making:
    """Everything that an array does to its part."""

    laid: Laid
    before: tuple[Laid, ...]
    """The arrays before it, from old to new."""
    work: Sequence[tuple[Tool, list[Item]] | Fillet | Chamfer]
    """What to do on the copies, in the order of the originals."""
    left_out: frozenset[str]
    """Names that people gave. Those can change, so no copy has them."""
    size_of: Callable[[float | str], float]
    keep_going: Callable[[], None]
    is_mirror: bool = False
    """Whether what it makes is the other side of something."""
    behind: Callable[[Kind], Behind] | None = None
    """What its part was like without its fillets, or without its chamfers."""

    def without(self, kind: Without) -> "Making":
        """All but the fillets, the chamfers, or both."""
        work = [
            it
            for it in self.work
            if isinstance(it, tuple) or (kind != "both" and it.kind != kind)
        ]
        return replace(self, work=work, behind=None)

    def _say(self, of_array: str, of_mirror: str) -> NotRepeated:
        return NotRepeated(of_mirror if self.is_mirror else of_array)

    def build(self, part: NamedSolid | None) -> NamedSolid:
        assert part
        now = ready_to_mirror(part) if self.is_mirror else part
        is_changed = is_rough = False
        done: list[NamedSolid] = []
        for number, work in enumerate(self.work):
            if isinstance(work, (Fillet, Chamfer)):
                behind = self._behind(number, work.kind, done)
                blended = self._blend(now, work, behind)
                if blended is not now:
                    done.append(blended)
                    is_rough |= blended.is_rough
                now = blended
            else:
                now = self._add_or_cut(now, *work)
                is_changed = True
        if is_changed and not now.raw.is_valid:
            message = "Open CASCADE makes a broken solid here. Move the "
            message += "plane a " if self.is_mirror else "copies a "
            raise NotRepeated(message + "little, so that round faces don't just touch.")
        # The copies go by the names of the original steps, and those stay as they are,
        # unless nothing but fillets was in between.
        own = set() if is_changed else {it.step for it in part.rounded}
        made_anew = tuple(it for it in now.made_anew if it in own)
        return replace(now, is_rough=is_rough, made_anew=made_anew)

    def _behind(self, number: int, kind: Kind, done: list[NamedSolid]) -> Behind | None:
        """What is known at this place in the work, for a fillet on the copies."""
        if not self.behind:
            return None
        old = self.behind(kind)
        so_far = [*done]

        def twin(what: Without) -> NamedSolid | None:
            start = old.bare() if what == "both" else old.sharp()
            if start is None:
                return None
            try:
                before = replace(self, work=self.work[:number])
                return before.without(what).build(start)
            except (RuntimeError, ValueError) as error:
                if ran_out_of_time(error):
                    raise TwinTooSlow from error
                return None

        def earlier() -> list[Rounded]:
            own = [record for it in so_far for record in it.rounded[-1:]]
            return [*old.earlier(), *(it for it in own if it.kind == kind)]

        made = cache(twin)
        return Behind(lambda: made(kind), earlier, lambda: made("both"))

    def _add_or_cut(
        self, part: NamedSolid, tool: Tool, items: list[Item]
    ) -> NamedSolid:
        if not items:  # A count of 1, or all of them are skipped.
            return part
        step = tool.step
        copies: list[list[NamedSolid]] = []
        for item in items:
            self.keep_going()
            copies.append([self._called(it, item) for it in tool.pieces(part, item)])
        pieces = [it for copy in copies for it in copy]
        misses = self._say(
            f'None of the copies of "{step.name}" meet the part.',
            f'On the other side, "{step.name}" doesn\'t meet the part.',
        )
        if not pieces:
            raise misses
        is_cut = step.operation == "cut"
        operation = "cut" if is_cut else "add"
        keep = not is_cut and step.keep_lines
        self.keep_going()
        missed = self._say(
            "Open CASCADE can't work out where the copies meet the part. Move them a "
            "little.",
            "Open CASCADE can't work out where the other side meets the part. Move the "
            "plane a little.",
        )
        try:
            pieces, changed = self._combined(part, tool, items, copies, keep=keep)
        except WrongResult:
            raise NotRepeated(tool.wrong) from None
        self.keep_going()
        if tool.is_checked and not adds_up(operation, part, pieces, changed):
            raise missed
        if changed is None:
            raise self._say(
                "The copies cut the whole part away.", "This cuts the whole part away."
            )
        if not is_cut and has_loose_piece(changed, part):
            raise NotRepeated(self._loose(changed))
        volume = part.raw.volume
        if abs(changed.raw.volume - volume) <= 1e-9 * max(volume, 1):
            if not does_something(operation, part, pieces):
                if is_cut:
                    raise misses
                raise self._say(
                    f'The copies of "{step.name}" are all inside the part, so they add '
                    "nothing.",
                    f'On the other side, "{step.name}" is all inside the part, so it '
                    "adds nothing.",
                )
            if not adds_up(operation, part, pieces, changed):
                raise missed
        return changed

    def _combined(
        self,
        part: NamedSolid,
        tool: Tool,
        items: list[Item],
        copies: list[list[NamedSolid]],
        *,
        keep: bool,
    ) -> tuple[list[NamedSolid], NamedSolid | None]:
        """What it was made with too. Raises `WrongResult` if nothing works."""
        operation = "cut" if tool.step.operation == "cut" else "add"
        pieces = [it for copy in copies for it in copy]
        with suppress(WrongResult):
            changed = combine(operation, part, pieces, keep_lines=keep, no_doubt=True)
            return pieces, changed
        closer: list[NamedSolid] = []
        is_closer = False
        for item, copy in zip(items, copies, strict=True):
            self.keep_going()
            found = tool.closely(part, item, copy)
            if found is None:
                closer += copy
            else:
                is_closer = True
                closer += [self._called(it, item) for it in found]
        if is_closer and closer:
            with suppress(WrongResult):
                return closer, combine(operation, part, closer, keep_lines=keep)
        # Now it is worth measuring, which can take seconds.
        return pieces, combine(operation, part, pieces, keep_lines=keep)

    def _called(self, solid: NamedSolid, item: Item) -> NamedSolid:
        def names[T](things: dict[T, list[str]]) -> dict[T, list[str]]:
            return {
                thing: [item.called(it) for it in own if it not in self.left_out]
                for thing, own in things.items()
            }

        return replace(
            solid,
            raw_names=names(solid.raw_names),
            raw_edges=names(solid.raw_edges),
            steps=(self.laid.id,),
            frames=item.frames,
        )

    def _loose(self, changed: NamedSolid) -> str:
        """Which copies don't touch the part, by the solids that have nothing else on
        them."""
        if self.is_mirror:
            message = "The other side doesn't touch the part. Pick another plane, or "
            return f"{message}mirror less."
        start = f"{self.laid.id}/"
        found: list[str] = []
        for solid in changed.raw.solids():
            names = [changed.raw_names.get(face, []) for face in solid.faces()]
            if all(own and own[0].startswith(start) for own in names):
                found += [own[0][len(start) :].partition("(")[0] for own in names]
        copies = [it for it in self.laid.copies if it in found]
        if not copies:
            return "Some of the copies don't touch the part. Move or skip them."
        which = listed(copies)
        if len(copies) == 1:
            return f"Copy {which} doesn't touch the part. Skip it, or move the copies."
        return f"Copies {which} don't touch the part. Skip them, or move the copies."

    def _blend(
        self, part: NamedSolid, step: Fillet | Chamfer, behind: Behind | None
    ) -> NamedSolid:
        """What a fillet or chamfer did on the originals, on the copies."""
        finder = EdgeFinder(part, find_shapes(part))
        groups: list[Group] = []
        called: list[list[str]] = []
        taken: set[Edge] = set()
        for group in step.groups:
            size = group.radius if isinstance(group, FilletGroup) else group.distance
            names = spread(group.edges, [it.for_spread for it in self.before])
            edges: dict[Edge, str] = {}
            for copy in self.laid.copies:
                for name in names:
                    own = renamed(name, self.laid.inside, self.laid.id, copy)
                    if not own:
                        continue
                    for edge in edges_on_copy(finder, name, own, self.laid):
                        if edge not in taken:
                            edges.setdefault(edge, own)
            taken.update(edges)
            if edges:
                groups.append(Group(self.size_of(size), [*edges]))
                called.append([*edges.values()])
        if not groups:
            return part
        try:
            looking = self.keep_going
            return blend(step.id, step.kind, part, groups, looking, behind=behind)
        except NotBlended as error:
            name = called[error.group][error.edge]
            message = f'"{step.name}" is on the original, but it can\'t go on "{name}"'
            if self.is_mirror:
                message += " as well. Change the size, or pick another plane."
                raise NotRepeated(message) from error
            message += " as well. Skip that copy, or change the size or where the "
            raise NotRepeated(f"{message}copies are.") from error


def listed(copies: Sequence[str]) -> str:
    """Numbers for a sentence: `3, 4 and 7`, or the first few of many."""
    if len(copies) > 6:
        copies = [*copies[:5], f"{len(copies) - 5} more"]
    *most, last = copies
    return f"{', '.join(most)} and {last}" if most else last


def moved(solids: Sequence[NamedSolid], item: Item) -> list[NamedSolid]:
    place = item.placing
    return [put(solid, place) for solid in solids]


def other_half(
    id: str,
    part: NamedSolid,
    across: Placing,
    left_out: Collection[str],
    keep_going: Callable[[], None],
) -> NamedSolid:
    """A part made one with its mirror image, by the step with this id. `left_out` are
    names that people gave."""

    def names[T](things: dict[T, list[str]]) -> dict[T, list[str]]:
        return {
            thing: [on_repeat(id, MIRRORED, it) for it in own if it not in left_out]
            for thing, own in things.items()
        }

    image = put(part, across)
    part = ready_to_mirror(part)
    image = replace(
        image,
        raw_names=names(image.raw_names),
        raw_edges=names(image.raw_edges),
        steps=(id,),
        frames=image.frames.renamed(
            f"{id}/{MIRRORED}", lambda it: f"{id}/{MIRRORED}({it}"
        ),
    )
    keep_going()
    try:
        whole = combine("add", part, [image])
    except WrongResult:
        message = "Open CASCADE can't work out where the two halves meet. Move the "
        raise NotRepeated(f"{message}plane a little.") from None
    keep_going()
    if whole is not None and has_loose_piece(whole, part):
        message = "The other half wouldn't touch the part. Pick a plane that the part "
        raise NotRepeated(f"{message}reaches, or make a new part of it.")
    if not does_something("add", part, [image]):
        message = "The part is the same on both sides of this already, so there is "
        raise NotRepeated(f"{message}nothing to add.")
    if whole is None or not adds_up("add", part, [image], whole):
        message = "Open CASCADE can't work out where the two halves meet. Move the "
        raise NotRepeated(f"{message}plane a little.")
    if not whole.raw.is_valid:
        message = "Open CASCADE makes a broken solid here. Move the plane a little, so "
        raise NotRepeated(f"{message}that round faces don't just touch.")
    return whole
