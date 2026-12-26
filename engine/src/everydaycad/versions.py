"""Reads what someone else changed in a file, and carries on with it included."""

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from everydaycad import changes, format
from everydaycad.api import Model
from everydaycad.changes import Change
from everydaycad.format_types import EcadFile
from everydaycad.kept import History, Seen, Version, look, sha256
from everydaycad.merge import Conflict, Side, merge, shared_parts


class MissingVersion(LookupError):
    """The version to compare with isn't kept, or there is no telling which it is."""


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
    history = History(path.parent)
    for version in reversed(history.of(path)):
        if data := history.contents(version):
            return changes.compare(format.parse(data)[0], now)
    raise MissingVersion(
        f"No earlier version of {path.name} is kept beside it. Python keeps one "
        "when it saves the file or a copy of it. compare() works on any two files."
    )


@dataclass(frozen=True)
class Combined:
    """Two sets of changes that started from the same version. Print it to see all."""

    files: tuple[Path, Path]
    """Which file is "ours", and which is "theirs"."""
    started_from: list[str]
    """The version both started from. More than one if each had taken in the other."""
    ours: list[Change]
    theirs: list[Change]
    conflicts: list[Conflict]
    """What both changed, and nobody has chosen yet."""
    warnings: list[str]
    """What to look at before relying on the combined model."""
    _model: Model | None

    @property
    def model(self) -> Model:
        """The combined model. Saving it makes a new copy, and changes neither file."""
        if self._model is None:
            raise ConflictError(self.conflicts)
        return self._model

    def __str__(self) -> str:
        lines = [f"Both started from {' and '.join(self.started_from)}."]
        for side, path, found in zip(
            ("ours", "theirs"), self.files, (self.ours, self.theirs), strict=True
        ):
            lines.append(f"{side}: {path.name}")
            lines += [f"  {change}" for change in found or ["No change."]]
        lines += [f"Conflict: {conflict}" for conflict in self.conflicts]
        lines += [f"Warning: {warning}" for warning in self.warnings]
        return "\n".join(lines)


def combine(
    ours: str | Path,
    theirs: str | Path | None = None,
    *,
    base: str | Path | None = None,
    choose: Mapping[str, Side] | None = None,
) -> Combined:
    """Combine a copy with what has changed in another file since they were the same.

    Without `theirs`, that is the file that was last combined into `ours`, or else the
    one it was copied from. `base` is the version both started from, and is found by
    itself if Python saved the copy. `choose` settles conflicts, by their key:
    `{"variables/length/value": "theirs"}`.
    """
    mine = look(Path(ours))
    if theirs is None:
        theirs = _other_file(mine)
    other = look(Path(theirs))
    history = History(mine.path.parent, other.path.parent)
    if base is not None:
        starts, named = [_file(base)], [Path(base).name]
    else:
        starts, named = _starts(history, mine, other)
    a, b = (format.parse(seen.data)[0] for seen in (mine, other))
    file, conflicts = merge(starts, a, b, choose)
    warnings = _left_out(history, mine, other)
    model = None
    if file:
        model = Model(file, mine)
        model.path = Path(ours)
        model._seen.append(other)
        warnings += shared_parts(starts[0], a, b, file) + _new_problems(model, a, b)
    return Combined(
        files=(mine.path, other.path),
        started_from=named,
        ours=changes.compare(starts[0], a),
        theirs=changes.compare(starts[0], b),
        conflicts=conflicts,
        warnings=warnings,
        _model=model,
    )


def _file(source: str | Path | Model) -> EcadFile:
    return source.file if isinstance(source, Model) else format.read(source)[0]


def _other_file(mine: Seen) -> Path:
    """The file that was last combined in, or else the one this was copied from."""
    history = History(mine.path.parent)
    version: Version | None = history.now(mine)
    names: list[str] = []
    seen: set[str] = set()
    while version and version.id not in seen:
        seen.add(version.id)
        sources = history.sources(version)
        if version.made_from and len(version.made_from) > 1:
            names.insert(0, version.made_from[-1].file)
            break
        names += [source.file for source in sources if source.file != mine.path.name]
        version = history.find(sources[0]) if sources else None
    if not names:
        raise ValueError(f"{mine.path.name} isn't a copy. Say what to combine it with.")
    path = mine.path.with_name(names[0])
    if not path.exists():
        raise FileNotFoundError(
            f"{mine.path.name} was made from {path.name}, which isn't beside it any "
            "more. Say where it is now: combine(ours, theirs)."
        )
    return path


def _starts(
    history: History, mine: Seen, other: Seen
) -> tuple[list[EcadFile], list[str]]:
    """The newest versions that both came from, and what to call them."""
    first, lost_first = history.before(history.now(mine))
    second, lost_second = history.before(history.now(other))
    # Without a version of the other's file, an older one would look like the newest,
    # and bring back what has been undone since.
    lost = [
        source
        for missing, known in ((lost_first, second), (lost_second, first))
        for source in missing
        if source not in lost_first & lost_second
        and source.file in {version.file for version in known.values()}
    ]
    shared = first.keys() & second.keys()
    older = {
        id for start in shared for id in history.before(first[start])[0] if id != start
    }
    files: list[EcadFile] = []
    names: list[str] = []
    for id in sorted(shared - older):
        data = history.contents(first[id])
        if data is None:
            lost.append(first[id])
        else:
            files.append(format.parse(data)[0])
            names.append(f"{first[id].file} (version {first[id].sha256[:8]})")
    if lost:
        raise MissingVersion(
            f"A version of {lost[0].file} that one of these was made from isn't kept "
            "any more, so there is no telling who changed what. If you have it, pass "
            "it as base. Otherwise compare() lists every difference between the two."
        )
    if not files:
        raise MissingVersion(
            f"Can't tell which version {mine.path.name} and {other.path.name} both "
            "started from. If you have it, pass it as base. Otherwise compare() lists "
            "every difference between the two."
        )
    return files, names


def _left_out(history: History, mine: Seen, other: Seen) -> list[str]:
    """Other files that this came from, and that have changed since."""
    newest: dict[Path, Version] = {}
    for version in history.before(history.now(mine))[0].values():
        path = history.path(version)
        if path not in newest or newest[path].time < version.time:
            newest[path] = version
    return [
        f"{path.name} has changed too, and that isn't in here. Combine it as well if "
        "you want it."
        for path, version in newest.items()
        if path not in {mine.path, other.path}
        and path.exists()
        and sha256(format.patiently(path.read_bytes)) != version.sha256
    ]


def _new_problems(model: Model, *sides: EcadFile) -> list[str]:
    """What can't be built any more, though both sides could be."""
    problems = model.problems
    if problems:
        known = [p for side in sides for p in Model(side).problems]
        problems = [problem for problem in problems if problem not in known]
    return [f"Can't be built together. {problem}" for problem in problems]
