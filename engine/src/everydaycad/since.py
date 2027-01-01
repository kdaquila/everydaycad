"""Since which release each part of the file format is there.

A file that uses something newer than the first release says in `needs` which release
can open it. That is worked out here on every save, from what is in the file. So an
older EverydayCAD can say that it is too old, and not that the file is wrong.

`since.json` has every part of the format with its release. `npm run generate` adds what
is new, and a test fails if something is missing there. docs/file-format.md says what to
do after changing the format.
"""

import json
import re
import sys
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from itertools import chain
from pathlib import Path
from types import NoneType, UnionType
from typing import (
    Annotated,
    Any,
    Literal,
    TypeAliasType,
    Union,
    get_args,
    get_origin,
)

from pydantic import BaseModel
from pydantic.fields import FieldInfo

from everydaycad import format_types
from everydaycad.format_types import EcadFile, Sketch

KEPT = Path(__file__).with_name("since.json")
FIRST = "0.1"
"""Files that need no more than this don't say what they need."""


def _ties_sketches(file: EcadFile) -> bool:
    """Whether a sketch is tied to a point or line of another one."""
    from everydaycad.format import goes_outside

    return any(
        name.partition("/")[0] in sketches
        for document in file.documents
        if (sketches := {it.id for it in document.steps if isinstance(it, Sketch)})
        for sketch in document.steps
        if isinstance(sketch, Sketch)
        for rule in (*sketch.constraints, *sketch.dimensions)
        for name in goes_outside(rule)
    )


def _has_fractions(file: EcadFile) -> bool:
    """Whether a size is a fraction with a unit, such as 3/4 in, or 1 1/2."""
    from everydaycad import format
    from everydaycad.formulas import FRACTION

    return any(
        key in format.SIZES and re.search(FRACTION, text)
        for _, key, text in format.strings(file.model_dump(warnings=False))
    )


def _says_where_an_edge_goes(file: EcadFile) -> bool:
    """Whether a name says where an edge starts and ends: see `told.py`."""
    from everydaycad import format
    from everydaycad.told import read

    return any(
        key in format.GEOMETRY and read(text)
        for _, key, text in format.strings(file.model_dump(warnings=False))
    )


def _says_a_side(file: EcadFile) -> bool:
    """Whether something is tied to a side line: see `sides.py`."""
    from everydaycad import format
    from everydaycad.told import read_side

    return any(
        key in format.GEOMETRY and read_side(text)
        for _, key, text in format.strings(file.model_dump(warnings=False))
    )


def _says_a_quarter(file: EcadFile) -> bool:
    """Whether part of a tilted circle is projected: see `quarters.py`."""
    from everydaycad import format
    from everydaycad.told import read_quarter

    return any(
        key in format.GEOMETRY and read_quarter(text)
        for _, key, text in format.strings(file.model_dump(warnings=False))
    )


def _ties_to_new_things(file: EcadFile) -> bool:
    """Whether a sketch is tied to a corner, or to a plane, axis, point or UCS."""
    from everydaycad.format import CALLED, goes_outside, is_corner

    return any(
        is_corner(name) or name.rpartition("/")[2] in CALLED
        for document in file.documents
        for sketch in document.steps
        if isinstance(sketch, Sketch)
        for rule in (*sketch.constraints, *sketch.dimensions)
        for name in goes_outside(rule)
    )


BY_HAND: dict[str, Callable[[EcadFile], bool]] = {
    "formula: fractions with a unit": _has_fractions,
    "names: a corner, plane, axis, point or UCS, in a constraint or dimension": (
        _ties_to_new_things
    ),
    "names: an edge by where it starts and ends": _says_where_an_edge_goes,
    "names: a quarter of a tilted circle": _says_a_quarter,
    "names: the side of a round face": _says_a_side,
    "names: something in another sketch, in a constraint or dimension": _ties_sketches,
}
"""What can't be seen from which fields and kinds a file has, such as a limit that went
up, or a new function for formulas. Each says whether a file uses it."""

LIMITS = ("pattern", "min_length", "max_length", "gt", "ge", "lt", "le")

type Facts = Mapping[str, str]
"""Each part of the format, and its release. One with a colon is a rule, such as a
limit. All others are what `used_in` finds."""


def _load() -> tuple[str, Facts]:
    kept = json.loads(KEPT.read_bytes())
    return kept["next"], kept["since"]


NEXT, SINCE = _load()
"""The release that is being worked on, and what is in `since.json`."""

PLAIN = {str: "text", float: "number", int: "whole number", bool: "true or false"}


def order(release: str) -> tuple[int, ...]:
    """For comparing. 0.2 and 0.2.0 are the same."""
    numbers = [int(number) for number in release.split(".")]
    while numbers and not numbers[-1]:
        numbers.pop()
    return tuple(numbers)


def newest(since: Facts | None = None) -> str:
    """The last release that added something this EverydayCAD knows."""
    return max({FIRST, *(SINCE if since is None else since).values()}, key=order)


# What a file uses


def needed_by(file: EcadFile, since: Facts | None = None) -> str | None:
    """The oldest release that can open this, or None if every release can."""
    since = SINCE if since is None else since
    releases = {it for it in set(since.values()) if order(it) > order(FIRST)}
    # This runs on every save, and nearly all of it is from the first release.
    newer = releases and {fact for fact in since if since[fact] in releases}
    if not newer:
        return None
    by_hand = (fact for fact in newer & BY_HAND.keys() if BY_HAND[fact](file))
    latest = order(newest(since))
    needed = None
    for fact in chain(used_in(file, since), by_hand):
        if fact in newer and (not needed or order(since[fact]) > order(needed)):
            needed = since[fact]
            if order(needed) == latest:
                break  # Nothing else in the file can change that.
    return needed


def used_in(thing: BaseModel, since: Facts) -> Iterator[str]:
    """Every field, kind and word in it, by the names in `since.json`."""
    model = type(thing)
    for name, field in model.model_fields.items():
        value = getattr(thing, name)
        if not field.is_required() and value == field.default:
            continue  # It isn't written then.
        yield f"{model.__name__}.{name}"
        yield from _used(value, f"{model.__name__}.{name}", "", since)


def _used(value: object, field: str, inside: str, since: Facts) -> Iterator[str]:
    if isinstance(value, BaseModel):
        yield f"{field} > {inside}{type(value).__name__}"
        yield from used_in(value, since)
    elif isinstance(value, Sequence) and not isinstance(value, str):
        inside += "list of " if isinstance(value, list) else f"{len(value)} of "
        yield f"{field} > {inside}".removesuffix(" of ")
        for each in value:
            yield from _used(each, field, inside, since)
    elif (word := f"{field} = {inside}{value}") in since:
        yield word
    else:
        plain = next(PLAIN[kind] for kind in type(value).__mro__ if kind in PLAIN)
        yield f"{field} > {inside}{plain}"


# What the format has


def known(start: type[BaseModel] = EcadFile) -> set[str]:
    """Every part of the format as it is now."""
    from everydaycad import format

    found: set[str] = set()
    waiting, seen = [start], {start}
    while waiting:
        model = waiting.pop()
        for name, field in model.model_fields.items():
            where = f"{model.__name__}.{name}"
            rules: dict[str, list[str]] = {}
            found |= {where, f"{where}: {_when_left_out(field)}"}
            for part, rule, inner in _parts(field.annotation, "", field.metadata):
                found.add(f"{where}{part}")
                if rule:
                    rules.setdefault(part, []).append(rule)
                if inner and inner not in seen:
                    seen.add(inner)
                    waiting.append(inner)
            found |= {
                f"{where}{part}: {' or '.join(sorted(set(each)))}"
                for part, each in rules.items()
            }
    found |= {
        f"{alias.__name__}: {_rule(_limits(alias.__value__))}"
        for alias in vars(format_types).values()
        if isinstance(alias, TypeAliasType) and _is_named_text(alias)
    }
    # The schema doesn't say these, but an older release doesn't know new ones either.
    found |= {f"formula: {word}" for word in format.RESERVED}
    found |= {
        f"items: {kind} {fits}"
        for kind, all_fits in format.FITS.items()
        for fits in all_fits.split()
    }
    return found | BY_HAND.keys()


def _when_left_out(field: FieldInfo) -> str:
    if field.is_required():
        return "is needed"
    if field.default is None:
        return "can be left out"
    return f"is {json.dumps(field.default)} when left out"


def _parts(
    annotation: Any, inside: str, limits: Iterable[object] = ()
) -> Iterator[tuple[str, str, type[BaseModel] | None]]:
    """What a field can hold, the rule for it if there is one, and the type that leads
    to more fields."""
    rule = _rule(limits)
    origin, inner = get_origin(annotation), get_args(annotation)
    if isinstance(annotation, TypeAliasType):
        if _is_named_text(annotation):
            named = annotation.__name__
            more = "" if rule == "any" else f", {rule}"
            yield f" > {inside}text", f"{named}{more}", None
        else:
            yield from _parts(annotation.__value__, inside, limits)
    elif origin is Annotated:
        yield from _parts(inner[0], inside, [*limits, *_limits(annotation)])
    elif origin is Literal:
        for word in inner:
            yield f" = {inside}{word}", "", None
    elif origin in (list, tuple):
        inside += "list of " if origin is list else f"{len(inner)} of "
        yield f" > {inside}".removesuffix(" of "), rule, None
        for each in inner:
            yield from _parts(each, inside)
    elif origin in (Union, UnionType):
        for each in inner:
            yield from _parts(each, inside, limits)
    elif annotation in PLAIN:
        yield f" > {inside}{PLAIN[annotation]}", rule, None
    elif isinstance(annotation, type) and issubclass(annotation, BaseModel):
        yield f" > {inside}{annotation.__name__}", "", annotation
    elif annotation is not NoneType:
        raise NotSaid(f"since.py can't follow a field with {annotation} in it yet.")


def _is_named_text(alias: TypeAliasType) -> bool:
    """Such as an id. Many fields have one, so its pattern is in the list only once. The
    names that end in a number are not from the schema, and can change."""
    return get_args(alias.__value__)[:1] == (str,) and not alias.__name__[-1].isdigit()


def _limits(annotated: Any) -> list[object]:
    """What pydantic checks about a type, apart from the type itself."""
    return [
        limit
        for it in get_args(annotated)[1:]
        for limit in (it.metadata if isinstance(it, FieldInfo) else [it])
    ]


def _rule(limits: Iterable[object]) -> str:
    """It also says so when there is none, or taking one away wouldn't show."""
    said = ", ".join(
        f"{name} {value}"
        for limit in limits
        for name in LIMITS
        if (value := getattr(limit, name, None)) is not None
    )
    return said or "any"


# Keeping `since.json`


class NotSaid(ValueError):
    """Something about the format has changed, and what that means has to be said."""


def _came(rule: str, since: Facts) -> tuple[int, ...]:
    """When what this rule is about came in. If that isn't known, it counts as old."""
    what, _, said = rule.partition(": ")
    if said == "is needed":
        # Files that have the thing around this field may not have the field.
        around = what.partition(".")[0] + "."
        about = [fact for fact in since if fact.startswith(around)]
    elif what == "items":
        kind = f".kind = {said.split()[0]}"
        about = [fact for fact in since if fact.endswith(kind)]
    elif "." in what:
        about = [what] if what in since else []
    else:  # a named text, which came with the first field that has it
        about = [
            fact
            for fact in since
            if what in re.split(", | or ", fact.partition(": ")[2])
        ]
    return min((order(since[fact]) for fact in about), default=order(FIRST))


def updated(now: set[str], since: Facts, upcoming: str) -> dict[str, str]:
    """`since.json` with what is new. Raises `NotSaid` for what nobody can work out."""
    new = {fact: upcoming for fact in now - since.keys()}
    after = {fact: since[fact] for fact in now & since.keys()} | new
    problems: list[str] = []
    for fact in sorted(new):
        what, is_rule, rule = fact.partition(": ")
        # A rule about something that is new as well needs nothing more.
        is_old = _came(fact, {**since, **new}) < order(upcoming)
        if not is_rule or not is_old or fact in BY_HAND:
            continue
        if rule == "is needed" and what in new:
            problems.append(
                f'"{what}" is new and always needed, so files without it can\'t be '
                "opened any more. Let it be left out. Or add a version with an upgrade "
                "in format.py."
            )
        else:
            problems.append(
                f'"{fact}" is new, and can\'t be seen from the fields in a file. Add '
                "it to BY_HAND in since.py, with what finds the files that use it. Or "
                "if older files don't fit it, add a version with an upgrade in "
                "format.py."
            )
    gone = {
        fact
        for fact in since.keys() - now
        if ": " not in fact and order(since[fact]) < order(upcoming)
    }
    problems += [
        f'"{fact}" was in release {since[fact]} and is gone, so files that have it '
        "can't be opened any more. Add a version with an upgrade in format.py. Or if "
        "it only has another name in the schema, change it in since.json too."
        for fact in sorted(gone)
    ]
    # With an upgrade, every file that is written has the new version, and needs that.
    has_upgrade = any(
        fact.startswith("EcadFile.version = ") and after[fact] == upcoming != FIRST
        for fact in after
    )
    if problems and not has_upgrade:
        raise NotSaid("\n".join(problems))
    return dict(sorted(after.items()))


def main() -> None:
    try:
        since = updated(known(), SINCE, NEXT)
    except NotSaid as error:
        sys.exit(str(error))
    text = json.dumps({"next": NEXT, "since": since}, indent=2, ensure_ascii=False)
    KEPT.write_bytes(f"{text}\n".encode())
