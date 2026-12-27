"""Turns a file's steps into solids. Data in, solids with named faces out.

With `Memory`, it only does what changed since an earlier build. The order of the
steps, every check and every message are still gone through each time. Only slow work is
looked up, and only where everything it depends on is in its key. So anything new that a
step reads has to go into its key as well. When in doubt, put in more: that only costs
time. `tests/test_memory.py` compares this with building from scratch.
"""

from collections.abc import Callable, Collection, Iterable, Iterator
from dataclasses import dataclass, field, replace

from build123d import Face, GeomType, Plane, Vector

from everydaycad.areas import AreaLost, FlatSketch, SketchAreas
from everydaycad.faces import make_face
from everydaycad.format import (
    Choice,
    Problem,
    check,
    goes_outside,
    is_plane,
    lean_problem,
    outside_fields,
    steps_used,
    strings,
)
from everydaycad.format_types import (
    DistanceExtent,
    EcadDocument,
    EcadFile,
    Extrude,
    FaceExtent,
    Joint,
    LeanPlace,
    Line,
    OpenExtent,
    PlaneStep,
    Sketch,
    Step,
)
from everydaycad.formulas import TOKEN, FormulaError, Formulas
from everydaycad.memory import (
    Candidates,
    Key,
    Memory,
    Plain,
    Refused,
    Shelf,
    key_of,
    plane_key,
)
from everydaycad.naming import (
    NamedSolid,
    combine,
    does_something,
    has_loose_piece,
)
from everydaycad.outside import Fixed, Outside, with_outside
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
from everydaycad.reach import (
    NotReached,
    Push,
    WrongFace,
    own_copy,
    push_through_next,
    push_to_face,
    push_to_next,
)
from everydaycad.relations import inside
from everydaycad.shapes import NameLost, find, find_edge, find_face, find_shapes
from everydaycad.solver import SketchError, SolvedSketch, solve

TARGET = "extent/face"
"""Where a step says which face it goes up to."""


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


class _Astray(Exception):
    """Something that was built before can't be built again. This shouldn't happen."""


@dataclass(frozen=True)
class SketchResult:
    plane: Plane
    flat: FlatSketch
    source: Sketch = field(repr=False)

    @property
    def solved(self) -> SolvedSketch:
        return self.flat.solved

    @property
    def areas(self) -> SketchAreas:
        """What its lines close off. Raises `SketchError` if a line has no length."""
        return self.flat.areas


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


def rebuild(
    file: EcadFile,
    is_outdated: Callable[[], bool] = lambda: False,
    memory: Memory | None = None,
    found: Iterable[Problem] | None = None,
) -> Rebuild:
    """Build everything in a file.

    `is_outdated` is asked before each step. If it says yes, this raises `Outdated`.
    `memory` is what earlier builds made. Without it, everything is built from scratch,
    and the result is the same. `found` is what `check` said, if it was asked already.
    """
    problems = check(file) if found is None else list(found)
    memory = Memory() if memory is None else memory
    try:
        return _rebuild(file, is_outdated, memory, problems)
    except _Astray:
        memory.forget()
        return _rebuild(file, is_outdated, memory, problems)


def _rebuild(
    file: EcadFile,
    is_outdated: Callable[[], bool],
    memory: Memory,
    found: list[Problem],
) -> Rebuild:
    result = Rebuild(problems=list(found))
    formulas = Formulas(file.variables)
    for variable in file.variables:
        try:
            formulas.quantity(variable.name)
        except FormulaError as error:
            problem = Problem(f"variables/{variable.name}", str(error))
            result.problems.append(problem)
    bench = _Bench(memory)
    for document in file.documents:
        _Builder(document, formulas, result, bench).build(is_outdated)
        for joint in document.joints:
            here = f"documents/{document.id}/joints/{joint.id}"
            problems = _check_joint(joint, formulas, here)
            result.problems.extend(p for p in problems if p not in result.problems)
    for id, made in bench.parts.items():
        if is_outdated():
            raise Outdated
        result.parts[id] = bench.solid(made)
    memory.last = {made.key: result.parts[id] for id, made in bench.parts.items()}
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


@dataclass(frozen=True)
class _Made:
    """A part after one of its steps. Its solid is only fetched, or built again, when
    something needs it."""

    key: Key
    """Made from all that shapes it, so two with the same key are the same solid."""
    before: "_Made | None"
    steps: frozenset[str]
    """Those that made it. Every name on it starts with one of these."""
    build: Callable[[NamedSolid | None], NamedSolid]
    """Carries out the last step, given the solid before it."""


class _Bench:
    """The parts as they are at this point in a build, for all documents."""

    def __init__(self, memory: Memory) -> None:
        self.memory = memory
        self.parts: dict[str, _Made] = {}
        self.sketch_keys: dict[str, Key] = {}
        self._held: dict[Key, NamedSolid] = {}

    def put(self, part: str, made: _Made, solid: NamedSolid | None) -> None:
        if part in self.parts:
            self._held.pop(self.parts[part].key, None)
        self.parts[part] = made
        if solid:  # So that it stays for the next step, however little room there is.
            self._held[made.key] = solid
            self.memory.solids.put(made.key, solid)

    def solid(self, made: _Made) -> NamedSolid:
        waiting: list[_Made] = []
        solid = self._find(made)
        at = made
        while solid is None:
            waiting.append(at)
            if at.before is None:
                break
            at = at.before
            solid = self._find(at)
        for each in reversed(waiting):
            try:
                solid = each.build(solid)
            except (RuntimeError, ValueError) as error:
                raise _Astray from error
            self.memory.solids.put(each.key, solid)
        assert solid
        return solid

    def _find(self, made: _Made) -> NamedSolid | None:
        return self._held.get(made.key) or self.memory.solid(made.key)


class _Builder:
    """Carries out one document's steps, in order."""

    def __init__(
        self,
        document: EcadDocument,
        formulas: Formulas,
        result: Rebuild,
        bench: _Bench,
    ) -> None:
        self._document = document
        self._formulas = formulas
        self._result = result
        self._bench = bench
        self._memory = bench.memory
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
                elif isinstance(step, Extrude) and isinstance(step.extent, FaceExtent):
                    choices = self._faces(step.extent.face)
                    self._add_choices(choices, f"{here}/{TARGET}")
                continue
            try:
                self._carry_out(step)
            except PickAgain as error:
                where = f"{here}/{error.field}"
                if isinstance(step, PlaneStep) and error.field == "place/on":
                    choices = self._choices(step.place)
                elif error.field == TARGET:
                    choices = self._faces(error.name)
                else:
                    choices = self._flat_faces(error.name)
                if error.among is not None:
                    choices = tuple(it for it in choices if it.name in error.among)
                problem = Problem(where, str(error), choices)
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
        return tuple(
            Choice("edge", part, name)
            for part, candidates in self._candidates()
            for name in candidates.edges
        )

    def _candidates(self) -> Iterator[tuple[str, Candidates]]:
        """What there is to pick from on each part, as things are at this step."""
        for part, made in self._made():
            candidates = self._memory.candidates.get(made.key)
            if candidates is None:
                solid = self._bench.solid(made)
                shapes = find_shapes(solid)
                flat: list[tuple[str, list[str]]] = []
                others: list[tuple[str, list[str]]] = []
                for face in shapes.faces:
                    if face.lasting:
                        is_flat = face.shape.geom_type == GeomType.PLANE
                        names = solid.names[face.shape]
                        (flat if is_flat else others).append((face.name, names))
                candidates = Candidates(
                    flat,
                    others,
                    [
                        edge.name
                        for edge in shapes.edges
                        if edge.lasting and edge.shape.geom_type == GeomType.LINE
                    ],
                )
                self._memory.candidates.put(made.key, candidates)
            yield part, candidates

    def _made(self) -> list[tuple[str, _Made]]:
        """This document's parts, as things are at this step."""
        parts = self._bench.parts
        return [(id, parts[id]) for id in self._parts if id in parts]

    def _flat_faces(self, on: str) -> tuple[Choice, ...]:
        """What a sketch can go on, as things are at this step."""
        return self._like(on, [(part, it.faces) for part, it in self._candidates()])

    def _faces(self, to: str) -> tuple[Choice, ...]:
        """What an extrude can go up to, as things are at this step."""
        every = [(part, [*it.faces, *it.others]) for part, it in self._candidates()]
        return self._like(to, every)

    def _like(
        self, on: str, faces: list[tuple[str, list[tuple[str, list[str]]]]]
    ) -> tuple[Choice, ...]:
        """What is most like the face that was used before comes first: pieces of that,
        then others of the same step."""
        lost = on.partition("[")[0]
        step = lost.partition("/")[0] + "/"
        found = [
            (Choice("face", part, name), names)
            for part, names_in in faces
            for name, names in names_in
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
                outside = self._outside(step, place.plane)
                self._result.places[step.id] = replace(place, outside=outside)
                # A constraint on something that is gone is left out, so this also has
                # to say which of them were found.
                tied = [(it, _spots(fixed)) for it, fixed in outside.items()]
                key = key_of(self._text(step), *tied)
                flat = self._solve(step, outside, key)
                self._result.sketches[step.id] = SketchResult(place.plane, flat, step)
                self._bench.sketch_keys[step.id] = key_of(key, plane_key(place.plane))
            case PlaneStep():
                self._result.planes[step.id] = self._plane(step)
            case Extrude():
                self._extrude(step)
            case _:
                raise StepError(f"A {step.kind} can't be built yet.")

    def _text(self, step: Step) -> Key:
        """Stands for all that a step says, and what each variable in it comes to."""
        # What people call a step, and their notes about it, change nothing.
        text = step.model_dump_json(exclude={"name", "note"}, warnings=False).encode()
        names = self._memory.names.get(key_of(text))
        if names is None:
            # Any text can be a formula, so this doesn't need to know which are.
            texts = [it for _, _, it in strings(step.model_dump(warnings=False))]
            tokens = (token["name"] for it in texts for token in TOKEN.finditer(it))
            names = tuple(sorted({name for name in tokens if name}))
            self._memory.names.put(key_of(text), names)
        return key_of(text, self._formulas.values(names))

    def _solve(self, sketch: Sketch, outside: Outside, key: Key) -> FlatSketch:
        flat = self._memory.flat.get(key)
        if flat is None:
            try:
                solved = solve(with_outside(sketch, outside), self._formulas)
                flat = FlatSketch(sketch, inside(solved))
            except (SketchError, FormulaError) as error:
                _raise_if_too_deep(error)
                flat = Refused(str(error))
            self._memory.flat.put(key, flat)
        if isinstance(flat, Refused):
            raise StepError(flat.why)
        return flat

    def _look_up[T](
        self,
        shelf: Shelf[T],
        on: str,
        more: Plain,
        find: Callable[[list[NamedSolid]], T],
    ) -> T:
        """Find something by the name of a face or edge, on any part.

        Every name says which step made the thing, so only parts with that step can have
        it. If it isn't there, all of them are searched, to say what there is instead.
        `more` is whatever else `find` depends on.
        """
        steps = set(steps_used("on", on))
        near = [made for _, made in self._made() if steps & made.steps]
        key = key_of(on, more, tuple(made.key for made in near))
        found = shelf.get(key)
        if found is None:
            try:
                found = find([self._bench.solid(made) for made in near])
            except StepError:
                return find([self._bench.solid(made) for _, made in self._made()])
            shelf.put(key, found)
        return found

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
        return self._look_up(
            self._memory.outside,
            name,
            plane_key(plane),
            lambda solids: self._find_outside(plane, name, solids),
        )

    def _find_outside(self, plane: Plane, name: str, solids: list[NamedSolid]) -> Fixed:
        try:
            edge, _ = find_edge(name, solids)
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

        def find(solids: list[NamedSolid]) -> SketchPlace:
            place = place_on(self._face(on, "on", solids))
            if place is None:
                message = f"\"{on}\" isn't flat, so it can't hold a sketch."
                raise PickAgain("on", on, message)
            return place

        return self._look_up(self._memory.places, on, None, find)

    def _face(self, on: str, field: str, solids: list[NamedSolid]) -> Face:
        try:
            return find_face(on, solids)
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
        return self._look_up(
            self._memory.bases,
            on,
            side,
            lambda solids: self._leaned_on(on, side, solids),
        )

    def _leaned_on(self, on: str, side: str | None, solids: list[NamedSolid]) -> Plane:
        """The same, on a flat face, or on an edge with a face beside it."""
        field = "place/on"
        if side is None:
            plane = face_plane(self._face(on, field, solids))
            if plane is None:
                message = f'"{on}" isn\'t flat, so no plane can lean from it.'
                raise PickAgain(field, on, message)
            return plane
        try:
            edge, faces = find_edge(on, solids)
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

    def _extrude(self, step: Extrude) -> None:
        sketch = self._steps[step.sketch]
        result = self._result.sketches.get(step.sketch)
        if not isinstance(sketch, Sketch) or result is None:
            raise StepError(f'Sketch "{step.sketch}" has a problem. Fix that first.')
        before = self._bench.parts.get(step.part)
        if before is None and step.operation != "new":
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)

        stop, stop_key = self._stop(step)
        extruding = _Extruding(step, sketch, result, self._formulas, stop)
        key = key_of(
            self._text(step),
            self._text(sketch),
            self._bench.sketch_keys[step.sketch],
            before.key if before else None,
            stop_key,
        )
        steps = (before.steps if before else frozenset()) | {step.id}
        made = _Made(key, before, steps, extruding.build)
        solid = None
        if key in self._memory.made:
            refused = self._memory.made.get(key)
        else:
            solid_before = self._bench.solid(before) if before else None
            try:
                solid = extruding.build(solid_before)
                refused = None
            except (StepError, SketchError, FormulaError, AreaLost) as error:
                _raise_if_too_deep(error)
                at = "areas" if isinstance(error, AreaLost) else ""
                refused = Refused(str(error), at)
            except WrongFace as error:
                refused = Refused(str(error), TARGET)
            except NotReached as error:
                refused = Refused(str(error))
            # Any other error is Open CASCADE's. Those are tried again every time.
            self._memory.made.put(key, refused)
        if refused and refused.field == TARGET:
            assert isinstance(step.extent, FaceExtent)
            raise PickAgain(TARGET, step.extent.face, refused.why)
        if refused:
            raise (AreaLost if refused.field == "areas" else StepError)(refused.why)
        self._bench.put(step.part, made, solid)

    def _stop(self, step: Extrude) -> tuple["_Stop", Plain]:
        """What an extrude goes up to, apart from its own part, and what that is made
        from."""
        if isinstance(step.extent, FaceExtent):
            name = step.extent.face
            target = self._look_up(
                self._memory.targets,
                name,
                None,
                lambda solids: own_copy(self._face(name, TARGET, solids)),
            )
            steps = set(steps_used("face", name))
            near = [made.key for _, made in self._made() if steps & made.steps]
            return target, tuple(near)
        is_next = isinstance(step.extent, OpenExtent) and step.extent.kind == "next"
        if is_next and step.operation == "new":
            others = [made for _, made in self._made()]
            keys = tuple(made.key for made in others)
            return lambda: [self._bench.solid(made) for made in others], keys
        return None, None


type _Stop = Face | Callable[[], list[NamedSolid]] | None
"""A face, or the other parts. Those are only fetched when they are needed."""


@dataclass(frozen=True)
class _Extruding:
    """One extrude or cut. It can only get at what is in its key: see `_extrude`."""

    step: Extrude
    sketch: Sketch
    result: SketchResult
    formulas: Formulas
    stop: _Stop

    def build(self, part: NamedSolid | None) -> NamedSolid:
        step = self.step
        pieces = self._pieces(part)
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
        if _about_same(changed.raw.volume, part.raw.volume) and not does_something(
            step.operation, part, pieces
        ):
            if step.operation == "add":
                raise StepError("This adds nothing. It is all inside the part.")
            message = "This cut misses the part. Check where the sketch is, and which "
            raise StepError(message + 'way the cut goes ("reverse" turns it round).')
        return changed

    def _pieces(self, part: NamedSolid | None) -> list[NamedSolid]:
        """What to add or cut, one solid or more for each area."""
        step, plane = self.step, self.result.plane
        way = plane.z_dir * (-1 if step.reverse else 1)
        match step.extent:
            case DistanceExtent():
                distance = self.formulas.length(step.extent.distance)
                if distance <= 0:
                    raise StepError("The distance has to be more than 0.")
                back = 0.0
                if step.extent.back is not None:
                    back = self.formulas.length(step.extent.back)
                    if back <= 0:
                        message = "The distance the other way has to be more than 0. "
                        raise StepError(message + "Leave it out to go one way.")
                return self._by_distance(way, distance, back)
            case OpenExtent(kind="all") if step.operation == "cut" and part:
                # Just past the far side of a ball around the part.
                box = part.raw.bounding_box()
                size = (box.max - box.min).length
                offset = (box.center() - plane.origin).dot(way)
                distance = max(offset + size / 2, 0) + 1
                # From a plane both ways, as the part can be on either side.
                both = is_plane(self.sketch.on)
                back = max(size / 2 - offset, 0) + 1 if both else 0.0
                return self._by_distance(way, distance, back)
            case OpenExtent(kind="all"):
                raise StepError("Going through all only works for a cut.")
            case OpenExtent():
                if step.operation == "cut":
                    assert part
                    found = [push_through_next(it, part) for it in self._pushes(way)]
                else:
                    parts = [part] if part and not callable(self.stop) else []
                    if callable(self.stop):
                        parts = self.stop()
                    if not parts:
                        message = "There is no other part yet to go up to. Use a "
                        raise StepError(message + "distance.")
                    found = [push_to_next(it, parts) for it in self._pushes(way)]
                return [solid for solids in found for solid in solids]
            case FaceExtent():
                assert isinstance(self.stop, Face)
                stop = self.stop
                return [push_to_face(it, stop) for it in self._pushes(way)]

    def _by_distance(
        self, way: Vector, distance: float, back: float
    ) -> list[NamedSolid]:
        pushes = self._pushes(way, back)
        return [push.by(distance + back) for push in pushes]

    def _pushes(self, way: Vector, back: float = 0) -> list[Push]:
        """Each area, ready to go this way, starting this far behind the sketch."""
        step, areas = self.step, self.result.areas
        plane = _moved(self.result.plane, way * -back) if back else self.result.plane
        regions = areas.whole() if step.areas is None else areas.pick(_names_in(step))
        called = {shape.id: shape.name for shape in self.sketch.shapes if shape.name}
        return [
            Push(step.id, make_face(areas, region, plane), way, step.reverse, called)
            for region in regions
        ]


def _spots(fixed: Fixed) -> Plain:
    return fixed.radius, tuple(fixed.points)


def _raise_if_too_deep(error: Exception) -> None:
    """How deeply a formula can be nested depends on what called this, and that isn't in
    any key. So this refusal can't be remembered."""
    cause: BaseException | None = error
    while cause:
        if isinstance(cause, RecursionError):
            raise error
        cause = cause.__cause__ or cause.__context__  # `from None` leaves it there.


def _moved(plane: Plane, by: Vector) -> Plane:
    return Plane(plane.origin + by, plane.x_dir, plane.z_dir)


def _names_in(step: Extrude) -> list[list[str]]:
    return [area.around for area in step.areas or []]


def _about_same(a: float, b: float) -> bool:
    """So near that only a closer look can tell."""
    return abs(a - b) <= 1e-6 * max(a, b)
