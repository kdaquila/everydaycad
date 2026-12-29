"""Replaces files without losing what another program writes at that very moment.

Checking a file and then replacing it leaves a gap between the two. `swap` has none: the
operating system hands over whatever the new file took the place of, and that is
checked afterwards. docs/shared-file.md says how saving uses it.
"""

import ctypes
import errno
import glob
import os
import sys
import time
from collections.abc import Callable, Generator
from contextlib import contextmanager, suppress
from itertools import chain, repeat
from pathlib import Path
from uuid import uuid4

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

LOCK_PATIENCE = 10  # seconds
SWAP_PATIENCE = 5
HISTORY = ".everydaycad"  # the folder where `swap` is given its slots


class SomethingElse(Exception):
    """The file didn't hold what it should have. It holds that again."""


class Busy(OSError):
    """Another program kept the lock for too long."""


def patiently[T](action: Callable[[], T]) -> T:
    """Windows can refuse for a moment while another program has the file open."""
    for wait in (0.02, 0.05, 0.1, 0.2, 0.5):
        try:
            return action()
        except PermissionError:
            time.sleep(wait)
    return action()


def read(path: Path) -> bytes:
    """Read a file, even if it is being swapped. Then it can be gone for an instant, or
    longer on a busy computer. One that is really gone is noticed soon."""
    if sys.platform == "win32":
        end = time.monotonic() + SWAP_PATIENCE
        for wait in chain((0.005, 0.02), repeat(0.05)):
            try:
                return patiently(path.read_bytes)
            except FileNotFoundError:
                is_out = _is_swapped_out(path)
                time.sleep(wait)
                if time.monotonic() > end or (wait == 0.05 and not is_out):
                    break
    return patiently(path.read_bytes)


def _is_swapped_out(path: Path) -> bool:
    """Whether a file is waiting for the last step of `_exchange`. It can be another
    one, but then this only waits a bit longer."""
    folder = path.parent
    beside = folder.glob(f".{glob.escape(path.name)}.*.old")
    slots = chain((folder / HISTORY).glob("*.old"), beside)
    return next(slots, None) is not None


def _plain(link: str) -> str:
    """Where a link goes, without what Windows puts before it."""
    if link.startswith("\\\\?\\UNC\\"):
        return "\\\\" + link.removeprefix("\\\\?\\UNC\\")
    return link.removeprefix("\\\\?\\")


def real_path(path: Path) -> Path:
    """Where a file really is, past any links, also while it is being swapped.

    `Path.resolve` opens the file and then asks Windows what that is called. If it was
    swapped out in between, that is a name in the history folder, and a save would go
    there. So this only does that for the folder.
    """
    for _ in range(40):  # Links can go around in a circle.
        path = path.parent.resolve() / path.name
        try:
            to = os.readlink(path)
        except OSError:  # It isn't a link, or isn't there.
            break
        path = path.parent / _plain(to)
    if sys.platform == "win32":  # The name as it is written there, for the history.
        with suppress(OSError):
            names = os.listdir(path.parent)
            if path.name not in names:
                same = (it for it in names if it.lower() == path.name.lower())
                path = path.with_name(next(same, path.name))
    return path


def read_if_there(path: Path) -> bytes | None:
    try:
        return read(path)
    except FileNotFoundError:
        return None


def write_through(path: Path, data: bytes) -> None:
    """Write a new file, and wait until it is really on the disk."""
    with path.open("xb") as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())


# The lock


@contextmanager
def locked(path: Path, patience: float = LOCK_PATIENCE) -> Generator[None]:
    """Hold a lock that ends with this program, however it ends.

    `path` is an empty file that only serves as the lock.
    """
    end = time.monotonic() + patience
    while True:
        handle = os.open(path, os.O_RDWR | os.O_CREAT, 0o666)
        try:
            taken = _try_lock(handle)
            # Someone may have deleted the file since, and others lock a new one.
            if taken and _is_file(handle, path):
                break
        except BaseException:
            os.close(handle)
            raise
        os.close(handle)
        if time.monotonic() > end:
            raise Busy(errno.EBUSY, "Another program is saving here", str(path))
        time.sleep(0.01)
    try:
        yield
    finally:
        os.close(handle)


def _try_lock(handle: int) -> bool:
    try:
        if sys.platform == "win32":
            msvcrt.locking(handle, msvcrt.LK_NBLCK, 1)
        else:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        if error.errno in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
            return False
        raise
    return True


def _is_file(handle: int, path: Path) -> bool:
    try:
        return os.path.samestat(os.fstat(handle), os.stat(path))
    except FileNotFoundError:
        return False


# Swapping


def swap(
    target: Path,
    data: bytes,
    expected: bytes | None,
    slot: Path,
    keep: Callable[[bytes], object],
) -> None:
    """Put new contents in a file, if it still holds what is expected at that moment.

    None means that there should be no file. Otherwise this raises `SomethingElse`, and
    the file holds what the other program wrote. If that can't be, because it was
    replaced or deleted since, `keep` is given it.

    `slot` is a free name on the same disk. The old file stays there, because a program
    that has it open can still write to it. If this program is stopped halfway, the old
    file is there or at `old(slot)`.
    """
    # Under its own name, it is always whole.
    try:
        write_through(partial(slot), data)
        os.rename(partial(slot), slot)
    except OSError:
        with suppress(OSError):
            partial(slot).unlink()
        raise
    if expected is None:
        try:
            patiently(lambda: move_to_free_name(slot, target))
        except FileExistsError as error:
            slot.unlink()
            raise SomethingElse from error
        _settle(target.parent)
        return
    if read_if_there(target) != expected:  # Then nothing has to be put back.
        slot.unlink()
        raise SomethingElse
    known = {data, expected}
    going_in = data
    try:
        while True:
            went_in = _exchange(slot, target)
            taken_out = patiently(slot.read_bytes)
            if went_in and taken_out == expected:
                break
            # Something got in between. Put it back, until nothing does.
            for gone in (going_in, *([] if went_in else [taken_out])):
                if gone not in known:
                    keep(gone)
            if not went_in:
                break
            expected, going_in = going_in, taken_out
    except FileNotFoundError as error:  # Someone just deleted it, or renamed it.
        if going_in is not data:
            keep(going_in)
        slot.unlink(missing_ok=True)
        raise SomethingElse from error
    if not went_in or going_in is not data:
        slot.unlink()
        raise SomethingElse
    _settle(target.parent)


def _settle(folder: Path) -> None:
    """Wait until new names are really on the disk. Windows does this by itself."""
    if sys.platform != "win32":
        handle = os.open(folder, os.O_RDONLY)
        try:
            os.fsync(handle)
        finally:
            os.close(handle)


def replace(target: Path, data: bytes) -> None:
    """Write a file of our own, whole or not at all."""
    new = target.with_name(f"{uuid4().hex}.partial")
    try:
        write_through(new, data)
        patiently(lambda: os.replace(new, target))
        _settle(target.parent)
    finally:
        new.unlink(missing_ok=True)


def partial(slot: Path) -> Path:
    """Where a file is while it is being written."""
    return slot.with_name(f"{slot.name}.partial")


def old(slot: Path) -> Path:
    """Where Windows puts the old file for an instant."""
    return slot.with_name(f"{slot.name}.old")


if sys.platform == "win32":

    def _exchange(slot: Path, target: Path) -> bool:
        """Swap two files. If another program puts one in the place of the target
        meanwhile, that stays, and this returns False. Either way, the slot then holds
        what was in the target.

        `ReplaceFileW` would be one call, but overwrites what comes in halfway.
        """
        beside = old(slot)
        patiently(lambda: move_to_free_name(target, beside))
        try:
            patiently(lambda: move_to_free_name(slot, target))
        except FileExistsError:
            patiently(slot.unlink)
            patiently(lambda: move_to_free_name(beside, slot))
            return False
        except BaseException:
            with suppress(FileExistsError):
                patiently(lambda: move_to_free_name(beside, target))
            raise
        patiently(lambda: move_to_free_name(beside, slot))
        return True

    def move_to_free_name(file: Path, free: Path) -> None:
        os.rename(file, free)  # On Windows, this never replaces anything.

else:
    _libc = ctypes.CDLL(None, use_errno=True)
    AT_FDCWD = -100
    RENAME_EXCHANGE = 2

    def _exchange(slot: Path, target: Path) -> bool:
        """Swap two files in one step."""
        a, b = os.fsencode(slot), os.fsencode(target)
        renameat2 = getattr(_libc, "renameat2", None)  # Not every system has it.
        if renameat2 and not renameat2(AT_FDCWD, a, AT_FDCWD, b, RENAME_EXCHANGE):
            return True
        code = ctypes.get_errno() if renameat2 else errno.ENOSYS
        if code not in {errno.EINVAL, errno.ENOSYS, errno.ENOTSUP}:
            raise OSError(code, os.strerror(code), str(target))
        # This disk can't swap, so here a tiny gap stays.
        copy = partial(slot)
        write_through(copy, target.read_bytes())
        os.replace(slot, target)
        os.replace(copy, slot)
        return True

    def move_to_free_name(file: Path, free: Path) -> None:
        try:
            os.link(file, free)
        except OSError as error:
            if error.errno not in {errno.EPERM, errno.ENOTSUP}:
                raise
            free.touch(exist_ok=False)  # This disk has no links.
            os.replace(file, free)
        else:
            os.unlink(file)
