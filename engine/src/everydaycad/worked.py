"""How long another process really worked, which the clock doesn't tell.

On a busy computer a process gets only a part of the time. So what takes 3 seconds can
take 10 by the clock, and nothing is wrong with it.
"""

import ctypes
import os
import sys
from contextlib import suppress
from pathlib import Path
from time import monotonic

if sys.platform == "win32":
    from ctypes import wintypes

    _kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    _kernel.OpenProcess.restype = wintypes.HANDLE
    _kernel.CreateJobObjectW.restype = wintypes.HANDLE
    _TERMINATE, _SET_QUOTA, _LOOK = 0x0001, 0x0100, 0x1000
    _KILL_ON_CLOSE, _EXTENDED_LIMITS = 0x2000, 9

    class _Limits(ctypes.Structure):
        """`JOBOBJECT_EXTENDED_LIMIT_INFORMATION`, of which only the flags are used."""

        _fields_ = (
            ("times", ctypes.c_int64 * 2),
            ("flags", wintypes.DWORD),
            ("sizes", ctypes.c_size_t * 2),
            ("most", wintypes.DWORD),
            ("affinity", ctypes.c_size_t),
            ("classes", wintypes.DWORD * 2),
            ("traffic", ctypes.c_uint64 * 6),
            ("memory", ctypes.c_size_t * 4),
        )

    class _Other:
        """Another process. It ends when this one does, however that ends."""

        def __init__(self, pid: int) -> None:
            access = _TERMINATE | _SET_QUOTA | _LOOK
            self._process = wintypes.HANDLE(_kernel.OpenProcess(access, False, pid))
            # Windows closes this with the last process that has it, which is this one,
            # and then stops what is in it.
            self._job = wintypes.HANDLE(_kernel.CreateJobObjectW(None, None))
            limits = _Limits(flags=_KILL_ON_CLOSE)
            size = ctypes.sizeof(limits)
            _kernel.SetInformationJobObject(
                self._job, _EXTENDED_LIMITS, ctypes.byref(limits), size
            )
            _kernel.AssignProcessToJobObject(self._job, self._process)

        def _worked(self) -> float:
            made, ended, system, own = (wintypes.FILETIME() for _ in range(4))
            if not _kernel.GetProcessTimes(
                self._process, *map(ctypes.byref, (made, ended, system, own))
            ):
                raise ctypes.WinError(ctypes.get_last_error())
            return sum(
                (it.dwHighDateTime << 32 | it.dwLowDateTime) / 1e7
                for it in (system, own)
            )

        def end_after(self, seconds: float) -> None:
            """Not needed here, as it ends with this one."""

        def close(self) -> None:
            for handle in (self._job, self._process):
                _kernel.CloseHandle(handle)

else:
    import resource

    class _Other:
        """Another process."""

        def __init__(self, pid: int) -> None:
            self._pid = pid
            self._stat = Path(f"/proc/{pid}/stat")

        def _worked(self) -> float:
            # Its name comes before these, and can have spaces and brackets in it.
            after = self._stat.read_text().rpartition(")")[2].split()
            return (int(after[11]) + int(after[12])) / os.sysconf("SC_CLK_TCK")

        def end_after(self, seconds: float) -> None:
            """Of work from now on, also if this process is gone by then."""
            with suppress(OSError, ValueError):  # It can have a lower limit already.
                _, most = resource.prlimit(self._pid, resource.RLIMIT_CPU)
                last = int(self._worked() + seconds) + 1
                resource.prlimit(self._pid, resource.RLIMIT_CPU, (last, most))

        def close(self) -> None:
            pass


class Other(_Other):
    def __init__(self, pid: int) -> None:
        super().__init__(pid)
        self._last: float | None = None
        with suppress(OSError):
            self._last = self._worked()

    def worked(self) -> float:
        """For how many seconds, since any moment before."""
        if self._last is None:  # The system doesn't say, so the clock has to do.
            return monotonic()
        with suppress(OSError):  # It can be gone by now.
            self._last = self._worked()
        return self._last
