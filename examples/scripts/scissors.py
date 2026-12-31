"""A scissor linkage, made of four copies of one link.

The link is drawn once, in a document of its own. The other document has copies of it,
held together by hinges. Change the link, and all four change. Saves
scissors.ecad.json and two pictures in this folder, or in the one that you name:
`uv run --project engine python examples/scripts/scissors.py my/folder`
"""

import sys
from pathlib import Path

import everydaycad as ecad
from everydaycad.api import Joint, Part

folder = Path(sys.argv[1] if len(sys.argv) > 1 else ".")

model = ecad.new("Link")
model.set_variable("length", 80, description="From the first hole to the last")
model.set_variable("pin", 5, description="Diameter of the holes")
model.set_variable("thickness", 3)

link = model.add_part("Link")
link.material = "steel"
outline = link.add_sketch("Link outline")
outline.slot((0, 0), ("length", 0), "pin * 2.5")
for at, hole in ((0, "near"), ("length / 2", "middle"), ("length", "far")):
    circle = outline.circle("pin", at=(at, 0))
    outline.rename_shape(circle.circle_id, hole)
bar = link.extrude(outline, "thickness", name="Link bar")
holes = {shape.name: shape.id for shape in outline.data.shapes if shape.name}

# Everything from here on is in the second document.
scissors = model.add_document("Scissors")
lower = [model.insert_part(link, document=scissors, name="Lower left")]
lower += [model.insert_part(link, document=scissors, name="Lower right")]
upper = [model.insert_part(link, document=scissors, name="Upper left")]
upper += [model.insert_part(link, document=scissors, name="Upper right")]
yellow = model.add_material("Yellow steel", finish="steel", color="#d9a441")
for part in upper:
    part.material = yellow  # Its own, while the others have that of the original.


def rim(part: Part, hole: str, side: str) -> str:
    """The edge around a hole of a copy. It has the name that the original gave it, with
    the copy in front."""
    return part.called(f"{bar.id}/{holes[hole]} & {bar.id}/{side}")


def hinge(name: str, below: Part, hole: str, above: Part, other: str) -> Joint:
    return model.add_revolute(
        name, below, above, (rim(below, hole, "top"), rim(above, other, "bottom"))
    )


# The links are drawn in one place. These turns say which way each pair crosses.
for below, above in zip(lower, upper, strict=True):
    below.turn(30)
    above.turn(150)
lower[1].move((70, 0, 0))
upper[1].move((140, 0, 0))
first = hinge("Left cross", lower[0], "middle", upper[0], "middle")
hinge("Right cross", lower[1], "middle", upper[1], "middle")
hinge("Top", lower[0], "far", upper[1], "far")
hinge("Bottom", lower[1], "near", upper[0], "near")

assert not model.problems, model.problems
print("Ways to move:", scissors.loose().count)
for angle in (120, 60, 90):
    first.drive(angle=angle)
    print(f"At {angle} degrees the last link is at {lower[1].moved}")
model.picture(folder / "scissors.png", parts=[*lower, *upper])

# The link is drawn once, so this makes all four of them longer.
model.set_variable("length", 110)
assert not model.problems, model.problems
assert all(abs(part.volume - link.volume) < 1e-6 for part in (*lower, *upper))
model.picture(folder / "scissors-longer.png", parts=[*lower, *upper])

model.set_variable("length", 80)
model.save(folder / "scissors.ecad.json", note="Four copies of one link")
