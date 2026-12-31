"""Turns what `trials.py` wrote into the tables of the findings.

python experiments/fillets/tables.py single out.jsonl
"""

import json
import sys
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable
from pathlib import Path
from statistics import median, quantiles
from typing import Any

type Row = dict[str, Any]

FITS = ("0.05", "0.2", "0.4", "0.6", "0.8")
"""Sizes that there is room for."""


def share(part: int, whole: int) -> str:
    return f"{part / whole:.1%} of {whole}" if whole else "none"


def group(rows: Iterable[Row], by: Callable[[Row], str]) -> dict[str, list[Row]]:
    found = defaultdict[str, list[Row]](list)
    for row in rows:
        found[by(row)].append(row)
    return dict(sorted(found.items()))


def ends(run: Row) -> str:
    """The harder one of its two ends."""
    if run["is_closed"]:
        return "a closed loop"
    words = []
    for end in run["ends"]:
        if end["sharp"] + end["smooth"] == 1:
            words.append("0 nothing else")
        elif end["smooth"]:
            words.append(f"4 a smooth seam ({min(end['sharp'], 4)} sharp)")
        elif end["sharp"] > 3:
            words.append("5 four or more edges")
        elif end["others"] == "same":
            words.append("1 three edges, all the same way")
        elif end["others"] == "mixed":
            words.append("2 three edges, one the other way")
        else:
            words.append("3 three edges, both others the other way")
    return max(words, default="?")


def line(name: str, rows: list[Row]) -> str:
    tries = [row["tries"][at] for row in rows for at in FITS]
    works = [it for it in tries if it["by"]]
    whole = [row for row in rows if all(row["tries"][at]["by"] for at in FITS)]
    poor = [it for it in works if it["poor"]]
    second = [it for it in works if it["by"] != "first"]
    return (
        f"{name:62} edges {len(rows):5}  all sizes {len(whole) / len(rows):6.1%}  "
        f"tries {len(tries):5}  work {len(works) / len(tries):6.1%}  "
        f"2nd way {len(second) / len(tries):5.1%}  "
        f"poor {len(poor) / max(1, len(works)):5.1%}"
    )


def single(rows: list[Row]) -> None:
    print("skipped", Counter(row["skipped"] for row in rows if "skipped" in row))
    rows = [row for row in rows if "tries" in row]
    for kind in ("fillet", "chamfer"):
        of_kind = [row for row in rows if row["kind"] == kind]
        print(f"\n===== {kind}")
        print(line("all", of_kind))
        cuts: dict[str, Callable[[Row], str]] = {
            "way": lambda it: "outer" if it["run"]["is_outer"] else "inner",
            "ends": lambda it: ends(it["run"]),
            "faces": lambda it: it["run"]["beside"],
            "edges in the run": lambda it: str(min(it["run"]["edges"], 5)),
            "blended before": lambda it: str(bool(it["before"])),
            "angle": lambda it: f"{it['run']['angle'] // 30 * 30:03.0f}",
            "what is in the way": lambda it: it["limit"],
            "a seam at the run": lambda it: str(it["run"]["has_seam"]),
        }
        for name, cut in cuts.items():
            print(f"-- {name}")
            for at, some in group(of_kind, cut).items():
                print(line("   " + at, some))
        print("-- size")
        for at in of_kind[0]["tries"]:
            tries = [row["tries"][at] for row in of_kind]
            works = [it for it in tries if it["by"]]
            poor = sum(it["poor"] for it in works)
            print(
                f"   {at:5} works {share(len(works), len(tries))}, "
                f"poor {share(poor, len(works))}"
            )
        failures(of_kind)


def failures(rows: list[Row]) -> None:
    failed = [
        (row, it) for row in rows for at in FITS if not (it := row["tries"][at])["by"]
    ]
    print("-- why, though there is room:", Counter(it["first"] for _, it in failed))
    told = [it["told"] for _, it in failed if it.get("told")]
    print(
        "   told:",
        Counter((it["at"], *sorted(set(it.get("status", [])))) for it in told),
    )
    helps = [it["helps"] for _, it in failed if "helps" in it]
    print(
        f"   less: {Counter(it.get('less') for it in helps)}  "
        f"chamfer instead: {sum(bool(it.get('chamfer')) for it in helps)}  "
        f"with those beside it: {_yes(helps, 'with those beside it')}"
    )
    gaps = [row for row in rows if _has_gap(row)]
    print(f"   a smaller size fails and a larger one works: {len(gaps)} edges")
    for name, some in (
        ("works", [row["tries"][at]["ms"] for row in rows for at in FITS
                   if row["tries"][at]["by"] == "first"]),
        ("fails", [it["ms"] for _, it in failed]),
    ):  # fmt: skip
        if len(some) > 1:
            high = quantiles(some, n=20)[-1]
            print(f"   ms if it {name}: {median(some)}, one in 20 over {high:.0f}")


def _yes(rows: list[Row], what: str) -> str:
    some = [row[what] for row in rows if what in row]
    return f"{sum(some)} of {len(some)}"


def _has_gap(row: Row) -> bool:
    works = [bool(row["tries"][at]["by"]) for at in FITS]
    return any(not a and any(works[at:]) for at, a in enumerate(works))


def result(row: Row) -> str:
    if row.get("why", row.get("first")) and not row.get("by"):
        return "fails"
    return "poor" if row["poor"] else "clean"


def several(rows: list[Row]) -> None:
    rows = [row for row in rows if "orders" in row]
    print(len(rows), "sets")

    def way(row: Row) -> str:
        outer = sum(run["is_outer"] for run in row["runs"])
        inner = len(row["runs"]) - outer
        return f"{row['kind']} {row['way']}: {outer} outer, {inner} inner"

    for cut in (lambda it: it["kind"], lambda it: f"{it['kind']} {it['way']}", way):
        print()
        for name, some in group(rows, cut).items():
            once = Counter(result(row["at once"]) for row in some)
            turns = Counter(result(it) for row in some for it in row["orders"].values())
            best = Counter(
                min(
                    (result(it) for it in row["orders"].values()),
                    key=("clean", "poor", "fails").index,
                )
                for row in some
            )
            print(f"{name:52} {len(some):4}  at once {_told(once)}")
            print(f"{'':58} any order {_told(turns)}")
            print(f"{'':58} best order {_told(best)}")
    for name, some in group(rows, lambda it: it["kind"]).items():
        pairs = Counter(
            (result(row["at once"]), result(it))
            for row in some
            for it in row["orders"].values()
        )
        print(f"\n{name}, at once and in turn:", dict(pairs))
        turns = [it for row in some for it in row["orders"].values()]
        print("   why not in turn:", Counter(it["why"] for it in turns if it["why"]))
        once = [row["at once"] for row in some if not row["at once"]["by"]]
        print("   why not at once:", Counter(it["first"] for it in once))


def rims(rows: list[Row]) -> None:
    for name, some in group(rows, lambda it: it["shape"]).items():
        print(name)
        _sizes([row for row in some if "tries" in row])


def tops(rows: list[Row]) -> None:
    rows = [row for row in rows if "ratio" in row]
    print(len({row["seed"] for row in rows}), "parts")
    for name, some in group(rows, lambda it: it["way"]).items():
        print(f"{name:45} {len(some):5}  {_told(Counter(map(result, some)))}")
        for ratio, few in group(some, lambda it: f"{it['ratio']:3}").items():
            told = _told(Counter(map(result, few)))
            print(f"     top is {ratio} of the upright {len(few):17}  {told}")
    print("part")
    for name, some in group(rows, lambda it: it["part"]).items():
        print(f"{name:45} {len(some):5}  {_told(Counter(map(result, some)))}")


def angles(rows: list[Row]) -> None:
    rows = [row for row in rows if "angle" in row]
    for angle, some in group(rows, lambda it: f"{it['angle']:03}").items():
        print(angle, Counter(row["skipped"] for row in some if "skipped" in row))
        _sizes([row for row in some if "tries" in row])


def tips(rows: list[Row]) -> None:
    rows = [row for row in rows if "count" in row]
    for count, some in group(rows, lambda it: str(it["count"])).items():
        print(count, "edges at the tip")
        _sizes([row for row in some if "tries" in row])
        both = [row for row in some if "together" in row]
        for much, few in group(both, lambda it: str(it["together"])).items():
            told = _told(Counter(result(it["row"]) for it in few))
            print(f"   {much} together: {len(few)}  {told}")


def _sizes(rows: list[Row]) -> None:
    for at in rows[0]["tries"] if rows else ():
        told = _told(Counter(result(row["tries"][at]) for row in rows))
        print(f"   {at:5} {len(rows):4}  {told}")


def _told(found: Counter[str]) -> str:
    whole = sum(found.values())
    return "  ".join(
        f"{it} {found[it] / whole:6.1%}" for it in ("clean", "poor", "fails")
    )


def main() -> None:
    what, path = sys.argv[1:3]
    lines = Path(path).read_text(encoding="utf-8").splitlines()
    tables = {
        "single": single,
        "several": several,
        "tops": tops,
        "angles": angles,
        "tips": tips,
        "rims": rims,
    }
    tables[what]([json.loads(it) for it in lines])


if __name__ == "__main__":
    main()
