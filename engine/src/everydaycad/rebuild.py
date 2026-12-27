"""Turns a file's steps into solids. Data in, solids with named faces out."""

from collections.abc import Callable, Iterator
from dataclasses import dataclass, field, replace
from functools import cached_property

from build123d import GeomType, Plane, Vector

from everydaycad.areas import AreaLost, SketchAreas, find_areas
from everydaycad.faces import FlatFace, make_face
from everydaycad.format import Choice, Problem, check, steps_used
from everydaycad.format_types import (
    DistanceExtent,
    EcadDocument,
    EcadFile,
    Extrude,
    Joint,
    OpenExtent,
    Sketch,
    Step,
)
from everydaycad.formulas import FormulaError, Formulas
from everydaycad.naming import NamedSolid, combine, extrude, has_loose_piece
from everydaycad.places import PLANES, SketchPlace, place_on
from everydaycad.shapes import NameLost, find_face, find_shapes
from everydaycad.solver import SketchError, SolvedSketch, solve


class Outdated(Exception):
    """Nobody needs this rebuild any more."""


class StepError(ValueError):
    """A step that can't be built, with the reason in plain words."""


class PickAgain(StepError):
    """A step that can't be built until another face is picked for one of its fields."""

    def __init__(self, field: str, name: str, message: str) -> None:
        super().__init__(message)
        self.field = field
        self.name = name
        """The name that can't be used."""


@dataclass(frozen=True)
class SketchResult:
    plane: Plane
    solved: SolvedSketch
    source: Sketch = field(repr=False)

    @cached_property
    def areas(self) -> SketchAreas:
        """What its lines close off. Raises `SketchError` if a line has no length."""
        return find_areas(self.source, self.solved)


@dataclass(frozen=True)
class Rebuild:
    parts: dict[str, NamedSolid] = field(default_factory=dict)
    """The solid of each part, by part id. A part that no step made yet isn't here."""
    sketches: dict[str, SketchResult] = field(default_factory=dict)
    """Where each sketch lies and how it was solved, by step id."""
    places: dict[str, SketchPlace] = field(default_factory=dict)
    """Where each sketch lies, by step id, even if it couldn't be solved."""
    problems: list[Problem] = field(default_factory=list)
    """What `format.check` found, and every step that couldn't be built. Such a step is
    left out, and the rest is built without it."""


def rebuild(file: EcadFile, is_outdated: Callable[[], bool] = lambda: False) -> Rebuild:
    """Build everything in a file from scratch.

    `is_outdated` is asked before each step. If it says yes, this raises `Outdated`.
    """
    result = Rebuild(problems=check(file))
    formulas = Formulas(file.variables)
    for variable in file.variables:
        try:
            formulas.quantity(variable.name)
        except FormulaError as error:
            problem = Problem(f"variables/{variable.name}", str(error))
            result.problems.append(problem)
    for document in file.documents:
        _Builder(document, formulas, result).build(is_outdated)
        for joint in document.joints:
            here = f"documents/{document.id}/joints/{joint.id}"
            problems = _check_joint(joint, formulas, here)
            result.problems.extend(p for p in problems if p not in result.problems)
    return result


def _check_joint(joint: Joint, formulas: Formulas, here: str) -> Iterator[Problem]:
    """Nothing moves yet, but the sizes still have to make sense."""
    for index, size in enumerate(joint.at, 1):
        try:
            formulas.length(size)
        except FormulaError as error:
            yield Problem(f"{here}/at/item {index}", str(error))
    if not joint.limits:
        return
    angles: list[float] = []
    for name, size in (("min", joint.limits.min), ("max", joint.limits.max)):
        try:
            angles.append(formulas.angle(size))
        except FormulaError as error:
            yield Problem(f"{here}/limits/{name}", str(error))
    if len(angles) == 2 and angles[0] > angles[1]:
        yield Problem(f"{here}/limits", "min is more than max. Swap them.")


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

    def build(self, is_outdated: Callable[[], bool]) -> None:
        for step in self._document.steps:
            if is_outdated():
                raise Outdated
            here = f"documents/{self._document.id}/steps/{step.id}"
            # A step that `check` found fault with is already listed. Skipping it means
            # the code below never meets a missing point or sketch.
            if self._has_problem(step.id):
                if isinstance(step, Sketch):
                    self._add_choices(step.on, f"{here}/on")
                continue
            try:
                self._carry_out(step)
            except PickAgain as error:
                where = f"{here}/{error.field}"
                problem = Problem(where, str(error), self._flat_faces(error.name))
                self._result.problems.append(problem)
            except AreaLost as error:
                self._result.problems.append(Problem(f"{here}/areas", str(error)))
            except (StepError, SketchError, FormulaError) as error:
                self._result.problems.append(Problem(here, str(error)))
            except (
                RuntimeError,
                ValueError,
            ) as error:  # Open CASCADE's, and build123d's
                message = f"Open CASCADE couldn't build this: {error}."
                self._result.problems.append(Problem(here, message))

    def _has_problem(self, step: str) -> bool:
        here = f"documents/{self._document.id}/steps/{step}/"
        return any(f"{p.where}/".startswith(here) for p in self._result.problems)

    def _add_choices(self, on: str, where: str) -> None:
        """For a sketch on a face of a step that is gone, or that comes later."""
        problems = self._result.problems
        for index, problem in enumerate(problems):
            if problem.where == where:
                problems[index] = replace(problem, choices=self._flat_faces(on))

    def _flat_faces(self, on: str) -> tuple[Choice, ...]:
        """What a sketch can go on, as things are at this step. What is most like the
        face it was on comes first: pieces of that, then others of the same step."""
        lost = on.partition("[")[0]
        step = lost.partition("/")[0] + "/"
        solids = self._result.parts
        found = [
            (Choice("face", part, face.name), solids[part].names[face.shape])
            for part in self._parts
            if part in solids
            for face in find_shapes(solids[part]).faces
            if face.lasting and face.shape.geom_type == GeomType.PLANE
        ]
        found.sort(
            key=lambda it: (
                lost not in it[1],
                not any(name.startswith(step) for name in it[1]),
            )
        )
        return tuple(choice for choice, _ in found)

    def _carry_out(self, step: Step) -> None:
        match step:
            case Sketch():
                place = self._place(step.on)
                self._result.places[step.id] = place
                solved = solve(step, self._formulas)
                self._result.sketches[step.id] = SketchResult(place.plane, solved, step)
            case Extrude():
                self._result.parts[step.part] = self._extrude(step)
            case _:
                raise StepError(f"A {step.kind} can't be built yet.")

    def _place(self, on: str) -> SketchPlace:
        if on in PLANES:
            return SketchPlace(PLANES[on])
        solids = self._result.parts
        try:
            face = find_face(on, (solids[id] for id in self._parts if id in solids))
        except NameLost as error:
            # Picking another face is no help if this one comes back by itself.
            for step in steps_used("on", on):
                if self._has_problem(step):
                    message = f'Step "{step}" has a problem. Fix that first.'
                    raise StepError(message) from error
            raise PickAgain("on", on, str(error)) from error
        place = place_on(face)
        if place is None:
            message = f"\"{on}\" isn't flat, so it can't hold a sketch."
            raise PickAgain("on", on, message)
        return place

    def _extrude(self, step: Extrude) -> NamedSolid:
        sketch = self._steps[step.sketch]
        result = self._result.sketches.get(step.sketch)
        if not isinstance(sketch, Sketch) or result is None:
            raise StepError(f'Sketch "{step.sketch}" has a problem. Fix that first.')
        part = self._result.parts.get(step.part)
        if part is None and step.operation != "new":
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)

        faces, way = self._push(step, sketch, result, part)
        called = {shape.id: shape.name for shape in sketch.shapes if shape.name}
        pieces = [
            extrude(
                step.id,
                flat.face,
                flat.edges,
                flat.points,
                way,
                reverse=step.reverse,
                called=called,
            )
            for flat in faces
        ]
        if part is None or step.operation == "new":
            new = combine("add", pieces[0], pieces[1:]) if pieces[1:] else pieces[0]
            assert new
            return new

        keep = step.operation == "add" and step.keep_lines
        changed = combine(step.operation, part, pieces, keep_lines=keep)
        if changed is None:
            raise StepError("This cuts the whole part away.")
        # Where round faces just touch, Open CASCADE can give a solid that is inside out
        # in places, and say nothing.
        if not changed.raw.is_valid:
            message = "Open CASCADE makes a broken solid here. Move or resize this a "
            raise StepError(f"{message}little, so that round faces don't just touch.")
        if step.operation == "add" and has_loose_piece(changed, part):
            message = "Some of this doesn't touch the part. Move it, or make it a part."
            raise StepError(message)
        if _same(changed.shape.volume, part.shape.volume):
            if step.operation == "add":
                raise StepError("This adds nothing. It is all inside the part.")
            message = "This cut misses the part. Check where the sketch is, and which "
            raise StepError(message + 'way the cut goes ("reverse" turns it round).')
        return changed

    def _push(
        self,
        step: Extrude,
        sketch: Sketch,
        result: SketchResult,
        part: NamedSolid | None,
    ) -> tuple[list[FlatFace], Vector]:
        """What to push, and how far and which way."""
        plane = result.plane
        way = plane.z_dir * (-1 if step.reverse else 1)
        match step.extent:
            case DistanceExtent():
                distance = self._formulas.length(step.extent.distance)
                if distance <= 0:
                    raise StepError("The distance has to be more than 0.")
                if step.extent.back is not None:
                    back = self._formulas.length(step.extent.back)
                    if back <= 0:
                        message = "The distance the other way has to be more than 0. "
                        raise StepError(message + "Leave it out to go one way.")
                    plane = _moved(plane, way * -back)
                    distance += back
            case OpenExtent(kind="all") if step.operation == "cut" and part:
                # Just past the far side of a ball around the part.
                box = part.shape.bounding_box()
                size = (box.max - box.min).length
                offset = (box.center() - plane.origin).dot(way)
                distance = max(offset + size / 2, 0) + 1
                if sketch.on in PLANES:  # both ways, as the part can be on either side
                    back = max(size / 2 - offset, 0) + 1
                    plane = _moved(plane, way * -back)
                    distance += back
            case OpenExtent(kind="all"):
                raise StepError("Going through all only works for a cut.")
            case _:
                raise StepError(f'Going to "{step.extent.kind}" can\'t be built yet.')
        areas = result.areas
        regions = areas.whole() if step.areas is None else areas.pick(_names_in(step))
        return [make_face(areas, region, plane) for region in regions], way * distance


def _moved(plane: Plane, by: Vector) -> Plane:
    return Plane(plane.origin + by, plane.x_dir, plane.z_dir)


def _names_in(step: Extrude) -> list[list[str]]:
    return [area.around for area in step.areas or []]


def _same(a: float, b: float) -> bool:
    return abs(a - b) <= 1e-9 * max(a, b)
