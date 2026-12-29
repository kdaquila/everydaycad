"""Drafts: files that aren't saved yet. They are only in the server's memory.

A draft has a name that no file can have, such as `draft:1a2b`. Apart from that, a page
opens and saves it as it does a file. So it survives reloading the page, and two tabs
that show the same one combine their changes. `docs/shared-file.md` says why.

There is one at a time. The only way to more is an old page that brings back its own
after the server was started again, and then none of them is lost.
"""

import json
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from everydaycad import message_types as mt
from everydaycad import saving
from everydaycad.apart import Renames, set_apart
from everydaycad.folder import YOU, NoSuchFile, content, plain, said, saved_reply
from everydaycad.format import FormatError, Problem, new_id, parse, to_text
from everydaycad.format_types import EcadDocument, EcadFile
from everydaycad.kept import sha256

ANY = "draft:"
"""The one there is, or an empty one."""
KEPT = 20  # older versions, to say what changed since


def is_draft(name: str) -> bool:
    return name.startswith(ANY)


@dataclass(frozen=True)
class WentTo:
    """The file that a draft was saved as."""

    folder: str
    called: str
    path: str
    name: str


class IsSaved(Exception):
    """This draft is a file by now."""

    def __init__(self, draft: str, to: WentTo) -> None:
        super().__init__(draft)
        self.draft = draft
        self.to = to


class Draft:
    def __init__(self, name: str, data: bytes) -> None:
        self.name = name
        self.data = data
        self._versions = {sha256(data): data}
        self._save_ids: set[str] = set()

    @property
    def revision(self) -> str:
        return sha256(self.data)

    @property
    def file(self) -> EcadFile:
        return parse(self.data)[0]

    def contents(self, revision: str) -> bytes | None:
        return self._versions.get(revision)

    def news(self, known: str | None) -> mt.News | None:
        """What changed since a version. Only the app can change a draft."""
        before = known and known != self.revision and self.contents(known)
        changes = saving.sentences(before, self.data) if before else []
        return said([YOU], "", changes) if changes else None

    def changed(self, known: str | None) -> mt.Changed:
        file, problems = parse(self.data)
        return mt.Changed(
            kind="changed",
            name=self.name,
            revision=self.revision,
            file=content(file),
            problems=plain(problems),
            news=self.news(known),
        )

    def save(self, message: mt.Save) -> mt.Saved:
        """The same as `saving.save` does with a file, without a disk or a history."""
        ours = parse(to_text(parse(json.dumps(message.file))[0]))[0]
        sent = to_text(ours).encode()
        base = None if message.base is None else parse(json.dumps(message.base))[0]
        is_known = bool(message.save_id) and message.save_id in self._save_ids
        file = self.file
        renamed: Renames = {}
        theirs = clashed = mine = None
        if not is_known and sent != self.data:
            if base is None:  # Nobody can tell what is new in it.
                problem = "This draft has changed since, so it was left as it is."
                raise FormatError(Problem("", problem))
            if to_text(base).encode() == self.data:
                file = ours
            else:
                theirs = file
                ours, renamed = set_apart([base], ours, theirs)
                file, clashed = saving.settle(base, ours, theirs, "theirs")
                if clashed:
                    mine, _ = saving.settle(base, ours, theirs, "ours")
            self._put(to_text(file).encode())
        if message.save_id:
            self._save_ids.add(message.save_id)
        if mine:  # What clashed is told apart from the rest.
            came_in = saving.what_changed(ours, mine)
        else:
            came_in = saving.sentences(to_text(ours).encode(), self.data)
        saved = saving.Saved(
            path=Path(),
            file=file,
            data=self.data,
            came_in=came_in,
            by=(YOU,),
            clashes=clashed or [],
            mine=mine,
            theirs=theirs,
            ours=ours,
            renamed=renamed,
        )
        return saved_reply(message, self.name, base, saved, self.contents)

    def _put(self, data: bytes) -> None:
        self.data = data
        self._versions.pop(sha256(data), None)
        self._versions[sha256(data)] = data
        while len(self._versions) > KEPT:
            del self._versions[next(iter(self._versions))]


class Drafts:
    def __init__(self) -> None:
        self._empty = to_text(_empty_file("Document 1")).encode()
        self._drafts: dict[str, Draft] = {}  # The one that changed last is the last.
        self._saved: dict[str, WentTo] = {}

    def _add(self, name: str, data: bytes) -> Draft:
        draft = self._drafts[name] = Draft(name, data)
        return draft

    def current(self) -> Draft:
        """One with work in it goes before an empty one."""
        newest = list(reversed(self._drafts.values()))
        with_work = [draft for draft in newest if draft.data != self._empty]
        for draft in with_work or newest:
            return draft
        return self._add(f"{ANY}{uuid4().hex[:12]}", self._empty)

    def find(self, name: str) -> Draft:
        """Raises `IsSaved` if it is a file by now, and `NoSuchFile` if the server was
        started again since."""
        if name == ANY:
            return self.current()
        if to := self._saved.get(name):
            raise IsSaved(name, to)
        if draft := self._drafts.get(name):
            return draft
        raise NoSuchFile(name)

    def open(self, message: mt.Open) -> mt.Opened:
        draft = self.find(message.name)
        now = draft.changed(message.revision)
        return mt.Opened(
            kind="opened",
            reply_to=message.id,
            name=now.name,
            revision=now.revision,
            file=now.file,
            problems=now.problems,
            news=now.news,
        )

    def save(self, message: mt.Save) -> mt.Saved:
        """With `make`, a page brings back what the server forgot when it stopped."""
        try:
            draft = self.find(message.name)
        except NoSuchFile:
            if not message.make or message.name == ANY:
                raise
            draft = self._add(message.name, to_text(_file_in(message)).encode())
        reply = draft.save(message)
        self._drafts[draft.name] = self._drafts.pop(draft.name)
        return reply

    @contextmanager
    def becoming_a_file(self, name: str) -> Generator[tuple[Draft, list[WentTo]]]:
        """Put where it went in the list once it is a file. Without that, it stays."""
        draft = self.find(name)
        went = list[WentTo]()
        yield draft, went
        if went:
            self._saved[name] = went[0]
            del self._drafts[name]


def _empty_file(name: str) -> EcadFile:
    """The same as `newFile` makes in the page."""
    file = EcadFile(version=1, variables=[], documents=[])
    id = new_id(file, "document", name)
    document = EcadDocument(id=id, name=name, parts=[], steps=[], joints=[])
    file.documents.append(document)
    return file


def _file_in(message: mt.Save) -> EcadFile:
    return parse(json.dumps(message.file))[0]
