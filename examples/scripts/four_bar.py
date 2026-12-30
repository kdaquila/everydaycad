"""A four-bar linkage: a crank that goes round and swings a rocker, through a rod.

Four bars held together by hinges, so that turning one of them moves the others. Saves
four-bar.ecad.json, two pictures and a file for Blender and Godot in this folder, or in
the one that you name:
`uv run --project engine python examples/scripts/four_bar.py my/folder`
"""

import sys
from pathlib import Path

import everydaycad as ecad
from everydaycad.api import Material, Part

folder = Path(sys.argv[1] if len(sys.argv) > 1 else ".")

model = ecad.new("Four-bar")
model.set_variable("pin", 5, description="Diameter of the holes")
model.set_variable("thickness", 3)


def add_bar(name: str, length: float, material: Material) -> Part:
    """A flat bar with a hole at each end, drawn along x. Its length is a variable."""
    model.set_variable(name.lower(), length, description="From hole to hole")
    part = model.add_part(name, material=material)
    sketch = part.add_sketch(f"{name} outline")
    sketch.slot((0, 0), (name.lower(), 0), "pin * 2.5")
    for at, hole in ((0, "near"), (name.lower(), "far")):
        circle = sketch.circle("pin", at=(at, 0))
        sketch.rename_shape(circle.circle_id, hole)
    part.extrude(sketch, "thickness", name=f"{name} bar")
    return part


gray = model.add_material("Gray", color="#8a8f98")
red = model.add_material("Red", color="#c0392b")
yellow = model.add_material("Yellow", color="#d9a441")
blue = model.add_material("Blue", color="#3a78b5")

# All are drawn in the same place. The joints bring them to where they belong.
base = add_bar("Base", 100, gray)  # The first part stays where it is.
crank = add_bar("Crank", 30, red)
rod = add_bar("Rod", 90, yellow)
rocker = add_bar("Rocker", 60, blue)


def rim(part: Part, hole: str, side: str) -> str:
    """The edge around one of its holes, on the top or the bottom."""
    bar = f"{part.name.lower()}-bar"
    return f"{bar}/{hole} & {bar}/{side}"


# Each hinge goes on the rims of two holes that lie on each other.
main = model.add_revolute(
    "Main pin", base, crank, (rim(base, "near", "top"), rim(crank, "near", "bottom"))
)
model.add_revolute(
    "Crank pin", crank, rod, (rim(crank, "far", "top"), rim(rod, "near", "bottom"))
)
model.add_revolute(
    "Rocker pin", base, rocker, (rim(base, "far", "top"), rim(rocker, "near", "bottom"))
)
# The rocker can lean either way when the loop closes. It starts from where it is now.
rocker.turn(90, about=(100, 0, 0))
model.add_revolute(
    "Rod pin", rod, rocker, (rim(rod, "far", "bottom"), rim(rocker, "far", "top"))
)

loose = model.documents["Four-bar"].loose()
print("Ways to move:", loose.count)

# Turn the crank all the way round, and see how far the rocker swings.
angles: list[float] = []
for angle in range(0, 360, 10):
    main.drive(angle=angle)
    angles.append(model.joints["Rocker pin"].angle or 0)
    if angle % 90 == 0:
        assert not model.overlaps(), "Two bars are in each other's way."
print(f"The rocker swings from {min(angles):.1f} to {max(angles):.1f} degrees")

main.drive(angle=60)
model.picture(folder / "four-bar.png")

# With another length, everything finds its new place.
model.set_variable("rod", 95)
print("Rocker with a longer rod:", round(model.joints["Rocker pin"].angle or 0, 1))
model.picture(folder / "four-bar-longer.png")
model.set_variable("rod", 90)

print("Problems:", len(model.problems))
model.save(folder / "four-bar.ecad.json", by="Claude", note="A linkage of four bars")
model.export(folder / "four-bar.glb")
