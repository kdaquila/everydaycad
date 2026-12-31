"""Keeps names from coming to mean another face when a newer STEP file replaces an older
one.

The name of an imported face says which plane or axis it lies on, but not where on it.
So the top of one post could get the name that another one had, when they swap heights.
Here both solids are there to compare. A name whose face is gone, or somewhere else,
gets the middle and size of the old face as well. Then it is flagged like every other
lost name, also in the versions after this one. Only a face with exactly that surface,
middle and size gives it its short name back.
"""

import re
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from functools import cached_property

from build123d import Edge, Face, Vertex
from nanocct.Bnd import Bnd_Box
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Common
from nanocct.BRepBndLib import BRepBndLib
from nanocct.BRepGProp import BRepGProp
from nanocct.GProp import GProp_GProps
from nanocct.NCollection import NCollection_List
from nanocct.TopoDS import TopoDS_Shape

from everydaycad.format import NAME_PART
from everydaycad.importing import ImportedSolid, patiently
from everydaycad.shapes import find_shapes

NEAR = 0.002  # mm. Names are in thousandths, so what shares one can be this far apart.
LEAST = 0.01  # of the smaller one has to lie on the other

SIZED = re.compile(r" at .* size ")
FROM = re.compile(r"((?:[a-z0-9-]+/)+from\()((?:[^()]|\([^()]*\))*)\)")
"""What a combine calls something on a part that it keeps: `combine-1/from(peg/top)`."""

type Thing = Face | Edge | Vertex


def elsewhere(
    step: str,
    before: ImportedSolid | None,
    now: ImportedSolid | None,
    names: Iterable[str],
    keep_going: Callable[[], None] = lambda: None,
) -> dict[str, str]:
    """What to call those of these names that need another one, once `now` is what the
    step makes. A solid is None if its file doesn't have it."""
    ours = [name for name in dict.fromkeys(names) if _own(step, name)]
    if not ours or not (before or now):
        return {}
    old = _Side(step, before) if before else None
    new = _Side(step, now) if now else None

    def find() -> dict[str, str]:
        found = {name: _renamed(step, name, old, new) for name in ours}
        return {name: to for name, to in found.items() if to != name}

    return patiently(find, keep_going)


def _own(step: str, name: str) -> list[str]:
    inner = [it for found in FROM.finditer(name) for it in _own(step, found[2])]
    return [found[0] for found in NAME_PART.finditer(name) if found[1] == step] + inner


@dataclass(frozen=True)
class _Side:
    step: str
    solid: ImportedSolid

    @cached_property
    def _named(self):
        return self.solid.named(self.step)

    @cached_property
    def _shapes(self):
        return find_shapes(self._named)

    def one(self, name: str) -> Thing | None:
        """The one thing with this name, if there is exactly one."""
        every = (self._shapes.faces, self._shapes.edges, self._shapes.corners)
        for things in every:
            fitting = [it.shape for it in things if it.fits(name)]
            if fitting:
                return fitting[0] if len(fitting) == 1 else None
        return None

    def on(self, name: str) -> list[Face]:
        """The faces that have this name."""
        return [face for face, names in self._named.names.items() if name in names]

    def longer(self, name: str, at: Thing | None) -> str:
        """The name of a face with its middle and size, for the one nearest to this."""
        found = [
            (face.distance_to(at) if at else 0, f"{self.step}/{names[-1]}")
            for face, names in self.solid.faces
            if f"{self.step}/{names[0]}" == name
        ]
        return min(found)[1] if found else name

    @cached_property
    def shorter(self) -> dict[str, str]:
        """The short name of each face, by its longer one."""
        return {
            f"{self.step}/{names[-1]}": f"{self.step}/{names[0]}"
            for _, names in self.solid.faces
        }


def _renamed(step: str, name: str, old: _Side | None, new: _Side | None) -> str:
    if new and (back := _found_again(step, name, new)):
        return back
    if old is None:
        return name
    was, now = old.one(name), new.one(name) if new else None
    if was and now and _is_same_place(was, now):
        return name
    if was:
        return _pinned(step, re.sub(r"\[(?:near|from) .*\]$", "", name), old, was)
    # Later steps can be in the name too, so only its faces can be compared.
    for own in _own(step, name):
        faces, there = old.on(own), new.on(own) if new else []
        if faces and not any(_is_same_place(a, b) for a in faces for b in there):
            return _pinned(step, name, old, None)
    return name


def _pinned(step: str, name: str, old: _Side, at: Thing | None) -> str:
    longer = {own: old.longer(own, at) for own in _own(step, name)}
    return _replace(name, longer)


def _found_again(step: str, name: str, new: _Side) -> str | None:
    """A name that was lost before, if each face in it is back exactly where it was."""
    own = [each for each in _own(step, name) if SIZED.search(each)]
    if not own or new.one(name) or any(each not in new.shorter for each in own):
        return None
    return _replace(name, new.shorter)


def _replace(name: str, names: Mapping[str, str]) -> str:
    name = FROM.sub(lambda it: f"{it[1]}{_replace(it[2], names)})", name)
    return NAME_PART.sub(lambda it: names.get(it[0], it[0]), name)


def _is_same_place(a: Thing, b: Thing) -> bool:
    """Whether a good part of one lies on the other."""
    if _box(a).IsOut(_box(b)):
        return False
    if isinstance(a, Vertex) or isinstance(b, Vertex):
        return a.distance_to(b) <= 2 * NEAR
    both = BRepAlgoAPI_Common()
    ones, others = NCollection_List[TopoDS_Shape](), NCollection_List[TopoDS_Shape]()
    ones.Append(a.wrapped)
    others.Append(b.wrapped)
    both.SetArguments(ones)
    both.SetTools(others)
    both.SetFuzzyValue(NEAR)
    both.SetNonDestructive(True)
    both.Build()
    if not both.IsDone():
        return a.distance_to(b) <= NEAR
    return _size(both.Shape(), a) > LEAST * min(
        _size(a.wrapped, a), _size(b.wrapped, a)
    )


def _size(shape: TopoDS_Shape, like: Thing) -> float:
    found = GProp_GProps()
    if isinstance(like, Face):
        BRepGProp.SurfaceProperties_s(shape, found)
    else:
        BRepGProp.LinearProperties_s(shape, found)
    return abs(found.Mass())


def _box(thing: Thing) -> Bnd_Box:
    box = Bnd_Box()
    BRepBndLib.Add_s(thing.wrapped, box, False)
    box.Enlarge(NEAR)
    return box
