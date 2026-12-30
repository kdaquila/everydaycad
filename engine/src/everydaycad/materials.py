"""Which material each part has, and how that one looks.

A material is built in, with its numbers in `looks.json`, or someone made it, and then
it is in the file. Files of version 1 had a color on a part instead, and those colors
become materials here.

Keep this free of numpy and the CAD libraries, as reading any file goes through here.
"""

import colorsys
import json
import re
from collections.abc import Iterable, Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from everydaycad.format_types import EcadFile, Insert, OwnMaterial, RealisticLook

type Json = dict[str, Any]

NUMBERS: Json = json.loads(Path(__file__).with_name("looks.json").read_text("utf-8"))
BUILT_IN: tuple[str, ...] = tuple(NUMBERS["materials"])
PLAIN = "plain"
"""What every new part has. It says nothing about what the part is made of, so exports
don't name it."""


@dataclass(frozen=True)
class Coat:
    """A clear, shiny layer on top, such as varnish."""

    amount: float
    roughness: float


@dataclass(frozen=True)
class Sheen:
    """A soft glow where the surface turns away, as on velvet."""

    amount: float
    roughness: float
    color: str


NO_COAT = Coat(**NUMBERS["without"]["coat"])
NO_SHEEN = Sheen(**NUMBERS["without"]["sheen"])


@dataclass(frozen=True)
class Look:
    """Colors are as written for a screen. The rest is as in glTF, from 0 to 1."""

    color: str
    """For Realistic."""
    roughness: float
    metalness: float
    opacity: float
    shaded: str
    """The color for Shaded."""
    texture: str | None = None
    """For Realistic, by its name in `looks.json`. It is in `texturing.py`."""
    coat: Coat = NO_COAT
    sheen: Sheen = NO_SHEEN


@dataclass(frozen=True)
class Dress:
    """The material that a part is shown in."""

    material: str
    """Built in, or the id of one in the file."""
    name: str | None
    """What an export calls it. None for the plain one, as nobody chose that."""
    look: Look


def _built_in(name: str) -> Dress:
    numbers = NUMBERS["materials"][name]
    look = Look(**numbers, shaded=numbers["color"])
    return Dress(name, None if name == PLAIN else name, look)


KNOWN = {name: _built_in(name) for name in BUILT_IN}


def look_of(own: OwnMaterial) -> Look:
    it = own.realistic
    shaded = own.shaded.color if own.shaded else it.color
    return Look(
        *(it.color, it.roughness, it.metallic, it.opacity, shaded, it.texture),
        coat=Coat(**it.coat.model_dump()) if it.coat else NO_COAT,
        sheen=Sheen(**it.sheen.model_dump()) if it.sheen else NO_SHEEN,
    )


def realistic_of(look: Look) -> RealisticLook:
    """What the file says for it. A coat or sheen that is as good as none is left out,
    but one that has another roughness or color keeps that for later."""
    coat, sheen = look.coat, look.sheen
    said: Json = {
        "color": look.color,
        "roughness": look.roughness,
        "metallic": look.metalness,
        "opacity": look.opacity,
        "texture": look.texture,
        "coat": None if coat == NO_COAT else asdict(coat),
        "sheen": None if sheen == NO_SHEEN else asdict(sheen),
    }
    return RealisticLook.model_validate(said)


def materials_in(file: EcadFile) -> dict[str, Dress]:
    """Every material that a part in this file can have, by its id."""
    own = {it.id: Dress(it.id, it.name, look_of(it)) for it in file.materials or []}
    return {**KNOWN, **{id: it for id, it in own.items() if id not in KNOWN}}


def materials_on(file: EcadFile) -> dict[str, str]:
    """The id of the material of each part, by the id of the part. A copy without one
    has that of its original."""
    said = {part.id: part.material for home in file.documents for part in home.parts}
    originals = _originals(file)
    return {id: _followed(id, said, originals) or PLAIN for id in said}


def dressed(file: EcadFile) -> dict[str, Dress]:
    """How each part looks, by its id. One whose material is lost looks plain."""
    there = materials_in(file)
    return {
        id: there.get(material, KNOWN[PLAIN])
        for id, material in materials_on(file).items()
    }


def _originals(file: EcadFile) -> dict[str, str]:
    return {
        step.part: step.original
        for home in file.documents
        for step in home.steps
        if isinstance(step, Insert)
    }


def _followed(
    id: str, said: Mapping[str, str | None], originals: Mapping[str, str]
) -> str | None:
    """What this part says, or the first of the originals behind it that says any."""
    seen: set[str] = set()
    while id in said and id not in seen:
        if said[id]:
            return said[id]
        seen.add(id)
        id = originals.get(id, "")
    return None


def fill_in(file: EcadFile) -> None:
    """Give the plain material to every part that has none, and is no copy."""
    file.materials = file.materials or None
    originals = None
    for home in file.documents:
        for part in home.parts:
            if part.material is None:
                originals = _originals(file) if originals is None else originals
                if part.id not in originals:
                    part.material = PLAIN


# Making one from a color


@dataclass(frozen=True)
class Found:
    """What something from elsewhere has: one that is built in, or a new one."""

    material: str | None
    name: str = ""
    realistic: RealisticLook | None = None

    @property
    def made(self) -> Json | None:
        """The new one, as the page gets it."""
        if self.realistic is None:
            return None
        realistic = self.realistic.model_dump(exclude_none=True)
        return {"name": self.name, "realistic": realistic}


def from_color(color: str | None, material: str | None) -> Found:
    """The material for a color and a material by its name, both as another program has
    them. A name that nobody here knows only counts together with a color."""
    known = " ".join((material or "").split())
    called = known.casefold() if known.casefold() in KNOWN else None
    if color is None:
        return Found(called or PLAIN)
    for name in [called] if called else [PLAIN] if not known else []:
        if _is_same_color(color, KNOWN[name].look.color):
            return Found(name)
    name = known if known and not called else name_of(color, called or PLAIN)
    return Found(None, name, RealisticLook(**_colored(called or PLAIN, color)))


def _is_same_color(a: str, b: str) -> bool:
    """Files hold colors with less than full precision."""
    pairs = zip(bytes.fromhex(a[1:]), bytes.fromhex(b[1:]), strict=True)
    return all(abs(x - y) <= 1 for x, y in pairs)


def _colored(material: str, color: str) -> Json:
    look = KNOWN[material].look
    return {
        "color": color,
        "roughness": look.roughness,
        "metallic": look.metalness,
        "opacity": look.opacity,
        **({"texture": look.texture} if look.texture else {}),
    }


def name_of(color: str, material: str = PLAIN) -> str:
    """What to call a material in this color, such as "Red plastic"."""
    word = _word_for(color)
    return word if material == PLAIN else f"{word} {material}"


HUES = (
    *((15, "red"), (34, "orange"), (68, "yellow"), (165, "green"), (195, "teal")),
    *((255, "blue"), (290, "purple"), (345, "pink"), (360, "red")),
)


def _word_for(color: str) -> str:
    red, green, blue = (int(color[i : i + 2], 16) / 255 for i in (1, 3, 5))
    hue, light, _ = colorsys.rgb_to_hls(red, green, blue)
    if light < 0.08:
        return "Black"
    if light > 0.96:
        return "White"
    strong = max(red, green, blue) - min(red, green, blue)
    if strong < 0.06:
        grays = ((0.12, "Black"), (0.35, "Dark gray"), (0.7, "Gray"))
        return next((word for most, word in grays if light < most), "Light gray")
    if 15 / 360 < hue < 55 / 360 and strong < 0.45 and light > 0.25:
        woods = ((0.5, "Brown"), (0.85, "Tan"))
        return next((word for most, word in woods if light < most), "Cream")
    word = next(word for most, word in HUES if hue * 360 <= most)
    if word == "orange" and light < 0.42:
        word = "brown"
    if word == "red" and light > 0.72:
        return "Pink"
    if light < 0.25:
        return f"Dark {word}"
    return f"Light {word}" if light > 0.8 else word.capitalize()


def free_name(taken: Iterable[str], name: str) -> str:
    """The same name, or with a number after it if that is taken, whatever letters in it
    are capital."""
    known = {it.casefold() for it in taken}
    number, free = 2, name
    while free.casefold() in known:
        number, free = number + 1, f"{name} {number}"
    return free


def same_as(file: EcadFile, name: str, realistic: RealisticLook) -> OwnMaterial | None:
    """One in the file that is the same, if there is any."""
    for own in file.materials or []:
        called = own.name == name or re.fullmatch(
            rf"{re.escape(name)} [0-9]+", own.name
        )
        if called and own.realistic == realistic and own.shaded is None:
            return own
    return None


# From version 1 of the format


def without_colors(data: Json) -> Json:
    """Version 2 of a file: every color of a part becomes a material that any part can
    have, and parts with the same color and material share it.

    The data hasn't been checked yet. Whatever is wrong with it stays, for the schema to
    find. The ids go by the look alone, so that two versions of one file get the same.
    """
    homes = [it for it in _list(data, "documents") if isinstance(it, dict)]
    parts = [it for home in homes for it in _list(home, "parts")]
    parts = [it for it in parts if isinstance(it, dict)]
    originals = {
        step["part"]: step["original"]
        for home in homes
        for step in _list(home, "steps")
        if isinstance(step, dict)
        and step.get("kind") == "insert"
        and isinstance(step.get("part"), str)
        and isinstance(step.get("original"), str)
    }
    ids = [(it.get("id"), it) for it in parts]
    said = {id: _said(it) for id, it in ids if isinstance(id, str)}
    made: dict[str, Json] = {}
    for part in parts:
        if not isinstance(part.get("material", ""), str):
            continue
        id = part.get("id")
        is_copy = isinstance(id, str) and id in originals
        color, material = part.pop("color", None), part.get("material")
        if color is None:
            if material is None and not is_copy:
                part["material"] = PLAIN
            continue
        if material is None and is_copy:
            # Its own color, on the material of its original.
            material = _followed(str(id), said, originals)
        part["material"] = _with_color(material or PLAIN, color, made)
    data = {key: value for key, value in data.items() if key != "materials"}
    if made:
        data["materials"] = list(made.values())
    return data


def _said(part: Json) -> str | None:
    material = part.get("material")
    return material if isinstance(material, str) else None


def _with_color(material: str, color: object, made: dict[str, Json]) -> str:
    """The id of the material for this color, which is added if it isn't there yet."""
    like = material if material in KNOWN else PLAIN
    if color == KNOWN[like].look.color and material in KNOWN:
        return material
    if isinstance(color, str) and re.fullmatch("#[0-9a-f]{6}", color):
        name = name_of(color, material)
    else:
        name = "Color"  # and what is wrong with it is said there
    id = "-".join(re.findall("[a-z0-9]+", f"{name} {color}".casefold()))
    if id not in made:
        called = free_name((it["name"] for it in made.values()), name)
        look = {**_colored(like, ""), "color": color}
        made[id] = {"id": id, "name": called, "realistic": look}
    return id


def _list(thing: Json, name: str) -> list[Any]:
    found = thing.get(name)
    return found if isinstance(found, list) else []
