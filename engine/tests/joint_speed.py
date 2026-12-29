"""How long joints take: `uv run python tests/joint_speed.py`

A linkage of 10 parts with several loops, and chains in which each part hangs on the one
before. A move goes on from the last one, as in a drag. No solids are built for this.
"""

import math
import statistics
import time
from collections.abc import Callable

import numpy as np

from everydaycad.dragging import Drag, Spot
from everydaycad.joints import (
    Array,
    Frame,
    Link,
    Mechanism,
    Motion,
    free_of,
    matrix,
    quaternions,
)
from everydaycad.placing import DRAWN

UP = np.eye(3)


def frame(x: float, y: float = 0) -> Frame:
    return Frame(np.array([x, y, 0.0]), UP)


def hinge(a: int, b: int, on_a: Frame, on_b: Frame) -> Link:
    return Link(f"h{a}-{b}", "revolute", a, b, on_a, on_b)


def chain(count: int) -> Mechanism:
    links = [hinge(i, i + 1, frame(20 * i), frame(20 * i)) for i in range(count - 1)]
    return Mechanism(count, links, {0})


def linkage(first: int = 1) -> list[Link]:
    """Nine parts on part 0: a four-bar, and two more pairs that it drives."""
    a, b, c, d, e, f, g, h, i = range(first, first + 9)
    y = 100.0 * first
    return [
        hinge(0, a, frame(0, y), frame(0, y)),
        hinge(a, b, frame(0, y + 30), frame(0, y + 30)),
        hinge(b, c, frame(90, y + 60), frame(90, y + 60)),
        hinge(c, 0, frame(100, y), frame(100, y)),
        hinge(c, d, frame(95, y + 30), frame(95, y + 30)),
        hinge(d, e, frame(180, y + 40), frame(180, y + 40)),
        hinge(e, 0, frame(190, y), frame(190, y)),
        hinge(e, f, frame(185, y + 20), frame(185, y + 20)),
        hinge(f, g, frame(260, y + 30), frame(260, y + 30)),
        hinge(g, 0, frame(270, y), frame(270, y)),
        hinge(g, h, frame(265, y + 15), frame(265, y + 15)),
        hinge(h, i, frame(340, y + 20), frame(340, y + 20)),
        hinge(i, 0, frame(350, y), frame(350, y)),
    ]


def related(hinged: Mechanism) -> Mechanism:
    """The same, with two relationships for every hinge: on one line, and flush."""
    links: list[Link] = []
    for it in hinged.links:
        links.append(Link(f"{it.id} line", "in-line", it.a, it.b, it.on_a, it.on_b))
        links.append(Link(f"{it.id} face", "flush", it.a, it.b, it.on_a, it.on_b))
    return Mechanism(hinged.count, links, hinged.still)


def gears(count: int, ratio: float) -> Mechanism:
    """Wheels on one base, each tied to the one before by a Motion Link."""
    links = [hinge(0, i + 1, frame(50 * i), frame(50 * i)) for i in range(count)]
    ties = [
        Motion(f"g{i}", (i, "angle"), (i + 1, "angle"), ratio) for i in range(count - 1)
    ]
    return Mechanism(count + 1, links, {0}, ties)


def geared_linkage() -> Mechanism:
    """The linkage, with a wheel that turns three times as fast as its crank."""
    links = [*linkage(), hinge(0, 10, frame(-50, 100), frame(-50, 100))]
    return Mechanism(11, links, {0}, [Motion("g", (0, "angle"), (13, "angle"), -3)])


def timed[T](work: Callable[[], T]) -> tuple[T, float]:
    start = time.perf_counter()
    result = work()
    return result, 1000 * (time.perf_counter() - start)


def measure(name: str, mechanism: Mechanism, turns: int, moves: int) -> None:
    """`turns` is the joint that is turned, by 1 degree a time."""
    pose = start = mechanism.pose([DRAWN] * mechanism.count)
    free, freedom = timed(lambda: mechanism.freedom(start))
    now = mechanism.value(start, turns, "angle")
    times: list[float] = []
    gap = 0.0
    for step in range(1, moves + 1):
        goal = now + math.radians(step)
        there, took = timed(
            lambda pose=pose, goal=goal: mechanism.settle(
                pose, {(turns, "angle"): goal}
            )
        )
        times.append(took)
        assert there, "It got stuck."
        pose = there
        gap = max(gap, mechanism.gap(pose))
    by = np.array([0.4, 0.3, 0])
    links = [
        Link(it.id, it.kind, it.a, it.b, it.on_a, Frame(it.on_b.at + by, it.on_b.ways))
        for it in mechanism.links
    ]
    resized = Mechanism(mechanism.count, links, set(mechanism.still))
    there, again = timed(lambda: resized.together(start))
    slowest = statistics.quantiles(times, n=20)[-1]
    print(
        f"{name:15} {free.count:3} free | a move {statistics.median(times):6.1f} ms, "
        f"slowest 5% {slowest:6.1f} ms, gap {gap:.0e} mm | after a size changed "
        f"{again:6.1f} ms{'' if there else ' (clash)'} | what is free "
        f"{freedom:6.1f} ms",
        flush=True,
    )


def drag(name: str, mechanism: Mechanism, part: int, at: Array, moves: int) -> None:
    """Pull a spot on a part around its hinge, 2 degrees with every move of the mouse,
    for as long as the app gives each pull."""
    pose = mechanism.pose([DRAWN] * mechanism.count)
    mechanism = mechanism.tied(pose)
    spot = Spot(at - mechanism.middle(part))
    drag = Drag(mechanism, pose, part, spot)
    about = mechanism.links[0].on_a.at
    times: list[float] = []
    behind = 0.0
    for step in range(1, moves + 1):
        turn = quaternions(np.array([0, 0, math.radians(2 * step)]))
        spot.towards(about + matrix(turn) @ (at - about))
        _, took = timed(lambda: drag.pull(0.006))
        times.append(took)
        behind = max(behind, drag.left())
    print(
        f"{name:32} dragged | a move {statistics.median(times):5.1f} ms, slowest 5% "
        f"{statistics.quantiles(times, n=20)[-1]:5.1f} ms | {behind:.3f} mm behind",
        flush=True,
    )


if __name__ == "__main__":
    warm = Mechanism(10, linkage(), {0})
    warm.freedom(warm.pose([DRAWN] * 10))
    measure("Linkage of 10", warm, 0, 60)
    measure("Chain of 10", chain(10), 0, 60)
    drag("Linkage of 10", warm, 1, np.array([0, 130.0, 0]), 180)
    drag("Chain of 10", chain(10), 9, np.array([200.0, 0, 0]), 180)
    # What the same costs when it is put together with relationships.
    drag("Linkage, related", related(warm), 1, np.array([0, 130.0, 0]), 180)
    drag("Chain, related", related(chain(10)), 9, np.array([200.0, 0, 0]), 180)
    loose = [
        Link(it.id, free_of("xy", "around z"), it.a, it.b, it.on_a, it.on_b)
        for it in chain(10).links
    ]
    custom = Mechanism(10, loose, {0})
    drag("Chain, custom", custom, 9, np.array([200.0, 0, 0]), 180)
    drag("Two gears", gears(2, -0.5), 1, np.array([20.0, 0, 0]), 540)
    drag("Ten gears in a row", gears(10, -1), 1, np.array([20.0, 0, 0]), 180)
    drag("Linkage of 10 with a gear", geared_linkage(), 1, np.array([0, 130.0, 0]), 180)
    # Parts that only hang together through what is grounded are solved apart, so ten
    # linkages on one base are as quick as one. This is the worst case.
    measure("Chain of 100", chain(100), 0, 20)
