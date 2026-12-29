"""Reads what someone else changed in a file, and carries on with it included."""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from everydaycad import changes, disk, format, saving
from everydaycad.apart import in_words, set_apart
from everydaycad.api import Model
from everydaycad.changes import Change
from everydaycad.format_types import EcadFile
from everydaycad.guard import guard_all
from everydaycad.kept import History, Home, Seen, Source, Version, look, sha256
from everydaycad.merge import Conflict, Side, merge, shared_parts


class MissingVersion(LookupError):
    """The version to compare with isn't kept, or there is no telling which it is."""


class ConflictError(ValueError):
    """Both sides changed the same thing, and nobody has chosen yet."""

    def __init__(self, conflicts: list[Conflict], about: str = "") -> None:
        listed = "\n".join(map(str, conflicts))
        key = conflicts[0].key if conflicts else "the first line"
        hint = f'Choose with choose={{"{key}": "ours"}}, or "theirs".'
        message = f"Both changed the same thing. {hint} {about}".rstrip()
        super().__init__(f"{message}\n{listed}")
        self.conflicts = conflicts


def compare(before: str | Path | Model, after: str | Path | Model) -> list[Change]:
    """What changed between two files or models, one sentence each."""
    return changes.compare(_file(before), _file(after))


def changes_in(path: str | Path, *, by: str = "") -> list[Change]:
    """What others changed in a file since a script last saved it, or a copy of it.

    `by` only counts saves by that name, if more than one agent works on the file.
    """
    path = Path(path)
    now = _file(path)
    history = History(path.parent)
    versions = history.of(path)
    own = {version.id for version in versions}
    copied = {
        source.id
        for version in history.all()
        for source in version.made_from or ()
        if not by and version.id not in own
    }
    for version in reversed(versions):
        author = version.author
        saved = author and author.kind == "script" and by in {"", author.name}
        if (saved or version.id in copied) and (data := history.contents(version)):
            return changes.compare(format.parse(data)[0], now)
    who = f'"{by}"' if by else "a script"
    raise MissingVersion(
        f"There is no version of {path.name} that {who} saved, so there is nothing to "
        "compare with. history() lists what is there, and compare() works on any two "
        "files."
    )


@dataclass(frozen=True)
class PastVersion:
    """One version in the history of a file. Print it to see what it is."""

    path: Path
    id: str
    time: datetime
    by: list[str]
    """Who made it. "you" is the person in the app."""
    note: str
    """What they said about it."""
    name: str
    """The name it was given, with `rename`."""
    changes: list[str]
    """What changed since the version before it."""
    is_unused: bool
    """Kept because it clashed with another or was cut off. The file never had it."""
    is_combined: bool

    def __str__(self) -> str:
        who = saving.and_list(self.by) or "before the history started"
        marks = [f'"{self.name}"'] * bool(self.name) + ["not used"] * self.is_unused
        first = ", ".join([f"{self.time:%Y-%m-%d %H:%M}", who, *marks])
        said = [self.note] * bool(self.note) + self.changes
        return "\n  ".join([f"{first} ({self.id})", *said])

    def open(self) -> Model:
        """This old version as a model. Saving it goes back to it.

        That is one more change on top, so everything after it stays in the history. If
        the file was deleted, say where to save it.
        """
        data = self._data()
        file = format.parse(data)[0]
        format.say_left_out(self.path, data)
        if not self.path.exists():
            return Model(file, folder=self.path.parent)
        model = Model(file, look(self.path))
        model.path = self.path
        return model

    def undo(self, *, choose: Mapping[str, Side] | None = None) -> Model:
        """The file as it is now, without what this version changed. Save it after.

        What came later stays. If that changed the same things, this raises
        ConflictError. In `choose`, "ours" is without the change, and "theirs" is as it
        is now.
        """
        kept = [version for version in history(self.path) if not version.is_unused]
        ids = [version.id for version in kept]
        if self.id not in ids:
            raise MissingVersion("The file never had this version, or it isn't kept.")
        before = kept[ids.index(self.id) + 1 :][:1]
        if not before:
            raise MissingVersion("What was there before this version isn't kept.")
        seen = look(self.path)
        now = format.parse(seen.data)[0]
        file, conflicts = merge([self._read()], before[0]._read(), now, choose)
        if file is None:
            raise ConflictError(conflicts)
        format.say_left_out(self.path, seen.data)
        model = Model(file, seen)
        model.path = self.path
        return model

    def sides(self) -> tuple[Model, Model]:
        """What was combined into this one: what they had, and what the others had.

        Two changes can each be fine and still not go together. To check that, make a
        picture of both and of the version itself.
        """
        home = Home(self.path.parent)
        with home.locked():
            sides = self._find(home).sides
            ours = home.contents(sides.ours) if sides else None
            theirs = home.contents(sides.theirs) if sides else None
        if ours is None or theirs is None:
            raise MissingVersion("What this was combined from isn't in the history.")
        folder = self.path.parent
        return (
            Model(format.parse(ours)[0], folder=folder),
            Model(format.parse(theirs)[0], folder=folder),
        )

    def rename(self, name: str) -> None:
        """Give this version a name. One with a name is never cleaned up."""
        home = Home(self.path.parent)
        with home.locked():
            version = self._find(home)
            home.write(version.model_copy(update={"called": name.strip()}))

    def _find(self, home: Home) -> Version:
        for version in home.versions(self.path.name):
            if version.id == self.id:
                return version
        raise MissingVersion("This version isn't in the history any more.")

    def _read(self) -> EcadFile:
        return format.parse(self._data())[0]

    def _data(self) -> bytes:
        home = Home(self.path.parent)
        with home.locked():
            data = home.contents(self._find(home).sha256)
        if data is None:
            raise MissingVersion("What this version held isn't there any more.")
        return data


def history(path: str | Path) -> list[PastVersion]:
    """Every version of a file that is kept, the newest first. Also of a deleted one."""
    path = Path(path).absolute()
    home = Home(path.parent)
    versions: list[Version] = []
    if home.path.is_dir():
        with home.locked():
            saving.recover(home)
            if (data := disk.read_if_there(path)) is not None:
                saving.note_outside(home, path, data)
            versions = home.versions(path.name)
    if not versions and not path.exists():
        raise FileNotFoundError(f"{path} doesn't exist, and has no history.")
    return [
        PastVersion(
            path=path,
            id=version.id,
            time=datetime.fromtimestamp(version.time / 10**9),
            by=[str(author) for author in version.by],
            note=version.note,
            name=version.called,
            changes=list(version.changes),
            is_unused=version.unused,
            is_combined=version.sides is not None and not version.unused,
        )
        for version in reversed(versions)
    ]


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
        """The combined model. Saving it changes "ours", and never "theirs"."""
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
    """Bring what has changed in another file into a copy that was made of it.

    Only needed with a second file. `save` combines changes to one file by itself.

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
    a, renamed = set_apart(starts, a, b)
    file, conflicts = merge(starts, a, b, choose)
    warnings = [*in_words(renamed), *_left_out(history, mine, other)]
    for seen in (mine, other):
        if gone := format.left_out(seen.data):
            warnings.append(f"{seen.path.name}: {gone}")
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
    if isinstance(source, Model):
        return source.file
    return format.parse(look(Path(source)).data)[0]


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
            names.insert(0, _name_now(history, version.made_from[-1]))
            break
        others = (_name_now(history, source) for source in sources)
        names += [name for name in others if name != mine.path.name]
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


def _name_now(history: History, source: Source) -> str:
    """What the file is called that this is a version of. It may have a new name."""
    version = history.find(source) if source.id else None
    return version.file if version else source.file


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
        and sha256(disk.read(path)) != version.sha256
    ]


def _new_problems(model: Model, *sides: EcadFile) -> list[str]:
    """What can't be built any more, though both sides could be."""
    problems = model.problems
    if problems:
        known = [
            p for side in sides for p in Model(side, folder=model._beside).problems
        ]
        problems = [problem for problem in problems if problem not in known]
    # A note that has lost its spot is worth knowing, but builds nothing.
    return [
        str(problem)
        if "/notes/" in problem.where
        else f"Can't be built together. {problem}"
        for problem in problems
    ]


guard_all(__name__)
