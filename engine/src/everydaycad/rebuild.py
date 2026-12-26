"""Turns a file's steps into solids. Data in, solids with named faces out."""

from collections.abc import Iterable
from dataclasses import dataclass, field

from build123d import GeomType, Plane, Vector

from everydaycad.areas import SketchArea, find_areas
from everydaycad.format import Problem, check
from everydaycad.format_types import (
    DistanceExtent,
    EcadDocument,
    EcadFile,
    Extrude,
    OpenExtent,
    Sketch,
    Step,
)
from everydaycad.formulas import FormulaError, Formulas
from everydaycad.naming import FaceNameError, NamedSolid, combine, extrude, find_face
from everydaycad.solver import SketchError, SolvedSketch, solve

PLANES = {"XY": Plane.XY, "XZ": Plane.XZ, "YZ": Plane.YZ}


class StepError(ValueError):
    """A step that can't be built, with the reason in plain words."""


@dataclass(frozen=True)
class SketchResult:
    plane: Plane
    solved: SolvedSketch


@dataclass(frozen=True)
class Rebuild:
    parts: dict[str, NamedSolid] = field(default_factory=dict)
    """The solid of each part, by part id. A part that no step made yet isn't here."""
    sketches: dict[str, SketchResult] = field(default_factory=dict)
    """Where each sketch lies and how it was solved, by step id."""
    problems: list[Problem] = field(default_factory=list)
    """What `format.check` found, and every step that couldn't be built. Such a step is
    left out, and the rest is built without it."""


def rebuild(file: EcadFile) -> Rebuild:
    """Build everything in a file from scratch."""
    result = Rebuild(problems=check(file))
    formulas = Formulas(file.variables)
    for variable in file.variables:
        try:
            formulas.quantity(variable.name)
        except FormulaError as error:
            problem = Problem(f"variables/{variable.name}", str(error))
            result.problems.append(problem)
    for document in file.documents:
        _Builder(document, formulas, result).build()
    return result


class _Builder:
    """Carries out one document's steps, in order."""

    def __init__(
        self, document: EcadDocument, formulas: Formulas, result: Rebuild
    ) -> None:
        self._document = document
        self._formulas = formulas
        self._result = result
        self._steps = {step.id: step for step in document.steps}
        self._parts = [part.id for part in document.parts]

    def build(self) -> None:
        for step in self._document.steps:
            here = f"documents/{self._document.id}/steps/{step.id}"
            # A step that `check` found fault with is already listed. Skipping it means
            # the code below never meets a missing point or sketch.
            if any(f"{p.where}/".startswith(f"{here}/") for p in self._result.problems):
                continue
            try:
                self._carry_out(step)
            except (StepError, SketchError, FormulaError, FaceNameError) as error:
                self._result.problems.append(Problem(here, str(error)))
            except RuntimeError as error:  # what Open CASCADE's own errors arrive as
                message = f"Open CASCADE couldn't build this: {error}."
                self._result.problems.append(Problem(here, message))

    def _carry_out(self, step: Step) -> None:
        match step:
            case Sketch():
                solved = solve(step, self._formulas)
                result = SketchResult(self._plane(step.on), solved)
                self._result.sketches[step.id] = result
            case Extrude():
                self._result.parts[step.part] = self._extrude(step)
            case _:
                raise StepError(f"A {step.kind} can't be built yet.")

    def _plane(self, on: str) -> Plane:
        """Where a sketch lies. The rules are under `on` in the schema."""
        if on in PLANES:
            return PLANES[on]
        solids = self._result.parts
        face = find_face(on, (solids[id] for id in self._parts if id in solids))
        if face.geom_type != GeomType.PLANE:
            raise StepError(f"\"{on}\" isn't flat, so it can't hold a sketch.")
        out = face.normal_at()
        across = Vector(0, 0, 1).cross(out)
        if across.length < 1e-9:
            across = Vector(1, 0, 0)
        return Plane(out * face.center().dot(out), across, out)

    def _extrude(self, step: Extrude) -> NamedSolid:
        sketch = self._steps[step.sketch]
        result = self._result.sketches.get(step.sketch)
        if not isinstance(sketch, Sketch) or result is None:
            raise StepError(f'Sketch "{step.sketch}" has a problem. Fix that first.')
        part = self._result.parts.get(step.part)
        if part is None and step.operation != "new":
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)

        areas = find_areas(sketch, result.solved, result.plane)
        way = result.plane.z_dir * (-1 if step.reverse else 1)
        way *= self._how_far(step, part, result.plane.origin, way)
        tool: NamedSolid | None = None
        for area in _chosen(step, areas):
            piece = extrude(step.id, area.face, area.edges, way, reverse=step.reverse)
            tool = combine("add", tool, piece) if tool else piece
        if tool is None:
            raise StepError(f'Sketch "{step.sketch}" has no closed outline.')
        if part is None or step.operation == "new":
            return tool

        changed = combine(step.operation, part, tool)
        if changed is None:
            raise StepError("This cuts the whole part away.")
        if step.operation == "cut" and _same(changed.shape.volume, part.shape.volume):
            message = "This cut misses the part. It may have to go the other way."
            raise StepError(message)
        return changed

    def _how_far(
        self, step: Extrude, part: NamedSolid | None, start: Vector, way: Vector
    ) -> float:
        match step.extent:
            case DistanceExtent():
                distance = self._formulas.length(step.extent.distance)
                if distance <= 0:
                    raise StepError("The distance has to be more than 0.")
                return distance
            case OpenExtent(kind="all") if step.operation == "cut" and part:
                # Just past the far corner of the part's box.
                box = part.shape.bounding_box()
                size = box.max - box.min
                furthest = (box.center() - start).dot(way) + size.length / 2
                return max(furthest, 0) + 1
            case OpenExtent(kind="all"):
                raise StepError("Going through all only works for a cut.")
            case _:
                raise StepError(f'Going to "{step.extent.kind}" can\'t be built yet.')


def _chosen(step: Extrude, areas: list[SketchArea]) -> Iterable[SketchArea]:
    if step.areas is None:  # every other ring, so an outline inside another is a hole
        return [area for area in areas if area.depth % 2 == 0]
    by_name = {frozenset(area.around): area for area in areas}
    chosen: dict[frozenset[str], SketchArea] = {}
    for area in step.areas:
        name = frozenset(area.around)
        if name not in by_name:
            names = "; ".join(", ".join(area.around) for area in areas)
            message = f"No area has {', '.join(area.around)} around it. There is: "
            raise StepError(f"{message}{names or 'none'}.")
        chosen[name] = by_name[name]
    return chosen.values()


def _same(a: float, b: float) -> bool:
    return abs(a - b) <= 1e-9 * max(a, b)
