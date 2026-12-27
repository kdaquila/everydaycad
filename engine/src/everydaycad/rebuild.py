"""Turns a file's steps into solids. Data in, solids with named faces out."""

from collections.abc import Callable, Collection, Iterable, Iterator
from dataclasses import dataclass, field, replace

from build123d import Face, GeomType, Plane, Vector

from everydaycad.areas import SketchArea, find_areas
from everydaycad.format import (
    Choice,
    Problem,
    check,
    goes_outside,
    is_plane,
    lean_problem,
    outside_fields,
    steps_used,
)
from everydaycad.format_types import (
    DistanceExtent,
    EcadDocument,
    EcadFile,
    Extrude,
    Joint,
    LeanPlace,
    Line,
    OpenExtent,
    PlaneStep,
    Sketch,
    Step,
)
from everydaycad.formulas import FormulaError, Formulas
from everydaycad.naming import NamedSolid, combine, extrude, has_loose_piece
from everydaycad.outside import Fixed, with_outside
from everydaycad.places import (
    PLANES,
    SketchPlace,
    edge_plane,
    face_plane,
    leaning,
    line_plane,
    place_on,
    seen_from,
)
from everydaycad.relations import inside
from everydaycad.shapes import NameLost, find, find_edge, find_face, find_shapes
from everydaycad.solver import SketchError, SolvedSketch, solve


class Outdated(Exception):
    """Nobody needs this rebuild any more."""


class StepError(ValueError):
    """A step that can't be built, with the reason in plain words."""


class PickAgain(StepError):
    """A step that can't be built until another face or edge is picked for a field."""

    def __init__(
        self, field: str, name: str, message: str, among: list[str] | None = None
    ) -> None:
        super().__init__(message)
        self.among = among
        """The only names there are to pick from, if not everything will do."""
        self.field = field
        self.name = name
        """The name that can't be used."""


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
    places: dict[str, SketchPlace] = field(default_factory=dict)
    """Where each sketch lies, by step id, even if it couldn't be solved."""
    planes: dict[str, Plane] = field(default_factory=dict)
    """Every plane that a step made, by step id."""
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
            fine = outside_fields(step, here) if isinstance(step, Sketch) else set()
            if self._has_problem(step.id, fine):
                if isinstance(step, Sketch):
                    choices = self._flat_faces(step.on)
                    self._add_choices(choices, f"{here}/on")
                elif isinstance(step, PlaneStep):
                    choices = self._choices(step.place)
                    self._add_choices(choices, f"{here}/place/on")
                continue
            try:
                self._carry_out(step)
            except PickAgain as error:
                where = f"{here}/{error.field}"
                if isinstance(step, PlaneStep) and error.field == "place/on":
                    choices = self._choices(step.place)
                else:
                    choices = self._flat_faces(error.name)
                if error.among is not None:
                    choices = tuple(it for it in choices if it.name in error.among)
                problem = Problem(where, str(error), choices)
                self._result.problems.append(problem)
            except (StepError, SketchError, FormulaError) as error:
                self._result.problems.append(Problem(here, str(error)))
            except (
                RuntimeError,
                ValueError,
            ) as error:  # Open CASCADE's, and build123d's
                message = f"Open CASCADE couldn't build this: {error}."
                self._result.problems.append(Problem(here, message))

    def _has_problem(self, step: str, fine: Collection[str] = ()) -> bool:
        """Apart from those in the fields in `fine`."""
        here = f"documents/{self._document.id}/steps/{step}/"
        return any(
            f"{p.where}/".startswith(here) and p.where not in fine
            for p in self._result.problems
        )

    def _add_choices(self, choices: tuple[Choice, ...], where: str) -> None:
        """For what is on a face or edge of a step that is gone, or that comes later."""
        problems = self._result.problems
        for index, problem in enumerate(problems):
            if problem.where == where:
                problems[index] = replace(problem, choices=choices)

    def _choices(self, place: LeanPlace) -> tuple[Choice, ...]:
        """What a plane can be measured from instead: a straight edge if it was one, and
        otherwise a flat face."""
        if place.face is None:
            return self._flat_faces(place.on)
        solids = self._result.parts
        return tuple(
            Choice("edge", part, edge.name)
            for part in self._parts
            if part in solids
            for edge in find_shapes(solids[part]).edges
            if edge.lasting and edge.shape.geom_type == GeomType.LINE
        )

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
                place = replace(place, outside=self._outside(step, place.plane))
                self._result.places[step.id] = place
                sketch = with_outside(step, place.outside)
                solved = inside(solve(sketch, self._formulas))
                self._result.sketches[step.id] = SketchResult(place.plane, solved)
            case PlaneStep():
                self._result.planes[step.id] = self._plane(step)
            case Extrude():
                self._result.parts[step.part] = self._extrude(step)
            case _:
                raise StepError(f"A {step.kind} can't be built yet.")

    def _outside(self, sketch: Sketch, plane: Plane) -> dict[str, Fixed]:
        """What the sketch is tied to outside it. A constraint or dimension on something
        that is gone is a problem, but the sketch is still built without it."""
        found: dict[str, Fixed] = {}
        here = f"documents/{self._document.id}/steps/{sketch.id}"
        rules = [("constraints", rule) for rule in sketch.constraints]
        rules += [("dimensions", rule) for rule in sketch.dimensions]
        for kind, rule in rules:
            where = f"{here}/{kind}/{rule.id}"
            for name in sorted(goes_outside(rule)):
                # `check` already said so if the step that makes it isn't there.
                if any(p.where.startswith(f"{where}/") for p in self._result.problems):
                    continue
                try:
                    found[name] = self._seen_from(plane, name)
                except StepError as error:
                    self._result.problems.append(Problem(where, str(error)))
        return found

    def _seen_from(self, plane: Plane, name: str) -> Fixed:
        solids = self._result.parts
        among = (solids[id] for id in self._parts if id in solids)
        try:
            edge, _ = find_edge(name, among)
        except NameLost as error:
            for step in steps_used("items", name):
                if self._has_problem(step):
                    message = f'Step "{step}" has a problem. Fix that first.'
                    raise StepError(message) from error
            message = f"What this is tied to can't be found: {error} Remove this, or "
            raise StepError(f"{message}tie it to something else.") from error
        fixed = seen_from(plane, edge)
        if fixed is None:
            message = (
                "A sketch can be tied to a straight edge that lies along it or goes "
            )
            raise StepError(
                f"{message}through it, or a round one that lies flat in it."
            )
        return fixed

    def _place(self, on: str) -> SketchPlace:
        if on in PLANES:
            return SketchPlace(PLANES[on])
        if is_plane(on):
            id = on.partition("/")[0]
            if id not in self._result.planes:
                raise StepError(f'Plane "{id}" has a problem. Fix that first.')
            return SketchPlace(self._result.planes[id])
        face = self._face(on, "on")
        place = place_on(face)
        if place is None:
            message = f"\"{on}\" isn't flat, so it can't hold a sketch."
            raise PickAgain("on", on, message)
        return place

    def _face(self, on: str, field: str) -> Face:
        solids = self._result.parts
        try:
            return find_face(on, (solids[id] for id in self._parts if id in solids))
        except NameLost as error:
            raise self._lost(on, field, error) from error

    def _lost(self, on: str, field: str, error: NameLost) -> StepError:
        # Picking another one is no help if this one comes back by itself.
        for step in steps_used("on", on):
            if self._has_problem(step):
                return StepError(f'Step "{step}" has a problem. Fix that first.')
        return PickAgain(field, on, str(error))

    def _plane(self, step: PlaneStep) -> Plane:
        place = step.place
        base = self._base(place.on, place.face)
        across, up = place.at or (0, 0)
        at = self._formulas.length(across), self._formulas.length(up)
        leans = [self._formulas.angle(it) for it in (place.toward_x, place.toward_y)]
        if wrong := lean_problem(*leans):
            raise StepError(wrong)
        return leaning(base, at, *leans)

    def _base(self, on: str, side: str | None) -> Plane:
        """What a plane is measured from, and which way its x and y go."""
        field = "place/on"
        id, _, item = on.partition("/")
        source = self._steps.get(id)
        if is_plane(on):
            return self._place(on).plane
        if isinstance(source, Sketch):
            sketch = self._result.sketches.get(id)
            if sketch is None:
                raise StepError(f'Sketch "{id}" has a problem. Fix that first.')
            line = next(shape for shape in source.shapes if shape.id == item)
            assert isinstance(line, Line)  # `check` made sure
            points = sketch.solved.points
            plane = line_plane(sketch.plane, points[line.start], points[line.end])
            if plane is None:
                raise StepError(f'"{on}" has no length, so it points nowhere.')
            return plane
        if side is None:
            plane = face_plane(self._face(on, field))
            if plane is None:
                message = f'"{on}" isn\'t flat, so no plane can lean from it.'
                raise PickAgain(field, on, message)
            return plane
        solids = self._result.parts
        try:
            edge, faces = find_edge(on, (solids[i] for i in self._parts if i in solids))
        except NameLost as error:
            raise self._lost(on, field, error) from error
        try:
            face = faces[find("face", side, faces)].shape
        except NameLost as error:
            names = " and ".join(face.name for face in faces)
            message = f'"{side}" isn\'t beside this edge. It lies between {names}.'
            among = [face.name for face in faces]
            raise PickAgain("place/face", side, message, among) from error
        plane = edge_plane(edge, face)
        if plane is None:
            message = "A plane can only lean from a straight edge of a flat face."
            raise PickAgain(field, on, message)
        return plane

    def _extrude(self, step: Extrude) -> NamedSolid:
        sketch = self._steps[step.sketch]
        result = self._result.sketches.get(step.sketch)
        if not isinstance(sketch, Sketch) or result is None:
            raise StepError(f'Sketch "{step.sketch}" has a problem. Fix that first.')
        part = self._result.parts.get(step.part)
        if part is None and step.operation != "new":
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)

        areas, way = self._push(step, sketch, result, part)
        called = {shape.id: shape.name for shape in sketch.shapes if shape.name}
        pieces = [
            extrude(
                step.id,
                area.face,
                area.edges,
                area.points,
                way,
                reverse=step.reverse,
                called=called,
            )
            for area in _chosen(step, areas)
        ]
        if not pieces:
            raise StepError(f'Sketch "{step.sketch}" has no closed outline.')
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
    ) -> tuple[list[SketchArea], Vector]:
        """The areas to push, and how far and which way."""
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
                if is_plane(sketch.on):  # both ways, as the part can be on either side
                    back = max(size / 2 - offset, 0) + 1
                    plane = _moved(plane, way * -back)
                    distance += back
            case OpenExtent(kind="all"):
                raise StepError("Going through all only works for a cut.")
            case _:
                raise StepError(f'Going to "{step.extent.kind}" can\'t be built yet.')
        return find_areas(sketch, result.solved, plane), way * distance


def _moved(plane: Plane, by: Vector) -> Plane:
    return Plane(plane.origin + by, plane.x_dir, plane.z_dir)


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
