"""The Python API: make a model, change it, measure it and take its picture.

A `Model` only edits the data of its file. Solids are rebuilt from that data when
something asks for them, so they always match it. Loading this module doesn't load the
CAD libraries, which take seconds. The first measurement does.
"""

import re
from collections.abc import Iterator
from dataclasses import dataclass
from itertools import count
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from everydaycad import format
from everydaycad import format_types as ft
from everydaycad.format import Problem
from everydaycad.format_types import Size
from everydaycad.formulas import Formulas

if TYPE_CHECKING:
    from build123d import Compound, Solid, Vector

    from everydaycad.picture import View
    from everydaycad.rebuild import Rebuild

SUFFIX = ".ecad.json"
CORNERS = ((0, 0), (1, 0), (1, 1), (0, 1))


class BuildError(ValueError):
    """The model can't be built as it stands. `problems` says what to fix, and where."""

    def __init__(self, problems: list[Problem]) -> None:
        super().__init__("\n".join(map(str, problems)))
        self.problems = problems


def new(name: str) -> "Model":
    """Start an empty model, with one document of this name."""
    file = ft.EcadFile(version=1, variables=[], documents=[])
    id = format.new_id(file, "document", name)
    document = ft.EcadDocument(id=id, name=name, parts=[], steps=[], joints=[])
    file.documents.append(document)
    return Model(file)


def open(path: str | Path) -> "Model":
    """Open a file. Saving makes a new one beside it, and leaves this one alone."""
    file, _ = format.read(path)
    return Model(file, Path(path))


class Model:
    """A file's data. `file` holds all of it, and can be edited directly too."""

    def __init__(self, file: ft.EcadFile, path: Path | None = None) -> None:
        self.file = file
        self.path = path
        """The file this was opened from, or last saved as."""
        self._source = format.based_on(path) if path else None
        self._built: tuple[str, Rebuild] | None = None

    # What is in it

    @property
    def variables(self) -> dict[str, Size]:
        return {variable.name: variable.value for variable in self.file.variables}

    @property
    def parts(self) -> dict[str, "Part"]:
        return {p.id: Part(self, p, d) for d in self.file.documents for p in d.parts}

    @property
    def steps(self) -> dict[str, ft.Step]:
        """Every step, as it is in the file. Change its fields to change the model."""
        return {step.id: step for d in self.file.documents for step in d.steps}

    @property
    def sketches(self) -> dict[str, "Sketch"]:
        steps = self.steps.values()
        return {s.id: Sketch(self, s) for s in steps if isinstance(s, ft.Sketch)}

    # Changing it

    def set_variable(self, name: str, value: Size, note: str | None = None) -> None:
        """Add a variable, or change it. Leaving out the note keeps the old one."""
        if name in format.RESERVED:
            raise ValueError(f'Formulas already use the name "{name}". Pick another.')
        changed = ft.Variable(name=name, value=value, note=note)
        variables = [v for v in self.file.variables if v.name != name]
        Formulas([*variables, changed]).quantity(name)  # refuses a bad formula
        for variable in self.file.variables:
            if variable.name == name:
                variable.value = value
                variable.note = note or variable.note
                return
        self.file.variables.append(changed)

    def add_part(self, name: str, document: str | None = None) -> "Part":
        """Add a part. It stays empty until something is extruded into it."""
        home = self._document(document)
        part = ft.Part(id=format.new_id(self.file, "part", name), name=name)
        home.parts.append(part)
        return Part(self, part, home)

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
        if fixed._home is not turning._home:
            raise ValueError("Both parts have to be in the same document.")
        joint = ft.Revolute(
            id=format.new_id(self.file, "joint", name),
            name=name,
            kind="revolute",
            note=note,
            parts=(fixed.id, turning.id),
            at=at,
            direction=direction,
            limits=ft.Limits(min=limits[0], max=limits[1]) if limits else None,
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
        from everydaycad.rebuild import rebuild

        text = format.to_text(self.file)
        if self._built is None or self._built[0] != text:
            self._built = (text, rebuild(format.parse(text)[0]))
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

    # Saving it

    def save(self, path: str | Path | None = None, *, overwrite: bool = False) -> Path:
        """Save as a new file, and return its path.

        Without a path, `hammer.ecad.json` becomes `hammer-2.ecad.json` beside it, or
        the next free number. An existing file is only replaced when you give its path
        and `overwrite=True`.
        """
        if path is None and overwrite:
            raise ValueError("Give the path of the file to overwrite.")
        if path is None and self.path is None:
            raise ValueError("This model is new, so say where to save it.")
        if path is not None and not str(path).endswith(SUFFIX):
            raise ValueError(f"The file's name has to end in {SUFFIX}.")

        file = self.file.model_copy()
        in_place = (
            path is not None
            and self.path is not None
            and self.path.exists()
            and Path(path).resolve() == self.path.resolve()
        )
        if self._source and not in_place:
            file.based_on = self._source
        format.to_text(file)  # refuses bad data before anything touches the disk
        if path and in_place and overwrite and format.based_on(path) != self._source:
            message = f"{self.path} was changed by something else. Open it again first."
            raise ValueError(message)

        if path is None:
            target = next(p for p in self._numbered() if _claim(p))
            claimed = True
        else:
            target = Path(path)
            claimed = _claim(target)
            if not claimed and not overwrite:
                message = f"{target} already exists. Pass overwrite=True to replace it."
                raise FileExistsError(message)
        try:
            format.write(file, target)
        except BaseException:
            if claimed:
                target.unlink()
            raise
        self.file.based_on = file.based_on
        self.path = target
        self._source = format.based_on(target)
        return target

    def _numbered(self) -> Iterator[Path]:
        """hammer-2, hammer-3 and so on, or from hammer-6 after opening hammer-5."""
        assert self.path
        name = self.path.name.removesuffix(SUFFIX).removesuffix(".json")
        stem, number = name, 1
        if match := re.fullmatch(r"(.+)-([0-9]+)", name):
            stem, number = match[1], int(match[2])
        for n in count(number + 1):
            yield self.path.with_name(f"{stem}-{n}{SUFFIX}")


def _claim(path: Path) -> bool:
    """Take a file name, unless it is in use, even if two agents save at once."""
    try:
        path.touch(exist_ok=False)
    except FileExistsError:
        return False
    return True


@dataclass(frozen=True)
class Face:
    """One face of a part, as measured."""

    names: list[str]
    """Usually one. Two faces that were joined into one keep both names."""
    kind: str
    """Such as "plane" or "cylinder"."""
    area: float
    center: tuple[float, float, float]
    normal: tuple[float, float, float]
    """Which way it faces, out of the solid. For a round face, at its middle."""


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

    # Building it

    def add_sketch(
        self, name: str, on: str = "XY", *, note: str | None = None
    ) -> "Sketch":
        """Start a sketch on "XY", "XZ" or "YZ", or on a face such as "plate/top"."""
        step = ft.Sketch(
            id=format.new_id(self._model.file, "step", name),
            name=name,
            kind="sketch",
            note=note,
            part=self.id,
            on=on,
            points=[],
            shapes=[],
            constraints=[],
            dimensions=[],
        )
        self._home.steps.append(step)
        return Sketch(self._model, step)

    def extrude(
        self,
        sketch: "Sketch",
        distance: Size,
        *,
        name: str | None = None,
        reverse: bool = False,
        note: str | None = None,
    ) -> ft.Extrude:
        """Push a sketch into a solid, the way the sketch faces.

        The first one makes the part, and is named after it. Later ones add to it.
        """
        first = not self._has_steps()
        extent = ft.DistanceExtent(kind="distance", distance=distance)
        name = name or (self.name if first else f"{self.name} add")
        operation = "new" if first else "add"
        return self._extrude(sketch, extent, name, operation, reverse, note)

    def cut(
        self,
        sketch: "Sketch",
        distance: Size | None = None,
        *,
        name: str | None = None,
        reverse: bool | None = None,
        note: str | None = None,
    ) -> ft.Extrude:
        """Cut a sketch out of the part, all the way through unless given a distance.

        From a face it goes into the solid. From a plane it goes the way the plane
        faces. `reverse` overrules that.
        """
        extent = (
            ft.OpenExtent(kind="all")
            if distance is None
            else ft.DistanceExtent(kind="distance", distance=distance)
        )
        if reverse is None:
            reverse = "/" in sketch.on
        name = name or f"{self.name} cut"
        return self._extrude(sketch, extent, name, "cut", reverse, note)

    def _extrude(
        self,
        sketch: "Sketch",
        extent: ft.Extent,
        name: str,
        operation: Literal["add", "cut", "new"],
        reverse: bool,
        note: str | None,
    ) -> ft.Extrude:
        step = ft.Extrude(
            id=format.new_id(self._model.file, "step", name),
            name=name,
            kind="extrude",
            note=note,
            part=self.id,
            operation=operation,
            sketch=sketch.id,
            extent=extent,
            reverse=reverse,
        )
        self._home.steps.append(step)
        return step

    def _has_steps(self) -> bool:
        return any(
            isinstance(step, ft.Extrude) and step.part == self.id
            for step in self._home.steps
        )

    # Measuring it. Each of these raises BuildError if the model has a problem, because
    # the size of a part that is missing a step looks right and isn't.

    @property
    def solid(self) -> "Solid | Compound":
        """The build123d solid, for anything this API doesn't cover."""
        built = self._model.rebuild()
        if built.problems:
            raise BuildError(built.problems)
        if self.id not in built.parts:
            raise BuildError([Problem(f"parts/{self.id}", "Nothing makes it yet.")])
        return built.parts[self.id].shape

    @property
    def volume(self) -> float:
        """In cubic mm."""
        return _tidy(self.solid.volume)

    @property
    def size(self) -> tuple[float, float, float]:
        """The part's box in x, y and z."""
        return _triple(self.solid.bounding_box().size)

    @property
    def faces(self) -> list[Face]:
        solid = self.solid
        names = self._model.rebuild().parts[self.id].names
        return [
            Face(
                names=names[face],
                kind=face.geom_type.name.lower(),
                area=_tidy(face.area),
                center=_triple(face.center()),
                normal=_triple(face.normal_at()),
            )
            for face in solid.faces()
        ]


def _tidy(value: float) -> float:
    """Drop what is only rounding error, so that 8 doesn't show as 7.999999999."""
    return round(value, 6) + 0.0


def _triple(vector: "Vector") -> tuple[float, float, float]:
    return _tidy(vector.X), _tidy(vector.Y), _tidy(vector.Z)


@dataclass(frozen=True)
class Rectangle:
    """The ids of what a rectangle added. A side of the solid is f"plate/{r.right}"."""

    bottom: str
    right: str
    top: str
    left: str
    width: str
    height: str


@dataclass(frozen=True)
class Circle:
    """The ids of what a circle added."""

    circle: str
    diameter: str


class Sketch:
    """One sketch of a model."""

    def __init__(self, model: Model, step: ft.Sketch) -> None:
        self._model = model
        self.step = step
        """The sketch as it is in the file, for anything this API doesn't cover."""

    @property
    def id(self) -> str:
        return self.step.id

    @property
    def on(self) -> str:
        return self.step.on

    @property
    def dimensions(self) -> dict[str, Size]:
        return {dimension.id: dimension.value for dimension in self.step.dimensions}

    def set_dimension(self, id: str, value: Size) -> None:
        for dimension in self.step.dimensions:
            if dimension.id == id:
                self._length(value)  # refuses a bad formula
                dimension.value = value
                return
        known = ", ".join(self.dimensions)
        raise ValueError(f'There is no dimension "{id}". There is: {known}.')

    def rectangle(
        self, width: Size, height: Size, at: tuple[Size, Size] = (0, 0)
    ) -> Rectangle:
        """Add a rectangle, with its lower left corner at `at`.

        On a face, 0, 0 is the document's origin moved straight onto that face.
        """
        x, y = (self._length(value) for value in at)
        w, h = self._length(width), self._length(height)
        points = [self._point(x + w * right, y + h * up) for right, up in CORNERS]
        lines = [self._line(points[i], points[(i + 1) % 4]) for i in range(4)]
        self._place(points[0], at)
        for i, line in enumerate(lines):
            self._level("vertical" if i % 2 else "horizontal", [line])
        return Rectangle(
            *lines,
            width=self._dimension("distance", [lines[0]], width),
            height=self._dimension("distance", [lines[1]], height),
        )

    def circle(self, diameter: Size, at: tuple[Size, Size] = (0, 0)) -> Circle:
        """Add a circle, with its center at `at`. See `rectangle` for where 0, 0 is."""
        x, y = (self._length(value) for value in at)
        radius = self._length(diameter) / 2
        center = self._point(x, y)
        id = self._new_id("o")
        shape = ft.Circle(id=id, kind="circle", center=center, radius=radius)
        self.step.shapes.append(shape)
        self._place(center, at)
        return Circle(id, diameter=self._dimension("diameter", [id], diameter))

    # The pieces those are made of

    def _length(self, size: Size) -> float:
        return Formulas(self._model.file.variables).length(size)

    def _new_id(self, prefix: str) -> str:
        return format.new_item_id(self._model.file, self.step, prefix)

    def _point(self, x: float, y: float) -> str:
        point = ft.Point(id=self._new_id("p"), at=(x, y))
        self.step.points.append(point)
        return point.id

    def _line(self, start: str, end: str) -> str:
        line = ft.Line(id=self._new_id("l"), kind="line", start=start, end=end)
        self.step.shapes.append(line)
        return line.id

    def _level(self, kind: Literal["horizontal", "vertical"], items: list[str]) -> None:
        rule = ft.LevelConstraint(id=self._new_id("c"), kind=kind, items=items)
        self.step.constraints.append(rule)

    def _dimension(
        self,
        kind: Literal["horizontal", "vertical", "distance", "diameter"],
        items: list[str],
        value: Size,
    ) -> str:
        id = self._new_id("d")
        self.step.dimensions.append(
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
            self.step.constraints.append(rule)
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
