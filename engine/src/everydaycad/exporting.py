"""Turns parts of a model into a file for other programs: STEP, STL or glTF.

Nothing is left out quietly. If any of the parts has a problem, there is no file, and
the error names every one of them.
"""

import math
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from everydaycad.api import BuildError, Model, Motion, Part
from everydaycad.format import Problem, in_words
from everydaycad.format_types import EcadDocument, EcadFile
from everydaycad.looks import dressed, look_of

if TYPE_CHECKING:
    from everydaycad.stl import Fineness

type Kind = Literal["step", "stl", "glb"]
KINDS: Mapping[str, Kind] = {
    ".step": "step",
    ".stp": "step",
    ".stl": "stl",
    ".glb": "glb",
}


@dataclass(frozen=True)
class Exported:
    data: bytes
    parts: int
    triangles: int | None = None
    """Only for STL."""


def export(
    model: Model,
    kind: Kind,
    parts: Sequence[Part],
    *,
    fineness: "Fineness | float | None" = None,
    motion: Motion | None = None,
    name: str = "Parts",
    is_all: bool = False,
) -> Exported:
    """`name` is what to call the parts together, if they are from several documents.
    With `is_all`, joints with a problem are in the way of a glTF file too."""
    fineness = _checked(fineness, kind)
    if motion and kind != "glb":
        raise ValueError("Only a .glb file can have a motion.")
    if not parts:
        raise ValueError("There is nothing to export yet.")
    _check_parts(parts)
    if kind == "stl":
        return _stl(parts, fineness)
    if kind == "glb":
        return _glb(model, parts, motion, is_all=is_all)
    return _step(parts, name)


def _checked(fineness: "Fineness | float | None", kind: Kind) -> "Fineness | float":
    from everydaycad.stl import FINENESS

    if fineness is None:
        return "normal"
    if kind != "stl":
        what = "keeps exact curves" if kind == "step" else "is always fine"
        raise ValueError(f"Only STL has a fineness. This {what}.")
    if fineness in FINENESS:
        return fineness
    is_number = isinstance(fineness, int | float) and not isinstance(fineness, bool)
    if is_number and math.isfinite(fineness) and fineness > 0:
        return fineness
    names = ", ".join(f'"{name}"' for name in FINENESS)
    raise ValueError(f"The fineness is {names}, or a number of mm above 0.")


def _check_parts(parts: Sequence[Part]) -> None:
    found: list[tuple[Part, Sequence[Problem]]] = []
    for part in parts:
        try:
            if not part.solid.is_valid:
                message = "Its solid is broken. Change one of its last steps a little."
                raise BuildError(_about(part, message))
        except BuildError as error:
            found.append((part, error.problems))
    if found:
        raise _refusal(found)


def _about(part: Part, message: str) -> list[Problem]:
    return in_words(part._model.file, [Problem(f"parts/{part.id}", message)])


def _refusal(found: Sequence[tuple[Part, Sequence[Problem]]]) -> BuildError:
    """Several parts can have the same problem, such as a step they both need, and
    several can have the same name."""
    problems = {str(it): it for _, problems in found for it in problems}
    names = [
        f'"{name}"' if count == 1 else f'"{name}" ({count} parts)'
        for name, count in Counter(part.name for part, _ in found).items()
    ]
    listed = f"{', '.join(names[:-1])} and {names[-1]}" if names[1:] else names[0]
    has = "have" if found[1:] else "has"
    about = f"Nothing was exported, because {listed} {has} a problem."
    return BuildError(list(problems.values()), about)


def _step(parts: Sequence[Part], name: str) -> Exported:
    from everydaycad.step import StepPart, to_step

    homes = {part._home.id: part._home for part in parts}
    looks = dressed(parts[0]._model.file) if parts else {}
    if len(homes) == 1:
        [home] = homes.values()
        name = home.name
    data = to_step(
        name,
        [
            StepPart(
                id=part.id,
                name=part.name,
                material=looks[part.id].material,
                look=look_of(looks[part.id], part._home.parts.index(part._part)),
                shape=part.solid,
            )
            for part in parts
        ],
    )
    return Exported(data, len(parts))


def _stl(parts: Sequence[Part], fineness: "Fineness | float") -> Exported:
    from everydaycad.stl import NotClosed, Triangles, to_stl, to_triangles

    meshes: list[Triangles] = []
    open_ones: list[tuple[Part, Sequence[Problem]]] = []
    for part in parts:
        try:
            meshes.append(to_triangles(part._drawn_solid, fineness, part._placing))
        except NotClosed:
            message = "Its triangles leave a gap. Try another fineness, or use STEP."
            open_ones.append((part, _about(part, message)))
    if open_ones:
        raise _refusal(open_ones)
    return Exported(to_stl(meshes), len(parts), sum(map(len, meshes)))


def _glb(
    model: Model, parts: Sequence[Part], motion: Motion | None, *, is_all: bool
) -> Exported:
    from everydaycad.gltf import to_glb

    ids = {part.id for part in parts}
    file = model.file if is_all else _with_joints_between(ids, model.file)
    kept = {
        f"documents/{home.id}/joints/{joint.id}"
        for home in file.documents
        for joint in home.joints
    }
    built = model.rebuild()
    problems = [
        problem
        for problem in model.problems
        if "/".join(problem.where.split("/")[:4]) in kept
    ]
    if problems:
        raise BuildError(problems)
    solids = {id: solid for id, solid in built.parts.items() if id in ids}
    assemblies = {home.id: model._assembly(home) for home in model.file.documents}
    course = motion._course(model) if motion else None
    data = to_glb(file, solids, built.joints, built.limits, assemblies, course)
    return Exported(data, len(parts))


def _with_joints_between(parts: set[str], file: EcadFile) -> EcadFile:
    """A part that turns on one that isn't there stands by itself."""
    documents: list[EcadDocument] = []
    for home in file.documents:
        joints = [it for it in home.joints if parts.issuperset(it.parts)]
        ids = {it.id for it in joints}
        links = [it for it in home.links or [] if ids.issuperset(it.joints)] or None
        groups = [
            it.model_copy(update={"parts": own})
            for it in home.rigid_groups or []
            if len(own := [id for id in it.parts if id in parts]) > 1
        ]
        left = {"joints": joints, "links": links, "rigid_groups": groups or None}
        documents.append(home.model_copy(update=left))
    return file.model_copy(update={"documents": documents})
