"""Finds names that would come to mean another face when a newer STEP file replaces an
older one.

The name of an imported face says which plane or axis it lies on, but not where on it.
So the top of one post can get the name that another one had, when they swap heights.
Here both solids are there to compare. A name whose face is somewhere else now gets the
middle and size of the old face as well. Nothing in the new file has that, so it is
flagged like every other lost name.
"""

import re
from collections.abc import Callable, Iterable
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

type Thing = Face | Edge | Vertex


def elsewhere(
    step: str,
    before: ImportedSolid,
    now: ImportedSolid,
    names: Iterable[str],
    keep_going: Callable[[], None] = lambda: None,
) -> dict[str, str]:
    """What to call those of these names that mean something else in the new solid."""
    ours = [name for name in dict.fromkeys(names) if _own(step, name)]
    if not ours:
        return {}
    pair = _Pair(step, _Side(step, before), _Side(step, now))
    return patiently(
        lambda: {name: to for name in ours if (to := pair.pinned(name)) != name},
        keep_going,
    )


def _own(step: str, name: str) -> list[str]:
    return [found[0] for found in NAME_PART.finditer(name) if found[1] == step]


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

    def longer(self, name: str, at: Thing) -> str:
        """The name of a face with its middle and size, for the one nearest to this."""
        found = [
            (face.distance_to(at), f"{self.step}/{names[-1]}")
            for face, names in self.solid.faces
            if f"{self.step}/{names[0]}" == name
        ]
        return min(found)[1] if found else name


@dataclass(frozen=True)
class _Pair:
    step: str
    before: _Side
    now: _Side

    def pinned(self, name: str) -> str:
        was, now = self.before.one(name), self.now.one(name)
        if was and now:
            if _is_same_place(was, now):
                return name
            base = re.sub(r"\[near .*\]$", "", name)
            for own in _own(self.step, base):
                if (longer := self.before.longer(own, was)) != own:
                    return _replace(base, own, longer)
            return name
        # Later steps can be in the name too, so only its faces can be compared.
        for own in _own(self.step, name):
            old, new = self.before.on(own), self.now.on(own)
            if old and new and not any(_is_same_place(a, b) for a in old for b in new):
                return _replace(name, own, self.before.longer(own, old[0]))
        return name


def _replace(name: str, own: str, longer: str) -> str:
    return NAME_PART.sub(lambda it: longer if it[0] == own else it[0], name)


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
