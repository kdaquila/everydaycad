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
base.extrude(outline, 4)

arm = model.add_part("Arm")
outline = arm.add_sketch("Arm outline", on="base/top")
outline.rectangle(20, 70, at=("length - 20", 0))
arm.extrude(outline, 4)

# One hole in each, in line. A cut goes all the way through unless you give a distance.
for part in (base, arm):
    hole = part.add_sketch(f"{part.name} hole outline", on=f"{part.id}/top")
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

- `model.parts`, `model.sketches`, `model.steps` and `model.variables` are looked up by id or name: `model.steps["base"]`.
- A step is the file's own data, so changing a field changes the model: `model.steps["base"].extent.distance = 6`. The [schema](../schema/ecad.schema.json) lists the fields. `model.file` is the whole file.
- `sketch.dimensions` lists a sketch's sizes, and `sketch.set_dimension("d1", 80)` changes one.

## Faces

A face is named after the step that made it. An extrude makes `top`, on the side its sketch faces, `bottom` at the other end, and a side for each line or circle, such as `base/l2`. `rectangle` and `circle` return those ids, so `f"base/{shape.right}"` is a side. `part.faces` lists every face with its names, area, center and direction.

Every step has its own id, so a sketch called "Boss" gets `boss` and the extrude after it gets `boss-2`. To be sure, use the id that comes back: `boss = part.extrude(...)`, then `f"{boss.id}/top"`.

A sketch on a face measures from the document's origin, moved straight onto that face.

## When something is wrong

Measuring or drawing raises `BuildError`, which says which steps to fix. `model.problems` lists the same without raising, and `model.rebuild()` gives whatever could still be built.

**Can't be built yet:** arcs and curves, outlines that touch or cross, fillets, chamfers, extruding up to a face, and sketches on a face that was split. Joints are saved, but nothing moves. A file that uses these still opens and saves.

## Pictures

`model.picture(path, view)` takes "corner" (the default), "front", "back", "left", "right", "top" or "bottom". It needs no window or graphics card.
