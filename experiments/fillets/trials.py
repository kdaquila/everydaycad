"""Tries fillets and chamfers on random parts. See `README.md`.

    uv run --project engine python experiments/fillets/trials.py single 0 200 out.jsonl

Each line of the file is one trial, written as soon as it is done. A trial with the same
seed is always the same, and those already in the file are left out.
"""

import json
import sys
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor, as_completed
from itertools import permutations, product
from pathlib import Path
from random import Random
from time import monotonic, sleep
from typing import Any

import psutil
from asking import Found, Groups, Shape, attempt, is_sound, rest, stop
from build123d import Box, Cone, Cylinder, Pos, Rot
from looking import Look, Run, picked_apart
from parts import BASES, DOWN, FAR, mixed, pyramid, uneven_tip, wedge

from everydaycad.blend import CERTAIN, MAYBE_OTHERWISE

PARTS_OF_MOST = (0.05, 0.2, 0.4, 0.6, 0.8, 0.95, 1.05, 1.3)
"""Sizes to try, as parts of what the geometry should allow."""
LITTLE_LESS = (0.99, 0.95, 0.9, 0.75, 0.5, 0.25, 0.1)
ENOUGH, SCARCE = 3e9, 2e9  # bytes of free memory
MOST = 200  # mm
HELPERS = 2

type Row = dict[str, Any]


def as_app(
    kind: str, shape: Shape, groups: Groups, thought: float = 0
) -> tuple[Found, Row]:
    """What the app would come to: the first way, and if that fails the other ones.

    `thought` is about how much volume should go away."""
    first = attempt(kind, shape, groups)
    row: Row = {"first": first.why, "ms": round(first.ms)}
    if first.is_done:
        return first, row | {"by": "first", **quality(first, thought)}
    row["told"] = first.more.get("told")
    for by in ("soft", "otherwise"):
        if by == "soft" and (
            not first.more.get("soft") or first.why in CERTAIN - {"smooth"}
        ):
            continue
        if by == "otherwise" and first.why not in MAYBE_OTHERWISE:
            continue
        other = attempt(kind, shape, groups, **{f"is_{by}": True})
        row["ms"] += round(other.ms)
        if other.is_done:
            return other, row | {"by": by, **quality(other, thought)}
    return first, row | {"by": None}


def quality(found: Found, thought: float) -> Row:
    more = found.more
    gone = more["was"] - more["is"]
    return {
        "poor": bool(more["slivers"] or more["steps"]),
        "slivers": more["slivers"][:4],
        "steps": more["steps"][:4],
        "volume": round(gone / thought, 3) if thought else None,
    }


# One run of edges, in many sizes


def single(seed: int) -> Iterator[Row]:
    random = Random(seed)
    name, part = mixed(seed)
    part, before = blended(random, part)
    if not is_sound(part):
        yield {"seed": seed, "skipped": "broken before"}
        return
    look = Look(part)
    for number, at in enumerate(random.sample(look.sharp, min(2, len(look.sharp)))):
        kind = "fillet" if random.random() < 0.75 else "chamfer"
        yield {
            "seed": seed,
            "number": number,
            "part": name,
            "before": before,
            "kind": kind,
            **sizes(kind, look, at),
        }


def blended(random: Random, part: Shape) -> tuple[Shape, list[Row]]:
    """Some parts have fillets or chamfers from steps before."""
    done: list[Row] = []
    for _ in range(random.choice((0, 0, 1, 2))):
        look = Look(part)
        if not look.sharp:
            break
        run = look.run(random.choice(look.sharp))
        kind = "fillet" if random.random() < 0.8 else "chamfer"
        if not run or not 0.05 < run.most(kind) < MOST:
            continue
        size = round(run.most(kind) * random.uniform(0.05, 0.5), 2)
        middle = look.edges[run.edges[0]].position_at(0.5)
        if size:
            found = attempt(kind, part, [(size, [look.edges[run.edges[0]]])])
            if found.shape and len(found.shape.solids()) == 1:
                part = found.shape
                done.append({"kind": kind, "size": size, "middle": tuple(middle)})
    return part, done


def sizes(kind: str, look: Look, at: int) -> Row:
    run = look.run(at)
    if not run:
        return {"skipped": "nothing to round"}
    most = run.most(kind)
    row: Row = {"at": at, "run": run.told(), "most": round(most, 4)}
    row["limit"] = run.limit(kind)
    if not 0.1 < most < MOST:
        return row | {"skipped": "no limit" if most > 1 else "no room"}
    edge = look.edges[at]
    tries: dict[str, Row] = {}
    for part in PARTS_OF_MOST:
        found, tried = as_app(
            kind, look.shape, [(part * most, [edge])], run.takes(kind, part * most)
        )
        tries[str(part)] = tried
        if not found.is_done and part <= 0.8 and found.why != "smooth":
            tried["helps"] = remedies(kind, look, at, part * most)
    return row | {"tries": tries, "largest": largest(kind, look, at, most, tries)}


def largest(
    kind: str, look: Look, at: int, most: float, tries: dict[str, Row]
) -> float | None:
    """The largest size that works, as a part of `most`, to about 2%.

    It goes up from the largest of the tries that worked until one fails, and then in
    between. A larger one could still work after that."""
    low = max((float(it) for it, row in tries.items() if row["by"]), default=None)
    if low is None:
        return None

    def works(part: float) -> bool:
        return as_app(kind, look.shape, [(part * most, [look.edges[at]])])[0].is_done

    high = min((it for it in PARTS_OF_MOST if it > low), default=None)
    while high is None:
        if works(low * 1.5):
            low *= 1.5
            if low > 20:
                return round(low, 3)
        else:
            high = low * 1.5
    while high > 1.02 * low:
        middle = (low + high) / 2
        if works(middle):
            low = middle
        else:
            high = middle
    return round(low, 3)


def remedies(kind: str, look: Look, at: int, size: float) -> Row:
    edge = look.edges[at]
    row: Row = {}
    for less in LITTLE_LESS:
        found, _ = as_app(kind, look.shape, [(size * less, [edge])])
        if found.is_done:
            row["less"] = less
            break
    if kind == "fillet":
        row["chamfer"] = as_app("chamfer", look.shape, [(size, [edge])])[0].is_done
    beside = [look.edges[it] for it in look.beside(at)]
    if beside:
        found, _ = as_app(kind, look.shape, [(size, [edge, *beside])])
        row["with those beside it"] = found.is_done
    return row


# Several runs that meet, in one step or in several


def several(seed: int) -> Iterator[Row]:
    random = Random(seed)
    name, part = mixed(seed)
    look = Look(part)
    if not look.sharp or not is_sound(part):
        return
    way = random.choice(("corner", "corner", "two at a corner", "around a face"))
    if way == "around a face":
        face = random.randrange(len(look.faces))
        picks = [at for at in look.sharp if face in look.around[at]]
    else:
        corner = random.randrange(len(look.corners))
        picks = [at for at in look.at_corner[corner] if look.is_sharp(at)]
        if way == "two at a corner":
            picks = random.sample(picks, min(2, len(picks)))
    runs = picked_apart(look, picks)
    if not 2 <= len(runs) <= 4:
        return
    kind = "fillet" if random.random() < 0.8 else "chamfer"
    most = min(run.most(kind) for run in runs)
    if not 0.05 < most < MOST:
        return
    is_even = random.random() < 0.6
    # Half of what is there, as those on both sides of a face share it.
    given = [
        random.uniform(0.05, 0.4) * most if number == 0 or not is_even else 0.0
        for number in range(len(runs))
    ]
    if is_even:
        given = [given[0]] * len(runs)
    row: Row = {
        "seed": seed,
        "part": name,
        "way": way,
        "kind": kind,
        "is_even": is_even,
        "sizes": [round(it, 4) for it in given],
        "most": round(most, 4),
        "runs": [run.told() for run in runs],
    }
    edges = [look.edges[run.edges[0]] for run in runs]
    groups = [(size, [edge]) for size, edge in zip(given, edges, strict=True)]
    if is_even:
        groups = [(given[0], edges)]
    thought = sum(it.takes(kind, size) for it, size in zip(runs, given, strict=True))
    _, row["at once"] = as_app(kind, part, groups, thought)
    row["orders"] = {}
    orders = list(permutations(range(len(runs))))
    for order in orders if len(orders) <= 6 else random.sample(orders, 6):
        row["orders"]["".join(map(str, order))] = in_turn(
            kind, part, runs, given, order
        )
    yield row


def in_turn(
    kind: str,
    part: Shape,
    runs: list[Run],
    given: list[float],
    order: tuple[int, ...],
) -> Row:
    """Each as a step of its own, on what the one before left of it."""
    first = Look(part)
    middles = [first.edges[run.edges[0]].position_at(0.5) for run in runs]
    ms, poor, shape = 0, False, part
    for place, number in enumerate(order):
        look = Look(shape)
        close = [(look.edges[at].distance_to(middles[number]), at) for at in look.sharp]
        away, at = min(close, default=(1.0, 0))
        if away > 1e-4:
            # An earlier one ran on along it.
            if place:
                continue
            return {"why": "lost", "step": place, "ms": ms}
        found, row = as_app(kind, shape, [(given[number], [look.edges[at]])])
        ms += row["ms"]
        if not found.shape:
            return {"why": found.why, "step": place, "ms": ms, "told": row.get("told")}
        shape = found.shape
        # What counts is the last shape, but a later step can hide what was poor.
        poor |= row["poor"]
    return {"why": None, "poor": poor, "ms": ms}


# One question each


def angles(seed: int) -> Iterator[Row]:
    random = Random(seed)
    for angle in (
        10,
        20,
        30,
        45,
        60,
        90,
        120,
        135,
        150,
        160,
        165,
        170,
        172,
        174,
        176,
        178,
    ):
        for turned in (angle, 360 - angle):
            if turned > 340:
                continue
            part, place = wedge(random, turned)
            yield {"seed": seed, "angle": turned, **at_place(part, place)}


def tips(seed: int) -> Iterator[Row]:
    random = Random(seed)
    for count, is_even in product((3, 4, 5, 6, 8), (True, False)):
        made = pyramid(random, count) if is_even else uneven_tip(random, count)
        if not made or not is_sound(made[0]):
            continue
        part, place = made
        about = {"seed": seed, "count": count, "is_even": is_even}
        look = Look(part)
        yield {**about, **at_place(part, place)}
        size = 0.1 * min(run.most("fillet") for run in picked_apart(look, look.sharp))
        tip = max(range(len(look.corners)), key=lambda at: look.corners[at].Z)
        edges = [look.edges[at] for at in look.at_corner[tip]]
        for much in (2, len(edges)):
            _, row = as_app("fillet", part, [(size, edges[:much])])
            yield {**about, "together": much, "row": row}


def feet(seed: int) -> Iterator[Row]:
    """A block on a plate: two edges of its foot and the upright one between them."""
    random = Random(seed)
    long, wide, high = (random.uniform(12, 30) for _ in range(3))
    plate = Pos(0, 0, -10) * Box(80, 80, 10, align=DOWN)
    part = (plate + Box(long, wide, high, align=DOWN)).solid()
    x, y = random.choice((1, -1)) * long / 2, random.choice((1, -1)) * wide / 2
    places = {"one": (x, 0, 0), "other": (0, y, 0), "upright": (x, y, high * 0.6)}
    foot, upright = random.uniform(0.3, 4), random.uniform(0.3, 4)
    for ways in (("one", "other"), ("other", "one")):
        one, other = ways
        for way, steps in {
            "one foot edge, upright": [[one], ["upright"]],
            "one foot edge, then the other two": [[one], [other, "upright"]],
            "one foot edge and the upright one at once": [[one, "upright"]],
            "upright, one foot edge": [["upright"], [one]],
            "both foot edges, upright": [[one, other], ["upright"]],
            "upright, both foot edges": [["upright"], [one, other]],
            "all at once": [[one, other, "upright"]],
        }.items():
            shape, row, poor = part, {}, False
            for step in steps:
                look = Look(shape)
                by_size: dict[float, list[Any]] = {}
                for name in step:
                    size = upright if name == "upright" else foot
                    by_size.setdefault(size, []).append(look.nearest(places[name]))
                groups = [*by_size.items()]
                found, row = as_app("fillet", shape, groups)
                if not found.shape:
                    row["chamfer"] = as_app("chamfer", shape, groups)[0].is_done
                    break
                shape = found.shape
                poor |= row["poor"]
            row |= {"seed": seed, "way": way, "sizes": [foot, upright]}
            yield row | {"poor": poor}


def times(seed: int) -> Iterator[Row]:
    """How long it takes to look at a part, to try a size and to find the largest."""
    _, part = mixed(seed)
    start = monotonic()
    look = Look(part)
    run = look.run(look.sharp[0]) if look.sharp else None
    row: Row = {"seed": seed, "look": round((monotonic() - start) * 1000)}
    if not run or not 0.1 < run.ball < MOST:
        return
    edge = look.edges[run.edges[0]]
    row["one"] = attempt("fillet", part, [(0.3 * run.ball, [edge])]).ms
    low, high, row["halving"] = 0.0, 1.3 * run.ball, 0.0
    for _ in range(7):
        size = (low + high) / 2
        found = attempt("fillet", part, [(size, [edge])])
        row["halving"] += found.ms
        low, high = (size, high) if found.is_done else (low, size)
    yield row


def rims(seed: int) -> Iterator[Row]:
    """The rim of a round part, where a hole breaks through it."""
    random = Random(seed)
    radius, high = random.uniform(8, 25), random.uniform(5, 30)
    drill = random.uniform(0.1, 0.4) * radius
    off = radius + drill * random.uniform(-0.8, 0.8)
    turn = random.choice((0, random.uniform(0, 360)))
    for shape in ("cylinder", "cone"):
        if shape == "cylinder":
            base = Cylinder(radius, high, align=DOWN)
        else:
            base = Cone(radius, radius * random.uniform(0.4, 1.6), high, align=DOWN)
        part = Rot(0, 0, turn) * base
        part = part - Pos(off, 0, 0) * Cylinder(drill, 4 * FAR)
        seam = "in the hole" if turn == 0 else "elsewhere"
        for kind in ("fillet", "chamfer"):
            yield {
                "seed": seed,
                "shape": f"{kind} on a {shape}, seam {seam}",
                **at_place(part.solid(), (-radius, 0, 0), kind),
            }


def tops(seed: int) -> Iterator[Row]:
    """The upright edges and all those around the top, in one step or in several."""
    random = Random(seed)
    names = ("plate", "prism", "taper", "blade", "flat rod", "wavy", "bracket")
    name = random.choice(names)
    part = BASES[name][1](random)
    look = Look(part)
    high = max(corner.Z for corner in look.corners)

    def heights(at: int) -> list[float]:
        return [look.edges[at].position_at(along).Z for along in (0, 0.5, 1)]

    top = [at for at in look.sharp if min(heights(at)) > high - 1e-6]
    up = [
        at
        for at in look.sharp
        if max(heights(at)) > high - 1e-6 and min(heights(at)) < high - 1e-6
    ]
    runs = picked_apart(look, up + top)
    most = min(run.most("fillet") for run in runs)
    size = round(random.uniform(0.05, 0.4) * most, 2)
    if not up or size < 0.05:
        return
    first = random.sample(top, random.randrange(1, len(top)))
    rest = [at for at in top if at not in first]
    ways = {
        "all at once": [up + top],
        "upright, then top": [up, top],
        "top, then upright": [top, up],
        "upright and part of the top, then the rest": [up + first, rest],
        "upright, part of the top, the rest": [up, first, rest],
    }
    for ratio in (0.5, 0.9, 1.0, 1.1, 2.0):
        given = {**dict.fromkeys(up, size), **dict.fromkeys(top, size * ratio)}
        for way, steps in ways.items():
            row = step_by_step("fillet", part, steps, given)
            yield {
                "seed": seed,
                "part": name,
                "size": size,
                "most": round(most, 3),
                "ratio": ratio,
                "way": way,
                **row,
            }


def step_by_step(
    kind: str, part: Shape, steps: list[list[int]], given: dict[int, float]
) -> Row:
    """The edges are those of the part, wherever they are after the steps before."""
    first = Look(part)
    shape, ms = part, 0
    slivers: list[float] = []
    offs: list[float] = []
    for number, step in enumerate(steps):
        look = Look(shape)
        sizes: dict[float, list[Any]] = {}
        for at in step:
            middle = first.edges[at].position_at(0.5)
            for it in look.sharp:
                if look.edges[it].distance_to(middle) < 1e-4:
                    sizes.setdefault(given[at], []).append(look.edges[it])
                    break
        if not sizes:  # An earlier step ran on along it.
            continue
        found, row = as_app(kind, shape, [*sizes.items()])
        ms += row["ms"]
        if not found.shape:
            return {
                "why": found.why,
                "step": number,
                "ms": ms,
                "told": row.get("told"),
            }
        shape = found.shape
        slivers += row["slivers"]
        offs += row["steps"]
    return {
        "why": None,
        "poor": bool(slivers or offs),
        "slivers": slivers,
        "steps": offs,
        "ms": ms,
    }


def at_place(
    part: Shape, place: tuple[float, float, float], kind: str = "fillet"
) -> Row:
    look = Look(part)
    edge = look.nearest(place)
    if edge.distance_to(place) > 1e-4:
        return {"skipped": "smooth there"}
    return sizes(kind, look, look.place(edge))


KINDS = {
    "single": single,
    "several": several,
    "angles": angles,
    "tips": tips,
    "tops": tops,
    "feet": feet,
    "rims": rims,
    "times": times,
}


def wait_for_memory() -> None:
    while psutil.virtual_memory().available < SCARCE:
        rest()
        while psutil.virtual_memory().available < ENOUGH:
            sleep(10)


def rows_of(what: str, seed: int) -> list[Row]:
    wait_for_memory()
    try:
        rows = [*KINDS[what](seed)]
    except Exception as error:  # A part that can't even be looked at
        rows = [{"seed": seed, "skipped": f"{type(error).__name__}: {error}"}]
    return rows or [{"seed": seed, "skipped": "no such edges"}]


def main() -> None:
    what, first, count, out = sys.argv[1:5]
    path = Path(out)
    done = set()
    if path.exists():
        done = {json.loads(line)["seed"] for line in path.open(encoding="utf-8")}
    seeds = [it for it in range(int(first), int(first) + int(count)) if it not in done]
    start = monotonic()
    with (
        path.open("a", encoding="utf-8", newline="\n") as file,
        ThreadPoolExecutor(1 if what == "times" else HELPERS) as pool,
    ):
        for found in as_completed([pool.submit(rows_of, what, it) for it in seeds]):
            for row in found.result():
                file.write(json.dumps(row) + "\n")
            file.flush()
    stop()
    print(f"{what}: {monotonic() - start:.0f} s")


if __name__ == "__main__":
    main()
