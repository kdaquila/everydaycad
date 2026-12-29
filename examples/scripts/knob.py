"""A turned knob, with a curved side, a groove for a ring, and a hexagon for its key.

Saves knob.ecad.json, two pictures and an STL file in this folder, or in the one that
you name: `uv run --project engine python examples/scripts/knob.py my/folder`
"""

import sys
from pathlib import Path

import everydaycad as ecad

folder = Path(sys.argv[1] if len(sys.argv) > 1 else ".")

model = ecad.new("Knob")
model.set_variable("across", 36, description="Of the head")
model.set_variable("shaft", 8)
model.set_variable("soft", 1.5, description="Radius of the rims")

# Half of its outline, on one side of Z: x is how far out, and y is how high.
knob = model.add_part("Knob", material="brass")
half = knob.add_sketch("Half outline", on="XZ")
path = half.path([(0, 0), (9, 0), (9, 8), (18, 20), (18, 26), (0, 26)], closed=True)
foot, neck, flare, rim, top, center = path.shapes
for line in (foot, top):
    half.horizontal(line)
for line in (neck, rim, center):
    half.vertical(line)
half.coincident(path.points[0], "origin")
half.dimension(foot, value="across / 4")
half.dimension(top, value="across / 2")
half.dimension(neck, value=8)
half.dimension(rim, value=6)
half.dimension(center, value=26)

# The flare starts straight up from the neck, and ends going out under the rim.
half.bend(flare)
half.set_handle(flare, "start", (0, 7))
half.set_handle(flare, "end", (-2, -6))
body = knob.revolve(half, "Z", name="Knob")

# A groove around the neck. It turns around the same axis, and cuts.
groove = knob.add_sketch("Groove outline", on="XZ")
groove.circle(3, at=("across / 4", 4))
knob.revolve(groove, "Z", cut=True, name="Groove")

# The hole for the shaft, from below, and a hexagon in the top.
hole = knob.add_sketch("Shaft hole", on=body.side(foot))
hole.circle("shaft", at=(0, 0))
knob.cut(hole, 14, name="Shaft hole")
key = knob.add_sketch("Key", on=body.side(top))
key.polygon(6, across="shaft", at=(0, 0))
knob.cut(key, 5, name="Key")

# One fillet step with two sizes, on the round edges where the sides meet.
rims = knob.fillet(f"{body.side(rim)} & {body.side(top)}", "soft")
rims.add_edges(f"{body.side(neck)} & {body.side(foot)}", "soft / 2")

assert not model.problems, model.problems
wide, _, high = knob.size
print(f"{wide} mm wide and {high} mm high")
least = min(edge.radius for edge in knob.edges if edge.radius)
print("Smallest radius:", least)

# Another size is one line, and everything follows.
model.set_variable("across", 40)
print(f"Now {knob.size[0]} mm wide, with {len(model.problems)} problems")

model.save(folder / "knob.ecad.json", by="Agent", note="First version")
model.picture(folder / "knob.png")
model.picture(folder / "knob-inside.png", cut={"y": 0})
model.export(folder / "knob.stl")
