"""The EverydayCAD engine and Python API. Start with `new` or `open`.

AI agents: read the guide first. `python -m everydaycad` prints it, and it is the file
guide.md in this folder.
"""

import sys

from everydaycad.api import (
    Area,
    BuildError,
    Helix,
    JointPlace,
    LoftPoint,
    Material,
    Model,
    Outline,
    Part,
    PathPoint,
    Sketch,
    Width,
    angle,
    closest_points,
    distance,
    new,
    open,
    thread_sizes,
)
from everydaycad.format import FormatError, NotFound, Stuck
from everydaycad.formulas import FormulaError
from everydaycad.guard import ArgumentError
from everydaycad.relations import SketchError
from everydaycad.screws import Screw, screw
from everydaycad.system_libraries import explain_missing
from everydaycad.versions import (
    ConflictError,
    MissingVersion,
    PastVersion,
    changes_in,
    combine,
    compare,
    history,
)

if sys.platform == "linux":
    explain_missing()

__all__ = [
    "Area",
    "ArgumentError",
    "BuildError",
    "ConflictError",
    "FormatError",
    "FormulaError",
    "Helix",
    "JointPlace",
    "LoftPoint",
    "Material",
    "MissingVersion",
    "Model",
    "NotFound",
    "Outline",
    "Part",
    "PastVersion",
    "PathPoint",
    "Screw",
    "Sketch",
    "SketchError",
    "Stuck",
    "Width",
    "angle",
    "changes_in",
    "closest_points",
    "combine",
    "compare",
    "distance",
    "history",
    "new",
    "open",
    "screw",
    "thread_sizes",
]
