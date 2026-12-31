"""Times how long the page waits after a change, on files with many parts or steps.

Run it with `uv run python tests/rebuild_speed.py`, from the `engine` folder. Add a word
such as `rails` for one file only. It isn't a test, as times differ from one computer to
the next. The results are in `docs/engine-findings.md`.
"""

import statistics
import sys
import time
from collections import defaultdict
from collections.abc import Callable, Iterable

import everydaycad as ecad
from everydaycad import drawing, format, rebuild, worker

TIMES = 3


def rails(count: int) -> bytes:
    """Copies of a simple rail: a bar with two holes."""
    return _join(map(_rail, range(count)))


def _rail(number: int) -> ecad.Model:
    model = ecad.new("Rails")
    model.set_variable("hole", 4)
    model.set_variable(f"length_{number}", 100)
    rail = model.add_part(f"Rail {number}")
    bar = rail.add_sketch(f"Bar {number}")
    bar.rectangle(f"length_{number}", 10, at=(0, 20 * number))
    top = rail.extrude(bar, 5, name=f"Rail {number}").top
    holes = rail.add_sketch(f"Holes {number}", on=top)
    holes.circle("hole", at=(10, 20 * number + 5))
    holes.circle("hole", at=(60, 20 * number + 5))
    rail.cut(holes, name=f"Drill {number}")
    return model


def notes(count: int) -> bytes:
    """Parts with 24 steps each."""
    return _join(_studs(f"Note {n}", 11, 40 * n, f"height_{n}") for n in range(count))


def long_part(studs: int) -> bytes:
    return _join([_studs("Long", studs, 0, "height")])


def pegs_and_holes(count: int) -> bytes:
    """A plate with that many pegs and holes, each on its top in a sketch of its own."""
    model = ecad.new("Pegs")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(300, 200)
    top = part.extrude(outline, 10, name="Plate").top
    for number in range(count):
        spot = part.add_sketch(f"Spot {number}", on=top)
        spot.circle(6, at=(15 + 18 * (number % 15), 15 + 18 * (number // 15)))
        if number % 2:
            part.cut(spot, name=f"Hole {number}")
        else:
            part.extrude(spot, 5, name=f"Peg {number}")
    return format.to_text(model.file).encode()


def rounded_notes(count: int) -> bytes:
    """The same parts, each with its four corners rounded at the end."""
    return _join(
        _studs(f"Note {n}", 11, 40 * n, f"height_{n}", corners=True)
        for n in range(count)
    )


def rounded_long_part(studs: int) -> bytes:
    """The same part, with its corners and the tops of all its studs rounded."""
    return _join([_studs("Long", studs, 0, "height", corners=True, tops=True)])


def _studs(
    name: str,
    studs: int,
    y: float,
    size: str,
    *,
    corners: bool = False,
    tops: bool = False,
) -> ecad.Model:
    """A bar with studs and holes along it, each in a step of its own."""
    model = ecad.new("Studs")
    model.set_variable(size, 5)
    part = model.add_part(name)
    bar = part.add_sketch(f"{name} bar")
    bar.rectangle(10 * studs + 10, 30, at=(0, y))
    body = part.extrude(bar, 5, name=f"{name} body")
    top = body.top
    rims: list[str] = []
    for number in range(studs):
        spot = part.add_sketch(f"{name} spot {number}", on=top if number % 2 else "XY")
        spot.circle(6, at=(10 * number + 10, y + (8 if number % 2 else 22)))
        if number % 2:
            part.cut(spot, name=f"{name} hole {number}")
        else:
            stud = part.extrude(
                spot, f"{size} + {number % 5 + 1}", name=f"{name} stud {number}"
            )
            rims.append(f"{stud.side('o1')} & {stud.top}")
    if corners:
        part.fillet([f"{body.id}/p{n}" for n in range(1, 5)], 3, name=f"{name} corners")
    if tops:
        part.fillet(rims, 1, name=f"{name} tops")
    return model


def _join(models: Iterable[ecad.Model]) -> bytes:
    """One file with the parts of all. The API takes long to add many to one model."""
    first, *others = [model.file for model in models]
    [document] = first.documents
    for file in others:
        [other] = file.documents
        document.parts += other.parts
        document.steps += other.steps
        known = {variable.name for variable in first.variables}
        first.variables += [it for it in file.variables if it.name not in known]
    return format.to_text(first).encode()


def change(data: bytes, name: str, value: float) -> bytes:
    file, _ = format.parse(data)
    [variable] = [each for each in file.variables if each.name == name]
    variable.value = value
    return format.to_text(file).encode()


def change_step(data: bytes, number: int, value: float) -> bytes:
    """Change the distance of one extrude, counting from the last if below 0."""
    file, _ = format.parse(data)
    steps = [
        step
        for step in file.documents[0].steps
        if step.kind == "extrude" and step.extent.kind == "distance"
    ]
    steps[number].extent.distance = value  # pyrefly: ignore[missing-attribute]
    return format.to_text(file).encode()


class Clock:
    """Adds up the time that some functions take."""

    def __init__(self) -> None:
        self.spent = defaultdict[str, float](float)

    def watch(self, module: object, name: str, label: str) -> None:
        real: Callable[..., object] = getattr(module, name)

        def timed(*args: object, **kwargs: object) -> object:
            started = time.perf_counter()
            try:
                return real(*args, **kwargs)
            finally:
                self.spent[label] += time.perf_counter() - started

        setattr(module, name, timed)


class NoPipe:
    def send(self, obj: object, /) -> None: ...
    def recv(self) -> None: ...
    def poll(self, timeout: float, /) -> bool:
        return False


def main() -> None:
    clock = Clock()
    clock.watch(worker, "parse", "read")
    clock.watch(rebuild, "check", "check")
    clock.watch(rebuild, "rebuild", "build")
    clock.watch(rebuild, "solve", "(solve)")
    clock.watch(drawing, "draw", "draw")
    clock.watch(worker, "pack", "pack")

    files: dict[str, tuple[bytes, tuple[Callable[..., bytes], str | int, float]]] = {
        "190 rails, one changed": (
            rails(190),
            (change, "length_95", 100),
        ),
        "88 notes of 24 steps, one changed": (
            notes(88),
            (change, "height_44", 5),
        ),
        "one part of 162 steps, near the end": (
            long_part(80),
            (change_step, -2, 8),
        ),
        "one part of 162 steps, in the middle": (
            long_part(80),
            (change_step, 20, 8),
        ),
        "one part of 162 steps, near the start": (
            long_part(80),
            (change_step, 1, 8),
        ),
        "one plate of 302 steps, the first": (
            pegs_and_holes(150),
            (change_step, 0, 10),
        ),
        "88 rounded notes, one changed": (
            rounded_notes(88),
            (change, "height_44", 5),
        ),
        "one rounded part of 164 steps, near the end": (
            rounded_long_part(80),
            (change_step, -2, 8),
        ),
    }
    for title, (data, (edit, which, start)) in files.items():
        if not all(word in title for word in sys.argv[1:]):
            continue
        desk = worker._Desk(NoPipe())
        print(f"\n{title}", flush=True)
        runs = (
            [data]
            + [edit(data, which, start + 0.25 * (n + 1)) for n in range(TIMES)]
            + [data]
        )
        rows: list[tuple[float, dict[str, float]]] = []
        size = 0
        for number, each in enumerate(runs):
            clock.spent.clear()
            started = time.perf_counter()
            built = desk._build(worker.Build("a", str(number), each))
            rows.append((time.perf_counter() - started, dict(clock.spent)))
            size = len(built.message)
        first, *middle, last = rows
        middle.sort(key=lambda row: row[0])
        for what, (total, spent) in (
            ("first", first),
            ("change", middle[len(middle) // 2]),
            ("undo", last),
        ):
            print(
                f"  {what:7}{total * 1000:7.0f} ms  "
                + ", ".join(f"{k} {v * 1000:.0f}" for k, v in spent.items())
            )
        spread = [row[0] * 1000 for row in middle]
        print(
            f"  changes from {min(spread):.0f} to {max(spread):.0f} ms, "
            f"{statistics.median(spread):.0f} typical, "
            f"message {size / 1e6:.1f} MB"
        )


if __name__ == "__main__":
    main()
