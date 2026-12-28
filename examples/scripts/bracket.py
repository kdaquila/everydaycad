"""A shelf bracket, bent from one plate, with slots for the wall and holes for a shelf.

Saves bracket.ecad.json, a picture and a STEP file in this folder, or in the one that
you name: `uv run --project engine python examples/scripts/bracket.py my/folder`
"""

import sys
from pathlib import Path

import everydaycad as ecad

folder = Path(sys.argv[1] if len(sys.argv) > 1 else ".")

# Sizes go by variables, so that one change moves all that belongs together.
model = ecad.new("Bracket")
model.set_variable("width", 40)
model.set_variable("height", 80, note="Against the wall")
model.set_variable("depth", 60, note="Under the shelf")
model.set_variable("thickness", 4)
model.set_variable("screw", 5, note="Loose fit for a 4.5 mm screw")

# Its side, as an L. A path goes from point to point, and the sizes come after it.
bracket = model.add_part("Bracket", material="steel")
side = bracket.add_sketch("Side", on="XZ")
path = side.path([(0, 0), (60, 0), (60, 4), (4, 4), (4, 80), (0, 80)], closed=True)
under, front, over, inside, top, wall = path.shapes
for line in (under, over, top):
    side.horizontal(line)
for line in (front, inside, wall):
    side.vertical(line)
side.coincident(path.points[0], "origin")
side.dimension(under, value="depth")
side.dimension(wall, value="height")
side.dimension(front, value="thickness")
side.dimension(top, value="thickness")
for line, name in ((over, "shelf"), (inside, "wall"), (front, "tip"), (top, "head")):
    side.rename_shape(line, name)
assert not side.loose, side.loose  # Everything has a size and a place.

# Half of the width each way, so that the middle of the bracket is at y = 0.
plate = bracket.extrude(side, "width / 2", back="width / 2", name="Bracket")

# Slots on the wall side. x and y on a face are those of the document, seen from there.
slots = bracket.add_sketch("Wall slots", on=plate.side("wall"))
for at in ("height * 0.4", "height * 0.8"):
    slots.slot(("-screw", at), ("screw", at), "screw")
bracket.cut(slots, up_to="next", name="Wall slots")

holes = bracket.add_sketch("Shelf holes", on=plate.side("shelf"))
for across in ("-width / 4", "width / 4"):
    holes.circle("screw", at=("depth - 15", across))
bracket.cut(holes, up_to="next", name="Shelf holes")

# A bend that is round on both sides, and soft corners where hands go.
bend = bracket.fillet(f"{plate.side('shelf')} & {plate.side('wall')}", "thickness")
bend.add_edges(f"{plate.side(under)} & {plate.side(wall)}", "thickness * 2")
bend.rename("Bend")
corners = [
    f"{plate.side(line)} & {end}"
    for line in ("tip", "head")
    for end in (plate.top, plate.bottom)
]
bracket.chamfer(corners, 3, name="Corners")
for name in ("Bend", "Corners"):
    model.steps[name].group = "Finish"

# Look before you believe it: problems, sizes, and a picture.
assert not model.problems, model.problems
print("Size:", bracket.size)
print("Weight in steel:", round(bracket.volume * 0.00785), "g")
print("Steps:", ", ".join(step.name for step in bracket.steps.values()))

bracket.add_note("Is this enough for a 20 kg shelf?", plate.side("shelf"), by="Agent")
model.save(folder / "bracket.ecad.json", by="Agent", note="First version")
model.picture(folder / "bracket.png")
model.export(folder / "bracket.step")
