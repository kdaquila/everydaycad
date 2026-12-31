"""A grand piano hammer: a head of wood and two layers of felt, that swings on a pin.

Eight parts, six of which move together on one hinge. The felt is made of curves that
follow the variables, and pulling one side of it in the app takes the other along. Saves
hammer.ecad.json, two pictures, and a file each for Blender and Godot and for other CAD
programs in this folder, or in the one that you name:
`uv run --project engine python examples/scripts/hammer.py my/folder`

The sizes are typical ones, and not those of one maker. The felt's shape is a guess.
"""

import sys
from pathlib import Path

import everydaycad as ecad
from everydaycad.api import Sketch

folder = Path(sys.argv[1] if len(sys.argv) > 1 else ".")

model = ecad.new("Grand piano hammer")
for name, size, description in (
    ("shank", 130, "From the pin to the middle of the head"),
    ("bore", 57, "From the middle of the shank up to the tip of the crown"),
    ("head_length", 79.5, "From the crown to the bottom of the tail"),
    ("head_width", 10.9, "Across the strings"),
    ("head_depth", 23, "Where the felt is widest, seen from the side"),
    ("felt_crown", 14, "All the felt at the crown, from the wood up"),
    ("underfelt", 2, "The inner layer of that"),
    ("felt_end", 7, "From the middle of the shank up to where the felt ends"),
    ("wood_top", 5, "Width of the moulding near its top"),
    ("wood_tail", 12, "Width of the moulding at its tail"),
    ("shank_across", 6, ""),
    ("pin", 1.3, ""),
    ("flange_width", 12, ""),
    ("screw_at", 24, "From the pin to the screw"),
    ("knuckle_at", 17, "From the pin to the knuckle"),
    ("knuckle", 9, "Across the roll"),
    ("wire", 1.2, "Keeps the felt from coming off"),
    ("wire_at", "felt_end + 5", "From the middle of the shank up to the wire"),
):
    model.set_variable(name, size, description=description)
# Heights are from the middle of the shank, which is where 0 is, and so is the pin.
model.set_variable(
    "wood_height", "bore - felt_crown", description="Up to the top of the wood"
)
model.set_variable(
    "wood_low", "bore - head_length", description="Down to the end of the tail"
)
slope = "(wood_tail - wood_top) / 2 / (wood_height - wood_low)"
model.set_variable(
    "wood_there",
    f"wood_top / 2 + (wood_height - felt_end) * {slope}",
    description="Half the width of the wood where the felt ends",
)

# The flange, with a slot for the shank. The first part is the one that stays.
flange_wood = model.add_material("Flange wood", finish="maple", color="#c89a62")
flange = model.add_part("Flange", material=flange_wood)
side = flange.add_sketch("Flange side", on="XZ")
box = side.rectangle("screw_at + 10.5", 10, at=("-(screw_at + 6)", -5))
half = "flange_width / 2"
block = flange.extrude(side, half, back=half, name="Block")
slot = flange.add_sketch("Slot outline", on="XY")
slot.rectangle(14, "shank_across + 0.3", at=(-8, "-(shank_across + 0.3) / 2"))
flange.cut(slot, name="Slot")
hole = flange.add_sketch("Pin hole outline", on="XZ")
hole.circle("pin", at=(0, 0))
flange.cut(hole, name="Pin hole")
top = block.side(box.top_line)
flange.hole(top, ("-screw_at", 0), 4, counterbore=(7.5, 3), name="Screw hole")

pin = model.add_part("Center pin", material="steel")
pin.extrude(hole, half, back=half, name="Pin")

# The shank, with a flat end that sits in the slot.
shank_wood = model.add_material("Shank wood", finish="maple", color="#e0bd85")
shank = model.add_part("Shank", material=shank_wood)
flat = shank.add_sketch("Flat end outline", on="XZ")
flat.slot((0, 0), (6, 0), 9)
half = "shank_across / 2"
shank.extrude(flat, half, back=half, name="Flat end")
start = shank.add_plane("Where it gets round", on="YZ", offset=8)
stick = shank.add_sketch("Stick outline", on=start)
stick.circle("shank_across", at=(0, 0))
half_there = f"wood_top / 2 + wood_height * {slope}"  # flush with the wood
shank.extrude(stick, f"shank - 8 + {half_there}", name="Stick")
pivot = shank.add_sketch("Pivot outline", on="XZ")
pivot.circle("pin + 0.1", at=(0, 0))
shank.cut(pivot, name="Pivot")

leather = model.add_material(
    "Knuckle leather", finish="leather", color="#9c6b43"
)
knuckle = model.add_part("Knuckle", material=leather)
roll = knuckle.add_sketch("Knuckle side", on="XZ")
roll.circle("knuckle", at=("knuckle_at", "-(shank_across + knuckle) / 2 + 1.5"))
knuckle.extrude(roll, 5, back=5, name="Roll")
knuckle.cut(stick, reverse=True, name="Seat")


# The head. Each layer has one outline: its right half, and that in a mirror.
def add_axis(sketch: Sketch) -> str:
    line = sketch.path([("shank", 0), ("shank", "bore")], construction=True).shapes[0]
    sketch.rename_shape(line, "Middle")
    return line


moulding_wood = model.add_material("Moulding wood", finish="oak", color="#a9713f")
moulding = model.add_part("Moulding", material=moulding_wood)
wood = moulding.add_sketch("Moulding side", on="XZ")
axis = add_axis(wood)
path = wood.path(
    [
        ("shank", "wood_low"),
        ("shank + wood_tail / 2", "wood_low"),
        ("shank + wood_top / 2", "wood_height - 3"),
    ]
)
tip = wood.conic(
    ("shank + wood_top / 2", "wood_height - 3"),
    ("shank", "wood_height"),
    ("shank + wood_top / 2 - 0.2", "wood_height"),
    0.5,
)
wood.mirror([*path.shapes, tip.conic_id], axis)


def draw_felt(sketch: Sketch, out: str, wide: str, top: str, drop: float) -> list[str]:
    """From where the felt ends, out to its widest place, and up to the crown."""
    axis, widest = add_axis(sketch), f"felt_end + ({top} - felt_end) * 0.55"
    end, crown = (f"shank + {out}", "felt_end"), ("shank", top)
    line = sketch.path([("shank", "felt_end"), end]).shapes[0]
    # Both curves leave their widest place straight up or down, so they run on smoothly.
    belly = (f"shank + {wide}", widest)
    low = (f"shank + {wide}", f"felt_end + ({top} - felt_end) * 0.2")
    high = (f"shank + {wide}", f"{top} - {drop}")
    flank = sketch.conic(end, belly, low, 0.47)
    shoulder = sketch.conic(belly, crown, high, 0.57)
    sketch.rename_shape(flank.conic_id, "Flank")
    sketch.rename_shape(shoulder.conic_id, "Shoulder")
    curves = [flank.conic_id, shoulder.conic_id]
    return [flank.conic_id, sketch.mirror([line, *curves], axis)[1]]


red_felt = model.add_material("Red felt", finish="felt", color="#8f3b34")
under = model.add_part("Underfelt", material=red_felt)
inner = under.add_sketch("Underfelt side", on="XZ")
draw_felt(
    inner, "wood_there + 0.5", "(wood_there + 3.2)", "(wood_height + underfelt)", 0.5
)
white_felt = model.add_material("White felt", finish="felt", color="#f1ecdf")
felt = model.add_part("Felt", material=white_felt)
outer = felt.add_sketch("Felt side", on="XZ")
flanks = draw_felt(outer, "wood_there + 1.6", "head_depth / 2", "bore", 4.5)

# The layers fit, whatever their shape: each has the one inside it cut out.
half = "head_width / 2"
moulding.extrude(wood, half, back=half, name="Wood core")
under.extrude(inner, half, back=half, name="Inner layer")
under.cut(wood, name="Room for the wood")
layer = felt.extrude(outer, half, back=half, name="Outer layer")
felt.cut(inner, name="Room for the underfelt")
moulding.cut(stick, reverse=False, name="Shank hole")

# The wire goes from the middle of the head out to the felt on both sides.
wire = model.add_part("Wire", material="steel")
middle = wire.add_plane("Middle of the head", on="YZ", offset="shank")
section = wire.add_sketch("Wire outline", on=middle)
section.circle("wire", at=(0, "wire_at"))
wire.extrude(section, up_to=layer.side(flanks[0]), name="Wire")
wire.extrude(section, up_to=layer.side(flanks[1]), reverse=True, name="Wire back")
for part in (moulding, under, felt):
    part.cut(section, name="Wire hole")

# The pin stays in the flange. All the rest is glued together, and swings on it.
model.add_rigid("Pin in the flange", flange, pin, "origin")
swing = model.add_revolute(
    "Swing", flange, shank, at=(0, 0, 0), direction=(0, -1, 0), limits=(0, 50)
)
for part in (knuckle, moulding):
    model.add_rigid(f"{part.name} on the shank", shank, part, "origin")
for part in (under, felt, wire):
    model.add_rigid(f"{part.name} on the head", moulding, part, "origin")

assert not model.problems, "\n".join(map(str, model.problems))
assert not any(sketch.loose for sketch in model.sketches.values())
assert not model.overlaps()
crown = felt.solid.bounding_box().max.Z
print(f"{len(model.parts)} parts")
print(f"From the shank to the crown: {crown:.1f} mm")
print(
    f"Head: {crown - moulding.solid.bounding_box().min.Z:.1f} x {felt.size[1]:.1f} mm"
)

model.save(folder / "hammer.ecad.json", by="Claude", note="A grand piano hammer")
model.export(folder / "hammer.glb")
model.export(folder / "hammer.step")
model.picture(folder / "hammer.png", (-0.45, -1, 0.3), size=(1600, 900))
swing.drive(angle=50)
assert not model.overlaps()
model.picture(folder / "hammer-up.png", "front", size=(1600, 900))
