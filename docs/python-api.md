# Python API

For scripts and AI agents. It edits the same `.ecad.json` file as the app, and uses the same engine to build it.

This makes two plates that turn on a pin, measures them, then opens the file again and makes one longer:

```python
import everydaycad as ecad

# Sizes are in mm. Each is a number, or a formula in text.
model = ecad.new("Two plates")
model.set_variable("length", 60)
model.set_variable("pin", 6, note="Loose fit for an M5 bolt")

base = model.add_part("Base")
outline = base.add_sketch("Base outline")
outline.rectangle("length", 40)
base_plate = base.extrude(outline, 4)

arm = model.add_part("Arm")
outline = arm.add_sketch("Arm outline", on=base_plate.top)
outline.rectangle(20, 70, at=("length - 20", 0))
arm_plate = arm.extrude(outline, 4)

# One hole in each, in line. A cut goes all the way through unless you give a distance.
for part, plate in ((base, base_plate), (arm, arm_plate)):
    hole = part.add_sketch(f"{part.name} hole outline", on=plate.top)
    hole.circle("pin", at=("length - 10", 20))
    part.cut(hole, name=f"{part.name} hole")

model.add_revolute(
    "Pin", base, arm, at=("length - 10", 20, 4), direction=(0, 0, 1), limits=(-90, 90)
)

print(base.size)  # (60.0, 40.0, 4.0)
print(arm.volume)  # 5486.902664
model.save("two-plates.ecad.json")

# Later, or in another script: open it, change it, look at it.
model = ecad.open("two-plates.ecad.json")
model.set_variable("length", 90)
print(model.parts["base"].size)  # (90.0, 40.0, 4.0)
model.picture("two-plates.png")
print(model.save())  # two-plates-2.ecad.json
```

The first file it saves is [two-plates.ecad.json](../examples/two-plates.ecad.json).

## Saving never replaces your file

`save()` writes a new file beside the one you opened, with the next free number, and `based_on` says where it came from. Ids stay the same, so the two can be compared. To replace a file, name it: `model.save("two-plates.ecad.json", overwrite=True)`.

## Finding and changing things

- `model.parts`, `model.steps`, `model.sketches` and `model.extrudes` find things by id, or by name if only one has it: `model.sketches["Base outline"]`. If nothing fits, the error lists the ids there are. `model.variables` works by name.
- `model.set_variable("length", 80)` and `sketch.set_dimension(id, 80)` change a size. Both refuse a formula that doesn't work out, and leave the model as it was.
- `sketch.rectangle(...)` gives back `width_id` and `height_id`, and `sketch.circle(...)` gives back `diameter_id`, for `set_dimension`. `sketch.dimensions` lists them all.
- `sketch.remove_dimension(id)` takes a size out. The shape stays as big as it is now.
- Steps and parts have `rename(name)` and `remove()`. Renaming keeps the id. Removing something that is still used is refused, and says what uses it.
- For anything else, `step.data` is the step as it is in the file, and changing a field changes the model: `model.extrudes["base"].data.reverse = True`. The [schema](../schema/ecad.schema.json) lists the fields. `model.file` is the whole file.

In a formula, a length is always worked out in mm, so `round(2.5 in)` is 64 mm (63.5 rounded), not 3 inches.

## Faces

`extrude` and `cut` give back the step they made, which names its faces for you:

- `plate.top` is the end on the side its sketch faces, and `plate.bottom` is the other end. For a pocket cut into a face, `bottom` is its floor.
- `plate.side(shape.right_line)` is the side that one line or circle made. `rectangle` gives back `bottom_line`, `right_line`, `top_line` and `left_line`, and `circle` gives back `circle_id`.

In a file you opened, `model.extrudes["base"].top` does the same. `part.faces` lists every face with its names, area, center and direction. Faces that end up flush are joined, and the joined face has all their names. Any of them works.

## Which way a sketch points

A sketch on a plane measures from the document's origin. A sketch on a face measures from the origin moved straight onto that face, not from the face's corner.

| Sketch on | Faces | x goes | y goes |
| --- | --- | --- | --- |
| "XY", or a face that looks up | +Z | +X | +Y |
| "XZ", or a face that looks to the front | -Y | +X | +Z |
| "YZ", or a face that looks right | +X | +Y | +Z |
| a face that looks down | -Z | +X | -Y |
| a face that looks to the back | +Y | -X | +Z |
| a face that looks left | -X | -Y | +Z |

`extrude` goes the way the sketch faces, and `reverse=True` turns it round. For `cut`:

- From a face, it goes into the solid. `reverse=True` turns it round.
- From a plane, with a distance, it goes the way the plane faces. `reverse=True` turns it round.
- From a plane, all the way through means both ways, so `reverse` makes no difference.

## When something is wrong

Measuring a part raises `BuildError`, which says what to fix, if a step that part depends on has a problem. Problems elsewhere don't stop it. Drawing needs every part to be right. `model.problems` lists everything without raising, and `model.rebuild()` gives whatever could still be built.

An `extrude` that adds nothing or doesn't touch the part, and a `cut` that misses it, are problems too.

**Can't be built yet:** arcs and curves, outlines that touch or cross, fillets, chamfers, extruding up to a face, and sketches on a face that was split. Joints are checked and saved, but nothing moves. New steps always go at the end. A file that uses these still opens and saves.

## Pictures

`model.picture(path, view)` takes "corner" (the default), "front", "back", "left", "right", "top" or "bottom". It needs no window or graphics card.

## Blender and Godot

`model.export("plates.glb")` saves every part, with its hinges, for renders and animation. [Blender and Godot](blender-and-godot.md) says how to use it.
