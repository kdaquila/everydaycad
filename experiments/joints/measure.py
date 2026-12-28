# /// script
# requires-python = "==3.13.*"
# dependencies = ["numpy==2.4.*", "scipy==1.18.1", "mujoco==4.2.0", "threadpoolctl==3.6.0", "psutil", "aiohttp==3.14.5"]
# ///
"""Runs every test and prints the tables. `uv run measure.py`, or with the name of one
part, such as drags-own or folds-mujoco: they are at the end."""

import json
import math
import sys
import time
from dataclasses import replace
from functools import partial

import numpy as np
import psutil
from threadpoolctl import threadpool_limits

from checks import apart, rotation
from mechanisms import (
    Maker,
    broken,
    chain,
    five_bar,
    four_bar,
    piano,
    scissors,
    slider_crank,
)
from solver import SIZE, Array, Drag, Pose, matrices
from ways import FLAT, General, Own, Physics

WAYS = {"own": Own, "scipy": General, "mujoco": Physics}


def around(spot: Array, count: int = 360) -> list[Array]:
    """Once round the origin."""
    size, start = math.hypot(*spot[:2]), math.atan2(spot[1], spot[0])
    turns = start + np.linspace(0, 2 * math.pi, count + 1)[1:]
    return [size * np.array([math.cos(t), math.sin(t)]) for t in turns]


def circles(spot: Array, x: float, y: float, count: int = 360) -> list[Array]:
    """Three times round an oval that starts at the spot and hangs below it."""
    turns = np.linspace(0, 6 * math.pi, count + 1)[1:]
    return [spot[:2] + [x * math.sin(t), y * (math.cos(t) - 1)] for t in turns]


def drags() -> dict[str, tuple[Maker, int, Array, list[Array]]]:
    found = {}

    def add(name: str, m: Maker, part: int, point: int, path) -> None:
        spot = np.array([*m.outlines[m.parts[part]][point], 0.0])
        found[name] = (m, part, spot, path(spot))

    add("Hinge", chain(1), 1, 1, around)
    add("Chain of 6 hinges", chain(6), 6, 1, lambda s: circles(s, 30, 40))
    add("Four-bar, all the way round", four_bar(30, 80, 60, 90), 1, 1, around)
    add("Slider-crank, all the way round", slider_crank(), 1, 1, around)
    add("Five-bar, two freedoms", five_bar(), 2, 1, lambda s: circles(s, 25, 15))
    add("Piano action, by the key", piano(), 1, 0, lambda s: circles(s, 0, 5))
    add("Piano action, by the hammer", piano(), 4, 3, lambda s: circles(s, -15, 0))
    add("Piano action, jack free", piano(False), 1, 0, lambda s: circles(s, 0, 5))
    add("Scissor lift, 20 bars", scissors(), 19, 1, lambda s: circles(s, 0, 20))
    return found


def print_drags(way) -> None:
    print(f"\n## Drags with {way.name}: 360 mouse moves each\n")
    print("| Mechanism | Typical ms | Slowest 1% | Slowest | Largest gap, mm |"
          " Wrong angle, degrees | From the mouse, mm | Best possible |")  # fmt: skip
    print("|---|---|---|---|---|---|---|---|")
    for name, (m, part, spot, path) in drags().items():
        best = reach(m, part, spot, path)
        it = way(m.done(), part, spot)
        times, gaps, wrongs, offs = [], [], [], []
        for mouse in path:
            began = time.perf_counter()
            it.pull(mouse)
            times.append(1e3 * (time.perf_counter() - began))
            gap, wrong = apart(m.done(), *it.places())
            gaps.append(gap)
            wrongs.append(wrong)
            offs.append(math.dist(it.where()[:2], mouse))
        p = np.percentile(times, [50, 99, 100])
        print(
            f"| {name} | {p[0]:.1f} | {p[1]:.1f} | {p[2]:.1f} | {max(gaps):.0e} "
            f"| {max(wrongs):.0e} | {max(offs):.3f} | {best} |"
        )


def reach(m: Maker, part: int, spot: Array, path: list[Array]) -> str:
    """With one freedom, the spot is on a curve. How close to the mouse does that come?"""
    s = m.done()
    pose = s.start()
    if part != 1 and s.diagnose(pose).freedoms != 1:
        return "0"
    first = s.joints[0].id
    curve = []
    span = 180 if len(s.parts) < 5 else 8
    for sign in (1, -1):
        now = pose
        for step in np.linspace(0, math.radians(span), 400):
            now = s.drive(now, first, sign * step)
            if now is None:
                break
            curve.append(
                now.at[part] + matrices(now.turn)[part] @ (spot - s.centers[part])
            )
    lines = np.array(curve)[:, :2]
    a, b = lines[:-1], lines[1:]
    worst = 0.0
    for mouse in path:
        t = ((mouse - a) * (b - a)).sum(1) / np.maximum(((b - a) ** 2).sum(1), 1e-30)
        near = a + np.clip(t, 0, 1)[:, None] * (b - a)
        worst = max(worst, float(np.linalg.norm(near - mouse, axis=1).min()))
    return f"{worst:.3f}"


# The two folding four-bars have formulas for where the far joint B has to be.


def parallel(a: Array, base: float) -> Array:
    return a + [base, 0]


def crossed(a: Array, base: float) -> Array:
    to = np.array([base, 0])
    return a + turned_over(to, to - a)


def kite(a: Array, base: float) -> Array:
    return a + turned_over(-a, np.array([base, 0]) - a)


def turned_over(v: Array, line: Array) -> Array:
    return 2 * (v @ line) / (line @ line) * line - v


def print_folds(way, moves=(1, 3, 7.5, 15)) -> None:
    print(
        f"\n## Folds with {way.name}: does it stay on the same side, all the way round?\n"
    )
    print("Each number is how many of the runs stayed right. A run is one turn, through both folds, and they"
          " differ in how far apart the mouse moves are and how close they come to the fold.\n")  # fmt: skip
    print("| Four-bar | 1° a move | 3° | 7.5° | 15° |")
    print("|---|---|---|---|---|")
    cases = {
        "Parallelogram, 40 and 100": (four_bar(40, 100, 40, 100), parallel, 100, 1),
        "The same, crossed": (four_bar(40, 100, 40, 100), crossed, 100, -1),
        "Kite, 40 and 90": (four_bar(40, 40, 90, 90), kite, 90, 1),
    }
    offsets = [0, 1e-9, 1e-4, 0.1, 0.5]
    for name, (m, formula, base, _) in cases.items():
        cells = []
        for move in moves:
            right = 0
            for offset in offsets:
                right += stays(m, formula, base, way, move, offset)
            cells.append(f"{right} of {len(offsets)}")
        print(f"| {name} | {' | '.join(cells)} |")


def stays(m: Maker, formula, base: float, way, move: float, offset: float) -> bool:
    s = m.done()
    if formula is crossed:
        m = crossed_maker()
        s = m.done()
    a = np.array(m.outlines["crank"][1])
    it = way(s, 1, np.array([*a, 0.0]))
    size, now = math.hypot(*a), math.degrees(math.atan2(a[1], a[0]))
    end = now + 375
    # The first move is another size, so that later ones land at `offset` from the fold.
    angles = np.arange(math.floor(now / move) * move + move + offset, end, move)
    for angle in angles:
        t = math.radians(angle)
        it.pull(size * np.array([math.cos(t), math.sin(t)]))
        at, rot = it.places()
        rod = s.parts.index("rod")
        a_now = at[rod] + rot[rod] @ s.joints[1].at_b
        b_now = at[rod] + rot[rod] @ s.joints[2].at_a
        # In the middle of a fold both sides are the same, so it only has to be close.
        if math.dist(b_now[:2], formula(a_now[:2], base)) > 1.0:
            return False
    return True


def crossed_maker() -> Maker:
    m = Maker()
    a = np.array([40 * math.cos(math.radians(60)), 40 * math.sin(math.radians(60))])
    b = crossed(a, 100)
    m.part("crank", (0, 0), tuple(a))
    m.part("rod", tuple(a), tuple(b))
    m.part("rocker", (100, 0), tuple(b))
    m.joint("O", "revolute", "ground", "crank", (0, 0))
    m.joint("A", "revolute", "crank", "rod", tuple(a))
    m.joint("B", "revolute", "rod", "rocker", tuple(b))
    m.joint("C", "revolute", "ground", "rocker", (100, 0))
    return m


def print_least() -> None:
    """Against a search over the hinge angles, which can't come apart at all."""
    from scipy.optimize import minimize

    print("\n## Least movement: a chain of 6 hinges, its end pulled once\n")
    m = chain(6)
    s = m.done()
    spot = np.array([*m.outlines["link6"][1], 0.0])
    start = s.start()
    chance = np.random.default_rng(3)

    def pose_of(turns: Array) -> tuple[Array, Array]:
        """The centers and the end, for how far each link is turned."""
        at, centers = np.zeros(2), []
        for i, t in enumerate(turns):
            way = math.radians(20 + 15 * i) + t
            arm = 40 * np.array([math.cos(way), math.sin(way)])
            centers.append(at + arm / 2)
            at = at + arm
        return np.array(centers), at

    def movement(centers: Array, turns: Array) -> float:
        return float(
            ((centers - s.centers[1:, :2]) ** 2).sum() + ((SIZE * turns) ** 2).sum()
        )

    print("| Pull | Our movement compared with the least possible |")
    print("|---|---|")
    for size in (2, 10, 30):
        ratios = []
        for _ in range(20):
            way = chance.uniform(0, 2 * math.pi)
            mouse = spot[:2] + size * np.array([math.cos(way), math.sin(way)])
            if np.linalg.norm(mouse) > 230:
                continue
            drag = Drag(s, start, 6, spot, FLAT)
            for _ in range(4):
                drag.pull(mouse)
            turns = np.array([2 * math.atan2(q[3], q[0]) for q in drag.pose.turn[1:]])
            ours = movement(drag.pose.at[1:, :2], turns)
            least = minimize(
                lambda t: movement(pose_of(t)[0], t),
                np.zeros(6),
                method="SLSQP",
                constraints={
                    "type": "eq",
                    "fun": lambda t, to=mouse: pose_of(t)[1] - to,
                },
                options={"ftol": 1e-10, "maxiter": 300},
            )
            if least.success:
                ratios.append(math.sqrt(ours / least.fun))
        print(f"| {size} mm, {len(ratios)} ways | {np.mean(ratios):.4f} on average, "
              f"{max(ratios):.4f} at worst |")  # fmt: skip


def print_wrong() -> None:
    print("\n## What it says is free, too much or clashing\n")
    print("| Mechanism | Freedoms | Frees nothing if removed | Clashing | ms |")
    print("|---|---|---|---|---|")
    good = {name: case[0] for name, case in drags().items() if "hammer" not in name}
    for name, m in (good | broken()).items():
        s = m.done()
        times = []
        for _ in range(3):
            began = time.perf_counter()
            r = s.diagnose(s.start())
            times.append(1e3 * (time.perf_counter() - began))
        freedoms = "–" if r.clashing else r.freedoms
        if freedoms == 1:
            assert len(r.loose_parts) == len(s.parts) - 1, (name, r.loose_parts)
        print(f"| {name} | {freedoms} | {', '.join(r.repeated)} | {', '.join(r.clashing)} "
              f"| {np.median(times):.0f} |")  # fmt: skip


def print_settings() -> None:
    """MuJoCo has a spring for the mouse and syrup to calm things. Which are best?"""
    print("\n## MuJoCo with other settings\n")
    print("| Syrup | Spring | Furthest from the mouse, beyond what is possible, mm | "
          "Largest gap at the end, mm | Right in slow folds |")  # fmt: skip
    print("|---|---|---|---|---|")
    cases = {}
    for name, (m, part, spot, path) in drags().items():
        best = float(reach(m, part, spot, path))
        cases[name] = m, part, spot, path, best
    folds = (
        (four_bar(40, 100, 40, 100), parallel, 100),
        (crossed_maker(), crossed, 100),
        (four_bar(40, 40, 90, 90), kite, 90),
    )
    for syrup, spring in ((2, 2000), (5, 2000), (5, 5000), (5, 10000), (5, 20000),
                          (10, 10000), (10, 20000), (20, 10000), (20, 20000)):  # fmt: skip
        way = partial(Physics, spring=spring, syrup=syrup)
        off = gap = 0.0
        for m, part, spot, path, best in cases.values():
            it = way(m.done(), part, spot)
            for mouse in path:
                it.pull(mouse)
                off = max(off, math.dist(it.where()[:2], mouse) - best)
            gap = max(gap, apart(m.done(), *it.places())[0])
        right = sum(
            stays(m, f, base, way, 1, offset)
            for m, f, base in folds
            for offset in (0, 1e-4)
        )
        print(f"| {syrup} | {spring} | {off:.1f} | {gap:.0e} | {right} of 6 |")


def print_physics() -> None:
    """What MuJoCo does with joints that clash. It has nothing that says so."""
    print("\n## MuJoCo with two hinges 5 mm apart\n")
    m = broken()["piano, a second hinge 5 mm away"]
    it = Physics(m.done(), 1, np.array([230.0, 8, 0]))
    for _ in range(60):
        it.pull(np.array([230.0, 8]))
    print(
        f"- It goes on without a word, {apart(m.done(), *it.places())[0]:.1f} mm apart"
    )


def saved(pose: Pose, digits: int = 9) -> str:
    """As it could be in a file: how far each part has moved and turned, and full turns."""
    turn = np.where(pose.turn[:, :1] < 0, -pose.turn, pose.turn)
    full = np.rint(pose.turns / (2 * math.pi)).astype(int)
    parts = {
        "at": np.round(pose.at, digits),
        "turn": np.round(turn, digits + 3),
        "full": full,
    }
    return json.dumps({k: (v + 0).tolist() for k, v in parts.items()})


def opened(s, text: str) -> Pose:
    data = json.loads(text)
    turn = np.array(data["turn"])
    # Good to 12 digits is left as it is, or its last digit could change on every save.
    size = np.linalg.norm(turn, axis=1, keepdims=True)
    turn = np.where(np.abs(size - 1) < 1e-9, turn, turn / size)
    return s.pose(np.array(data["at"]), turn, 2 * math.pi * np.array(data["full"]))


def print_saved() -> None:
    print("\n## Saved and solved again\n")
    print("| Mechanism | Moved by solving again, with 9 digits | with 3 digits |"
          " Same file after saving again |")  # fmt: skip
    print("|---|---|---|---|")
    for name, (m, part, spot, path) in drags().items():
        s = m.done()
        drag = Drag(s, s.start(), part, spot, FLAT)
        far = {9: 0.0, 3: 0.0}
        same = 0
        for i, mouse in enumerate(path[:200]):
            pose = drag.pull(mouse)
            if i % 10:
                continue
            for digits in far:
                back, _ = s.settle(opened(s, saved(pose, digits)))
                far[digits] = max(
                    far[digits], float(np.abs(s.between(pose, back)).max())
                )
            text = saved(pose)
            # Together within a millionth of a mm is left alone, so nothing creeps.
            same += saved(s.settle(opened(s, text), good=1e-6)[0]) == text
        print(f"| {name} | {far[9]:.0e} mm | {far[3]:.0e} mm | {same} of 20 |")

    print(
        "\nDragged there in different ways, then the same joint brought to the same value:\n"
    )
    print("| Mechanism | Largest difference |")
    print("|---|---|")
    for name, joint, value in (
        ("Four-bar, all the way round", "O", 0.7),
        ("Slider-crank, all the way round", "O", 0.7),
        ("Piano action, by the key", "balance rail", -0.03),
        ("Chain of 6 hinges", "hinge1", 0.2),
    ):
        m, part, spot, path = drags()[name]
        s = m.done()
        ends = []
        for stop in (0, 13, 77, 140, 200):
            drag = Drag(s, s.start(), part, spot, FLAT)
            for mouse in path[:stop]:
                drag.pull(mouse)
            ends.append(s.drive(drag.pose, joint, value))
        far = max(float(np.abs(s.between(ends[0], e)).max()) for e in ends)
        print(f"| {name} | {far:.0e} mm |")


def print_again() -> None:
    """Sizes that change, wild mice, other joint kinds, and two turns of a pair of gears."""
    print("\n## Harder things\n")
    chance = np.random.default_rng(5)
    for name in ("Four-bar, all the way round", "Five-bar, two freedoms",
                 "Piano action, by the key", "Chain of 6 hinges"):  # fmt: skip
        m, part, spot, _ = drags()[name]
        s = m.done()
        drag = Drag(s, s.start(), part, spot, FLAT)
        worst, slow, jump = 0.0, [], 0.0
        for _ in range(300):
            mouse = chance.uniform(-250, 250, 2)
            before = drag.pose
            began = time.perf_counter()
            drag.pull(mouse)
            slow.append(1e3 * (time.perf_counter() - began))
            jump = max(jump, float(np.abs(s.between(before, drag.pose)).max()))
            worst = max(
                worst, *apart(s, drag.pose.at, [rotation(q) for q in drag.pose.turn])
            )
        print(f"- Mouse thrown about 300 times, {name}: largest gap {worst:.0e}, "
              f"typical {np.median(slow):.0f} ms, slowest {max(slow):.0f} ms")  # fmt: skip

    print()
    for name in ("Four-bar, all the way round", "Piano action, by the key"):
        m = drags()[name][0]
        solved, together, times = 0, 0, []
        for _ in range(100):
            s = m.done()
            s.joints = [
                replace(j, at_a=j.at_a + [*chance.uniform(-3, 3, 2), 0])
                for j in s.joints
            ]
            s.prepare()
            began = time.perf_counter()
            pose, gap = s.settle(s.start())
            times.append(1e3 * (time.perf_counter() - began))
            solved += gap <= 1e-9
            together += max(apart(s, pose.at, [rotation(q) for q in pose.turn])) < 1e-6
        print(f"- Every joint shifted by up to 3 mm, {name}: {solved} of 100 solved, {together} "
              f"checked, typical {np.median(times):.1f} ms")  # fmt: skip

    m = slider_crank(at=0)
    s = m.done()
    r = s.diagnose(s.start())
    ends = []
    for start in (0, 0.01):
        m = slider_crank(at=start)
        s = m.done()
        drag = Drag(s, s.start(), 3, s.centers[3], FLAT)
        for x in range(110, 49, -1):
            drag.pull(np.array([x, 0.0]))
        ends.append(drag.where()[0])
    print(f"- Slider-crank at its dead point: {r.freedoms} freedom, loose: "
          f"{', '.join(r.loose_parts)}. Its piston pulled from 110 to 50 mm gets to "
          f"{ends[0]:.0f}, and from 0.01° beside the dead point to {ends[1]:.0f}")  # fmt: skip

    for off in (1e-9, 1e-7, 1e-5, 1e-3):
        s = broken()["three parallel cranks"].done()
        s.joints[-1] = replace(s.joints[-1], at_b=s.joints[-1].at_b + [off, 0, 0])
        s.prepare()
        r = s.diagnose(s.start())
        print(f"- Three parallel cranks, one pin {off:.0e} mm off: {r.freedoms} freedoms, "
              f"{len(r.clashing)} joints clash")  # fmt: skip

    m = Maker()
    m.part("small", (0, 0), (10, 0))
    m.part("large", (40, 0), (70, 0))
    m.joint("small", "revolute", "ground", "small", (0, 0))
    m.joint("large", "revolute", "ground", "large", (40, 0))
    m.link("gears", "small", "large", -1 / 3)
    s = m.done()
    pose = s.drive(s.start(), "small", 4 * math.pi + 1)
    back = opened(s, saved(pose))
    print(f"- Gears 1 to 3, two turns and a bit: small {s.value(back, 'small'):.6f}, large "
          f"{s.value(back, 'large'):.6f} after opening, gap {s.gap(back):.0e}")  # fmt: skip

    tilt = np.array([0.6, 0, 0.8])
    for kind, freedoms in (
        {"rigid": 0, "revolute": 1, "slider": 1, "cylindrical": 2, "pin-slot": 2, "planar": 3,
         "ball": 3}.items()
    ):  # fmt: skip
        m = Maker()
        m.part("arm", (0, 0), (50, 20))
        m.joint("j", kind, "ground", "arm", (0, 0), x=np.array([0.8, 0, -0.6]), z=tilt)
        r = m.done().diagnose(m.done().start())
        assert r.freedoms == freedoms, (kind, r)
        if freedoms:
            drag = Drag(m.done(), m.done().start(), 1, np.array([50.0, 20, 0]), FLAT)
            for t in range(100):
                drag.pull(
                    np.array([50 + 20 * math.sin(t / 9), 20 + 20 * math.cos(t / 9)])
                )
                gap = apart(
                    m.done(), drag.pose.at, [rotation(q) for q in drag.pose.turn]
                )
                assert max(gap) < 1e-6, (kind, gap)
    print("- All seven kinds of joint, leaning over in space: right number of freedoms, and "
          "together through 100 pulls")  # fmt: skip

    # From the side, the mouse can only say where on the screen.
    turn = math.radians(50)
    view = np.array([[math.cos(turn), 0, -math.sin(turn)], [0, 1, 0]])
    m, part, spot, path = drags()["Four-bar, all the way round"]
    drag = Drag(m.done(), m.done().start(), part, spot, view)
    off = 0.0
    for mouse in path:
        drag.pull(view @ [*mouse, 0])
        off = max(off, math.dist(drag.where()[:2], mouse))
    print(
        f"- Four-bar all the way round, seen from 50° to the side: {off:.0e} mm from the mouse"
    )

    # Exactly flat, both ways on are equally good, and a file doesn't say which it was.
    m = four_bar(40, 100, 40, 100)
    s = m.done()
    flat = s.drive(s.start(), "O", -math.radians(60))
    for name, pose in (("carried on", None), ("from the file", opened(s, saved(flat)))):
        ends = []
        for sign in (1, -1):
            drag = Drag(s, pose or s.start(), 1, np.array([40.0, 0, 0]), FLAT)
            if pose is None:
                drag = Drag(
                    s, s.start(), 1, np.array([*m.outlines["crank"][1], 0]), FLAT
                )
                for angle in range(59, -1, -1):
                    t = math.radians(angle)
                    drag.pull(40 * np.array([math.cos(t), math.sin(t)]))
            for angle in range(1, 41):
                t = sign * math.radians(angle)
                drag.pull(40 * np.array([math.cos(t), math.sin(t)]))
            v = drag.pose.turns
            ends.append(
                f"crank {math.degrees(v[0]) + 60:.0f}°, rocker {math.degrees(v[3]) + 60:.0f}°"
            )
        print(f"- Parallelogram folded flat, {name}: {' or '.join(ends)}")


def print_server() -> None:
    """There and back over a WebSocket, as the page does it, with a Python program in place
    of the page. The server is a process of its own."""
    import asyncio
    import subprocess

    print("\n## There and back through a local server\n")
    port = 18742
    child = subprocess.Popen(
        [sys.executable, "server.py", str(port)], stdout=subprocess.PIPE
    )
    assert child.stdout
    child.stdout.readline()

    async def run() -> None:
        import aiohttp

        async with (
            aiohttp.ClientSession() as session,
            session.ws_connect(f"http://127.0.0.1:{port}/") as socket,
        ):
            print("| Mechanism | Typical ms | Slowest 1% | Slowest |")
            print("|---|---|---|---|")
            for name, (*_, path) in drags().items():
                await socket.send_json({"grab": name})
                await socket.receive_json()
                times = []
                for mouse in path:
                    began = time.perf_counter()
                    await socket.send_json({"mouse": mouse.tolist()})
                    await socket.receive_json()
                    times.append(1e3 * (time.perf_counter() - began))
                p = np.percentile(times, [50, 99, 100])
                print(f"| {name} | {p[0]:.1f} | {p[1]:.1f} | {p[2]:.1f} |")

    try:
        asyncio.run(run())
    finally:
        child.terminate()


ALL = {
    **{f"drags-{n}": partial(print_drags, way) for n, way in WAYS.items()},
    **{f"folds-{n}": partial(print_folds, way) for n, way in WAYS.items()},
    "least": print_least,
    "wrong": print_wrong,
    "settings": print_settings,
    "physics": print_physics,
    "saved": print_saved,
    "again": print_again,
    "server": print_server,
}

if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    with threadpool_limits(1):
        for name in sys.argv[1:] or ALL:
            psutil.cpu_percent()
            ALL[name]()
            print(f"\nThe whole PC was {psutil.cpu_percent():.0f}% busy meanwhile.")
