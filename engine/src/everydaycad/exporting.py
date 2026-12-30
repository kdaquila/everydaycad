"""Turns parts of a model into a file for other programs: STEP, STL, 3MF or glTF.
A sketch or a flat face becomes an SVG or DXF file.

Nothing is left out quietly. If any of the parts has a problem, there is no file, and
the error names every one of them.
"""

import math
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from everydaycad import works
from everydaycad.api import BuildError, Model, Part, Sketch
from everydaycad.format import Problem, in_words
from everydaycad.format_types import EcadDocument, EcadFile
from everydaycad.materials import dressed

if TYPE_CHECKING:
    from everydaycad.measure import Face
    from everydaycad.meshes import PartMesh
    from everydaycad.meshing import Fineness
    from everydaycad.naming import NamedSolid
    from everydaycad.stl import Triangles

type Kind = Literal["step", "stl", "3mf", "glb"]
KINDS: Mapping[str, Kind] = {
    ".step": "step",
    ".stp": "step",
    ".stl": "stl",
    ".3mf": "3mf",
    ".glb": "glb",
}
type FlatKind = Literal["svg", "dxf"]
FLAT_KINDS: Mapping[str, FlatKind] = {".svg": "svg", ".dxf": "dxf"}
"""For one sketch or one flat face."""


MESH_KINDS = {kind for kind in KINDS.values() if not works.why_not_format(kind)}
"""Those that a mesh can go in."""


@dataclass(frozen=True)
class Exported:
    data: bytes
    parts: int
    triangles: int | None = None
    """None for STEP, which has exact curves."""
    size: tuple[float, float] | None = None
    """How wide and high an outline is, in mm. None for parts."""


def export(
    model: Model,
    kind: Kind,
    parts: Sequence[Part],
    *,
    fineness: "Fineness | float | None" = None,
    name: str = "Parts",
    is_all: bool = False,
) -> Exported:
    """`name` is what to call the parts together, if they are from several documents.
    With `is_all`, joints with a problem are in the way of a glTF file too."""
    fineness = _checked(fineness, kind)
    if not parts:
        raise ValueError("There is nothing to export yet.")
    if meshes := [part for part in parts if part.is_mesh and kind not in MESH_KINDS]:
        row = works.row_of("formats", kind)
        raise BuildError([it for part in meshes for it in _about(part, _no(part, row))])
    _check_parts(parts)
    if kind == "stl":
        return _stl(parts, fineness)
    if kind == "3mf":
        return _3mf(parts, fineness, name)
    if kind == "glb":
        return _glb(model, parts, fineness, is_all=is_all)
    return _step(parts, name)


def _no(part: Part, row: str) -> str:
    return works.refusal(part.name, row)


def drawn_face(part: Part, name: str) -> "Face":
    """A face of a part where that was drawn, if nothing is wrong with the part."""
    _check_parts([part])
    return part._drawn().face(name)


def export_flat(kind: FlatKind, what: "Sketch | Face", name: str) -> Exported:
    """The outline of a sketch, or of a flat face."""
    from everydaycad.measure import tidy
    from everydaycad.outlines import box_around, of_face, of_sketch, to_dxf, to_svg
    from everydaycad.relations import SketchError

    if isinstance(what, Sketch):
        about = f'Nothing was exported, because "{what.name}" has a problem.'
        try:
            pieces = of_sketch(what._solved_whole().flat)
        except BuildError as error:
            raise BuildError(error.problems, about) from None
        except SketchError as error:
            where = f"documents/{what._home.id}/steps/{what.id}"
            problems = in_words(what._model.file, [Problem(where, str(error))])
            raise BuildError(problems, about) from None
        if not pieces:
            message = f'"{what.name}" has nothing to export.'
            raise ValueError(f"{message} Construction lines are left out.")
    else:
        pieces = of_face(what.exact)
    data = to_svg(pieces, name) if kind == "svg" else to_dxf(pieces)
    wide, high = box_around(pieces).size
    return Exported(data, 0, size=(tidy(wide), tidy(high)))


def _checked(fineness: "Fineness | float | None", kind: Kind) -> "Fineness | float":
    from everydaycad.meshing import FINENESS

    if fineness is None:
        return "fine" if kind == "glb" else "normal"
    if kind == "step":
        raise ValueError("STEP has no fineness, as it keeps exact curves.")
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
            if part.is_mesh:
                _ = part.mesh  # raises if there is a problem
            elif not part.solid.is_valid:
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


def _together(parts: Sequence[Part], name: str) -> str:
    """The document they are from, or `name` if they are from several."""
    homes = {part._home.id: part._home.name for part in parts}
    return name if len(homes) > 1 else next(iter(homes.values()))


def _step(parts: Sequence[Part], name: str) -> Exported:
    from everydaycad.step import StepPart, to_step

    looks = dressed(parts[0]._model.file)
    data = to_step(
        _together(parts, name),
        [
            StepPart(
                id=part.id,
                name=part.name,
                material=looks[part.id].name,
                look=looks[part.id].look,
                shape=part.solid,
            )
            for part in parts
        ],
    )
    return Exported(data, len(parts))


def _stl(parts: Sequence[Part], fineness: "Fineness | float") -> Exported:
    from everydaycad.stl import to_stl

    meshes = _in_triangles(parts, fineness)
    return Exported(to_stl(meshes), len(parts), sum(map(len, meshes)))


def _3mf(parts: Sequence[Part], fineness: "Fineness | float", name: str) -> Exported:
    from everydaycad.threemf import Shown, to_3mf

    looks = dressed(parts[0]._model.file)
    shown = [
        Shown(part.name, looks[part.id], triangles)
        for part, triangles in zip(parts, _in_triangles(parts, fineness), strict=True)
    ]
    data, triangles = to_3mf(_together(parts, name), shown)
    return Exported(data, len(parts), triangles)


def _in_triangles(
    parts: Sequence[Part], fineness: "Fineness | float"
) -> "list[Triangles]":
    from everydaycad.stl import NotClosed, in_threes, to_triangles

    meshes: list[Triangles] = []
    open_ones: list[tuple[Part, Sequence[Problem]]] = []
    for part in parts:
        if part.is_mesh:
            # Whoever made it knows whether it has gaps, and may want it as it is.
            meshes.append(in_threes(part.mesh))
            continue
        try:
            meshes.append(to_triangles(part._drawn_solid, fineness, part._placing))
        except NotClosed:
            message = "Its triangles leave a gap. Try another fineness, or use STEP."
            open_ones.append((part, _about(part, message)))
    if open_ones:
        raise _refusal(open_ones)
    return meshes


def _glb(
    model: Model,
    parts: Sequence[Part],
    fineness: "Fineness | float",
    *,
    is_all: bool,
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
    solids: dict[str, NamedSolid | PartMesh] = {
        id: solid for id, solid in built.parts.items() if id in ids
    }
    assemblies = {home.id: model._assembly(home) for home in model.file.documents}
    solids |= {id: mesh for id, mesh in built.meshes.items() if id in ids}
    data, triangles = to_glb(
        file, solids, built.joints, assemblies, fineness, built.threads
    )
    return Exported(data, len(parts), triangles)


def _with_joints_between(parts: set[str], file: EcadFile) -> EcadFile:
    """A part that turns on one that isn't there stands by itself."""
    documents: list[EcadDocument] = []
    for home in file.documents:
        joints = [it for it in home.joints if parts.issuperset(it.parts)]
        groups = [
            it.model_copy(update={"parts": own})
            for it in home.rigid_groups or []
            if len(own := [id for id in it.parts if id in parts]) > 1
        ]
        left = {"joints": joints, "rigid_groups": groups or None}
        documents.append(home.model_copy(update=left))
    return file.model_copy(update={"documents": documents})
