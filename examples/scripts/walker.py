"""Two legs that walk, moved by one crank: Theo Jansen's linkage.

Fourteen parts with nineteen hinges, and still only one way to move. Open the file in
the app, press Move part, and drag the crank or a foot. Saves walker.ecad.json and a
picture in this folder, or in the one that you name:
`uv run --project engine python examples/scripts/walker.py my/folder`
"""

import math
import sys
from pathlib import Path

import everydaycad as ecad
from everydaycad.api import Material, Part

type Spot = tuple[float, float]
"""x and z, as the legs are drawn standing up."""

folder = Path(sys.argv[1] if len(sys.argv) > 1 else ".")

model = ecad.new("Walker")
model.set_variable("pin", 4, description="Diameter of the pins")
model.set_variable("bar", 9, description="Width of the bars")
model.set_variable("thickness", 3)


def bars(
    name: str,
    layer: int,
    material: Material,
    *lines: tuple[Spot, Spot],
    holes: tuple[Spot, ...] = (),
) -> Part:
    """A part made of bars, so many layers in front of the frame."""
    part = model.add_part(name, material=material)
    plane = part.add_plane(f"{name} layer", "XZ", offset=f"{layer} * thickness")
    for number, (start, end) in enumerate(lines, 1):
        sketch = part.add_sketch(f"{name} bar {number}", plane)
        sketch.slot(start, end, "bar")
        part.extrude(sketch, "thickness", name=f"{name} side {number}")
    if holes:
        sketch = part.add_sketch(f"{name} holes", plane)
        for hole in holes:
            sketch.circle("pin", at=hole)
        part.cut(sketch, "thickness", name=f"{name} cut")
    return part


def hinge(name: str, at: Spot, first: Part, second: Part) -> None:
    model.add_revolute(name, first, second, at=(at[0], 0, at[1]), direction=(0, 1, 0))


def pins(part: Part, start: int, end: int, *spots: Spot) -> None:
    """Pins on a part, from the back of one layer to the back of another."""
    name = f"{part.name} pin {start}-{end}"
    plane = part.add_plane(f"{name} start", "XZ", offset=f"{start} * thickness")
    sketch = part.add_sketch(name, plane)
    for spot in spots:
        sketch.circle("pin", at=spot)
    part.extrude(sketch, f"{end - start} * thickness", name=name)


def meet(a: Spot, from_a: float, b: Spot, from_b: float, side: int) -> Spot:
    """The spot that far from both, on the left of the way from a to b, or right."""
    far = math.dist(a, b)
    along = (from_a**2 - from_b**2 + far**2) / (2 * far)
    beside = math.sqrt(from_a**2 - along**2) * side
    x, z = (b[0] - a[0]) / far, (b[1] - a[1]) / far
    return a[0] + x * along - z * beside, a[1] + z * along + x * beside


middle: Spot = (0, 96)  # High enough for the feet to stay above the ground.
angle = math.radians(100)
crank_pin: Spot = (15 * math.cos(angle), 96 + 15 * math.sin(angle))
hips: list[Spot] = [(-38, 88.2), (38, 88.2)]

gray = model.add_material("Gray", color="#8a8f98")
red = model.add_material("Red", color="#c0392b")
yellow = model.add_material("Yellow", color="#d9a441")
brown = model.add_material("Brown", color="#9a6b45")
cream = model.add_material("Cream", color="#d5cbb4")

frame = bars("Frame", 0, gray, (hips[0], hips[1]), (hips[0], middle), (middle, hips[1]))
crank = bars("Crank", 1, red, (middle, crank_pin), holes=(middle,))
pins(frame, 1, 2, middle)
pins(crank, 2, 8, crank_pin)
hinge("Main pin", middle, frame, crank)

for number, (name, hip) in enumerate(zip(("Left", "Right"), hips, strict=True)):
    side = -1 if name == "Left" else 1
    layer = 2 + 3 * number  # The right leg is in front of the left one.
    knee = meet(crank_pin, 50, hip, 41.5, side)
    heel = meet(crank_pin, 61.9, hip, 39.3, -side)
    outside = meet(knee, 55.8, hip, 40.1, side)
    ankle = meet(outside, 39.4, heel, 36.7, side)
    foot = meet(ankle, 65.7, heel, 49, side)

    rod = (crank_pin, knee)
    upper = bars(f"{name} upper rod", layer, yellow, rod, holes=rod)
    rod = (crank_pin, heel)
    lower = bars(f"{name} lower rod", layer + 2, yellow, rod, holes=rod)
    link = (hip, heel)
    inner = bars(f"{name} inner link", layer, brown, link, holes=link)
    link = (outside, ankle)
    outer = bars(f"{name} outer link", layer, brown, link, holes=link)
    sides = ((hip, knee), (knee, outside), (outside, hip))
    thigh = bars(f"{name} thigh", layer + 1, cream, *sides, holes=(hip,))
    pins(thigh, layer, layer + 1, knee, outside)
    sides = ((heel, ankle), (ankle, foot), (foot, heel))
    shin = bars(f"{name} foot", layer + 1, cream, *sides)
    pins(shin, layer, layer + 1, ankle)
    pins(shin, layer, layer + 3, heel)
    pins(frame, 1, layer + 2, hip)

    hinge(f"{name} crank pin", crank_pin, crank, upper)
    hinge(f"{name} rod pin", crank_pin, upper, lower)
    hinge(f"{name} knee", knee, upper, thigh)
    hinge(f"{name} hip", hip, frame, thigh)
    hinge(f"{name} inner hip", hip, frame, inner)
    hinge(f"{name} heel", heel, inner, shin)
    hinge(f"{name} rod heel", heel, lower, shin)
    hinge(f"{name} outer", outside, thigh, outer)
    hinge(f"{name} ankle", ankle, outer, shin)

print("Ways to move:", model.documents["Walker"].loose().count)
main = model.joints["Main pin"]
for turn in range(0, 360, 45):
    main.drive(angle=turn)
    assert not model.overlaps(), "Two parts are in each other's way."
main.drive(angle=0)
print("Problems:", len(model.problems))
model.picture(folder / "walker.png", view=(0.25, -1, 0.2))
model.save(folder / "walker.ecad.json", by="Claude", note="Two legs that walk")
