"""What is said on a Linux without the libraries that the CAD libraries need."""

import platform
import subprocess
import sys
from pathlib import Path

import pytest

from everydaycad import system_libraries
from everydaycad.system_libraries import explained

NO_X11 = "libX11.so.6: cannot open shared object file: No such file or directory"


def on(
    monkeypatch: pytest.MonkeyPatch,
    system: dict[str, str],
    has: tuple[str, ...] = (),
    root: bool = False,
):
    """As if on this Linux, which has these libraries."""
    monkeypatch.setattr(system_libraries, "_is_there", has.__contains__)
    monkeypatch.setattr(system_libraries, "_is_root", lambda: root)
    monkeypatch.setattr(platform, "freedesktop_os_release", lambda: system)


@pytest.mark.parametrize(
    ("system", "command"),
    [
        ({"ID": "debian"}, "sudo apt install libgl1 libx11-6 libexpat1"),
        ({"ID": "ubuntu", "ID_LIKE": "debian"}, "sudo apt install libgl1 "),
        ({"ID": "fedora"}, "sudo dnf install mesa-libGL libX11 expat"),
        ({"ID": "rocky", "ID_LIKE": "rhel centos fedora"}, "sudo dnf install "),
    ],
)
def test_gives_the_command(
    monkeypatch: pytest.MonkeyPatch, system: dict[str, str], command: str
):
    on(monkeypatch, system, has=("libGL.so.1",))

    said = str(explained(ImportError(NO_X11)))

    assert "aren't on this computer: libX11.so.6, libexpat.so.1." in said
    assert command in said


def test_leaves_out_sudo_for_root(monkeypatch: pytest.MonkeyPatch):
    on(monkeypatch, {"ID": "debian"}, root=True)

    assert "sudo" not in str(explained(ImportError(NO_X11)))


def test_only_names_them_on_another_linux(monkeypatch: pytest.MonkeyPatch):
    on(monkeypatch, {"ID": "arch"})

    said = str(explained(ImportError(NO_X11)))

    assert "libGL.so.1, libX11.so.6, libexpat.so.1." in said
    assert "sudo" not in said


@pytest.mark.parametrize(
    "text",
    [
        "No module named 'libX11'",
        "libother.so.2: cannot open shared object file: No such file or directory",
        "libGL.so.1: undefined symbol: glBegin",
    ],
)
def test_leaves_other_errors_alone(text: str):
    assert explained(ImportError(text)) is None


def test_finds_it_behind_other_errors(monkeypatch: pytest.MonkeyPatch):
    """On a real Linux, the CAD libraries put an error of their own around it. That can
    also happen to the one in plain words, as they load each other."""
    on(monkeypatch, {"ID": "debian"})
    outer = ImportError("Encountered an error while initializing the extension.")
    outer.__cause__ = ImportError(NO_X11)
    plain = explained(outer)
    assert "apt install" in str(plain)

    outer.__cause__ = plain
    assert explained(outer) is plain


SCRIPT = """
import sys
import everydaycad as ecad
from everydaycad import system_libraries
sys.path.insert(0, sys.argv[1])
system_libraries.explain_missing()
part = ecad.new("Trial").add_part("Plate")
part.volume
"""


@pytest.mark.parametrize(
    ("error", "said"),
    [
        (
            f"ImportError('It did not start') from ImportError({NO_X11!r})",
            "MissingLibraries: The CAD libraries need some system libraries",
        ),
        (
            "ImportError('It did not start') from ImportError('something else')",
            "ImportError: something else",
        ),
    ],
)
def test_a_script_that_measures_says_it(tmp_path: Path, error: str, said: str):
    """With CAD libraries that don't load, in place of the real ones."""
    for name in ("build123d", "nanocct"):
        (tmp_path / name).mkdir()
        (tmp_path / name / "__init__.py").write_text(f"raise {error}")

    script = subprocess.run(
        [sys.executable, "-c", SCRIPT, str(tmp_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )

    assert script.returncode == 1
    assert said in script.stderr
    # Python's own words for it only stay where nothing better is known.
    assert ("It did not start" in script.stderr) is ("something else" in error)
