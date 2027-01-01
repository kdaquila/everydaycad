"""Saves the picture of a snapshot in the folder that the person at the app picked.

That can be any folder of this computer. So this takes nothing but a picture, under a
name that says which kind it is, and never writes over anything.
"""

from contextlib import suppress
from pathlib import Path
from uuid import uuid4

from everydaycad import pictures
from everydaycad.disk import move_to_free_name, patiently, write_through

BIGGEST = 200 * 1024 * 1024
"""In bytes. A PNG of the biggest snapshot fits, also with a lot of grain in it."""
ENDINGS: dict[pictures.Kind, tuple[str, ...]] = {
    "png": (".png",),
    "jpg": (".jpg", ".jpeg"),
    "webp": (".webp",),
}


class NotSaved(ValueError):
    """The message says why."""


class NameTaken(NotSaved):
    def __init__(self, name: str) -> None:
        super().__init__(f"There's already a file called {name}.")


def save(folder: Path, name: str, data: bytes) -> None:
    if not pictures.is_plain(name):
        raise NotSaved("A picture can't be saved under this name. Use another one.")
    seen = pictures.what(data)
    if seen is None or not name.lower().endswith(ENDINGS[seen.kind]):
        raise NotSaved(f"Only a {pictures.KINDS} can be saved, with the ending for it.")
    # Nobody should see half of it.
    part = folder / f".{uuid4().hex}.part"
    try:
        write_through(part, data)
        patiently(lambda: move_to_free_name(part, folder / name))
    except FileExistsError:
        raise NameTaken(name) from None
    finally:
        with suppress(OSError):
            part.unlink(missing_ok=True)
