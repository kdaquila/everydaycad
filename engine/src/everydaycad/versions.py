"""Reads what someone else changed in a file, and carries on with it included."""

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from everydaycad import changes, format, kept
from everydaycad.api import Model, open
from everydaycad.changes import Change
from everydaycad.format_types import BasedOn, EcadFile
from everydaycad.merge import Conflict, Side, merge


class MissingVersion(LookupError):
    """The version to compare with isn't kept any more."""


class ConflictError(ValueError):
    """Both sides changed the same thing, and nobody has chosen yet."""

    def __init__(self, conflicts: list[Conflict]) -> None:
        listed = "\n".join(map(str, conflicts))
        hint = 'Choose with combine(..., choose={"the first line": "ours"}).'
        super().__init__(f"Both changed the same thing. {hint}\n{listed}")
        self.conflicts = conflicts


def compare(before: str | Path | Model, after: str | Path | Model) -> list[Change]:
    """What changed between two files or models, one sentence each."""
    return changes.compare(_file(before), _file(after))


def changes_in(path: str | Path) -> list[Change]:
    """What changed in a file since Python last saved it, or made a copy of it."""
    path = Path(path)
    now = _file(path)
    before = kept.latest(path)
    if before is None:
        raise MissingVersion(
            f"No earlier version of {path.name} is kept beside it. Python keeps one "
            "when it saves the file or a copy of it. compare() works on any two files."
        )
    return changes.compare(format.parse(before)[0], now)


@dataclass(frozen=True)
class Combined:
    """Two sets of changes that started from the same version."""

    ours: list[Change]
    theirs: list[Change]
    conflicts: list[Conflict]
    """What both changed, and nobody has chosen yet."""
    _model: Model | None

    @property
    def model(self) -> Model:
        """The combined model. Saving it makes a new copy, and changes neither file."""
        if self._model is None:
            raise ConflictError(self.conflicts)
        return self._model


def combine(
    ours: str | Path,
    theirs: str | Path | None = None,
    *,
    base: str | Path | None = None,
    choose: Mapping[str, Side] | None = None,
) -> Combined:
    """Combine a copy with what has changed in another file since it was made.

    Without `theirs`, that is the file `ours` was copied from. `base` is the version
    both started from, and is found by itself if Python saved the copy. `choose`
    settles conflicts, by their key: `{"variables/length/value": "theirs"}`.
    """
    ours = Path(ours)
    mine = open(ours)
    if theirs is None:
        if mine.file.based_on is None:
            raise ValueError(f"{ours.name} isn't a copy, so say what to combine with.")
        theirs = ours.with_name(mine.file.based_on.file)
        if not theirs.exists():
            raise FileNotFoundError(
                f"{ours.name} was made from {theirs.name}, which isn't beside it any "
                "more. Say where it is now: combine(ours, theirs)."
            )
    theirs = Path(theirs)
    other = open(theirs)
    start = _file(base) if base is not None else _start(mine, other)
    file, conflicts = merge(start, mine.file, other.file, choose)
    model = None
    if file:
        model = Model(file, mine.path, mine._seen[0][1])
        model._seen += other._seen
    return Combined(
        ours=changes.compare(start, mine.file),
        theirs=changes.compare(start, other.file),
        conflicts=conflicts,
        _model=model,
    )


def _file(source: str | Path | Model) -> EcadFile:
    return source.file if isinstance(source, Model) else format.read(source)[0]


def _start(a: Model, b: Model) -> EcadFile:
    """The version both started from: the nearest one that the other also came from.

    The app saves over a file, so an older version of the other file counts too.
    """
    missing: list[BasedOn] = []
    first, second = _history(a, missing), _history(b, missing)
    for history, other in ((first, second), (second, first)):
        hashes = {version.sha256 for version, _ in other}
        name = other[0][0].file
        for place, (version, file) in enumerate(history):
            if version.sha256 in hashes or (place and version.file == name):
                return file
    if missing:
        raise MissingVersion(
            f"The version of {missing[0].file} that a copy was made from isn't kept "
            "any more, so there is no telling who changed what. If you have it, pass "
            "it as base. Otherwise compare() lists every difference between the two."
        )
    raise ValueError(
        f"{first[0][0].file} and {second[0][0].file} don't come from the same file. "
        "Pass the version both started from as base."
    )


def _history(model: Model, missing: list[BasedOn]) -> list[tuple[BasedOn, EcadFile]]:
    """A file, then what it was copied from, then what that was copied from..."""
    assert model.path and model._source
    found = [(model._source, model.file)]
    while version := found[-1][1].based_on:
        data = kept.find(model.path.parent, version)
        if data is None:
            missing.append(version)
            break
        found.append((version, format.parse(data)[0]))
    return found
