"""`python -m everydaycad` prints the guide for agents."""

from importlib.resources import files

print(files("everydaycad").joinpath("guide.md").read_text(encoding="utf-8"))
