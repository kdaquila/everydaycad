"""Makes each failure of `trials.py single` as simple as it gets.

    uv run --project engine python experiments/fillets/shrink.py out.jsonl simple.jsonl

Leaves out what is on the part, as long as the same edge still fails with the same size.
"""

import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from itertools import combinations
from pathlib import Path
from random import Random
from typing import Any

from asking import Shape, attempt, stop
from looking import Look
from parts import mixed
from tables import FITS
from trials import HELPERS, as_app, blended, wait_for_memory

type Row = dict[str, Any]


def simplest(row: Row) -> Row | None:
    """The same edge on the plainest part where it fails, and why there."""
    at = next((it for it in FITS if not row["tries"][it]["by"]), None)
    if at is None:
        return None
    seed, kind = row["seed"], row["kind"]
    size = float(at) * row["most"]
    names, plain = mixed(seed)
    part, _ = blended(Random(seed), plain)
    look = Look(part)
    edge = look.edges[row["at"]]
    middle, long = edge.position_at(0.5), edge.length
    found: Row = {"names": names, "before": len(row["before"]), "run": row["run"]}

    def still(shape: Shape) -> Row | None:
        look = Look(shape)
        close = [it for it in look.sharp if look.edges[it].distance_to(middle) < 1e-4]
        if not close or abs(look.edges[close[0]].length - long) > 0.3 * long:
            return None
        run = look.run(close[0])
        if not run or run.most(kind) < size / 0.85:
            return None
        done, tried = as_app(kind, shape, [(size, [look.edges[close[0]]])])
        return None if done.is_done else {"run": run.told(), "tried": tried}

    about = {"seed": seed, "number": row["number"], "kind": kind, "at": at}
    options: list[tuple[int, ...]] = []
    for count in range(3, -1, -1):
        options += combinations(range(3), count)
    for blends in dict.fromkeys(((), tuple(range(len(row["before"]))))):
        for without in options:
            fewer, shape = mixed(seed, without)
            shape = again_blended(shape, [row["before"][it] for it in blends])
            if shape and (again := still(shape)):
                found = {"names": fewer, "before": len(blends), **again}
                return {**about, **found}
    return {**about, **found}


def again_blended(shape: Shape | None, before: list[Row]) -> Shape | None:
    """The earlier fillets and chamfers, on a part that has less on it."""
    for it in before:
        if shape is None:
            break
        look = Look(shape)
        edge = look.nearest(it["middle"])
        if edge.distance_to(it["middle"]) > 1e-4:
            return None
        shape = attempt(it["kind"], shape, [(it["size"], [edge])]).shape
    return shape


def _simplest(row: Row) -> Row | None:
    wait_for_memory()
    return simplest(row)


def main() -> None:
    source, out = map(Path, sys.argv[1:3])
    rows = [json.loads(it) for it in source.read_text(encoding="utf-8").splitlines()]
    known = out.read_text(encoding="utf-8").splitlines() if out.exists() else []
    done = {(it["seed"], it["number"]) for it in map(json.loads, known)}
    left = [
        row
        for row in rows
        if "tries" in row and (row["seed"], row["number"]) not in done
    ]
    with (
        out.open("a", encoding="utf-8", newline="\n") as file,
        ThreadPoolExecutor(HELPERS) as pool,
    ):
        for work in as_completed([pool.submit(_simplest, row) for row in left]):
            if simple := work.result():
                file.write(json.dumps(simple) + "\n")
                file.flush()
    stop()


if __name__ == "__main__":
    main()
