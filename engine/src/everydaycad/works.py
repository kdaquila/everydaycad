"""What works for exact parts, and for meshes from STL and OBJ files, which only have
triangles.

`works.json` is the one place that says so, with a reason for each no. The page reads
the same file, so a tool that is gray there says what Python says as its error. Each row
is something that a tool does. It lists

- `commands`: those of the app, by their ids in commands.ts,
- `steps`: the kinds of steps, some with the field that it is about, and `joints`,
- `python`: what a script calls,
- `formats`: of exports,

and whether it works for `exact` parts and for a `mesh`: true, or why not. Whatever is
about something else is under `not_about_parts`. A test fails if anything is in neither.
"""

import json
from collections.abc import Callable, Iterator, Mapping
from functools import wraps
from pathlib import Path
from types import FunctionType
from typing import Any, Literal, Protocol

type Sort = Literal["exact", "mesh"]

TABLE: dict[str, Any] = json.loads(
    Path(__file__).with_name("works.json").read_text("utf-8")
)
ROWS: Mapping[str, dict[str, Any]] = {row["id"]: row for row in TABLE["tools"]}


def why_not(row: str, sort: Sort = "mesh") -> str | None:
    """Why something can't be done with such a part, if it can't."""
    answer = ROWS[row][sort]
    return None if answer is True else answer


def why_not_format(kind: str) -> str | None:
    """The same for a kind of file to export a mesh to."""
    return why_not(row_of("formats", kind))


def refusal(name: str, row: str, sort: Sort = "mesh") -> str:
    """The same as a whole message, for something that can't be done."""
    if sort == "exact":
        return f'"{name}" isn\'t a mesh. {why_not(row, sort)}'
    return f'"{name}" is a mesh. {why_not(row, sort)}'


def row_of(what: str, name: str) -> str:
    """The row with this in its list of `what`, such as the `extrude` of `steps`."""
    return next(id for id, row in ROWS.items() if name in row.get(what, ()))


def row_of_field(kind: str, field: str) -> str:
    """The row about this field of a kind of step, or else about the whole step."""
    listed = {name: id for id, row in ROWS.items() for name in row.get("steps", ())}
    return listed.get(f"{kind}/{field}") or listed[kind]


class _Sorted(Protocol):
    @property
    def name(self) -> str: ...
    @property
    def is_mesh(self) -> bool: ...


def _refusing(cls: type) -> Iterator[tuple[str, str]]:
    """Whatever of this class doesn't work for every part, with its row."""
    for id, row in ROWS.items():
        for name in row.get("python", ()):
            owner, _, own = name.partition(".")
            if owner == cls.__name__ and not row["exact"] is row["mesh"] is True:
                yield own, id


def only_where_it_works[T: type[Any]](cls: T) -> T:
    """Let everything on `Part` that the table says no to refuse, with the reason."""

    def careful(method: Callable[..., Any], row: str) -> Callable[..., Any]:
        @wraps(method)
        def checked(self: _Sorted, *args: Any, **named: Any) -> Any:
            check(self, row)
            return method(self, *args, **named)

        return checked

    for name, row in _refusing(cls):
        each = getattr(cls, name)
        if isinstance(each, property):
            assert each.fget
            setattr(cls, name, each.getter(careful(each.fget, row)))
        else:
            assert isinstance(each, FunctionType)
            setattr(cls, name, careful(each, row))
    return cls


def check(part: _Sorted, row: str) -> None:
    """Raise `ValueError` if this can't be done with this part."""
    sort: Sort = "mesh" if part.is_mesh else "exact"
    if why_not(row, sort):
        raise ValueError(refusal(part.name, row, sort))
