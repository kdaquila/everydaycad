"""How fast dragging is on big sketches. Run it by hand, as it isn't a test:

uv run --project engine python engine/tests/solver_speed.py

It pulls many points of each sketch along winding paths, some too fast or out of reach,
and rechecks every constraint after every pull.
"""

import math
import random
import time
from collections.abc import Callable, Iterator

from sketches import Drawing, flips, mixed, slanted, straight, worst

from everydaycad.formulas import Formulas
from everydaycad.motion import Drag, Motion
from everydaycad.relations import Place, Spot
from everydaycad.solver import check

DRAGS = 32
PULLS = 25
TIMES = 3


def timed[T](work: Callable[[], T]) -> tuple[T, float]:
    start = time.perf_counter()
    result = work()
    return result, (time.perf_counter() - start) * 1000


def winding(start: Spot, step: float, random_: random.Random) -> list[Spot]:
    """Most are gentle. The big steps are fast, and go far out of reach."""
    (x, y), way = start, random_.uniform(0, math.tau)
    path: list[Spot] = []
    for _ in range(PULLS):
        way += random_.uniform(-0.4, 0.4)
        x, y = x + step * math.cos(way), y + step * math.sin(way)
        path.append((x, y))
    return path


def pulls(drag: Drag, path: list[Spot]) -> Iterator[tuple[Place, float]]:
    for to in path:
        _, ms = timed(lambda to=to: drag.pull(to))
        yield drag.place, ms


def main() -> None:
    print("                 rules  loose |  start   pick |  pull: typical  99%    max")
    for name, drawing in (
        ("straight", straight()),
        ("slanted", slanted()),
        ("mixed", mixed()),
    ):
        measure(name, drawing)


def measure(name: str, drawing: Drawing) -> None:
    sketch, formulas, random_ = drawing.sketch(), Formulas(), random.Random(4)
    motion, start_ms = timed(lambda: Motion(sketch, formulas))
    planegcs = check(sketch, formulas)
    first: list[float] = []
    rest: list[float] = []
    every: list[float] = []
    off = 0.0
    turned = 0
    loose = [id for id in motion.loose if id in motion.layout.points]
    for n in range(DRAGS):
        item = random_.choice(loose)
        path = winding(motion.grab(item).at, 40.0 if n % 4 == 3 else 1.5, random_)
        # The same drag a few times, as other programs slow some pulls down.
        runs = [[*pulls(motion.grab(item), path)] for _ in range(TIMES)]
        every += [ms for run in runs for _, ms in run[1:]]
        best = [min(ms for _, ms in same) for same in zip(*runs, strict=True)]
        first.append(best[0])
        rest += best[1:]
        before = motion.start
        for place, _ in runs[0]:
            off = max(off, worst(sketch, place))
            turned += n % 4 != 3 and bool(flips(sketch, before, place))
            before = place
    every.sort()
    rest.sort()
    first.sort()
    typical, slow = rest[len(rest) // 2], rest[int(len(rest) * 0.99)]
    print(
        f"{name:16} {drawing.rules:5} {motion.freedoms:3}/{planegcs.freedoms:<3}|"
        f" {start_ms:5.0f}  {first[len(first) // 2]:4.0f}-{first[-1]:<3.0f}|"
        f"  {typical:8.1f} {slow:9.1f} {rest[-1]:6.1f} ms"
        f"   worst error {off:.0e} mm, {turned} flips\n"
        f"{'':16} every run, however busy the computer: "
        f"{every[len(every) // 2]:.1f} {every[int(len(every) * 0.99)]:.1f} "
        f"{every[-1]:.1f} ms"
    )
    listed, ms = timed(motion.list_freedoms)
    print(f"{'':16} listing {len(listed)} freedoms: {ms:.0f} ms, ", end="")
    sways = [timed(lambda n=n: motion.sway(n)) for n in range(len(listed))]
    sizes = sorted(len(moves) for moves in listed)
    short = sum(len(sway.frames) < 21 for sway, _ in sways)
    print(
        f"one sway: {max(ms for _, ms in sways):.0f} ms at most, "
        f"things moved: {sizes[len(sizes) // 2]} typical, {sizes[-1]} at most, "
        f"{short} cut short"
    )


if __name__ == "__main__":
    main()
