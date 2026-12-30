"""The files that parts are imported from. They are in a folder called `imports` beside
the `.ecad.json` files, and a file only holds their names. `beside.py` has the rules for
that folder.

Keep this free of the CAD libraries. `importing.py` reads what is in the files.
"""

import re
from collections.abc import Iterable, Iterator, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from everydaycad.beside import Beside, name_with_hash
from everydaycad.format_types import EcadFile, Import, Mesh
from everydaycad.kept import sha256

FOLDER = "imports"
BIGGEST = 50 * 1024 * 1024  # bytes

MESH_NAME = re.compile(r"\.(stl|obj)$", re.IGNORECASE)
type Kind = Literal["step", "stl", "obj"]
KINDS: Mapping[str, Kind] = {
    ".step": "step",
    ".stp": "step",
    ".stl": "stl",
    ".obj": "obj",
}
"""By how the name ends. What else can be imported goes in here."""
MESHES: tuple[Kind, ...] = ("stl", "obj")
"""Those that only have triangles, and don't say what unit they are in."""
TAKES = "STEP files (.step or .stp), STL and OBJ files"


class NotImported(ValueError):
    """It can't be used. The message says why."""


def too_big() -> NotImported:
    most = BIGGEST // 1024 // 1024
    return NotImported(
        f"That is bigger than {most} MB. Export only the parts you need, or a coarser "
        "mesh."
    )


KEPT = Beside(
    FOLDER,
    "Imported files",
    (".step", ".stl", ".obj"),
    BIGGEST,
    NotImported,
    too_big,
)


def kind_of(called: str, data: bytes) -> Kind:
    """What kind of file this is. Its name says so, and what is in it has to fit."""
    ending = re.search(r"\.[^.\\/]*$", called)
    kind = KINDS.get(ending[0].lower()) if ending else None
    if ending and ending[0].lower() in {".dxf", ".svg"}:
        message = "A drawing goes into a sketch. Use `import_file` of the sketch."
        raise NotImported(message)
    if kind is None:
        raise NotImported(f"Only {TAKES} can be imported so far.")
    if len(data) > BIGGEST:
        raise too_big()
    if not data.strip():
        raise NotImported("That file is empty.")
    if kind == "step" and b"ISO-10303-21" not in data[:1000]:
        raise NotImported("That isn't a STEP file, whatever its name says.")
    return kind


def name_for(called: str, data: bytes) -> str:
    """The name to keep a file under. The same file always gets the same one, and
    another one never does."""
    return name_with_hash(called, _plain(data), kind_of(called, data), "import")


def _plain(data: bytes) -> bytes:
    """All but some STL files are text, and programs such as git change how the lines of
    those end. That is still the same file."""
    return data if is_binary(data) else data.replace(b"\r\n", b"\n")


def is_binary(data: bytes) -> bool:
    """Whether this isn't text. An STL file says in the first 84 bytes how many
    triangles it has, and that always has a zero in it."""
    return b"\0" in data[:84]


def is_mesh(name: str) -> bool:
    """Whether the file with this name only has triangles."""
    return name.endswith(MESHES)


def keep(beside: Path, name: str, data: bytes) -> None:
    """Put one in the folder, unless it is there already."""
    with suppress(NotImported):
        ImportFiles(beside).load(name)
        return
    KEPT.keep(beside, name, data)


def used_in(file: EcadFile) -> Iterator[str]:
    """The name of every file that something is imported from, once."""
    steps = (step for document in file.documents for step in document.steps)
    return iter(dict.fromkeys(it.file for it in steps if isinstance(it, Import | Mesh)))


IN_TEXT = re.compile(rb'"file": ?"([^"/\\\\]+-[0-9a-f]{8}\.(?:step|stl|obj))"')


def named_in(data: bytes) -> tuple[str, ...]:
    """The same as `used_in`, for the text of a file, in no time at all. It may miss a
    name that is written in an unusual way."""
    if b'"import"' not in data and b'"mesh"' not in data:
        return ()
    return tuple(dict.fromkeys(name.decode() for name in IN_TEXT.findall(data)))


def came_as(name: str) -> str:
    """The start of its name, which stays when a newer version comes in: `motor` for
    `motor-3f9a1c2b.step`."""
    return re.sub(r"-[0-9a-f]{8}\.[a-z]+$", "", name)


type Stamp = tuple[int, ...]


@dataclass(frozen=True)
class ImportFiles:
    """Where a model finds the files that it uses."""

    beside: Path | None = None
    """The folder that the `.ecad.json` file is in."""
    held: Mapping[str, bytes] = field(default_factory=dict)
    """Those that aren't in the folder yet."""

    def stamp(self, name: str) -> Stamp | None:
        """Changes when the file does. None if it isn't there."""
        if name in self.held:
            return (hash(self.held[name]),)
        path = KEPT.find(self.beside, name) if self.beside else None
        try:
            seen = path.stat() if path else None
        except OSError:
            return None
        return (seen.st_mtime_ns, seen.st_size, seen.st_ino) if seen else None

    def stamps(self, names: Iterable[str]) -> tuple[Stamp | None, ...]:
        return tuple(map(self.stamp, names))

    def load(self, name: str) -> bytes:
        data = self.held.get(name)
        if data is None:
            path = KEPT.find(self.beside, name) if self.beside else None
            try:
                data = KEPT.load(path) if path else None
            except OSError as error:
                why = error.strerror or error
                raise NotImported(f'"{name}" can\'t be read: {why}.') from error
        if data is None:
            raise missing(name)
        if sha256(_plain(data))[:8] != name.rpartition(".")[0][-8:]:
            message = f'"{name}" in the folder {FOLDER} isn\'t the file that was '
            raise NotImported(f"{message}imported. Put that back, or import this one.")
        return data


def missing(name: str) -> NotImported:
    message = f'"{name}" isn\'t in the folder called {FOLDER} beside this file.'
    return NotImported(f"{message} Put it back there, or import it again.")
