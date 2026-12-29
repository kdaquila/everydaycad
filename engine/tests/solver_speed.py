"""How fast dragging is on big sketches. Run it by hand, as it isn't a test:

uv run --project engine python engine/tests/solver_speed.py

It pulls many points of each sketch along winding paths, some too fast or out of reach,
and rechecks every constraint after every pull.
"""

import asyncio
import math
import random
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from tempfile import TemporaryDirectory

from aiohttp import ClientSession, web
from curves import Bends
from sketches import Drawing, flips, mixed, slanted, straight, worst

from everydaycad.formulas import Formulas
from everydaycad.motion import Drag, Motion
from everydaycad.relations import Place, Spot
from everydaycad.server import make_app
from everydaycad.solver import check, solve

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


async def through_the_server(drawing: Drawing) -> list[float]:
    """The whole way: the page's message, the server, the solver, and the reply."""
    random_, took = random.Random(4), list[float]()
    sketch = drawing.sketch().model_dump(mode="json", exclude_defaults=True)
    with TemporaryDirectory() as folder:
        runner = web.AppRunner(make_app(Path(folder), Path(folder) / "page", None))
        await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", 0).start()
        address = f"http://127.0.0.1:{runner.addresses[0][1]}"
        async with (
            ClientSession() as session,
            session.ws_connect(f"{address}/ws", headers={"Origin": address}) as ws,
        ):
            await ws.receive_json()
            await ws.receive_json()
            for _ in range(DRAGS):
                item = random_.choice(list(drawing.points))
                grab = {"kind": "grab", "id": 1, "item": item, "variables": list[str]()}
                await ws.send_json({**grab, "sketch": sketch})
                held = await ws.receive_json()
                for number, to in enumerate(winding(held["at"], 1.5, random_)):
                    start = time.perf_counter()
                    await ws.send_json({"kind": "pull", "id": 2, "to": to})
                    assert (await ws.receive_json())["kind"] == "pulled"
                    if number:
                        took.append((time.perf_counter() - start) * 1000)
        await runner.cleanup()
    return sorted(took)


def with_curves() -> Drawing:
    """The turned rectangles, with a conic and a curve from each to the next, and a
    point, a line and a circle on those."""
    drawing = Bends()
    drawing.take(mixed(12))
    last = ""
    for n in range(8):
        x, y = n * 40.0 + 10, 100.0 + 5 * (n % 3)
        a, b, c = (drawing.point(x + dx, y) for dx in (0, 15, 34))
        bow = drawing.conic(a, drawing.point(x + 8, y + 12), b, 0.4)
        curve = drawing.bend(b, c, (4, -8), (-5, 9))
        drawing.types[b] = "smooth"
        drawing.rule("coincident", drawing.point(x + 7, y + 5), bow)
        drawing.rule("coincident", drawing.point(x + 25, y), curve)
        top = drawing.line(drawing.point(x, y + 7), drawing.point(x + 15, y + 6))
        drawing.rule("tangent", top, bow)
        drawing.rule("tangent", drawing.circle(drawing.point(x + 20, y + 9), 6), curve)
        if last:
            drawing.line(last, a)
        else:
            drawing.rule("vertical", "p1", a)
        last = c
    return drawing


def main() -> None:
    print("                 rules  loose |  start   pick |  pull: typical  99%    max")
    for name, drawing in (
        ("straight", straight()),
        ("slanted", slanted()),
        ("mixed", mixed()),
        ("curves", with_curves()),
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
    trips = asyncio.run(through_the_server(drawing))
    print(
        f"{'':16} through the server, however busy the computer: "
        f"{trips[len(trips) // 2]:.1f} {trips[int(len(trips) * 0.99)]:.1f} "
        f"{trips[-1]:.1f} ms"
    )
    drawing.dimensions[-1]["value"] = float(str(drawing.dimensions[-1]["value"])) + 1
    _, ms = timed(lambda: solve(drawing.sketch(), formulas))
    print(f"{'':16} solving after typing another size: {ms:.0f} ms")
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
