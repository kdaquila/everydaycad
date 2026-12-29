"""A cover with a grid of vents and a ring of bolts, all from one hole, one vent and one
bolt. Change "bolts" in the app, and the holes and the bolts both follow.

Saves vent-cover.ecad.json in this folder, or in the one that you name:
`uv run --project engine python examples/scripts/vent_cover.py my/folder`
"""

import sys
from pathlib import Path

import everydaycad as ecad

folder = Path(sys.argv[1] if len(sys.argv) > 1 else ".")

model = ecad.new("Vent cover")
model.set_variable("bolts", 6, description="Around the edge")
model.set_variable("ring", 80, description="Across the middles of the bolts")

cover = model.add_part("Cover", material="steel")
outline = cover.add_sketch("Outline")
outline.circle("ring + 20")
plate = cover.extrude(outline, 5, name="Plate")

# One vent. An array of it makes a row, and an array of that row makes a grid.
opening = cover.add_sketch("Vent outline", on=plate.top)
opening.rectangle(4, 12, at=(-20, -18))
vent = cover.cut(opening, name="Vent")
row = cover.array_line(vent, "X", 10, count=5, name="Row")
grid = cover.array_line(row, "Y", 18, count=3, name="Grid")

# One hole, and the rest around the middle. The chamfer on the first goes on all.
spot = cover.add_sketch("Hole outline", on=plate.top)
rim = spot.circle(5.5, at=("ring / 2", 0))
hole = cover.cut(spot, name="Hole")
holes = cover.array_circle(hole, "Z", count="bolts", name="Holes")
cover.chamfer(
    f"{hole.side(rim.circle_id)} & {plate.top}", 0.8, name="Edges of the holes"
)

# Whole parts go the same way. Each copy is a part of its own, linked to the first.
bolt = model.add_part("Bolt", material="brass")
shank = bolt.add_sketch("Shank outline")
shank.circle(5, at=("ring / 2", 0))
bolt.extrude(shank, 5, back=8, name="Shank")
head = bolt.add_sketch("Head outline", on="shank/top")
head.circle(9, at=("ring / 2", 0))
bolt.extrude(head, 3.5, name="Head")
ring = model.array_circle(bolt, "Z", count="bolts", name="Bolts")

assert not model.problems, model.problems
print("Vents:", int(row.count * grid.count))
print("Parts:", ", ".join(part.name for part in model.parts.values()))
print(
    "Top of the hole of copy 3:",
    holes.called(f"{hole.side(rim.circle_id)} & {plate.top}", 3),
)

model.save(folder / "vent-cover.ecad.json", by="Agent", note="First version")
