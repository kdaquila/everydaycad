"""Rounds and bevels edges in up to three ways, and takes the first that works.

Open CASCADE often can't round an edge beside one that is rounded already. So a part
isn't given to it like that if there is another way:

1. **All together.** If the edges meet some that the steps right before have rounded, it
   goes back to the part from before those, and makes all of them at once.
2. **On the part as it is,** see `blend.py`.
3. **The rescue.** The edge is rounded on a sharp twin: the same part without any
   fillets. What that takes away or adds there, a sliver along the edge, is then cut
   from the real part or added to it. Where it meets another rounded edge, that can
   leave a crease or a notch, and `is_rough` says so.

Open CASCADE makes every fillet. Here they are only put together.
"""

from collections.abc import Callable, Collection, Iterable, Iterator, Sequence
from dataclasses import dataclass, field, replace
from typing import Literal

from build123d import BoundBox, Edge, Face, Vector, Vertex

from everydaycad.blend import (
    SAME,
    Group,
    Kind,
    NotBlended,
    Why,
    _Blend,
    _No,
    _tried,
    budget,
    is_sound,
    runs_of,
)
from everydaycad.helper import Budget
from everydaycad.measure import volume
from everydaycad.naming import NamedSolid, Rounded, adds_up, combine

FINAL: set[Why] = {"smooth", "clash", "twice", "busy"}
"""Those are about what was picked, so no other way can do it."""
INNER = 0.3, 0.5, 0.7
"""Places on an edge that no fillet at its ends gets to."""
ALONG = 0.02, *INNER, 0.98
FLAT = 0.02
"""How far two directions can differ, as the sine of the angle, and still be one."""

LESS_PATIENCE = 3
"""Seconds that Open CASCADE may work on one, for the ways that aren't the usual one.
Nearly all take a few hundredths of a second."""

type Run = tuple[Edge, ...]
type Without = Kind | Literal["both"]
"""What a sharp twin is made without."""


class TwinTooSlow(Exception):
    """The sharp part wasn't made in time. It may be the next time."""


def ran_out_of_time(error: BaseException | None) -> bool:
    """Whether a part couldn't be made only because a fillet on it was stopped."""
    while error:
        if isinstance(error, NotBlended) and error.ran_out_of_time:
            return True
        error = error.__cause__
    return False


@dataclass(frozen=True)
class Behind:
    """What a part was like without its fillets."""

    sharp: Callable[[], NamedSolid | None]
    """The same part without the steps of this kind. None if that can't be made. Raises
    `TwinTooSlow` if there wasn't enough time for it."""
    earlier: Callable[[], Sequence[Rounded]]
    """Those steps, from old to new."""
    bare: Callable[[], NamedSolid | None] = lambda: None
    """The part without any fillets or chamfers, if it has both. A bevel can also have a
    fillet in its way, and the other way round. It can raise the same."""


def blend(
    step: str,
    kind: Kind,
    solid: NamedSolid,
    groups: Sequence[Group],
    keep_going: Callable[[], None] = lambda: None,
    stumble: Callable[[], None] = lambda: None,
    *,
    behind: Behind | None = None,
    is_trial: bool = False,
) -> NamedSolid:
    """Round or bevel these edges, each with those that it runs on into smoothly.

    Raises `NotBlended` if there is no way to a sound solid. Finding out why can take
    seconds, so `keep_going` is called along the way, and can raise to stop it.
    `stumble` is called once if it doesn't work in the usual way.
    In a trial, nobody needs to know which edge it is, so any can be blamed.
    """
    ways = Ways(step, kind, solid, keep_going, behind)
    has_stumbled = False

    def stumble_once() -> None:
        nonlocal has_stumbled
        if not has_stumbled:
            has_stumbled = True
            stumble()

    done = ways.attempt(groups, stumble_once)
    if isinstance(done, NamedSolid):
        return done
    stumble_once()
    if is_trial:
        no = NotBlended(done.why, 0, 0)
        no.ran_out_of_time = ways.was_slow
        raise no
    try:
        return ways.blame(groups, done)
    except NotBlended as error:
        error.ran_out_of_time = error.is_unsure or ways.was_slow
        raise


class Tries:
    """Tries sizes and edges on a part, only to see whether they work."""

    def __init__(
        self,
        kind: Kind,
        solid: NamedSolid,
        keep_going: Callable[[], None],
        behind: Behind | None = None,
    ) -> None:
        self._ways = Ways("try", kind, solid, keep_going, behind)

    @property
    def was_slow(self) -> bool:
        """Whether anything was stopped for taking too long."""
        return self._ways.was_slow

    def why_not(self, groups: Sequence[Group]) -> Why | None:
        no = self._ways.look(groups)
        return no.why if no else None

    def solid(self, groups: Sequence[Group]) -> NamedSolid | None:
        """What comes of it, if it works."""
        found = self._ways.attempt(groups)
        return found if isinstance(found, NamedSolid) else None


class Ways:
    """All ways to round some edges of a part."""

    def __init__(
        self,
        step: str,
        kind: Kind,
        part: NamedSolid,
        keep_going: Callable[[], None],
        behind: Behind | None = None,
    ) -> None:
        self._step = step
        self._kind: Kind = kind
        self._part = part
        self._keep_going = keep_going
        row = part.rounded if part.rounded and part.rounded[-1].kind == kind else ()
        self._row = row
        """The steps right before this one that are of the same kind."""
        self._behind = behind or Behind(
            lambda: row[0].part if row else part, lambda: row
        )
        self._as_it_is = _Blend(step, kind, part, keep_going)
        self._was_slow = False

    @property
    def was_slow(self) -> bool:
        return self._was_slow or self._as_it_is.was_slow

    def note_slow(self) -> None:
        self._was_slow = True

    def look(self, groups: Sequence[Group]) -> _No | None:
        """Why not, or None if it works."""
        known, key = _tried.on(self._part), self._key(groups)
        if key in known:
            self._keep_going()
            return known[key]
        found = self.attempt(groups)
        return found if isinstance(found, _No) else None

    def _key(self, groups: Sequence[Group]) -> object:
        own = tuple((it.size, tuple(it.edges)) for it in groups)
        return "all ways", self._kind, own

    def blame(self, groups: Sequence[Group], no: _No) -> NamedSolid:
        return self._as_it_is.blame(groups, no, self.look)

    def attempt(
        self, groups: Sequence[Group], stumble: Callable[[], None] = lambda: None
    ) -> NamedSolid | _No:
        found = self._attempt(groups, stumble)
        no = found if isinstance(found, _No) else None
        if not self.was_slow and self._as_it_is.is_sure(no):
            _tried.on(self._part)[self._key(groups)] = no
        return found

    def _attempt(
        self, groups: Sequence[Group], stumble: Callable[[], None]
    ) -> NamedSolid | _No:
        runs = self._runs(groups) if self._row else None
        if runs and (made := self._together(runs)):
            return self._recorded(made, runs)
        done = self._as_it_is.attempt(groups, stumble)
        if isinstance(done, NamedSolid):
            return replace(done, rounded=(*self._row, *done.rounded))
        if done.why in FINAL:
            return done
        stumble()
        runs = runs or self._runs(groups)
        rescued = _Rescue(self, runs).solid() if runs else None
        return self._recorded(rescued, runs) if runs and rescued else done

    def _recorded(self, done: NamedSolid, runs: "list[_Runs]") -> NamedSolid:
        own = tuple((it.size, tuple(it.runs)) for it in runs)
        record = Rounded(self._step, self._kind, self._part, own)
        return replace(done, rounded=(*self._row, record))

    def _runs(self, groups: Sequence[Group]) -> "list[_Runs] | None":
        found = runs_of(self._kind, self._part, groups, self._keep_going)
        if found is None:
            return None
        return [
            _Runs(group.size, [tuple(run) for run in own])
            for group, own in zip(groups, found, strict=True)
        ]

    # All together

    def _together(self, runs: "list[_Runs]") -> NamedSolid | None:
        """Made anew with the steps right before it, from the part that they started
        with. If one of them has an edge that wasn't there yet, from the one before
        that step."""
        for first in range(len(self._row)):
            steps = self._row[first:]
            if not self._meets(runs, {it.step for it in steps}):
                return None
            start = steps[0].part
            groups = [
                group
                for step in steps
                for size, own in step.runs
                if (group := _group_on(start, step.part, own, size, step.step))
            ]
            groups += [
                group
                for it in runs
                if (group := _group_on(start, self._part, it.runs, it.size, self._step))
            ]
            edges = [edge for group in groups for edge in group.edges]
            count = sum(len(it.runs) for it in steps) + len(runs)
            if len(groups) < count or len(set(edges)) < len(edges):
                continue
            order = (*(it.step for it in steps), self._step)
            if found := self.make(start, groups, order):
                return replace(found, made_anew=order[:-1])
            return None
        return None

    def _meets(self, runs: "list[_Runs]", steps: Collection[str]) -> bool:
        ends = {
            corner
            for it in runs
            for run in it.runs
            for edge in run
            for corner in edge.vertices()
        }
        return any(
            not ends.isdisjoint(face.vertices())
            for face, names in self._part.names.items()
            if any(name.partition("/")[0] in steps for name in names)
        )

    def make(
        self, solid: NamedSolid, groups: Sequence[Group], steps: tuple[str, ...]
    ) -> NamedSolid | None:
        """Round edges of several steps at once."""
        work = _Blend(self._step, self._kind, solid, self._keep_going, steps)
        work.patience = LESS_PATIENCE
        found = work.attempt(groups)
        self._was_slow |= work.was_slow
        return found if isinstance(found, NamedSolid) else None

    @property
    def kind(self) -> Kind:
        return self._kind

    @property
    def step(self) -> str:
        return self._step

    @property
    def part(self) -> NamedSolid:
        return self._part

    @property
    def behind(self) -> Behind:
        return self._behind

    @property
    def keep_going(self) -> Callable[[], None]:
        return self._keep_going


@dataclass(frozen=True)
class _Runs:
    """The edges that get one size, as they run on into each other."""

    size: float
    runs: list[Run]


# The same edges on another version of the part


def _is_on(places: Iterable[Vector], edge: Edge) -> bool:
    return all(edge.distance_to(Vertex(*it)) < SAME for it in places)


def _under(piece: Edge, solid: NamedSolid) -> Edge | None:
    """The edge of this solid that a piece is all of, or a part of. An earlier fillet
    beside it can also have made it longer, as the wall there goes on along that."""
    places = [piece @ at for at in ALONG]
    near = solid.edges_around(places)
    if found := next((it for it in near if _is_on(places, it)), None):
        return found
    near = solid.edges_near(piece)
    inside = [it for it in near if _is_on([it @ at for at in ALONG], piece)]
    return inside[0] if len(inside) == 1 else None


@dataclass(frozen=True)
class _Mapped:
    """A run as it is on the sharp part. That has a corner where this goes round one."""

    size: float
    edges: tuple[Edge, ...]
    along: tuple[Edge, ...]
    """The run on the real part, without its dead ends."""
    bends: tuple[Vertex, ...] = ()
    """The corners that it goes round on the real part."""
    dead_ends: tuple[Edge, ...] = ()
    """Where it runs on into the end of an earlier fillet. Nobody picked that, and the
    sharp part doesn't have it."""


def _mapped(to: NamedSolid, part: NamedSolid, run: Run, size: float) -> _Mapped | None:
    """None if it isn't there, or not all of it, or if there is more of it."""
    found = [(piece, _under(piece, to)) for piece in run]
    first = next((at for at, it in enumerate(found) if it[1]), None)
    if first is None:
        return None
    dead_ends: list[Edge] = []
    if _is_closed(run):  # So that it starts and ends with one that is there.
        found = [*found[first:], *found[: first + 1]]
    else:
        last = max(at for at, it in enumerate(found) if it[1])
        dead_ends = [piece for piece, _ in (*found[:first], *found[last + 1 :])]
        found = found[first : last + 1]
    if not all(_is_beside_round(piece, part) for piece in dead_ends):
        return None
    bends: list[Vertex] = []
    before: Edge | None = None
    is_bend = False
    for _, edge in found:
        if edge is None:
            is_bend = True
            continue
        if is_bend and before and edge != before:
            shared = set(before.vertices()) & set(edge.vertices())
            if not shared:
                return None
            bends += shared
        before, is_bend = edge, False
    edges = tuple(dict.fromkeys(edge for _, edge in found if edge))
    # The same edge can be in pieces on the real part, and only one of them picked.
    for edge in edges:
        for other in part.edges_near(edge):
            places = [other @ at for at in INNER]
            if _is_on(places, edge) and not any(_is_on(places[1:2], it) for it in run):
                return None
    along = tuple(dict.fromkeys(piece for piece, _ in found))
    return _Mapped(size, edges, along, tuple(bends), tuple(dead_ends))


def _is_closed(run: Run) -> bool:
    shared = set(run[0].vertices()) & set(run[-1].vertices())
    return len(run) > 1 and len(shared) > (1 if len(run) == 2 else 0)


def _is_round(names: Iterable[str]) -> bool:
    """Whether a fillet or chamfer made this face."""
    return any("/side(" in name or "/corner(" in name for name in names)


def _is_beside_round(piece: Edge, part: NamedSolid) -> bool:
    return any(_is_round(part.names[face]) for face in part.beside.get(piece, []))


def _group_on(
    to: NamedSolid, part: NamedSolid, runs: Iterable[Run], size: float, step: str
) -> Group | None:
    if to is part:
        whole = {it: edge for edge, its in to.whole_edges.items() for it in its}
        own = [whole.get(it, it) for run in runs for it in run]
        return Group(size, [*dict.fromkeys(own)], step)
    found = [_mapped(to, part, run, size) for run in runs]
    edges = [edge for it in found if it for edge in it.edges]
    return Group(size, [*dict.fromkeys(edges)], step) if None not in found else None


# The rescue


@dataclass(frozen=True)
class _Sliver:
    """What a fillet takes away or adds."""

    solid: NamedSolid
    is_added: bool


@dataclass
class _Rescue:
    ways: Ways
    runs: list[_Runs]
    is_plain: bool = False
    """Whether to leave out the edges beside it, for which it need not go round."""
    was_smooth: bool = False
    """Whether any was cut out with those. If not, leaving them out is nothing new."""
    _bases: dict[object, NamedSolid | None] = field(default_factory=dict)

    def solid(self) -> NamedSolid | None:
        # Otherwise the twin is the same there, and it would fail again.
        if not self._is_worth_it():
            return None
        left = budget()
        for make in (self.ways.behind.sharp, self.ways.behind.bare):
            try:
                twin = make()
            except TwinTooSlow:
                self.ways.note_slow()
                continue
            if twin and (done := self._on(twin, left)):
                return done
        return None

    def _on(self, twin: NamedSolid, left: Budget) -> NamedSolid | None:
        part = self.ways.part
        self.twin = twin
        self.was_smooth = False
        self._bases.clear()
        found = [
            _mapped(twin, part, run, it.size) for it in self.runs for run in it.runs
        ]
        self.picks = picks = [it for it in found if it]
        if len(picks) < len(found):
            return None
        self.earlier = self._earlier({edge for it in picks for edge in it.edges})
        # Smooth corners first. Open CASCADE can't always put those on the part.
        for is_plain in (False, True):
            self.is_plain = is_plain
            for chosen in self._plans(picks):
                if left.is_spent:
                    self.ways.note_slow()
                    return None
                if done := self._put_on(chosen):
                    return done
            if not self.was_smooth:
                return None
        return None

    def _is_worth_it(self) -> bool:
        """Whether anything is round already near these edges or on a face beside them,
        or some of them are that near to each other."""
        part = self.ways.part
        found = [face for face, own in part.names.items() if _is_round(own)]
        ends = {corner for face in found for corner in face.vertices()}
        round_ones = [face.bounding_box() for face in found]
        before: list[BoundBox] = []
        for it in self.runs:
            for run in it.runs:
                beside = (face for edge in run for face in part.beside.get(edge, []))
                if any(not ends.isdisjoint(face.vertices()) for face in beside):
                    return True
                own = [edge.bounding_box() for edge in run]
                others = [*round_ones, *before]
                if any(_is_near(a, b, 2 * it.size) for a in own for b in others):
                    return True
                before += own
        return False

    def _earlier(self, picked: Collection[Edge]) -> list[tuple[str, float, Edge]]:
        """The edges of the twin that the steps before have rounded."""
        found: dict[Edge, tuple[str, float, Edge]] = {}
        for step in self.ways.behind.earlier():
            for size, runs in step.runs:
                for piece in (it for run in runs for it in run):
                    for edge in self.twin.edges_near(piece):
                        is_it = _is_on([edge @ 0.5], piece) or _is_on(
                            [piece @ 0.5], edge
                        )
                        if is_it and edge not in picked:
                            found.setdefault(edge, (step.step, size, edge))
        return [*found.values()]

    def _plans(self, picks: list[_Mapped]) -> Iterator[list[list[_Mapped]]]:
        """All at once, then those that meet, and then one by one."""
        yield [picks]
        meeting = _meeting(picks)
        if len(meeting) > 1:
            yield meeting
        if len(meeting) < len(picks):
            yield [[it] for it in picks]

    def _put_on(self, chosen: list[list[_Mapped]]) -> NamedSolid | None:
        slivers: list[_Sliver] = []
        parts: list[set[str]] = []
        is_rough = False
        for number, picks in enumerate(chosen):
            others = [it for at, it in enumerate(chosen) if at != number]
            found = self._slivers(picks, others)
            if found is None:
                return None
            slivers += found[0]
            names = [it for one in found[0] for it in one.solid.raw_names.values()]
            parts.append({it for own in names for it in own if self._is_own([it])})
            is_rough |= found[1]
        self.ways.keep_going()
        try:
            done = self._combined(slivers)
        except (RuntimeError, ValueError):
            return None
        if done is None:
            return None
        if self.ways.kind == "chamfer":  # Those always meet in a line.
            is_rough = False
        elif not is_rough:
            is_rough = self._has_crease(done, parts)
        ends = [piece for it in self.picks for piece in it.dead_ends]
        is_rough = (
            is_rough or any(_is_there(it, done) for it in ends) or self._has_notch(done)
        )
        return replace(done, is_rough=is_rough)

    def _slivers(
        self, picks: list[_Mapped], others: list[list[_Mapped]]
    ) -> tuple[list[_Sliver], bool] | None:
        """With the edges beside it that are round already, as that makes a smooth
        corner, or else only with those that it goes round. The second is whether it
        meets one that isn't made with it."""
        ends = {it for pick in picks for edge in pick.edges for it in edge.vertices()}
        bends = {it for pick in picks for it in pick.bends}
        beside = [it for it in self.earlier if ends & set(it[2].vertices())]
        needed = [it for it in beside if bends & set(it[2].vertices())]
        meets = any(
            ends & set(edge.vertices())
            for other in others
            for pick in other
            for edge in pick.edges
        )
        is_all = self.twin is self.ways.part and len(picks) == len(self.picks)
        if len(needed) == len(beside):
            tries = [beside]
        else:
            tries = [needed] if self.is_plain else [beside, needed]
        for along in tries:
            if is_all and not along:
                continue  # That was tried already.
            if found := self._cut_out(picks, along):
                self.was_smooth |= len(along) > len(needed)
                return found, meets or len(along) < len(beside)
        return None

    def _cut_out(
        self, picks: list[_Mapped], along: list[tuple[str, float, Edge]]
    ) -> list[_Sliver] | None:
        ways = self.ways
        order = [it.step for it in ways.behind.earlier()]
        steps = tuple(it for it in dict.fromkeys(order) if it in {a[0] for a in along})
        with_those = [Group(size, [edge], step) for step, size, edge in along]
        base = self._base(with_those, steps)
        if base is None:
            return None
        own = [Group(it.size, [*it.edges], ways.step) for it in picks]
        rounded = ways.make(self.twin, [*with_those, *own], (*steps, ways.step))
        if rounded is None:
            return None
        ways.keep_going()
        try:
            less = combine("cut", base, [rounded])
            more = combine("cut", rounded, [base])
            slivers = [_Sliver(less, False)] if less else []
            slivers += [_Sliver(more, True)] if more else []
            is_right = self._explains(base, rounded, slivers) and all(
                self._lies_along(it.solid, base, rounded, picks) for it in slivers
            )
        except (RuntimeError, ValueError):
            return None
        return slivers if slivers and is_right else None

    def _base(self, groups: list[Group], steps: tuple[str, ...]) -> NamedSolid | None:
        if not groups:
            return self.twin
        key = frozenset(edge for it in groups for edge in it.edges)
        if key not in self._bases:
            order = (*steps, self.ways.step)
            self._bases[key] = self.ways.make(self.twin, groups, order)
        return self._bases[key]

    @staticmethod
    def _explains(
        base: NamedSolid, rounded: NamedSolid, slivers: list[_Sliver]
    ) -> bool:
        """Whether the slivers are all that the two differ by. Open CASCADE can give
        back most of the part."""
        before, after = volume(base.raw), volume(rounded.raw)
        sizes = [volume(it.solid.raw) for it in slivers]
        change = sum(
            size if it.is_added else -size
            for it, size in zip(slivers, sizes, strict=True)
        )
        slack = 1e-3 + 1e-6 * before + 0.01 * sum(sizes)
        return min(sizes, default=0) > 0 and abs(after - before - change) < slack

    @staticmethod
    def _lies_along(
        sliver: NamedSolid,
        base: NamedSolid,
        rounded: NamedSolid,
        picks: list[_Mapped],
    ) -> bool:
        """Whether it is within the box around its edges and what they became."""
        old = {name for names in base.raw_names.values() for name in names}
        new = [f for f, own in rounded.raw_names.items() if not old.issuperset(own)]
        around = [edge.bounding_box() for it in picks for edge in it.edges]
        around += [face.bounding_box() for face in new]
        box = sliver.raw.bounding_box()
        size = max(it.size for it in picks)
        return all(
            min(getattr(it.min, way) for it in around) - 0.1 * size
            <= getattr(box.min, way)
            and getattr(box.max, way)
            <= max(getattr(it.max, way) for it in around) + 0.1 * size
            for way in "XYZ"
        )

    def _combined(self, slivers: list[_Sliver]) -> NamedSolid | None:
        """The real part with all of them, if that is a sound solid."""
        part = now = self.ways.part
        for is_added in (False, True):
            own = [it.solid for it in slivers if it.is_added == is_added]
            if not own:
                continue
            what = "add" if is_added else "cut"
            done = combine(what, now, own)
            if done is None or not adds_up(what, now, own, done):
                return None
            now = done
        if len(now.raw.solids()) != len(part.raw.solids()):
            return None
        now = self._only_known_names(now)
        if any(_is_there(piece, now) for it in self.picks for piece in it.along):
            return None
        old = set(part.raw_names)
        touched = {face for face in now.raw_names if face not in old}
        made = {face for face in touched if self._is_own(now.raw_names[face])}
        if not made or not is_sound(now, touched, made, self.ways.keep_going):
            return None
        return now

    def _only_known_names(self, now: NamedSolid) -> NamedSolid:
        """Without those that only the twin still had. In a notch, a bit of an edge that
        is round by now can show up again, and nobody means that by its name."""
        part = self.ways.part
        faces = {name for own in part.raw_names.values() for name in own}
        edges = {name for own in part.raw_edges.values() for name in own}
        raw_names = {
            face: [name for name in own if name in faces or self._is_own([name])]
            for face, own in now.raw_names.items()
        }
        raw_edges = {
            edge: left
            for edge, own in now.raw_edges.items()
            if (left := [name for name in own if name in edges])
        }
        return replace(now, raw_names=raw_names, raw_edges=raw_edges)

    def _is_own(self, names: Iterable[str]) -> bool:
        return any(name.startswith(f"{self.ways.step}/") for name in names)

    def _has_crease(self, done: NamedSolid, parts: list[set[str]]) -> bool:
        """Whether a new face meets another round one that wasn't made with it, and
        doesn't run on into it. `parts` are the names of what was made together."""
        own: list[tuple[int, Face]] = []
        others: list[tuple[int, Face]] = []
        for face, names in done.names.items():
            at = next((at for at, it in enumerate(parts) if it & set(names)), None)
            if at is not None:
                own.append((at, face))
            elif _is_round(names):
                others.append((-1, face))
        return any(
            _is_bent(face, other)
            for number, (at, face) in enumerate(own)
            for of, other in (*own[number + 1 :], *others)
            if at != of
        )

    def _has_notch(self, done: NamedSolid) -> bool:
        """Whether a sliver ends in a wall that wasn't there before. That has the name
        of an old face, as it is on the same surface, but no place in common with it.
        What only makes an old face larger is no such wall."""
        before = self.ways.part.raw_names
        for piece, names in done.raw_names.items():
            if piece in before or self._is_own(names):
                continue
            olds = [it for it, own in before.items() if set(own) & set(names)]
            inside = _places_in(piece)
            if not inside or _is_on_any(inside, olds):
                continue
            joined = next(
                (
                    it
                    for it, own in done.names.items()
                    if set(own) & set(names) and _is_on_any(inside[:1], [it])
                ),
                piece,
            )
            if not _is_on_any(_places_in(joined), olds):
                return True
        return False


def _is_on_any(places: list[Vector], faces: list[Face]) -> bool:
    return any(it.distance_to(Vertex(*at)) < SAME for it in faces for at in places)


def _places_in(face: Face) -> list[Vector]:
    steps = [(at + 0.5) / 6 for at in range(6)]
    places = [face.position_at(u, v) for u in steps for v in steps]
    return [it for it in places if face.is_inside(it)]


def _is_there(piece: Edge, solid: NamedSolid) -> bool:
    """Whether any of an edge is still as it was, apart from its ends."""
    places = [piece @ at for at in INNER]
    return any(
        _is_on([place], edge)
        for place in places
        for edge in solid.edges_around([place])
    )


def _is_near(a: BoundBox, b: BoundBox, far: float) -> bool:
    return all(
        getattr(a.min, way) - far <= getattr(b.max, way)
        and getattr(b.min, way) <= getattr(a.max, way) + far
        for way in "XYZ"
    )


def _is_bent(a: Face, b: Face) -> bool:
    shared = set(a.vertices()) & set(b.vertices())
    if shared:
        return any(not _is_smooth(a, b, it) for it in shared)
    return _touch(a, b)


def _touch(a: Face, b: Face) -> bool:
    if not a.bounding_box().intersects(b.bounding_box()):
        return False
    try:
        return a.distance_to(b) < SAME
    except RuntimeError:  # Open CASCADE can't always tell. Then it is worth a look.
        return True


def _is_smooth(a: Face, b: Face, corner: Vertex) -> bool:
    place = corner.center()
    ways = a.normal_at(place), b.normal_at(place)
    return ways[0].cross(ways[1]).length < FLAT and ways[0].dot(ways[1]) > 0


def _meeting(picks: list[_Mapped]) -> list[list[_Mapped]]:
    """Sorted into those that share a corner."""
    found: list[tuple[list[_Mapped], set[Vertex]]] = []
    for pick in picks:
        ends = {it for edge in pick.edges for it in edge.vertices()}
        near = [it for it in found if it[1] & ends]
        found = [it for it in found if not it[1] & ends]
        own = [pick for it in near for pick in it[0]]
        found.append(([*own, pick], ends.union(*(it[1] for it in near))))
    return [it for it, _ in found]
