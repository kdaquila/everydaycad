"""Works out a ready-made motion for a glTF file: one joint goes from one place to
another, and everything that hangs together with it goes along.

Other programs know nothing of loops, Motion Links or limits. So our solver plays it
here, and only where the parts are goes into the file.
"""

import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

from everydaycad.assembling import Assembly, Mark, Ranges, Swing, called_span
from everydaycad.format import ImpossibleMotion, Stuck
from everydaycad.joints import Value
from everydaycad.placing import Placing

type Places = Mapping[str, Placing]

# Between two keys, a part goes straight and turns evenly. More keys are added until
# that is this close to the truth, as a share of the part's size, and until no part
# turns more than so many degrees. Blender blends turns unevenly if keys are far apart.
CLOSE = 1 / 10_000
MOST_TURN = 15
# The first keys, before any are added.
STEP = {"angle": 15.0, "distance": math.inf}
FEWEST = 8
# Halving a step more often than this can't make it any better.
HALVES = 12
# Programs show 24 to 60 pictures a second, and Godot reads 30. A wheel that turns more
# than this many degrees in a second would seem to go the wrong way.
TOO_FAST = 90 * 30


@dataclass(frozen=True)
class Course:
    """What one joint does, with every size worked out."""

    joint: str
    name: str
    """The motion's."""
    what: Value
    start: float
    end: float
    """In degrees or mm. Full turns count."""
    seconds: float
    turned: float = 0
    """How many degrees of full turns the assembly doesn't know of."""


@dataclass(frozen=True)
class Baked:
    course: Course
    shares: list[float] = field(default_factory=list)
    """When each key is, from 0 to 1. The joint is as far on its way then."""
    places: dict[str, list[Placing]] = field(default_factory=dict)
    """Where each part is at each key, only for those that move."""


def bake(
    assembly: Assembly,
    course: Course,
    limits: Ranges,
    seen: Callable[[Places], Places],
    sizes: Mapping[str, float],
) -> Baked:
    """Play it. `seen` says what the nodes of the file need so that the parts are where
    they are given, and `sizes` how far each part reaches from its node's origin."""
    what, start, end = course.what, course.start, course.end
    called = next(it.name for it in assembly.document.joints if it.id == course.joint)
    unit = "°" if what == "angle" else " mm"
    low, high = limits.get(what, (-math.inf, math.inf))
    if what == "angle" and high - low >= 360 - 1e-9:
        low, high = -math.inf, math.inf  # That never stops.
    if abs(end - start) < 1e-9:
        raise ImpossibleMotion(
            "The motion ends where it starts, so nothing would move."
        )
    for each in (start, end):
        if not low - 1e-9 <= each <= high + 1e-9:
            message = f'Joint "{called}" can\'t go to {each:g}{unit}, as its limits'
            raise Stuck(f"{message} {called_span(low, high, unit)}.")

    if what == "angle":  # Before anything is made for each step of a huge angle.
        _check_speed(abs(end - start), course.seconds)

    swing = Swing(assembly, course.joint)
    turned = course.turned
    here = swing.at[what] + turned
    if what == "angle" and math.isinf(low) and not assembly.counts(course.joint):
        # Any full turn is as good as another, so take one that is on the way.
        least = min(start, end)
        turned += (on := least + (here - least) % 360) - here
        here = on

    def go(share: float) -> dict[str, Placing]:
        goal = start + (end - start) * share - turned
        if not swing.to({what: goal}, is_play=True):
            at = swing.at[what] + turned
            message = f'Joint "{called}" can\'t go from {start:g} to {end:g}{unit}. It'
            message += f" stops at about {round(at, 2):g}{unit}, as other joints or"
            raise Stuck(f"{message} their limits hold it.")
        return dict(seen(assembly.placings | swing.placings))

    def is_fine(a: Places, half: Places, b: Places, linked: float) -> bool:
        """Whether a part that is halfway between two keys is where it should be."""
        if linked > 90:  # So far that a turn could look like a smaller one.
            return False
        for id, size in sizes.items():
            if a[id] == half[id] == b[id]:
                continue
            if _turn(a[id], b[id]) > MOST_TURN:
                return False
            off = math.dist(_middle(a[id], b[id]), half[id].moved)
            off += math.radians(_turn(_blend(a[id], b[id]), half[id])) * size
            if off > size * CLOSE:
                return False
        return True

    count = max(FEWEST, math.ceil(abs(end - start) / STEP[what]))

    def play(now: float, frame: Places, goal: float) -> list[tuple[float, Places]]:
        """The keys on the way from where it is now."""
        nonlocal fastest
        mark = swing.mark()
        keys = [(now, frame)]
        steps = math.ceil(abs(goal - now) * count - 1e-9)
        ahead = [goal + (now - goal) * each / steps for each in range(steps)]
        known: dict[float, tuple[Places, Mark]] = {}

        def reach(share: float) -> Places:
            """The same as `go`, but once for each key that is asked for."""
            if share in known:
                swing.back_to(known[share][1])
            else:
                known[share] = go(share), swing.mark()
            return known[share][0]

        while ahead:
            then = ahead[-1]
            middle = (now + then) / 2
            half, after = reach(middle), reach(then)
            linked = swing.most_turned(mark)
            can_halve = abs(then - now) > 1 / count / 2**HALVES
            if can_halve and not is_fine(frame, half, after, linked):
                ahead.append(middle)
                swing.back_to(mark)
                continue
            most = max(_turn(frame[id], after[id]) for id in sizes)
            fastest = max(fastest, most / abs(then - now))
            ahead.pop()
            now, frame, mark = then, after, swing.mark()
            keys.append((now, frame))
            known = {
                share: it
                for share, it in known.items()
                if abs(goal - share) < abs(goal - now)
            }
        return keys

    fastest = 0.0
    share = (here - start) / (end - start)
    if 0 <= share <= 1:
        # Parts that lie flat on each other can go on in two ways. So it starts from
        # where the model has them, to both sides, and comes through there.
        frame, mark = dict(seen(assembly.placings)), swing.mark()
        back = play(share, frame, 0)
        swing.back_to(mark)
        keys = [*reversed(back), *play(share, frame, 1)[1:]]
    else:
        keys = play(0, go(0), 1)
    _check_speed(fastest, course.seconds)
    first = keys[0][1]
    moving = [
        id for id in sizes if any(_is_apart(first[id], it[id]) for _, it in keys[1:])
    ]
    return Baked(
        course,
        [share for share, _ in keys],
        {id: [places[id] for _, places in keys] for id in moving},
    )


def _check_speed(turned: float, seconds: float) -> None:
    """`turned` is how far something would turn at its fastest in the whole time."""
    if turned > TOO_FAST * seconds:
        least = math.ceil(turned / TOO_FAST * 10) / 10
        message = "Something turns so fast in this motion that it would seem to go"
        message += f" the wrong way. Give it {least:g} seconds or more."
        raise ImpossibleMotion(message)


def _turn(a: Placing, b: Placing) -> float:
    """How far one is turned from the other, in degrees, at most 180."""
    w, x, y, z = a.undone.then(b).turn
    return math.degrees(2 * math.atan2(math.hypot(x, y, z), abs(w)))


def _middle(a: Placing, b: Placing) -> tuple[float, ...]:
    return tuple((p + q) / 2 for p, q in zip(a.moved, b.moved, strict=True))


def _blend(a: Placing, b: Placing) -> Placing:
    """Turned halfway from one to the other, by the shorter way."""
    side = math.copysign(1, sum(p * q for p, q in zip(a.turn, b.turn, strict=True)))
    w, x, y, z = (p + side * q for p, q in zip(a.turn, b.turn, strict=True))
    long = math.hypot(w, x, y, z)
    return Placing((w / long, x / long, y / long, z / long))


def _is_apart(a: Placing, b: Placing) -> bool:
    return math.dist(a.moved, b.moved) > 1e-6 or _turn(a, b) > 1e-6
