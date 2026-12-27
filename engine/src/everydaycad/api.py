"""The Python API: make a model, change it, measure it and take its picture.

A `Model` only edits the data of its file. Solids are rebuilt from that data when
something asks for them, so they always match it. Loading this module doesn't load the
CAD libraries, which take seconds. The first measurement does.
"""

import math
import re
import time
import warnings
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from itertools import count, pairwise
from pathlib import Path
from typing import TYPE_CHECKING, Literal, override

from pydantic import BaseModel, ValidationError

from everydaycad import format
from everydaycad import format_types as ft
from everydaycad.format import FormatError, Problem
from everydaycad.format_types import Size
from everydaycad.formulas import Formulas
from everydaycad.kept import SUFFIX, Seen, Source, keep, look, sha256

if TYPE_CHECKING:
    from build123d import Compound, Solid

    from everydaycad.measure import Corner, Edge, Exact, Face, Measured
    from everydaycad.picture import View
    from everydaycad.rebuild import Rebuild

CORNERS = ((0, 0), (1, 0), (1, 1), (0, 1))


class BuildError(ValueError):
    """The model can't be built as it stands. `problems` says what to fix, and where."""

    def __init__(self, problems: list[Problem]) -> None:
        super().__init__("\n".join(map(str, problems)))
        self.problems = problems


class NotFound(KeyError):
    """Nothing, or more than one thing, has this id or name."""

    @override
    def __str__(self) -> str:
        return str(self.args[0])


class Lookup[T](Mapping[str, T]):
    """Things by id, or by name when only one has it. For reading, not for changing."""

    def __init__(
        self, what: str, things: dict[str, T], names: Mapping[str, str], hint: str = ""
    ) -> None:
        self._what = what
        self._things = things
        self._names = names
        self._hint = hint

    @override
    def __getitem__(self, key: str) -> T:
        if key in self._things:
            return self._things[key]
        ids = [id for id, name in self._names.items() if name == key]
        if len(ids) == 1:
            return self._things[ids[0]]
        if ids:
            message = f'More than one {self._what} is called "{key}". Use an id: '
            raise NotFound(f"{message}{', '.join(ids)}.")
        there = ", ".join(self._things) or "none"
        raise NotFound(f'There is no {self._what} "{key}". There is: {there}.')

    def __setitem__(self, key: str, value: object) -> None:
        raise TypeError(f"This is only for looking things up. {self._hint}".strip())

    @override
    def __iter__(self) -> Iterator[str]:
        return iter(self._things)

    @override
    def __len__(self) -> int:
        return len(self._things)

    @override
    def __repr__(self) -> str:
        return repr(self._things)


def _make[T: BaseModel](model: type[T], /, **fields: object) -> T:
    """Make a piece of the file, or say in plain words what is wrong with it."""
    try:
        return model.model_validate(fields)
    except ValidationError as error:
        raise ValueError(format.explain(error)) from None


def new(name: str) -> "Model":
    """Start an empty model, with one document of this name."""
    file = ft.EcadFile(version=1, variables=[], documents=[])
    id = format.new_id(file, "document", name)
    document = ft.EcadDocument(id=id, name=name, parts=[], steps=[], joints=[])
    file.documents.append(document)
    return Model(file)


def open(path: str | Path) -> "Model":
    """Open a file. Saving makes a new one beside it, and leaves this one alone."""
    seen = look(Path(path))
    model = Model(format.parse(seen.data)[0], seen)
    model.path = Path(path)
    return model


def _source(seen: Seen) -> ft.BasedOn:
    return ft.BasedOn(file=seen.path.name, sha256=sha256(seen.data))


class Model:
    """A file's data. `file` holds all of it, and can be edited directly too."""

    def __init__(self, file: ft.EcadFile, seen: Seen | None = None) -> None:
        self.file = file
        self.path = seen.path if seen else None
        """The file this was opened from, or last saved as."""
        self._source = _source(seen) if seen else None
        self._seen = [seen] if seen else []
        """The versions this was made from, which the next save keeps."""
        self._built: tuple[str, Rebuild] | None = None
        self._measured: dict[str, Measured] = {}

    # What is in it. Each of these finds things by id, or by name.

    @property
    def variables(self) -> Lookup[Size]:
        values = {variable.name: variable.value for variable in self.file.variables}
        return Lookup("variable", values, {}, "Use set_variable to change one.")

    @property
    def parts(self) -> Lookup["Part"]:
        found = {p.id: Part(self, p, d) for d in self.file.documents for p in d.parts}
        return Lookup("part", found, {id: part.name for id, part in found.items()})

    @property
    def steps(self) -> Lookup["Step[ft.Step]"]:
        return self._find("step", lambda step, home: Step(self, step, home))

    @property
    def sketches(self) -> Lookup["Sketch"]:
        return self._find(
            "sketch",
            lambda step, home: (
                Sketch(self, step, home) if isinstance(step, ft.Sketch) else None
            ),
        )

    @property
    def extrudes(self) -> Lookup["Extrude"]:
        """Everything extruded or cut."""
        return self._find(
            "extrude",
            lambda step, home: (
                Extrude(self, step, home) if isinstance(step, ft.Extrude) else None
            ),
        )

    def _find[T](
        self, what: str, wrap: Callable[[ft.Step, ft.EcadDocument], T | None]
    ) -> Lookup[T]:
        found: dict[str, T] = {}
        names: dict[str, str] = {}
        for home in self.file.documents:
            for step in home.steps:
                if (thing := wrap(step, home)) is not None:
                    found[step.id] = thing
                    names[step.id] = step.name
        return Lookup(what, found, names)

    # Changing it

    def set_variable(self, name: str, value: Size, note: str | None = None) -> None:
        """Add a variable, or change it. Leaving out the note keeps the old one."""
        if name in format.RESERVED:
            raise ValueError(f'Formulas already use the name "{name}". Pick another.')
        changed = _make(ft.Variable, name=name, value=value, note=note)
        variables = [v for v in self.file.variables if v.name != name]
        Formulas([*variables, changed]).quantity(name)  # refuses a bad formula
        for variable in self.file.variables:
            if variable.name == name:
                variable.value = value
                variable.note = note or variable.note
                return
        self.file.variables.append(changed)

    def add_part(
        self, name: str, document: str | None = None, *, note: str | None = None
    ) -> "Part":
        """Add a part. It stays empty until something is extruded into it."""
        home = self._document(document)
        id = format.new_id(self.file, "part", name)
        part = _make(ft.Part, id=id, name=name, note=note)
        home.parts.append(part)
        return Part(self, part, home)

    def add_sketch(
        self,
        name: str,
        on: str = "XY",
        *,
        note: str | None = None,
        document: str | None = None,
    ) -> "Sketch":
        """Start a sketch that isn't in a part yet. See `Part.add_sketch` for `on`."""
        return self._add_sketch(name, on, note, None, self._document(document))

    def _add_sketch(
        self,
        name: str,
        on: str,
        note: str | None,
        part: str | None,
        home: ft.EcadDocument,
    ) -> "Sketch":
        step = _make(
            ft.Sketch,
            id=format.new_id(self.file, "step", name),
            name=name,
            kind="sketch",
            note=note,
            part=part,
            on=format.with_ids(home, on),
            points=[],
            shapes=[],
            constraints=[],
            dimensions=[],
        )
        home.steps.append(step)
        return Sketch(self, step, home)

    def add_revolute(
        self,
        name: str,
        fixed: "Part",
        turning: "Part",
        *,
        at: tuple[Size, Size, Size],
        direction: tuple[float, float, float],
        limits: tuple[Size, Size] | None = None,
        note: str | None = None,
    ) -> ft.Revolute:
        """Add a hinge through the point `at`. It is stored, but moves nothing yet."""
        for part in (fixed, turning):
            if part._model is not self or not part._is_here():
                raise ValueError(f'Part "{part.id}" isn\'t in this model.')
        if fixed._home is not turning._home:
            raise ValueError("Both parts have to be in the same document.")
        if fixed.id == turning.id:
            raise ValueError("A joint needs two different parts.")
        formulas = Formulas(self.file.variables)
        for size in at:
            formulas.length(size)
        for size in limits or ():
            formulas.angle(size)
        joint = _make(
            ft.Revolute,
            id=format.new_id(self.file, "joint", name),
            name=name,
            kind="revolute",
            note=note,
            parts=(fixed.id, turning.id),
            at=at,
            direction=direction,
            limits=_make(ft.Limits, min=limits[0], max=limits[1]) if limits else None,
        )
        fixed._home.joints.append(joint)
        return joint

    def _document(self, id: str | None) -> ft.EcadDocument:
        documents = {d.id: d for d in self.file.documents}
        if id is None and len(documents) == 1:
            return self.file.documents[0]
        if id not in documents:
            raise ValueError(f"Say which document: {', '.join(documents)}.")
        return documents[id]

    # Building, measuring and drawing it

    def rebuild(self) -> "Rebuild":
        """Every solid and every problem. Unlike measuring, this never raises."""
        from everydaycad.rebuild import Rebuild, rebuild

        try:
            text = format.to_text(self.file)
        except FormatError as error:
            return Rebuild(problems=list(error.problems))
        if self._built is None or self._built[0] != text:
            self._built = (text, rebuild(format.parse(text)[0]))
            self._measured = {}
        return self._built[1]

    @property
    def problems(self) -> list[Problem]:
        """What is wrong with the model, if anything."""
        return self.rebuild().problems

    def picture(
        self,
        path: str | Path,
        view: "View" = "corner",
        size: tuple[int, int] = (1200, 900),
    ) -> Path:
        """Save a PNG of every part, replacing any older picture of that name."""
        from everydaycad.picture import draw

        path = Path(path)
        if path.suffix.lower() != ".png":
            raise ValueError("A picture's name has to end in .png.")
        solids = [part.solid for part in self.parts.values() if part._has_steps()]
        if not solids:
            raise ValueError("There is nothing to draw yet.")
        path.write_bytes(draw(solids, view, size))
        return path

    def export(self, path: str | Path) -> Path:
        """Save every part and joint as a `.glb` for Blender and Godot, replacing any
        older one of that name. See `docs/blender-and-godot.md`."""
        from everydaycad.gltf import to_glb

        path = Path(path)
        if path.suffix.lower() != ".glb":
            raise ValueError("The name of an export has to end in .glb.")
        made = [part.solid for part in self.parts.values() if part._has_steps()]
        if not made:
            raise ValueError("There is nothing to export yet.")
        built = self.rebuild()
        joints = [p for p in built.problems if "/joints/" in p.where]
        if joints:
            raise BuildError(joints)
        format.write_bytes(to_glb(self.file, built.parts), path)
        return path

    # Saving it

    def save(self, path: str | Path | None = None, *, overwrite: bool = False) -> Path:
        """Save as a new file, and return its path.

        Without a path, `hammer.ecad.json` becomes `hammer-2.ecad.json` beside it, or
        the next free number. An existing file is only replaced when you give its path
        and `overwrite=True`. This also keeps the versions that `changes_in` and
        `combine` need, and warns if it can't.
        """
        if path is None and overwrite:
            raise ValueError("Give the path of the file to overwrite.")
        if path is None and self.path is None:
            raise ValueError("This model is new, so say where to save it.")
        if path is not None and not str(path).endswith(SUFFIX):
            raise ValueError(f"The file's name has to end in {SUFFIX}.")

        file = self.file.model_copy()
        in_place = _same_file(path, self.path)
        if self._source and not in_place:
            file.based_on = self._source
        text = format.to_text(file)  # refuses bad data before any writing
        opened = self._source if in_place else None

        if path is None:
            target = next(p for p in self._numbered() if _claim(p))
            claimed = True
        else:
            target = Path(path)
            claimed = _claim(target)
            if not claimed and not overwrite:
                message = f"{target} already exists. Pass overwrite=True to replace it."
                raise FileExistsError(message)

        def unchanged() -> None:
            if opened and format.based_on(target).sha256 != opened.sha256:
                message = f"{target} was changed by something else. Open it again."
                raise ValueError(message)

        moment = time.time_ns()
        try:
            format.write_text(text, target, unchanged)
        except BaseException:
            if claimed:
                target.unlink()
            raise
        self.file.based_on = file.based_on
        self.path = target
        written = Seen(target.absolute(), text.encode(), moment)
        self._source = _source(written)
        self._keep(written)
        self._seen = [written]
        return target

    def _keep(self, written: Seen) -> None:
        """The file is saved by now, so trouble here is only a warning."""
        made_from: list[Source] = []
        try:
            for seen in self._seen:
                made_from.append(keep(seen))
            keep(written, made_from)
        except OSError as error:
            warnings.warn(
                f"{written.path.name} is saved, but its history couldn't be kept: "
                f"{error}. For this file, changes_in() won't work, and combine() may "
                "need the version both started from as base.",
                stacklevel=3,
            )

    def _numbered(self) -> Iterator[Path]:
        """hammer-2, or one more than the highest number that is in the folder."""
        assert self.path
        name = self.path.name.removesuffix(SUFFIX).removesuffix(".json")
        stem = re.sub("-[0-9]+$", "", name) or name
        pattern = re.compile(rf"{re.escape(stem)}-([0-9]+){re.escape(SUFFIX)}")
        names = [self.path.name, *(path.name for path in self.path.parent.iterdir())]
        found = [int(match[1]) for name in names if (match := pattern.fullmatch(name))]
        for n in count(max(found, default=1) + 1):
            yield self.path.with_name(f"{stem}-{n}{SUFFIX}")


def _same_file(a: str | Path | None, b: Path | None) -> bool:
    if a is None or b is None or not Path(a).exists() or not b.exists():
        return False
    return Path(a).samefile(b)


def _claim(path: Path) -> bool:
    """Take a file name, unless it is in use, even if two agents save at once."""
    try:
        path.touch(exist_ok=False)
    except FileExistsError:
        return False
    return True


class Part:
    """One part of a model."""

    def __init__(self, model: Model, part: ft.Part, home: ft.EcadDocument) -> None:
        self._model = model
        self._part = part
        self._home = home

    @property
    def id(self) -> str:
        return self._part.id

    @property
    def name(self) -> str:
        return self._part.name

    def rename(self, name: str) -> None:
        """Change the name. The id stays, so nothing else changes."""
        _make(ft.Part, id=self.id, name=name)
        self._part.name = name

    @property
    def note(self) -> str | None:
        return self._part.note

    @note.setter
    def note(self, note: str | None) -> None:
        self._part.note = _make(ft.Part, id=self.id, name=self.name, note=note).note

    def remove(self) -> None:
        """Take out a part that no step or joint uses."""
        users = [f'step "{s.id}"' for s in self._home.steps if s.part == self.id]
        users += [f'joint "{j.id}"' for j in self._home.joints if self.id in j.parts]
        _refuse_if_used(f'Part "{self.id}"', users)
        self._home.parts[:] = [p for p in self._home.parts if p is not self._part]

    def _is_here(self) -> bool:
        return any(part is self._part for part in self._home.parts)

    # Building it

    def add_sketch(
        self, name: str, on: str = "XY", *, note: str | None = None
    ) -> "Sketch":
        """Start a sketch on "XY", "XZ" or "YZ", or on a face, such as `plate.top` for
        the `plate` that `extrude` gave back."""
        return self._model._add_sketch(name, on, note, self.id, self._home)

    def extrude(
        self,
        sketch: "Sketch",
        distance: Size,
        *,
        back: Size | None = None,
        name: str | None = None,
        reverse: bool = False,
        keep_lines: bool = False,
        note: str | None = None,
    ) -> "Extrude":
        """Push a sketch into a solid, the way the sketch faces.

        The first one makes the part, and is named after it. Later ones add to it.
        `back` is how far it goes the other way too. Where a later one meets the part,
        flush faces become one, unless `keep_lines` is set.
        """
        first = not self._has_steps()
        if first and keep_lines:
            raise ValueError("There is nothing to join yet, so no lines to keep.")
        extent = self._by_distance(distance, back)
        if name is None:
            name = self.name if first else f"{self.name} add"
        operation = "new" if first else "add"
        return self._extrude(
            sketch, extent, name, operation, reverse, note, keep_lines=keep_lines
        )

    def cut(
        self,
        sketch: "Sketch",
        distance: Size | None = None,
        *,
        back: Size | None = None,
        name: str | None = None,
        reverse: bool | None = None,
        note: str | None = None,
    ) -> "Extrude":
        """Cut a sketch out of the part, all the way through unless given a distance.

        From a face it goes into the solid. From a plane, all the way through is both
        ways, and a distance goes the way the plane faces. `reverse` turns it round, and
        `back` is how far it goes the other way too.
        """
        if distance is None and back is not None:
            raise ValueError("Give the distance as well as how far to go back.")
        extent = (
            ft.OpenExtent(kind="all")
            if distance is None
            else self._by_distance(distance, back)
        )
        name = f"{self.name} cut" if name is None else name
        return self._extrude(sketch, extent, name, "cut", reverse, note)

    def _extrude(
        self,
        sketch: "Sketch",
        extent: ft.Extent,
        name: str,
        operation: Literal["add", "cut", "new"],
        reverse: bool | None,
        note: str | None,
        *,
        keep_lines: bool = False,
    ) -> "Extrude":
        if not isinstance(sketch, Sketch):  # a script may pass an id
            message = "Pass the sketch itself, as add_sketch gave it back"
            raise TypeError(f'{message}, or model.sketches["its id"].')
        if sketch._model is not self._model or not sketch._is_here():
            raise ValueError(f'Sketch "{sketch.id}" isn\'t in this model.')
        if sketch._home is not self._home:
            raise ValueError(f'Sketch "{sketch.id}" is in another document.')
        if not self._is_here():
            raise ValueError(f'Part "{self.id}" isn\'t in this model.')
        if reverse is None:  # a cut from a face goes into the solid
            reverse = "/" in sketch.on
        step = _make(
            ft.Extrude,
            id=format.new_id(self._model.file, "step", name),
            name=name,
            kind="extrude",
            note=note,
            part=self.id,
            operation=operation,
            sketch=sketch.id,
            extent=extent,
            reverse=reverse,
            keep_lines=keep_lines,
        )
        self._home.steps.append(step)
        return Extrude(self._model, step, self._home)

    def _by_distance(self, distance: Size, back: Size | None) -> ft.DistanceExtent:
        _above_zero(self._model, "The distance", distance)
        if back is not None:
            _above_zero(self._model, "The distance the other way", back)
        return _make(ft.DistanceExtent, kind="distance", distance=distance, back=back)

    def _has_steps(self) -> bool:
        return any(
            isinstance(step, ft.Extrude) and step.part == self.id
            for step in self._home.steps
        )

    # Measuring it. Each of these raises BuildError if a step it depends on has a
    # problem, because the size of a part that is missing a step looks right and isn't.

    @property
    def solid(self) -> "Solid | Compound":
        """The build123d solid, for anything this API doesn't cover."""
        built = self._model.rebuild()
        steps = self._depends_on()
        blocking = [p for p in built.problems if _blocks(p, self._home.id, steps)]
        if blocking:
            raise BuildError(blocking)
        if self.id not in built.parts:
            nothing = [Problem(f"parts/{self.id}", "Nothing makes it yet.")]
            raise BuildError(built.problems if self._has_steps() else nothing)
        return built.parts[self.id].shape

    def _depends_on(self) -> set[str]:
        """The steps that shape this part, or a face that one of those is drawn on."""
        by_id = {step.id: step for step in self._home.steps}
        parts = {self.id}
        found: set[str] = set()
        for step in reversed(self._home.steps):  # a step only uses earlier ones
            solid = not isinstance(step, ft.Sketch)
            if step.id in found or (solid and step.part in parts):
                used = format.uses(step)
                found |= {step.id, *used}
                parts |= {
                    by_id[id].part or ""
                    for id in used
                    if id in by_id and not isinstance(by_id[id], ft.Sketch)
                }
        return found

    @property
    def volume(self) -> float:
        """In cubic mm."""
        from everydaycad.measure import volume

        return _tidy(volume(self.solid))

    @property
    def size(self) -> tuple[float, float, float]:
        """The part's box in x, y and z."""
        from everydaycad.measure import triple

        return triple(self.solid.bounding_box().size)

    @property
    def faces(self) -> list["Face"]:
        return self._measured().faces

    @property
    def edges(self) -> list["Edge"]:
        """Where two faces meet."""
        return self._measured().edges

    @property
    def corners(self) -> list["Corner"]:
        """Where edges end."""
        return self._measured().corners

    def face(self, name: str) -> "Face":
        """The one face with this name, such as `plate/top`. Raises an error that says
        what there is, if the name doesn't fit exactly one."""
        return self._measured().face(name)

    def edge(self, name: str) -> "Edge":
        """The one edge with this name, such as `plate/l1 & plate/top`."""
        return self._measured().edge(name)

    def corner(self, name: str) -> "Corner":
        """The one corner with this name, such as `plate/l1 & plate/l2 & plate/top`."""
        return self._measured().corner(name)

    def _measured(self) -> "Measured":
        from everydaycad.measure import measure

        _ = self.solid  # raises if it can't be built
        known = self._model._measured
        if self.id not in known:
            known[self.id] = measure(self._model.rebuild().parts[self.id])
        return known[self.id]


type Measurable = "Part | Face | Edge | Corner"


def distance(a: Measurable, b: Measurable) -> float:
    """The shortest way between two parts, faces, edges or corners. 0 if they touch."""
    from everydaycad import measure

    return measure.distance(_exact(a), _exact(b))


def angle(a: Measurable, b: Measurable) -> float | None:
    """Between two straight edges or flat faces, from 0 to 90 degrees. None for
    anything else."""
    from everydaycad import measure

    return measure.angle(_exact(a), _exact(b))


def _exact(thing: Measurable) -> "Exact":
    return thing.solid if isinstance(thing, Part) else thing.exact


def _tidy(value: float) -> float:
    from everydaycad.measure import tidy

    return tidy(value)


def _blocks(problem: Problem, document: str, steps: set[str]) -> bool:
    match problem.where.split("/"):
        case ["documents", id, "steps", step, *_]:
            return id == document and step in steps
        case ["documents", _, "joints", *_] | ["variables", *_]:
            return False  # a step that uses a bad variable has a problem of its own
        case _:
            return True


def _above_zero(model: Model, what: str, size: Size) -> float:
    length = Formulas(model.file.variables).length(size)
    if length <= 0:
        raise ValueError(f"{what} has to be more than 0.")
    return length


def _refuse_if_used(what: str, users: list[str]) -> None:
    if users:
        raise ValueError(f"{what} is still used by {', '.join(users)}.")


class Step[T: ft.Step]:
    """One step of a model."""

    def __init__(self, model: Model, data: T, home: ft.EcadDocument) -> None:
        self._model = model
        self._home = home
        self.data = data
        """The step as it is in the file. Changing a field changes the model."""

    @property
    def id(self) -> str:
        return self.data.id

    @property
    def name(self) -> str:
        return self.data.name

    def rename(self, name: str) -> None:
        """Change the name. The id stays, so nothing else changes."""
        _make(ft.Part, id=self.id, name=name)
        self.data.name = name

    def remove(self) -> None:
        """Take out a step that no other step needs."""
        step = self.data
        first = isinstance(step, ft.Extrude) and step.operation == "new"
        users = [
            f'step "{other.id}"'
            for other in self._home.steps
            if other is not step
            and (
                self.id in format.uses(other)
                or (
                    first
                    and other.part == step.part
                    and not isinstance(other, ft.Sketch)
                )
            )
        ]
        _refuse_if_used(f'Step "{self.id}"', users)
        self._home.steps[:] = [s for s in self._home.steps if s is not step]

    def _is_here(self) -> bool:
        return any(step is self.data for step in self._home.steps)


class Extrude(Step[ft.Extrude]):
    """Something extruded or cut, and the names of the faces it made."""

    @property
    def top(self) -> str:
        """The end on the side its sketch faces."""
        return f"{self.id}/top"

    @property
    def bottom(self) -> str:
        """The other end. For a pocket cut into a face, its floor."""
        return f"{self.id}/bottom"

    def side(self, shape: str) -> str:
        """The side that a line or circle of its sketch made, by the id or name of that
        line or circle."""
        return f"{self.id}/{self._model.sketches[self.data.sketch].shape(shape).id}"


@dataclass(frozen=True)
class Rectangle:
    """The ids of what a rectangle added."""

    bottom_line: str
    right_line: str
    top_line: str
    left_line: str
    width_id: str
    height_id: str


@dataclass(frozen=True)
class Circle:
    """The ids of what a circle added."""

    circle_id: str
    diameter_id: str


@dataclass(frozen=True)
class Arc:
    """The ids of what an arc added."""

    arc_id: str
    start: str
    end: str
    center: str
    radius_id: str


@dataclass(frozen=True)
class Polygon:
    """The ids of what a polygon added."""

    lines: list[str]
    """Its sides, counter-clockwise from the bottom one."""
    center: str
    size_id: str
    """The dimension that holds `side` or `across`."""


@dataclass(frozen=True)
class Slot:
    """The ids of what a slot added."""

    right_line: str
    """The side on your right, going from start to end."""
    left_line: str
    start_arc: str
    end_arc: str
    width_id: str


class Sketch(Step[ft.Sketch]):
    """One sketch of a model."""

    @property
    def on(self) -> str:
        return self.data.on

    def put_on(self, on: str) -> None:
        """Move the sketch to another plane or face, such as `plate.top`. If its face is
        lost, the problem's `choices` are the names there are to pick from."""
        on = format.with_ids(self._home, on)
        self.data.on = _make(ft.Sketch, **{**self.data.model_dump(), "on": on}).on

    @property
    def dimensions(self) -> Lookup[Size]:
        values = {dimension.id: dimension.value for dimension in self.data.dimensions}
        return Lookup("dimension", values, {}, "Use set_dimension to change one.")

    def shape(self, id: str) -> ft.Shape:
        """The line or circle with this id, or with this name if only one has it."""
        shapes = {shape.id: shape for shape in self.data.shapes}
        if id in shapes:
            return shapes[id]
        named = [shape for shape in shapes.values() if shape.name == id]
        if len(named) == 1:
            return named[0]
        if named:
            ids = ", ".join(shape.id for shape in named)
            message = f'Sketch "{self.id}" has more than one "{id}". Use an id: {ids}.'
            raise ValueError(message)
        message = f'Sketch "{self.id}" has no line or circle "{id}".'
        raise ValueError(f"{message} There is: {', '.join(shapes) or 'none'}.")

    def name_shape(self, id: str, name: str | None) -> None:
        """Name a line or circle, and the side it makes. None takes the name away. The
        id stays, so nothing else changes."""
        shape = self.shape(id)
        if name is not None and (wrong := format.shape_name_problem(name)):
            raise ValueError(wrong)
        shape.name = name

    def set_dimension(self, id: str, value: Size, note: str | None = None) -> None:
        """Change a dimension. Leaving out the note keeps the old one."""
        dimension = self._dimension_called(id)
        if dimension.kind == "angle":
            Formulas(self._model.file.variables).angle(value)
        elif dimension.kind in {"horizontal", "vertical"}:
            if self._length(value) < 0:
                raise ValueError(f"{id} can't be less than 0.")
        else:
            _above_zero(self._model, id, value)
        fields = {**dimension.model_dump(warnings=False), "value": value, "note": note}
        note = _make(ft.Dimension, **fields).note  # refuses anything but text
        dimension.value = value
        dimension.note = note or dimension.note

    def remove_dimension(self, id: str) -> None:
        """Take out a dimension. The shape stays the size it is now."""
        dimension = self._dimension_called(id)
        if result := self._model.rebuild().sketches.get(self.id):
            for point in self.data.points:
                x, y = result.solved.points[point.id]
                point.at = (_tidy(x), _tidy(y))
            for shape in self.data.shapes:
                if isinstance(shape, ft.Circle):
                    shape.radius = _tidy(result.solved.radii[shape.id])
        self.data.dimensions.remove(dimension)

    def _dimension_called(self, id: str) -> ft.Dimension:
        _ = self.dimensions[id]  # says what there is, if this isn't
        return next(d for d in self.data.dimensions if d.id == id)

    def rectangle(
        self, width: Size, height: Size, at: tuple[Size, Size] = (0, 0)
    ) -> Rectangle:
        """Add a rectangle, with its lower left corner at `at`.

        On a face, 0, 0 is the document's origin moved straight onto that face.
        """
        x, y = (self._length(value) for value in at)
        w = _above_zero(self._model, "The width", width)
        h = _above_zero(self._model, "The height", height)
        points = [self._point(x + w * right, y + h * up) for right, up in CORNERS]
        lines = [self._line(points[i], points[(i + 1) % 4]) for i in range(4)]
        for i, line in enumerate(lines):
            self._level("vertical" if i % 2 else "horizontal", [line])
        width_id = self._dimension("distance", [lines[0]], width)
        height_id = self._dimension("distance", [lines[1]], height)
        self._place(points[0], at)
        return Rectangle(*lines, width_id=width_id, height_id=height_id)

    def circle(self, diameter: Size, at: tuple[Size, Size] = (0, 0)) -> Circle:
        """Add a circle, with its center at `at`. See `rectangle` for where 0, 0 is."""
        x, y = (self._length(value) for value in at)
        radius = _above_zero(self._model, "The diameter", diameter) / 2
        center = self._point(x, y)
        id = self._new_id("o")
        shape = ft.Circle(id=id, kind="circle", center=center, radius=radius)
        self.data.shapes.append(shape)
        diameter_id = self._dimension("diameter", [id], diameter)
        self._place(center, at)
        return Circle(id, diameter_id)

    def point(self, at: tuple[Size, Size]) -> str:
        """Add a point to build on, and give back its id."""
        x, y = self._spot(at)
        id = self._point(x, y)
        self._place(id, at)
        return id

    def arc(
        self,
        start: tuple[Size, Size],
        end: tuple[Size, Size],
        radius: Size,
        *,
        long: bool = False,
    ) -> Arc:
        """Add an arc from `start` to `end`, going counter-clockwise.

        Swap the two to bend it the other way. `long` goes the long way round, which is
        more than half a circle. For exactly half, the radius is half the distance
        between the ends.
        """
        a, b = self._spot(start), self._spot(end)
        r = _above_zero(self._model, "The radius", radius)
        across = math.dist(a, b)
        if across == 0:
            raise ValueError("An arc can't end where it starts.")
        if r < across / 2 - 1e-6:
            message = f"The ends are {across:g} mm apart, so the radius has to be at"
            raise ValueError(f"{message} least {across / 2:g} mm.")
        # The center is on the left of the way from start to end, or for a long arc on
        # the right.
        off = math.sqrt(max(0, r**2 - (across / 2) ** 2)) / across
        off = -off if long else off
        dx, dy = b[0] - a[0], b[1] - a[1]
        first, last = self._point(*a), self._point(*b)
        center = self._point((a[0] + b[0]) / 2 - dy * off, (a[1] + b[1]) / 2 + dx * off)
        id = self._arc(center, first, last)
        radius_id = self._dimension("radius", [id], radius)
        self._place(first, start)
        self._place(last, end)
        return Arc(id, first, last, center, radius_id)

    def polygon(
        self,
        sides: int,
        *,
        side: Size | None = None,
        across: Size | None = None,
        at: tuple[Size, Size] = (0, 0),
    ) -> Polygon:
        """Add a shape with equal sides, with its center at `at` and its bottom level.

        Give either `side`, how long each one is, or `across`, the distance between
        opposite sides. Only an even number of sides has those.
        """
        if isinstance(sides, bool) or not isinstance(sides, int) or sides < 3:
            raise ValueError("A polygon needs a whole number of sides, at least 3.")
        if side is not None and across is None:
            size, half = side, math.sin(math.pi / sides)
        elif across is not None and side is None:
            if sides % 2:
                message = f"With {sides} sides, none are opposite each other."
                raise ValueError(f"{message} Use `side` for the size.")
            size, half = across, math.cos(math.pi / sides)
        else:
            raise ValueError("Give a polygon either `side` or `across`.")
        x, y = self._spot(at)
        radius = _above_zero(self._model, "The size", size) / 2 / half
        center = self._point(x, y)
        first = -math.pi / 2 - math.pi / sides
        turns = [first + math.tau * i / sides for i in range(sides)]
        corners = [
            self._point(x + radius * math.cos(turn), y + radius * math.sin(turn))
            for turn in turns
        ]
        lines = [self._line(a, b) for a, b in pairwise([*corners, corners[0]])]
        self._keep_regular(lines, center)
        ends = [lines[0]] if across is None else [lines[0], lines[sides // 2]]
        size_id = self._dimension("distance", ends, size)
        self._level("horizontal", [lines[0]])
        self._place(center, at)
        return Polygon(lines, center, size_id)

    def slot(
        self, start: tuple[Size, Size], end: tuple[Size, Size], width: Size
    ) -> Slot:
        """Add a slot, from the center of one round end to the center of the other."""
        a, b = self._spot(start), self._spot(end)
        radius = _above_zero(self._model, "The width", width) / 2
        long = math.dist(a, b)
        if long == 0:
            raise ValueError("A slot can't end where it starts. Use a circle for that.")
        x, y = radius * (a[1] - b[1]) / long, radius * (b[0] - a[0]) / long
        first, last = self._point(*a), self._point(*b)
        corners = [
            self._point(at[0] + way * x, at[1] + way * y)
            for at, way in ((a, -1), (b, -1), (b, 1), (a, 1))
        ]
        lines = (self._line(*corners[:2]), self._line(*corners[2:]))
        ends = (
            self._arc(last, corners[1], corners[2]),
            self._arc(first, corners[3], corners[0]),
        )
        self._keep_slot(lines, ends)
        width_id = self._dimension("diameter", [ends[0]], width)
        self._place(first, start)
        self._place(last, end)
        return Slot(*lines, start_arc=ends[1], end_arc=ends[0], width_id=width_id)

    # What keeps a shape that isn't just lines in shape, as in the app's `shapes.ts`

    def _keep_regular(self, lines: list[str], center: str) -> None:
        """It can still move, turn and change size."""
        rule = ft.PolygonConstraint(
            id=self._new_id("c"), kind="polygon", items=lines, center=center
        )
        self.data.constraints.append(rule)

    def _keep_slot(self, lines: tuple[str, str], ends: tuple[str, str]) -> None:
        """It can still move, turn, and change length and width."""
        for line in lines:
            for end in ends:
                self._tie("tangent", line, end)
        self._tie("equal", *ends)

    # The pieces those are made of

    def _spot(self, at: tuple[Size, Size]) -> tuple[float, float]:
        x, y = at
        return self._length(x), self._length(y)

    def _arc(self, center: str, start: str, end: str) -> str:
        """It goes counter-clockwise from start to end."""
        id = self._new_id("a")
        arc = ft.Arc(id=id, kind="arc", center=center, start=start, end=end)
        self.data.shapes.append(arc)
        return id

    def _tie(self, kind: Literal["tangent", "equal"], a: str, b: str) -> None:
        rule = ft.PairConstraint(id=self._new_id("c"), kind=kind, items=(a, b))
        self.data.constraints.append(rule)

    def _length(self, size: Size) -> float:
        return Formulas(self._model.file.variables).length(size)

    def _new_id(self, prefix: str) -> str:
        return format.new_item_id(self._model.file, self.data, prefix)

    def _point(self, x: float, y: float) -> str:
        # Without rounding error, as in the app.
        point = ft.Point(id=self._new_id("p"), at=(round(x, 6), round(y, 6)))
        self.data.points.append(point)
        return point.id

    def _line(self, start: str, end: str) -> str:
        line = ft.Line(id=self._new_id("l"), kind="line", start=start, end=end)
        self.data.shapes.append(line)
        return line.id

    def _level(self, kind: Literal["horizontal", "vertical"], items: list[str]) -> None:
        rule = ft.LevelConstraint(id=self._new_id("c"), kind=kind, items=items)
        self.data.constraints.append(rule)

    def _dimension(
        self,
        kind: Literal["horizontal", "vertical", "distance", "radius", "diameter"],
        items: list[str],
        value: Size,
    ) -> str:
        id = self._new_id("d")
        self.data.dimensions.append(
            ft.Dimension(id=id, kind=kind, items=items, value=value)
        )
        return id

    def _place(self, point: str, at: tuple[Size, Size]) -> None:
        """Tie a point to the origin, by constraints where a distance would be 0."""
        pair = ["origin", point]
        if at[0] == 0 and at[1] == 0:
            rule = ft.PairConstraint(
                id=self._new_id("c"), kind="coincident", items=(point, "origin")
            )
            self.data.constraints.append(rule)
            return
        for kind, across, value in (
            ("horizontal", "vertical", at[0]),
            ("vertical", "horizontal", at[1]),
        ):
            if value == 0:
                self._level(across, pair)
            else:
                self._dimension(kind, pair, self._positive(value))

    def _positive(self, value: Size) -> Size:
        """A dimension is never negative. Where the point is drawn gives its side."""
        if self._length(value) >= 0:
            return value
        if not isinstance(value, str):
            return -value
        single = re.fullmatch(r"\s*-\s*([^-+]+)", value)
        return single[1] if single else f"-({value})"
