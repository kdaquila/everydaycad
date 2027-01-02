# Python API

For scripts and AI agents. An agent starts with the [guide](../engine/src/everydaycad/guide.md), which also says how to work, and looks up the rest here. It edits the same `.ecad.json` file as the app, and uses the same engine to build it.

Write a script, and run it with the engine in your clone of this repo. [The README](../README.md#install) says how to get one. In the folder of the clone:

```
npm run python path/to/script.py
```

Your files can be anywhere. Paths in a script start from the folder of the clone, so a file can be `../my-parts/Key tag.ecad.json`. If something behind it starts with a dash, npm needs `--` first: `npm run python -- path/to/script.py --size 5`, or `npm run python -- -m everydaycad`, which prints the guide.

In another folder, run `uv run --project ../everydaycad/engine python script.py`, with the way to `engine` from there. Then paths start from that folder.

There are eight complete scripts to start from:

- [bracket.py](../examples/scripts/bracket.py): a plate that is bent, slotted and drilled, with every size in a variable
- [knob.py](../examples/scripts/knob.py): a turned part with a curved side, a groove and fillets
- [four_bar.py](../examples/scripts/four_bar.py): a linkage of four bars on hinges, which moves
- [scissors.py](../examples/scripts/scissors.py): one link, and four copies of it in another document that move together
- [hammer.py](../examples/scripts/hammer.py): a piano hammer of eight parts, with layers of curved felt, that swings on a pin
- [vent_cover.py](../examples/scripts/vent_cover.py): a grid of vents, and a ring of holes and bolts that follow one number
- [change_a_file.py](../examples/scripts/change_a_file.py): changes a file that someone may have open in the app

This makes two plates that turn on a pin, measures them, then opens the file again and makes one longer:

```python
import everydaycad as ecad

# Sizes are in mm. Each is a number, or a formula in text such as "length / 2" or "3/4 in".
model = ecad.new("Two plates")
model.set_variable("length", 60)
model.set_variable("pin", 6, description="Loose fit for an M5 bolt")

base = model.add_part("Base")
outline = base.add_sketch("Base outline")
outline.rectangle("length", 40)
base_plate = base.extrude(outline, 4, name="Base")

arm = model.add_part("Arm")
outline = arm.add_sketch("Arm outline", on=base_plate.top)
outline.rectangle(20, 70, at=("length - 20", 0))
arm_plate = arm.extrude(outline, 4, name="Arm")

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
model = ecad.open("two-plates.ecad.json", by="Claude")
model.set_variable("length", 90)
print(model.parts["base"].size)  # (90.0, 40.0, 4.0)
model.picture("two-plates.png")
print(model.save(by="Claude", note="Longer base"))  # two-plates.ecad.json
```

Before the change, the file it saves is [two-plates.ecad.json](../examples/two-plates.ecad.json).

## One file for everyone

You and the person in the app work on the same file. `save()` changes the file you opened, and every version of it is kept in its history. So don't save numbered copies.

- Say who you are and what you did: `model.save(by="Claude", note="Longer base")`. The app shows that, with an Undo button. Always use the same name. Scripts that don't give one all count as the same.
- **A file from before release 0.1 can have Motion Links**, which EverydayCAD doesn't have any more. `ecad.open` gives a warning that names them, and opens the file without them. All parts stay where they are. The same goes for notes that were pinned to a spot, and for notes on dimensions. Any other `note` in such a file is a `description` now, with the same words.
- The app shows that a script is working on the file, from `ecad.open` until the script ends. With `ecad.open(path, by="Claude")` it says who. It is only a hint for the person, and nothing waits for it.
- **What others changed since you opened the file stays.** It is in the file and in your model afterwards, and a warning says what it was. Read it: two changes can each be fine and still not go together, and the warning also says when something can't be built any more, or when both changed the steps of one part.
- **If you both changed the same thing, `save()` raises `ConflictError` and saves nothing.** It shows both values:

  ```
  variables/length/value
    ours: Variable length changed from 60 to 90 mm.
    theirs: Variable length changed from 60 to 80 mm.
  ```

  Ask which one it should be, unless you were told. Then save the same model again with a side for each, by its first line: `model.save(by="Claude", choose={"variables/length/value": "theirs"})`. If your script has ended, run it again with `choose` added. Only what you were shown can be chosen: if they change it again, you are asked again.
- Things that only clash together are one choice, such as a sketch that one side removed and the other built on.
- If you both added something with the same id, such as a step `hole`, both stay. Yours gets a new id, such as `hole-2`, and a warning says so. The same goes for points and lines in one sketch. So look up ids again after `save()` when there was such a warning.

This reads what someone changed in the app since you saved, and looks at the history:

```python
import everydaycad as ecad

for change in ecad.changes_in("two-plates.ecad.json", by="Claude"):
    print(change)  # Variable pin changed from 6 to 8 mm.

newest, before, *older = ecad.history("two-plates.ecad.json")
print(before.by, before.note)  # ['Claude'] Longer base
print(before.open().variables)  # {'length': 90.0, 'pin': 6.0}
```

- `changes_in(path)` lists what changed since a script last saved the file. So read the changes first, and save after. With `by`, it counts from the last save under that name. A change to a variable is one sentence, and everything whose formula uses it follows.
- `history(path)` has every version that is kept, the newest first. Each has `time`, `by` ("you" is the person in the app), `note`, `name` and `changes`. With `is_unused`, the file never had it: it is what someone tried to save when there was a clash.
  - `open()` gives an old version as a model. Saving that goes back to it, as one more change, so nothing after it is lost.
  - `undo()` gives the file as it is now without what that version changed, to save: `newest.undo().save(by="Claude")`. What came later stays. If that changed the same things, it raises `ConflictError`, and takes `choose`: "ours" is without the change, "theirs" as it is now.
  - `rename("Fits the bolt")` gives a version a name, and then it is always kept. Of the others, all of the last 3 days and the newest 50 stay, and before that the last of each day.
  - `sides()` gives the two models that a combined version was made from, so you can take pictures of both and of the result: `version.is_combined` says whether there are any. The history also lists what each side had by itself, so one save that combined something can add two versions.
- `compare(before, after)` lists the differences between any two files or models. Each change is a sentence, with `kind`, `where`, `before` and `after` as data. Things are matched by id, so a new name is a rename. The order of steps counts, and any other order doesn't. Variables have no id: a new name reads as a rename if a formula uses the variable, and otherwise as one removed and one added.

**Where the history is:** in a hidden folder called `.everydaycad` beside the file. It holds full old versions, including anything you have since taken out. **Leave it out when you share a folder.** If it can't be written, `save()` still saves, and warns.

### A second file

Make one only to try something else beside the first one. Give it a path: `model.save("two-plates-wide.ecad.json")`. A file that is there already is only replaced with `overwrite=True`, and the version it held stays in its history. The new file says in `based_on` where it came from, and ids stay the same.

`combine(ours, theirs)` later brings what changed in one of them into the other:

```
both = ecad.combine("two-plates-wide.ecad.json", "two-plates.ecad.json")
print(both)
both.model.save(by="Claude")
```

It finds the newest version both came from, and changes only `ours`, once you save. `print(both)` shows which files and which starting version it used, and what each side changed:

```
Both started from two-plates.ecad.json (version 42ce81a5).
ours: two-plates-wide.ecad.json
  Variable length changed from 60 to 90 mm.
theirs: two-plates.ecad.json
  Variable pin changed from 6 to 8 mm.
```

The same as data: `both.files`, `both.started_from`, `both.ours`, `both.theirs`, `both.conflicts` and `both.warnings`. With conflicts, `both.model` raises `ConflictError` until you pass `choose` to `combine`. Look at `both.warnings` before you rely on the result. If the history is gone, `combine` raises `MissingVersion`, and still works if you pass the version both started from as `base`.

## Building parts

- `rectangle(width, height, at=...)` starts at its lower left corner. `circle(diameter, at=...)` is placed by its center.
- The other shapes from the app work the same way, with sizes added so that nothing is loose:
  - `arc(start, end, radius)` goes counter-clockwise, so swap the ends to bend it the other way. `long=True` goes the long way round.
  - `polygon(sides, side=..., at=...)` or `polygon(sides, across=..., at=...)` is placed by its center, with its bottom level. `side` is how long each side is. `across` is the distance between opposite sides, so it needs an even number of them: a hexagon for a 13 mm wrench is `polygon(6, across=13)`.
  - `slot(start, end, width)` goes from the center of one round end to the center of the other.
  - `conic(start, end, corner, rho)` is part of an ellipse, parabola or hyperbola. It leaves both ends towards the corner, so it goes on smoothly from lines that point there. `rho` says how far it goes towards the corner, from 0.01 to 0.99: less than 0.5 is an ellipse, 0.5 a parabola and more a hyperbola. With a corner of 90 degrees, as far from both ends, `math.sqrt(2) - 1` is a quarter of a circle. It can be a variable or formula, and `set_rho` changes it later.
  - `point(at)` is a point to build on, and gives back its id.
- `path(points)` draws lines and curves from point to point, like the pen in the app: `leaf = sketch.path([(0, 0), ecad.PathPoint(30, 20, ahead=(0, 10)), (0, 40)], closed=True)`. `(x, y)` is a corner, and `PathPoint` bends the line through it. `closed=True` goes on to the first point again. `construction=True` makes guide lines.
  - `ahead` is the handle of the curve that leaves the point, measured from the point, and `behind` the one of the curve that arrives. With the type `"symmetric"`, which is the default, `ahead` is enough.
  - The other types are `"smooth"` (in line, each with its own length), `"free"`, and `"automatic"`, which works the handles out by itself.
  - The id of a corner that is already there works as a point too, such as `leaf.points[0]`. It does for the points of `arc` and `conic` as well, and what is drawn from it is joined to it.
  - A point with a formula in it is held there by dimensions, and follows. One with only numbers is loose, until you add constraints and sizes.
- `trim("l1", at=(38, 0))` deletes the piece of a line, arc, circle, curve or conic that is nearest to `at`, between the places where something crosses or touches it. It's what a second click and Delete do in the app.
  - Each new end stays on what it was cut against, and nothing else moves. That goes for curves and conics too.
  - What is left keeps its id, and a circle becomes an arc. A piece out of the middle leaves two, and the second one gets a new id. If solids are only built on that one, it keeps the id instead, unless a plane leans from the line.
  - What is left of a projected edge stays on its line or circle, and follows that. Its ends don't follow the ends of the edge any more.
  - It gives back what is left in `shapes`, the new `ends`, the `constraints` that hold them, and `lost`: the constraints and dimensions that aren't true any more, such as the length. A plane that leans from the line counts from its start. If that goes, the plane moves to the new start with all that is on it, and is listed in `moved`. So is anything that goes by the middle of the line, such as a point or a UCS, as the middle is somewhere else now. What used an end point that went with the piece has lost its place, and is in `model.problems`.
  - Areas that extrudes take are followed. If one grew because its edge is gone, the step is a problem at `areas`, unless all that it is made of was taken before. In the rare case that a bigger area would have the same name, `trim` raises `SketchError` and changes nothing.
- The first `extrude` makes the part. Later ones add to it, so a pin on a plate is a circle on `plate.top`, extruded. They have to touch the part.
- `model.add_sketch(name, on="XY")` starts a sketch that isn't in a part yet, for someone to go on with in the app. `on` is "XY", "XZ", "YZ" or a face. To build something from it yourself, use `part.add_sketch` instead.
- `extrude(sketch, 5, back=5)` goes both ways from the sketch, here 5 mm each way. `cut` takes `back` too.
- `extrude(sketch, up_to=lid.bottom)` goes up to a face, and `up_to="next"` up to whatever comes next. `cut` has `up_to` too.
  - The face can lean or be round, and can be of any part made before. A flat face stops it as if it went on for ever, and a round one as a whole cylinder. Any other face has to be in the way of all of it.
  - For `"next"`, a new part stops at the other parts, and an add at its own part. A cut goes through the first wall it meets, and leaves the rest.
  - It goes the way the sketch faces, or the opposite way with `reverse=True`. If the face isn't that way, or the sketch touches it or is cut by it, `model.problems` says so.
  - `step.resize(8)` or `step.resize(up_to=lid.bottom)` changes how far an extrude or a cut goes.
- `extrude(sketch, 20, taper=3)` gets narrower on the way, by 3 degrees on every side, and with less than 0 wider. `cut` has `taper` too.
- `extrude(sketch, 20, end_size=90)` ends at 90% of the sketch, in proportion, and `end_size=110` at 110%. An ellipse stays an exact ellipse, which it doesn't with a taper, and holes in the outline scale along. It has either this or a `taper`. `cut` has it too.
  - It scales about the middle of each area: the center of gravity of its outline, without the holes. `about="p1"` takes a point of the sketch instead.
  - With `back`, both ends have that size. With `up_to`, it has it at the farthest place of its end, and a cut all the way through where it comes out of the part. With `widths`, it scales after the last of them.
  - `step.end_size = 80` and `step.about = "p1"` change them. To go from one to the other, set `step.taper = None` first, or `step.end_size = None`.
- `cut(sketch, widths=[ecad.Width(6, diameter=11)])` makes a counterbore: 6 mm deep and 11 mm wide, and then on as the sketch has it. `extrude` has `widths` too, and there can be several, one after another from the sketch.
  - `ecad.Width(diameter=12.6, taper=45)` is a countersink. Without a depth it goes on until its taper gets it to the next width.
  - `ecad.Width(4, out=2)` works for any outline: 4 mm deep, and 2 mm further out on every side. Less than 0 moves it in. Holes in the outline do the opposite.
  - `step.taper = 5` and `step.widths = [...]` change them, and `None` takes either away. One that was in `step.widths` keeps its id, and so the names of its faces: `step.widths = [replace(step.widths[0], depth=8)]`, with `replace` from `dataclasses`.
  - If the outline closes up or runs into itself on the way, `model.problems` says so, and how far it can go.
- `part.hole(plate.top, (15, 20), 6.6)` is Quick hole in the app: a shortcut for a sketch with a circle and a cut of it, all the way through. Give a list of places for several holes, and a depth as the fourth value: `part.hole(plate.top, [(15, 20), (45, 20)], 6.6, 12)`.
  - `counterbore=(11, 6.4)` is a diameter and a depth. `countersink=13.71` is the diameter at the face, with an `angle` of 90 degrees unless you give another.
  - `ecad.screw("M6")` has the sizes for a metric screw, from M2 to M12: `close`, `normal` and `loose` for the hole, `counterbore` for a socket head, and `countersink` for a flat one. So `m6 = ecad.screw("M6")`, and then `part.hole(plate.top, (15, 20), m6.normal, counterbore=m6.counterbore)`. The file only gets the numbers. M2 and M2.5 have no `counterbore`, as published sizes differ.
  - It gives back the cut, and `model.sketches[cut.data.sketch]` is the sketch. The first circle has the diameter, and the others are kept equal to it. Nothing in the file says that it was a hole.
- Shapes never join because they touch or line up, only when you extrude into the same part. Flush faces then become one. `extrude(sketch, 8, keep_lines=True)` keeps the line where the new shape meets the part, and so a face on each side of it. A later add that is flush with both sides, past the end of the line, joins them, unless it has `keep_lines` too.
- Where lines cross, or for only some of a sketch, say which [areas](#areas-of-a-sketch) to take: `extrude(sketch, 5, areas=[sketch.area_at((5, 5))])`. `cut` has `areas` too.
- Every distance can be a formula, such as `"thickness + 0.4"`. Every step takes a `name`, and its faces go by that. Without one it is named after its tool, as in the app: "Extrude 1", "Extrude 2", "Revolve 1", "Fillet 1". That is so whether it makes a part, adds or cuts, so `cut` gives an "Extrude" too, and `hole` a "Sketch" and an "Extrude". So give a name to what you want to find again.
- A place, such as `at=("length - 20", 10)`, is kept as distances from the origin, and those have no side. So a formula for a place can't go from above zero to below it when a variable changes: that is a problem in `model.problems`.
- A hinge's `limits` are in degrees, counted from where the part is built. `direction` is the way its axis points, and positive angles turn by the right-hand rule. The arm never goes past them.

## Areas of a sketch

Lines that cross split a sketch into areas. An extrude takes the whole sketch only when nothing in it crosses, touches or has a loose end. Otherwise pick areas, or `model.problems` asks for them:

```python
import everydaycad as ecad

model = ecad.new("Bracket")
bracket = model.add_part("Bracket")
sketch = bracket.add_sketch("Bracket outline")
sketch.rectangle(60, 20, at=(0, 20))
sketch.rectangle(20, 60, at=(20, 0))
sketch.circle(10, at=(30, 30))

for area in sketch.areas:
    print(area.size, area.around)
# 400.0 ['l1', 'l2', 'l3', '-l6']
# 321.460184 ['l1', 'l6', 'l3', 'l8']
# 400.0 ['l1', '-l8', 'l3', 'l4']
# 400.0 ['-l1', 'l8', 'l5', 'l6']
# 400.0 ['-l3', 'l6', 'l7', 'l8']
# 78.539816 ['o1']

# The left arm, the middle and the top arm.
places = [(10, 30), (22, 22), (30, 50)]
plate = bracket.extrude(sketch, 4, areas=[sketch.area_at(at) for at in places])
print(bracket.volume)  # 4485.840735

# Everything but the bottom arm, and without the hole.
plate.pick_areas([area for area in sketch.areas if area != sketch.area_at((30, 10))])
print(bracket.volume)  # 6400.0
```

- `sketch.areas` lists them all. Each has `size`, in square mm, and `around`, its name: the shapes around its outside in order, with a minus sign where the area is on the other side. No two areas overlap. What is inside a hole is an area of its own.
- `sketch.area_at((x, y))` is the one around a place. The place isn't kept: the file has the shapes around the area. So check with `area_at` again after a big change to the sketch, if you go by places.
- In `areas=`, a name works too, with ids or the names you gave shapes: `areas=[["l1", "l6", "-hole"]]`.
- `plate.pick_areas(...)` takes others, and `plate.areas` says which it has. None means the whole sketch.
- Areas side by side become one. Those that only meet in one point can't be used together.
- After a change that leaves no area with that name, the step is a problem at `areas`. It never takes another one instead. Look at what was meant, and call `pick_areas`.
- `area.problem` says why one can't be used, if it can't.

## Turning a sketch around an axis

```python
import everydaycad as ecad

model = ecad.new("Pulley")
pulley = model.add_part("Pulley")
side = pulley.add_sketch("Pulley side", on="XZ")
side.path([(4, 0), (25, 0), (18, 8), (25, 16), (4, 16)], closed=True)
wheel = pulley.revolve(side, "Z", name="Wheel")
print(pulley.volume)  # 22636.222267

# A slot in the top, a quarter of the way around.
slot = pulley.add_sketch("Slot side", on="XZ")
slot.rectangle(3, 4, at=(10, 14))
cut = pulley.revolve(slot, "Z", 90, cut=True, name="Slot")
print(pulley.volume)  # 22527.83732

cut.resize(120, both_ways=True)
print(pulley.volume)  # 22491.709005
```

- `revolve(sketch, around)` goes all the way round, and `revolve(sketch, around, 90)` by an angle. That can be a formula too. The first one makes the part, and later ones add to it, or cut it with `cut=True`.
- `around` is anything straight in the plane of the sketch: `sketch.line_name("l1")`, an edge, an axis, or `"X"`, `"Y"` or `"Z"`. The sketch can touch it. It can cross it too, for turns up to 180 degrees, and `model.problems` says so if it turns farther. The sketch's own `"x-axis"` and `"y-axis"` don't work here. Draw a construction line along one instead.
- So a full cross section works as well as half of one: `revolve(section, "Z", 180)` makes the same as half of the section all the way round. The two sides don't have to be alike.
- It turns by the right-hand rule: with your right thumb along the axis, it goes the way your fingers curl. `reverse=True` turns it the opposite way, and `both_ways=True` half of the angle each way.
- `areas`, `keep_lines`, `name` and `description` are as in `extrude`.
- `wheel.side(line)` is the side that a line made. After less than a full turn, `cut.start` is the end where the sketch is and `cut.end` the other one.
- A line that crosses the axis makes two sides. `knob.side("l1", "start")` is the one where the line starts, and `knob.side("l1", "end")` the one where it ends, or `"middle"` between two crossings. For a whole circle it is `"left"` or `"right"`, or `"above"` or `"below"` if the axis lies flat in the sketch. The flat ends go by the same words: `part.face("knob/end(left)")`.
- `cut.resize(120)` changes how far it goes, `cut.resize()` makes it a full turn, and `cut.turn_around("X")` changes the axis. `model.revolves` finds them.

## Running a sketch along a path

```python
import everydaycad as ecad
from everydaycad import Helix

model = ecad.new("Handle")
model.set_variable("rise", 30)
ring = model.add_sketch("Ring")
ring.circle(8)
ring.circle(6)
route = model.add_sketch("Route", on="XZ")
route.path([(0, 0), (0, 30), (80, 30), (80, 0)])
route.coincident("p1", "origin")
route.dimension("l1", value="rise")
handle = model.add_part("Handle")
grip = handle.sweep(ring, route, round_corners=True, name="Grip")
print(handle.volume)  # 3057.586753

model = ecad.new("Spring")
spring = model.add_part("Spring")
wire = spring.add_sketch("Wire", on="XZ")
wire.circle(2, at=(10, 0))
coil = spring.sweep(wire, Helix("Z", pitch=5, turns=8), name="Coil")
print(spring.volume)  # 1579.136315
```

- `sweep(sketch, path)` starts from one sketch and goes along `path`: another sketch, for all that is drawn in it apart from construction lines, or a list of lines, arcs, curves and edges, such as `[route.line_name("l1"), "plate/l1 & plate/top"]`. They have to meet end to end, in any order. The path can be closed, and doesn't have to be flat.
- The outline has to be at an end of the path, or anywhere on a closed one, in a plane that is square to it there. It can be beside the path. If both ends are in its plane, it starts at the one that is nearer.
- Sharp turns are cut at an angle, as in a picture frame, or go round the outside with `round_corners=True`. Next to a curve only the second one works. Bends and turns that the outline has no room for are refused, and `model.problems` says where.
- `Helix(around, pitch, turns)` is for coils and threads. `around` is an axis, as for `revolve`, and the outline is beside it, in one plane with it. `height=40` in place of `turns` says how far it goes in all. The outline's own size comes on top of that. `left_handed=True` turns it the other way, and `reverse=True` lets it go against the way the axis points. Every number can be a formula.
- A thread can start below the part and end above it. A ridge that is added needs its foot a little inside the part, as it only touches otherwise.
- `areas`, `cut`, `keep_lines`, `name` and `description` are as in `extrude`.
- `grip.start` is the end where the sketch is, and `grip.end` the other one. A closed path has neither. `grip.side("o1", along="route/l2")` is what the circle made along that line, and `grip.side("o1", along="route/l1", to="route/l2")` is its rounded turn between the two. Along a helix each line makes four faces for every turn, with one name for all, so nothing can go on one of them. The ends and the edges can be used.
- `grip.follow(path)` changes the path. What was in it before keeps the names of its faces. `grip.round_corners` can be set too, and `model.sweeps` finds them all.
- A coil of up to about 50 turns takes a second or two. Cutting it into something takes longer, up to 20 seconds for 50 turns.

## Going from one outline to another

```python
import everydaycad as ecad

model = ecad.new("Vase")
vase = model.add_part("Vase")
foot = vase.add_sketch("Foot")
foot.rectangle(40, 40, at=(-20, -20))
belly = vase.add_sketch("Belly", on=model.add_plane("Middle", on="XY", offset=30))
belly.circle(56)
neck = vase.add_sketch("Neck", on=model.add_plane("Top", on="XY", offset=60))
neck.circle(24)
body = vase.loft([foot, belly, neck], smooth=True, name="Body")
print(vase.volume)  # 116221.040067

spike = model.add_part("Spike")
square = spike.add_sketch("Square")
square.rectangle(30, 30)
tip = model.add_point("Tip", at=(0, 0, 45))
spike.loft([square, tip])
print(spike.volume)  # 13500.0
```

- `loft(sections)` goes through two sketches or more, in that order, each on a plane of its own. They can have different numbers of lines, and lean. For one area of a sketch, pass `Outline(foot, areas=[...])`. Each sketch can be in it once. The first or the last can be a point: "origin", a point of a sketch such as "top/p1", a point that a step made, or a corner of a part.
- It goes straight from each to the next, or with `smooth=True` in one smooth surface through all of them. That makes a difference from three on.
- All outlines need as many holes, and each hole goes all the way through. There can be none if it ends in a point.
- Corners meet the corners nearest to them. `body.meeting()` says which do. If it comes out twisted, say which two meet, and the rest goes by that: `matches=[("foot/p1", "neck/p3")]`. A place on a line or circle has how far along it is, from 0 to 1: `("belly/o1", 0.25)`. A circle starts at the right, and goes counter-clockwise. `body.match([...])` does it later, and `body.match(None)` leaves it to EverydayCAD again.
- What would run through itself is refused, and `model.problems` says so. Often the order is wrong, or a smooth one has too little room, and a straight one works.
- `cut`, `keep_lines`, `name` and `description` are as in `extrude`.
- `body.start` and `body.end` are the flat ends. `body.side("l1", foot)` is the side at a line of an outline. In a straight one, an outline in the middle has two there, so say where it goes: `side("o1", belly, to=neck)`.
- `body.go_through([neck, belly, foot])` changes the outlines or their order. Those that were in it before keep the names of their faces, as long as the same ones are next to each other. `body.sections` has them, `body.smooth` can be set, and `model.lofts` finds them all.

## Finding and changing things

- `model.parts`, `model.steps`, `model.sketches`, `model.planes`, `model.axes`, `model.points`, `model.ucs`, `model.extrudes`, `model.revolves`, `model.sweeps`, `model.lofts`, `model.fillets`, `model.chamfers`, `model.shells`, `model.threads`, `model.joints` and `model.documents` find things by id, or by name if only one has it: `model.sketches["Base outline"]`. If nothing fits, the error lists the ids there are. `model.variables` works by name. A loop over any of them gives ids or names, so use `.values()` for the things themselves.
- `model.work_out("length / 2")` gives the number that a formula comes to now, in mm or degrees. `model.variables` has the formulas themselves.
- `model.unit` is what the app shows sizes in, `"mm"` or `"in"`, and can be set. It changes nothing for a script: every number is in mm all the same, both what you give and what you get. For inches, write `"2 in"`, `"3/4 in"` or `"1 1/2 in"`, which works in every file.
- `model.set_variable("length", 80)` and `sketch.set_dimension(id, 80)` change a size. Both refuse a formula that doesn't work out, and leave the model as it was.
- `sketch.rectangle(...)` gives back `width_id` and `height_id`, and `sketch.circle(...)` gives back `diameter_id`, for `set_dimension`. `sketch.dimensions` lists them all.
- `sketch.side_lines("head/o1")` lists the lines where a cylinder or cone curves out of sight, seen straight at the sketch: `["head/o1[side x]", "head/o1[side -x]"]`. They go in constraints, `dimension` and `project` like an edge, and follow the part. `[side x]` is the side toward x of the document, not a fixed spot on the part.
- A corner of a part is a point to a sketch: `sketch.coincident(point, "plate/l1 & plate/l2 & plate/top")`. The names are in `part.corners`.
- Planes, axes, points and coordinate systems that a step made work too, by their name, such as `wall.plane`: `sketch.dimension(point, "wall/plane", value=5)`. A plane has to stand straight up from the sketch, and is a line there. An axis is a line, or the point where it goes through. A point is a point, and a coordinate system only its 0, 0, 0. The lines go on forever, so nothing can be as long as one, and they can't be projected.
- A distance to a line outside the sketch, such as an edge, stays on its side of that, also when the part grows past it. A horizontal or vertical one to a point outside does so too. A plain distance to a point doesn't, as it can go anywhere around it, so `kind="horizontal"` or `kind="vertical"` is the safe choice there. `sketch.set_dimension(id, 2, side="-x")` puts it on the other one: `side` is the way from there to what is in the sketch. If it can't be solved on that side, that is a problem, and it doesn't jump over.
- `sketch.places` says where each point is now, by its id. `sketch.data.points` only has where they were when the sketch was last drawn or moved.
- `sketch.arc(...)` gives back `arc_id`, `start`, `end`, `center` and `radius_id`. `sketch.polygon(...)` gives back `lines`, `center` and `size_id`, and `sketch.slot(...)` gives back `right_line`, `left_line`, `start_arc`, `end_arc` and `width_id`. `sketch.conic(...)` gives back `conic_id`, `start`, `end` and `corner`, and `sketch.set_rho(conic_id, 0.6)` changes how far it goes.
- Parts, steps and joints take a `description` when you add them, and so does `set_variable`, where `description=""` takes it away and leaving it out keeps the one that is there. The person sees it when they hover over the thing in the outline. `description` on a part, a step or a joint reads or changes it, such as `part.description = "Goes under the shelf"`, and `model.variable_descriptions` has those of the variables. Dimensions have none. The `note` of `save` is something else: it says what you did.
- `model.rename_variable("length", "width")` changes every formula that uses it too. `model.remove_variable("length")` is refused while something uses it, and says what.
- `part.steps` has what a part is made of, in order, and `step.part` is the part a step is in. A sketch from `model.add_sketch` belongs to the part that uses it, which the app hides, moves and deletes it with. Its `part` is None while nothing uses it, or more than one part does. `part.steps` has it in its place in the order of the file.
- `part.material = "brass"` gives a part another material, which alone decides how it looks. `add_part` takes one too. For another color, make a material of your own. See [Materials](#materials).
- `sketch.rename_shape(id, "felt seat")` names a line, arc, circle or curve, and `None` takes the name away. `sketch.shape("felt seat")` finds it again, by name or id.
- `sketch.split("l1", at=(20, 0))` makes two lines of one, or two arcs, curves or conics. `sketch.close_gap("p2")` takes out a point between two lines or curves, and makes one of them. `sketch.remove_items("l1", "d2")` deletes lines, points, constraints and dimensions, with what can't be there without them.
  - Each gives back `lost`, `moved`, `reshaped` and `broken`: what went too, what is somewhere else now, which other parts changed shape, and which steps have a problem now. A plane that leans from a line moves when that line does, for example.
  - Areas that extrudes take are followed through `split` and `close_gap`, and so are the paths of sweeps and the outlines of lofts.
- `sketch.join("p1", "p5")` makes one point of two ends of lines, arcs, curves or conics. It's what Coincident does with two ends in the app. They come together as with `coincident`, or if they can't, it raises `SketchError` and nothing changes.
  - `point` of what it gives back is the one that stays, and the other id is gone. That is the first one, unless later steps only go by the other, as in the edge `plate/p5`. If they go by both, all of them follow, also on copies of the part.
  - Constraints and dimensions go on with the point that stays. What then says something twice goes, and is in `lost`. A dimension with a formula always stays.
  - Two curves that didn't go on smoothly from each other meet in a corner, and keep their shape. `set_point_type` makes it smooth.
- `sketch.separate("p1")` gives every shape that shares a point an end of its own, in the same spot, so that `move` can take each away. The one that comes first in `sketch.data.shapes` keeps the point, with all its constraints and dimensions and the names that later steps have for it. The others are in `shapes` of what it gives back. A `regular` shape isn't held regular any more then. In a drawing that is held as one piece, let go of that first.
- `sketch.bend("l1")` makes a curve of a line, and `sketch.straighten("l1")` makes it a line again. Then pull at its handles: `sketch.set_handle("l1", "start", (0, 10))`. That is how far it reaches out from the point at that end, as `ahead` and `behind` in a `path`. A formula is worked out once, and the handle doesn't follow when a variable changes. The points of a `conic` do.
- `sketch.set_point_type("p2", "automatic")` says how the lines and curves at a point meet, with the types of a `path` or `"corner"`. It bends lines if it has to. These give back the same as `split`. A line that a constraint or dimension holds can't bend, and the error says which one it is.
- `sketch.set_construction("l1", "l2")` makes them guide lines, which are in no solid. With `construction=False` they count again.
- `sketch.remove_dimension(id)` takes a size out. The shape stays as big as it is now. `sketch.set_label(id, (0, -8))` puts its label somewhere else, and `None` leaves that to the app.
- `sketch.put_on(plate.top)` moves a sketch to another face, plane or UCS.
- `step.operation = "cut"` turns an extrude, revolve, sweep or loft into a cut, and `"add"` turns it back. On a face that turns it round too, as a cut goes into the face and an add out of it. `reverse` and `keep_lines` can be changed the same way. `step.put_in(lid)` moves it to another part in the same document, which has to be made before that step. The step that makes a part stays as it is.
- Steps and parts have `rename(name)`, which keeps the id. `step.group = "Bolts"` puts a step in a group in the Steps panel of the app, and `None` takes it out. Only steps that come right after each other show as one group. Neither builds any shape again.
- `step.dependents` lists the steps that can't be there without this one, straight away or by way of another. `part.dependents` lists those in other parts.
- `remove()` takes out a step or part. If another step would break it is refused, and says what. To go on anyway:
  - `remove(dependents="remove")` takes out all that needs it too. That is what the app picks first.
  - `remove(dependents="keep")` leaves those steps, with a problem each, for you to point at something else.
  - A part goes with its steps and joints. Its sketches, planes and so on that other parts use stay, in no part, and are listed in `freed`.
  - It gives back what went in `steps`, `parts` and `joints`, and what that did to the rest in `moved`, `reshaped` and `broken`.
- For anything else, `step.data` is the step as it is in the file, and changing a field changes the model: `model.extrudes["base"].data.reverse = True`. The [schema](../schema/ecad.schema.json) lists the fields. `model.file` is the whole file, as a Pydantic model.

In a formula, a length is always worked out in mm, so `round(2.5 in)` is 64 mm (63.5 rounded), not 3 inches.

## Moving parts

Steps build a part where it was drawn. After that you can move and turn the whole part, as Move part does in the app:

```python
import everydaycad as ecad

model = ecad.open("two-plates.ecad.json")
arm = model.parts["arm"]
hole = arm.edge("arm-hole/o1 & arm/top")
print(hole.center)  # (80.0, 20.0, 8.0)

model.joints["Pin"].remove()  # It would hold the arm where it is.
arm.turn(90, about=hole.center)
arm.move((0, 0, 10))
print(arm.edge("arm-hole/o1 & arm/top").center)  # (80.0, 20.0, 18.0)
print(ecad.distance(model.parts["base"], arm))  # 10.0
print(arm.moved, arm.turned)  # (100.0, -60.0, 10.0) (90.0, (0.0, 0.0, 1.0))
arm.put_back()
```

- `part.move((x, y, z))` and `part.turn(angle, around="Z")` go on from where the part is now. `around` is "X", "Y", "Z" or a direction. When that points at you, the part turns counter-clockwise. The line goes through the middle of the part, or through the point `about`.
- `part.moved` and `part.turned` say where it is, seen from where it was drawn: first turned around a line through 0, 0, 0, then moved. `part.place(moved, turned)` says it afresh, and `part.put_back()` puts it back.
- Sizes can be formulas, but the file keeps the numbers they come to. The part doesn't follow when a variable changes.
- Nothing is built again, and the names of faces, edges and corners stay.
- Measuring, `solid`, `overlaps`, `picture` and `export` go by where the part is now. `size` and `volume` are those of the part as drawn, so turning it changes neither.
- Sketches, planes and extrudes that go up to a face use every part as it was drawn. So moving a part never changes a shape. `plane.exact`, `axis.at` and the like are as drawn too. But `distance`, `close_up` and `cut` use a point or plane where it is now, with its part.
- A part with a joint takes the others along, or can't go there. See [Joints](#joints).

## Joints

A joint says how two parts are held together, and what can still move. Draw each part wherever that is easy. The joint brings them together:

```python
import everydaycad as ecad

model = ecad.new("Lever")
model.set_variable("reach", 40)

def bar(name, length):
    part = model.add_part(name)
    sketch = part.add_sketch(f"{name} outline")
    sketch.slot((0, 0), (length, 0), 12)
    sketch.circle(5, at=(0, 0))
    sketch.circle(5, at=(length, 0))
    part.extrude(sketch, 3, name=f"{name} bar")
    return part

base, lever = bar("Base", 100), bar("Lever", "reach")

# The rim of a hole on each: the second one of the base, and the first one of the lever.
pin = model.add_revolute(
    "Pin", base, lever, ("base-bar/o2 & base-bar/top", "lever-bar/bottom & lever-bar/o1")
)
print(lever.moved)  # (100.0, 0.0, 3.0)

pin.drive(angle=90)
print(lever.edge("lever-bar/bottom & lever-bar/o2").center)  # (100.0, 40.0, 3.0)
print(model.documents["Lever"].loose().count)  # 1

try:
    lever.move((0, 0, 5))
except ecad.Stuck as error:
    print(error)
    # Part "lever" can't go there. It is held by "Pin" (revolute), and what that leaves free doesn't reach that far. Nothing was moved.

base.move((0, 0, 20))  # Takes the lever along.
print(lever.moved[2])  # 23.0
```

| | What can still move | `drive` |
| --- | --- | --- |
| `add_rigid` | Nothing | |
| `add_revolute` | Turns around z, as a hinge | `angle` |
| `add_slider` | Slides along z | `distance` |
| `add_cylindrical` | Turns around z and slides along it, as a rod in a sleeve | `angle`, `distance` |
| `add_pin_slot` | Turns around z, and slides along the x of the first place, which has the slot | `angle`, `distance` |
| `add_planar` | Slides over a flat face, and turns on it | `angle` |
| `add_ball` | Turns every way around a point | |
| `add_joint` | What you say: see [Free what you want](#free-what-you-want) | As the kind it makes |

- **Where a joint sits** is a pair with something on each part: a face, an edge, a corner, a point, a plane or a UCS. A round edge or a round face has its middle and its axis, and a flat face its middle and the way it faces. A point or a corner has no direction, so there z is up.
- For anything else there is `JointPlace`, which works as `add_ucs` does: `ecad.JointPlace(at, z=..., x=..., reverse=True, turn=30, offset=(0, 0, 2))`. A slot needs one, to say which way it goes: `ecad.JointPlace("slide/top", z="slide/top", x="slide/l1 & slide/top")`.
- Two flat faces meet face to face. `flip=False` leaves them facing the same way, and `flip=True` turns the second part over for anything else.
- One thing instead of a pair, such as a UCS or `"origin"`, is a place that both parts share as they were drawn. That suits parts that were drawn where they belong. `add_revolute` also takes `at` and `direction` in numbers, for the same.
- A new joint moves its parts together. With `stay=True` they stay where they are, and the joint sits on the first place: `model.add_rigid("Glue", base, foot, (base.face("base/top"), foot.face("foot/top")), stay=True)`. The second place only says what to measure from on its part. Something there has to point the same way as the first place, or the other way. If the parts are at an odd angle to each other, so that nothing does, it raises `ValueError`. A ball joint can stay at any angle.
- Joints go by the names of faces and edges, so they follow when sizes change. The parts are put together again each time, starting from where the file has them, so that never drifts. `document.settle()` writes the new places in the file. Nothing needs that but other programs that read `place` from it.
- **What stays** is the first part of the document, until you set `part.grounded = True` on others. All that a [rigid group](#rigid-groups-several-parts-as-one) holds together with a grounded part stays too. If you move a grounded part, what hangs on it comes along.
- `move`, `turn`, `place`, `put_back` and `drive` go where the joints let them, with all that hangs together. Otherwise they raise `Stuck` and nothing moves.
- `part.drag(at, to)` pulls a spot of the part to another place, as the mouse does in the app. What hangs on it comes along, and moves as little as it can. If the joints don't let it get there, it goes as near as it can. A grounded part goes straight there instead, and stops where another grounded part holds it back. It gives back how far off that is, in mm.
- **`limits`** are the lowest and the highest angle in degrees, for every joint that has an `angle`: `limits=(-90, 90)`. **`slide_limits`** are the same for a `distance`, in mm, and one of the two can be None: `slide_limits=(0, None)`. All of them can be formulas. Set them later with `pin.limits = (0, 45)`, or None to take them away.
- Nothing goes past a limit. `drag` slides along it, and never jumps from one end to the other, even if they are nearly a full turn apart. Everything else that wants to go further raises `Stuck`. A joint that is outside new limits goes to the nearest one. If others hold it outside, that is in `model.problems`. Limits that are 360 degrees or more apart don't stop anything.
- `drive` leaves every other joint at its angle and distance, so a chain can be posed one joint at a time. Only joints in a loop with the driven one change with it.
- `joint.angle` and `joint.distance` say where a joint is now. 0 is where x and z of both places line up. With limits, `angle` is within those, so with `(0, 270)` it can be 200. Without, it is from -180 to 180.
- `document.loose()` says what is left free. `count` is in how many ways it can move, 0 if everything is held. `idle` has the joints that do nothing, as others hold all of it already. `clashing` has those that can't all be met.
- Joints that clash are in `model.problems`, and so is one that lost the face or edge it sits on. Until that is fixed, that joint holds nothing. Sizes that are a rounding apart still fit: up to 0.01 mm at each joint, and about 0.01 degrees.

### Free what you want

`add_joint` holds two parts together, apart from what you say is free. It makes any joint, also those that have no name:

```python
import everydaycad as ecad

model = ecad.new("Stage")

def block(name, wide, deep, high):
    part = model.add_part(name)
    outline = part.add_sketch(f"{name} outline")
    outline.rectangle(wide, deep)
    part.extrude(outline, high, name=name)
    return part

table, stop, flap = block("Table", 100, 60, 10), block("Stop", 20, 20, 15), block("Flap", 40, 10, 5)
stop.move((5, 7, 40))

stage = model.add_joint("Stage", table, stop, ("table/top", "stop/bottom"), slides="xy")
print(stage.kind, stage.left)  # custom (2, 0)
print(stop.moved)  # (5.0, 7.0, 10.0)

middle = ecad.JointPlace(("table/l1", "table/l3"))
hinge = model.add_joint("Hinge", table, flap, (middle, "flap/l1"), turns="x")
print(hinge.kind, hinge.turns)  # revolute x
```

- **`slides`** has the directions of the first place that the second part can slide along, such as `"x"` or `"xy"`. **`turns`** is the one that it can turn around, or `"free"` for every way. What you leave out is held, so without both the joint is rigid. If you leave everything free, it raises `ValueError`.
- **If what is free has a name,** the joint is of that `kind`, as if it was made with `add_revolute` or the like. It then has the same limits and `drive`. Any other is `custom`, which has neither. `move` and `drag` work for all.
- **The parts move as little as they can.** Along what is free, they stay where they are. Two flat faces are only turned against each other if that is nearer, and `flip` says it yourself. This is not like the other functions, which always bring the two places together, face to face.
- **What turns around x or y is at 0** where its two z line up, or half a turn from there, whichever is nearer. So a lid that lies on a box is at 0, and `limits=(-30, 30)` leaves it there. The file has that as `reverse` or `turn` of the second place.
- With `stay=True`, parts that are tilted around the line that they turn around can stay like that too. The angle isn't 0 then.
- **`JointPlace` with two flat faces** is halfway between them: `ecad.JointPlace(("table/l1", "table/l3"))`. Its z goes the way that the first one faces. Every joint can take it.
- `joint.slides` and `joint.turns` say what is free, and `joint.left` in how many ways the two parts can still slide and turn, with everything else that holds them.

### Rigid groups: several parts as one

A rigid group holds parts together exactly as they are to each other. Whatever moves one of them moves all.

```python
import everydaycad as ecad

model = ecad.new("Fan")
parts = {}
for name, diameter in [("Stand", 60), ("Shaft", 8), ("Blade", 90), ("Cap", 12)]:
    parts[name] = model.add_part(name)
    disc = parts[name].add_sketch(f"{name} outline")
    disc.circle(diameter)
    parts[name].extrude(disc, 3)

stand, shaft, blade, cap = parts.values()
axle = model.add_revolute("Axle", stand, shaft, at=(0, 0, 0), direction=(0, 0, 1))
rotor = model.add_rigid_group("Rotor", [shaft, blade, cap])

axle.drive(angle=90)
print(cap.turned)  # (90.0, (0.0, 0.0, 1.0))
```

- **A size that changes** in one of the parts moves none of the others. To let parts follow each other's sizes, use `add_rigid`, which sits on faces and edges. A group is quicker to drag.
- **A part in two groups** makes one of all their parts.
- **If one of them is grounded, all of them stay.** `part.grounded` is only True for the one that says so.
- **Joints between its parts** that are there already rest while the group is there, and `drive` raises `Stuck`. Adding one raises `ValueError`, and so does a relationship.
- Change it with `rotor.parts = [shaft, blade]`, `rotor.rename("Fan wheel")` and `rotor.remove()`. `model.rigid_groups` and `document.rigid_groups` find them. A part that is removed leaves its groups, and a group with fewer than two parts left goes too.

### Relationships: one thing at a time

A relationship says one thing about how two parts are to each other, and leaves them free to move in every other way. In the app they are in the Joint tool, too. Add as many as you need. Use one when no joint fits, or when you know what has to touch or line up and not which joint that makes.

```python
import everydaycad as ecad

model = ecad.new("Jig")
model.set_variable("lean", 30)

def block(name, wide, deep, high):
    part = model.add_part(name)
    outline = part.add_sketch(f"{name} outline")
    outline.rectangle(wide, deep)
    part.extrude(outline, high, name=name)
    return part

table, stop = block("Table", 100, 60, 10), block("Stop", 20, 20, 15)
roller = model.add_part("Roller")
outline = roller.add_sketch("Roller outline", on="XZ")
outline.circle(12, at=(40, 40))
roller.extrude(outline, 30, name="Roller", reverse=True)
stop.move((5, 7, 40))

flat = model.add_align("Flat", table, stop, (table.face("table/top"), stop.face("stop/bottom")))
print(flat.left)  # (2, 1)

sides = (table.face("table/l1"), table.face("table/l3")), (stop.face("stop/l1"), stop.face("stop/l3"))
middle = model.add_center("Middle", table, stop, sides)
print(middle.left)  # (1, 0)
print(stop.moved)  # (5.0, 20.0, 10.0)

touch = model.add_tangent("Touch", table, roller, (table.face("table/top"), roller.face("roller/o1")))
print(roller.moved)  # (0.0, 0.0, -24.0)
```

| | What it holds |
| --- | --- |
| `add_align` | Flat things in one plane, lines on one line, points in one spot. Also a line or a point on something flat, and a point on a line. `offset` keeps the other thing that far from the flat one, the way that it faces. |
| `add_angle` | An angle between two directions. Faces have the direction that they face, so two that lie against each other are at 180. Between something flat and a line, 0 lies along it and 90 points straight out. |
| `add_center` | Something halfway between two flat things, given as a pair, or two round things on one line. |
| `add_tangent` | A round face touching a flat one, or another round one that lies along it. `offset` leaves a gap. |

- **What it is on** is a pair with something on each part, as for a joint: a face, an edge, a corner, a point, a plane, an axis or a UCS. A round face or a round edge stands for the line through its middle. Only `add_tangent` takes the round face itself.
- **`reverse`** says whether the two face opposite ways, as faces do that lie against each other. Left out, it is whichever turns the parts less from where they are, and then it is written down and stays. An angle between two flat things is never reversed by itself, as it says which way they face. For a tangent it is the other side: a pin touches its hole from inside and everything else from outside, unless you say `reverse=True`.
- **`left`** says in how many ways the two parts can still slide and turn against each other, with everything else that holds them. (0, 0) means that they can't.
- Faces count as if they went on forever, so a block can be aligned with a table that it isn't above. A tangent only knows flat and round faces, and no balls or cones.
- Change it with `flat.offset = "gap"`, `angle.angle = 45`, `flat.reverse = False`, `flat.rename("Down")` and `flat.remove()`. `model.relationships` and `document.relationships` find them. `model.joints` leaves them out.
- They work together with joints and limits. `move`, `drag` and `drive` go where all of them let the parts go.
- One that contradicts others is in `model.problems`, and holds nothing until one of them is changed. That is always the newest of those. So is one that lost a face.

### Where a joint is, for other programs

`joint.where` has the place, the directions and the limits of a joint in plain numbers, with the parts where they are now. That is for a program that moves the parts itself, such as a simulation. Reading it changes nothing.

```python
import everydaycad as ecad

model = ecad.new("Desk")
model.set_variable("open", 110)

def block(name, wide, deep, high):
    part = model.add_part(name)
    outline = part.add_sketch(f"{name} outline")
    outline.rectangle(wide, deep)
    part.extrude(outline, high, name=name)
    return part

desk, drawer, lid = block("Desk", 100, 60, 40), block("Drawer", 80, 50, 10), block("Lid", 100, 60, 3)
lid.move((0, 0, 40))
way = model.add_ucs("Way", z="Y", reverse=True)  # Out of the front.
model.add_slider("Rail", desk, drawer, way, slide_limits=(0, 45))
model.add_joint("Hinge", desk, lid, ("desk/l3 & desk/top", "lid/l3 & lid/bottom"), turns="z", limits=("-open", 0))
model.joints["Rail"].drive(distance=30)

for joint in model.joints.values():
    first, second = joint.parts
    where = joint.where
    if where is None:
        print(joint.name, "has a problem:", joint.problem)
        continue
    print(joint.name, joint.kind, first.id, second.id, where.at)
    print(where.axis, joint.angle, where.limits)
    print(where.slides, joint.distance, where.slide_limits)
# Rail slider desk drawer (0.0, -30.0, 0.0)
# None None None
# ((0.0, -1.0, 0.0),) 30.0 (0.0, 45.0)
# Hinge revolute desk lid (50.0, 60.0, 40.0)
# (1.0, 0.0, 0.0) 0.0 (-110.0, 0.0)
# () None None
```

Everything is in mm and degrees, and in the directions of the document.

| | What it is |
| --- | --- |
| `at` | The point it sits at. It is on the second part, and also on the first one unless the joint has slid. |
| `axis` | The direction that the second part turns around, or None if it can't turn. A ball turns every way around `at`, so it has None too, and `joint.turns` is `"free"`. |
| `slides` | The directions that the second part can slide along. There are none for a hinge, one for a joint with a `distance`, and up to three for others. |
| `limits`, `slide_limits` | From where to where `joint.angle` and `joint.distance` go, with formulas worked out. None if nothing stops it. A slide that only stops one way has None at the other end. |
| `first`, `second` | The place of the joint on each part, with `at`, `x`, `y` and `z`. It moves along with its part. |

- **Which way is positive:** everything says how the second part of `joint.parts` moves, seen from the first one. A larger angle turns it by the right-hand rule, so counterclockwise if `axis` points at you. A larger distance moves it along the one direction in `slides`. If the second part is the one that stays, the first one moves the opposite way.
- **To move it yourself:** turn the second part around the line through `at` along `axis`, by as much as the angle grows. Then move it along `slides` by as much as the distance grows. Those directions stay with the first part, so turn them along if that turns.
- **Starting at 0:** at angle 0, `x`, `y` and `z` of both places point the same way. At distance 0, both are in the same spot. In a pin-slot, `slides` is the way of the slot, and `at` is the pin.
- **With a problem,** `where` is None, and `joint.problem` says what is wrong. The same goes for:
  - a joint that others hold outside its limits
  - one that is off because a combine used up its part
  - one with a broken step in its parts, or in a part that hangs together with them, as the joint could be elsewhere without that step
- **If one joint has a problem,** the others still have a `where`. It is where they are now, with that joint holding nothing. So look at `model.problems` before you rely on the whole.
- If something is wrong with the file as a whole, such as two joints with the same id, both raise `BuildError`.
- `dataclasses.asdict(where)` turns it into plain dictionaries and numbers, for `json.dump`.
- A joint inside a [rigid group](#rigid-groups-several-parts-as-one) has its place too, but its parts can't move.
- `joint.where` is how it is at that moment. Read it again after something moved.

A relationship has `where` and `problem` too. It has no axis or angle of its own to drive, so its `where` says what has to stay true of its two sides:

```python
import everydaycad as ecad

model = ecad.new("Shelf")

def block(name, wide, deep, high):
    part = model.add_part(name)
    outline = part.add_sketch(f"{name} outline")
    outline.rectangle(wide, deep)
    part.extrude(outline, high, name=name)
    return part

shelf, box = block("Shelf", 100, 60, 10), block("Box", 20, 20, 15)
model.add_align("On it", shelf, box, (shelf.face("shelf/top"), box.face("box/bottom")))
where = model.relationships["On it"].where
print(where.holds, where.first.way, where.second.way)  # flush (0.0, 0.0, 1.0) (0.0, 0.0, 1.0)
```

| `holds` | What stays true of `first` and `second` |
| --- | --- |
| `flush` | Two flat things are in one plane. Both `way` are the same. |
| `in-line` | Two lines are on one line, and go the same way. |
| `point` | Two points are in one spot. |
| `point-on-line`, `point-on-flat` | The point is on the other one. |
| `line-on-flat` | The line lies in the flat one, so both `way` are 90 degrees apart. |
| `parallel` | Both `way` are the same. Where they are doesn't matter. |
| `leaning` | Both `way` are `angle` degrees apart. Where they are doesn't matter. Between a face and a line, this isn't the angle that you gave `add_angle`, as that counts from the face and not from the way that it faces. |
| `touching` | Two lines run along each other, either way round, `apart` mm from each other. |

- Each side has a `kind`: `flat`, `line`, `point`, or `way` if only its direction counts. `at` is a point of it. `way` is where something flat faces, or where a line goes, and None for a point. Flat things and lines count as endless.
- The offset, `reverse` and the radius of what touches are in there already. So `at` can be beside the face that was picked, and `way` can be the opposite of how that faces.

## Documents and the name of the file

Most files have one document. The app shows each as a tab, and parts in different documents have nothing to do with each other, except for [copies](#copies-of-a-part).

```python
import everydaycad as ecad

model = ecad.new("Box")
model.set_variable("wide", 60)
box = model.add_part("Box")
outline = box.add_sketch("Outline")
outline.rectangle("wide", 40)
box.extrude(outline, 20, name="Box")

# Try something else beside the first one, with the same variables.
second = model.documents["Box"].duplicate("Taller box")
taller = second.parts["Box"]
taller.steps["Box"].resize(30)
print([part.id for part in model.parts.values()])  # ['box', 'box-2']
print(box.volume, taller.volume)  # 48000.0 72000.0

# With more than one, say where a new part goes.
lid = model.add_part("Lid", document=second)
print([*second.parts])  # ['box-2', 'lid']

model.save("box.ecad.json")
print(model.rename_file("Shoe box"))  # Shoe box.ecad.json
```

- `add_document(name)` adds an empty one. A document has `parts`, `steps`, `rename(name)`, `duplicate(name)` and `remove()`, which takes out all that is in it. The last one can't go.
- In a copy, everything has ids of its own, and names stay. So look for a name in `parts` or `steps` of the document, as `model.parts["Box"]` can't tell the two apart.
- `picture` and `export` take every document, all in the same place. For one of them, pass `parts=second.parts.values()`.
- `model.joints` and `document.joints` find a [joint](#joints) again. It has `kind`, `parts`, `description`, `rename(name)` and `remove()`, which leaves the parts where they are.
- `model.rename_file("Shoe box")` renames the file itself. Its history goes along, and the app and other scripts that have it open follow. It saves nothing: changes you haven't saved stay in your model.

## Copies of a part

Draw a part once, and use it as often as you like, in the same document or another one:

```python
import everydaycad as ecad

model = ecad.new("Wheel")
model.set_variable("wide", 30)
wheel = model.add_part("Wheel")
outline = wheel.add_sketch("Outline")
outline.circle("wide")
disc = wheel.extrude(outline, 5, name="Disc")

cart = model.add_document("Cart")
front = model.insert_part(wheel, document=cart, name="Front wheel")
back = model.insert_part(wheel, document=cart, name="Back wheel")
back.move((80, 0, 0))

# The copies follow the original.
model.set_variable("wide", 40)
print(front.volume == wheel.volume, back.size)  # True (40.0, 40.0, 5.0)

# What you do to a copy is only in that one.
hole = front.add_sketch("Hole", on=front.called(disc.top))
hole.circle(6)
front.cut(hole)
print(front.volume < wheel.volume, back.volume == wheel.volume)  # True True
print([part.name for part in wheel.copies])  # ['Front wheel', 'Back wheel']

# The original can be in the same document too, and be a copy itself.
spare = model.insert_part(back, name="Spare wheel", document=cart)
print(spare.volume == wheel.volume)  # True
```

- Each copy has a name, a place and joints of its own. Its material is the original's until you give it another one, and again after `copy.material = None`.
- **`copy.called(name)`** says what the copy calls a face, edge or corner of the original: `front.called(disc.top)` is `front-wheel/disc/top`. Joints and steps on a copy need those names. `front.faces` has them too.
- `copy.original` is the part it is a copy of, and `part.copies` has the copies of a part. For a part that isn't a copy, `original` is `None`. To make it a copy of another part, set `original` of its step: `copy.steps["Front wheel"].original = other`.
- **An original can't need its own copy,** as neither could be built first. That happens if you build on the copy and make that part of the original, such as `wheel.combine(front)`. `model.problems` says which step it is. The other way around is fine: `front.combine(wheel)`. For a copy that doesn't follow, use [`duplicate_parts`](#more-of-the-same-mechanism).
- When you remove a part that has copies, those are in the way. The error names them.
- `picture` and `export` take every document, so pass the parts you want to see: `model.picture("cart.png", parts=cart.parts.values())`.

## Repeating features and parts

Make one hole, one peg or one bolt, and an array repeats it:

```python
import everydaycad as ecad

model = ecad.new("Lid")
model.set_variable("screws", 4)
lid = model.add_part("Lid")
outline = lid.add_sketch("Outline")
outline.circle(60)
plate = lid.extrude(outline, 4, name="Plate")

spot = lid.add_sketch("Hole outline")
rim = spot.circle(5, at=(22, 0))
hole = lid.cut(spot, name="Hole")
holes = lid.array_circle(hole, "Z", count="screws", name="Holes")

# The original leads. What goes on its edge goes on every copy.
lid.chamfer(f"{hole.side(rim.circle_id)} & {plate.top}", 1, name="Bevels")
print(len([edge for edge in lid.edges if edge.radius == 3.5]))  # 4

# Whole parts go the same way. Each copy is a part that follows the first.
screw = model.add_part("Screw")
round_ = screw.add_sketch("Screw outline")
round_.circle(5, at=(22, 0))
screw.extrude(round_, 10, name="Screw")
ring = model.array_circle(screw, "Z", count="screws", name="Screws")
print([part.name for part in model.parts.values()])
# ['Lid', 'Screw', 'Screw 2', 'Screw 3', 'Screw 4']

model.set_variable("screws", 6)
ring.skip(4)
print(ring.copies, ring.skipped)  # [2, 3, 5, 6] [4]
print(holes.called(hole.side(rim.circle_id), 2))  # holes/2(hole/o1)
```

There is one method for each shape. All of them are on a part, for steps of it, and on the model, for whole parts:

| Method | Where the copies go |
|---|---|
| `array_line(what, "X", 20, count=5)` | Along an axis or an edge. Or `by=(20, 5, 0)` in place of both. With `to_last=True` that is how far the last one is |
| `array_circle(what, "Z", count=6)` | Around an axis, an edge or a round face. `angle=90` for a part of a circle, and `distance=` in place of `count` |
| `array_curve(what, route, count=8)` | Along the lines of a sketch, or edges. `align=False` doesn't turn them along |
| `array_transform(what, count=12, by=(0, 0, 3), around="Z", angle=30)` | Each one turned and then moved from the one before, as for a spiral stair |
| `array_points(what, spots, first)` | At the points of a sketch that nothing is drawn with. `first` is the one where the original is |

- **`what`** is one thing or several. Another array makes a grid: `lid.array_line(row, "Y", 20, count=3)`.
- **`both_ways=True` puts the original in the middle,** for a line, and for a circle with an `angle`. A hole on the center line then makes a centered row: `lid.array_line(hole, "X", 20, count=5, both_ways=True)`. The `count` has to be odd, also from a formula. With `to_last=True` the distance is from end to end, and so is the `angle`. Copies 2 and 3 are next to the original, and 4 and 5 next to those.
- **`count` is with the original,** which is number 1. The copies go on from 2, and at points they go by the id of the point. A number stays with its copy when the count changes.
- **Leave some out** with `skip=[3, 4]`, or later with `array.skip(3)`. `array.bring_back(3)` undoes that, and `array.copies` has those that are there. In a grid, a copy is a whole row or a whole column, so one spot in the middle can't be left out.
- **`array.called(name, 3)`** says what copy 3 calls a face or edge of the original. For whole parts, `array.parts_of(3)` gives the parts of that copy.
- **A fillet or chamfer can't be repeated.** Put it on the original, before the array or after it, and it goes on every copy. One on a copy is only there.
- Change it with `array.count`, `distance`, `angle`, `by`, `reverse`, `to_last`, `both_ways` and `align`, and `array.use(...)` for what it repeats. `array.go_along("Y", 15)` gives a line another axis, and `go_along(route)` a curve another path. `array.go_around(...)` is for the axis of a circle or a transform, and `array.start_at("p2")` for the point where the original is. For another shape, remove the array and add a new one.
- For copies of different sizes, use a loop in your script. An array only makes the same thing again.

## Mirror a part or its features

Draw one half, or one side, and mirror it:

```python
import everydaycad as ecad

model = ecad.new("Brackets")
right = model.add_part("Right")
foot = right.add_sketch("Foot")
foot.rectangle(30, 20, at=(0, -10))
base = right.extrude(foot, 5, name="Base")
spot = right.add_sketch("Spot", on=base.top)
spot.circle(6, at=(20, 5))
hole = right.cut(spot, name="Hole")

right.mirror("XZ", hole, name="Two holes")  # the hole on the other side as well
left = right.mirrored_copy("YZ", name="Left")  # a part of its own
right.mirror("base/l2", name="Whole")  # the other half, joined to the part
print(len(right.faces), round(left.volume) == round(right.volume))  # 10 True
```

- **What to mirror across** is something flat: `"XY"`, `"XZ"`, `"YZ"`, a flat face, or a plane or UCS that you added. It doesn't have to be on the part.
- **`part.mirror(across)`** makes the other half of all that the part is by then. The two are one solid, without a line between them.
- **`part.mirror(across, what)`** puts one step or several on the other side too. These are the same ones that an array can repeat, and arrays.
- **`part.mirrored_copy(across)`** makes a linked part. It changes along with its original, and lies on the other side of where that is now. After that it has a place of its own.
- **A fillet or chamfer can't be mirrored by itself.** Put it on the original, before the mirror or after it, and it goes on the other side.
- `mirror.called(name)` says what the other side calls a face or edge of the original: `flip/2(peg/top)` for `peg/top`. An edge where what you mirror meets the rest of the part can be on another face there, so look those up in `part.edges`. On a mirrored copy, use `left.called(name)`.
- Change it with `mirror.across` and `mirror.use(...)`. For a mirrored copy, that is `model.inserts["left"].across`. `model.mirrors` has all of the first kind.
- What turns one way comes out the other way: the image of a right-handed thread is left-handed.
- **It takes longer with many.** On a plate, 100 holes take about a quarter of a second and 400 about one. A bevel on each of them makes that five seconds.

## More of the same mechanism

`document.duplicate_parts` copies parts together with the joints and rigid groups between them. The second argument is how far from the originals the copies are:

```python
import everydaycad as ecad

model = ecad.new("Keys")
rail = model.add_part("Rail")
outline = rail.add_sketch("Rail outline")
outline.rectangle(10, 100)
rail.extrude(outline, 5, name="Rail")

key = model.add_part("Key")
outline = key.add_sketch("Key outline")
outline.rectangle(60, 10, at=(0, 0))
key.extrude(outline, 5, name="Key")
swing = model.add_revolute(
    "Key hinge", rail, key, at=(5, 0, 0), direction=(0, 1, 0), limits=(-5, 20)
)

keys = model.documents["Keys"]
made = keys.duplicate_parts([key], (0, 12, 0))
print(made.parts["Key"].name)  # Key 2
print(made.joints["Key hinge"].name)  # Key hinge 2

# It has the same limits, and moves on its own.
made.joints["Key hinge"].drive(angle=20)
print(swing.angle, made.joints["Key hinge"].angle)  # 0.0 20.0
```

- **What it gives back** has `parts`, `steps`, `joints`, `relationships` and `rigid_groups`. In each, the copy is under the id or name of the original.
- **A part that is a copy itself** becomes one more copy of the same original, and follows that. **Any other part** gets steps of its own, so changing the original doesn't change it. For parts that should change together, use `insert_part`.
- **A joint to a part that isn't copied** is made for the copy too if it leads to what is grounded, such as the rail here. It sits as much farther along that part. What only hangs on the copied parts stays with the originals. `outside=True` takes every such joint along, `outside=False` none, and `outside=["Key hinge"]` only those.
- **Relationships** come along in the same way, but they never change. So one to a part that isn't copied is made for the copy only if it still holds there. An angle always does. An align with a face does if the copy goes along the face, one on a line if it goes along the line, and a tangent if the two still touch. One that would pull the copy back, or has a problem already, is left out, and `made.left_out` says which and why. If you name it in `outside`, that is an error.
- **A rigid group** whose parts are all copied gets a copy, such as Rotor 2. If only some of its parts are copied, it depends on what the group hangs on without them:
  - If that leads to what is grounded, the copies are put in the same group. One more blade of a wheel is then on that wheel. It gets no joint of its own to the frame, as that would keep the wheel from turning.
  - Otherwise the copies get a group of their own, if there are two or more.
  - Copies that joints hold together go in only one group that moves, and in none if one of them goes with what stays.
  - `outside` works for these groups too: True puts the copies in all of them, False in none, and `outside=["Rotor"]` in that one. With True, the copies also get their joints to the frame. If those are somewhere else than the original ones, nothing in the group can turn any more. So name the group instead.
- A joint can have a single place, on a face or edge of one of its two parts. If only one of them is copied, the copy gets a coordinate system there, such as Key hinge 2 spot, and its joint goes by that.
- Limits, materials and descriptions of parts, steps, joints, relationships and rigid groups come along.
- Sketches and planes that the copied steps use come along, whatever part they are in. Faces of a part that isn't copied stay the same faces.
- All copies get the same number, so Hammer 2 is on Shank 2.

## Holding shapes together

Constraints are for what should stay true when sizes change. Each of these gives back the new constraint's id:

```python
import everydaycad as ecad

model = ecad.new("Bracket")
sketch = model.add_part("Bracket").add_sketch("Outline")
outline = sketch.path([(0, 0), (80, 5), (75, 40), (0, 45)], closed=True, construction=True)
bottom, right, top, left = outline.shapes

level = sketch.horizontal(bottom)
sketch.perpendicular(bottom, right)
sketch.perpendicular(bottom, left)
sketch.parallel(top, bottom)
sketch.equal(top, left)  # The outline is a square now.
try:
    sketch.parallel(bottom, right)
except ecad.SketchError as error:
    print(error)
    # This would clash with c2 (perpendicular). Nothing was changed.
sketch.remove_constraint(level)
```

- `coincident(a, b)` holds two points together, a point on a line, circle, arc, curve or conic, or two lines in line. With two circles or arcs it is their centers. On a curve or conic, a point never goes past the ends. Two ends stay two points with it, in the same spot. For a corner like those of a `path`, use `join`, which needs no constraint.
- `midpoint(point, line)`, `horizontal(...)` and `vertical(...)` for a line or two points, `tangent(a, b)`, `equal(a, b)`, `parallel(a, b)` and `perpendicular(a, b)`.
  - `tangent` also lets a line, circle or arc touch a curve or conic somewhere along its length, wherever that is nearest.
  - One to something outside the sketch, such as an edge, stays on its side of that when the part grows, and in or around a circle there if it is. If it can't, that is in `model.problems`. `sketch.set_tangent(id, side="-x")` puts it on another side: which way to go from there, by the axes of the document. `touches="inside"` is for two circles or arcs, and can be "outside" or "around" too. A file from before release 0.2 gets this when you change the sketch.
  - Where a conic meets another conic, a line or an arc at an end, `tangent` makes them go on smoothly from each other. The end of a curve does that with `set_point_type(point, "smooth")`, and `tangent` says so.
- `symmetric(a, b, about)` mirrors two points, lines, circles, arcs, curves or conics across a line. The second of two curves gets the shape of the first, and after that each follows the other. To make the second one too, use `mirror`, below. `regular(lines, center=None)` keeps a closed shape's sides and corners equal, with the lines in order.
- Edges from earlier steps work too, by their name in quotes: `sketch.coincident("p1", "base/l3 & base/top")`. If a straight edge crosses the sketch instead of lying along it, `coincident` uses the place where it goes through. A round edge has to lie flat in the sketch. Corners of parts work as points, and so do planes, axes, points and coordinate systems of your own: `"base/l1 & base/l2 & base/top"`, `"wall/plane"`.
- `"x-axis"` and `"y-axis"` are the sketch's own axes, as lines without ends: `sketch.parallel("l1", "x-axis")`, `sketch.symmetric("o1", "o2", about="y-axis")`. They never move, so at least one of the other things has to be in the sketch.
- Shapes from methods such as `rectangle` come with every size and place set, so take out a dimension first if a constraint should decide instead. A `path` has no dimensions until you add them.
- One that would clash is refused, and so is one that says nothing new. The sketch then stays as it was.
- Things move as little as possible to fit, and what you tie keeps its size if it can.
- `sketch.constraints` has them all by id. After `remove_constraint(id)`, everything stays where it is.

## Sizes

`rectangle`, `circle` and the like bring their own sizes. For anything else, `dimension` adds one, and works out which kind it should be:

```python
import everydaycad as ecad

model = ecad.new("Wedge")
model.set_variable("length", 80)
part = model.add_part("Wedge")
sketch = part.add_sketch("Outline")
wedge = sketch.path([(0, 0), (75, 5), (75, 40)], closed=True)
bottom, right, slope = wedge.shapes
sketch.coincident(wedge.points[0], "origin")
sketch.horizontal(bottom)
sketch.vertical(right)

sketch.dimension(bottom, value="length")
sketch.dimension(bottom, slope, value=30)  # Two lines that cross: an angle.
solid = part.extrude(sketch, 10, name="Wedge")

hole = part.add_sketch("Hole", on=solid.top)
pin = hole.circle(6, at=(60, 12))
for id in list(hole.dimensions):  # Its place, to measure from the edges instead.
    if id != pin.diameter_id:
        hole.remove_dimension(id)
hole.dimension(pin.circle_id, "wedge/l2 & wedge/top", value="length / 5")
hole.dimension(pin.circle_id, "wedge/l1 & wedge/top", value=10)
part.cut(hole)
print(model.rebuild().problems)  # []
```

- **One thing:** the length of a line, the diameter of a circle, or the radius of an arc. **Two things:** the distance, or the angle between two lines that aren't parallel. Circles and arcs count from their centers, and `"origin"` is a point too. `"x-axis"` and `"y-axis"` are lines: `sketch.dimension(bottom, "x-axis", value=15)`.
- Give a `kind` for another one: `horizontal`, `vertical`, `radius` or `diameter`. A `diameter` from something to a line is twice the distance, for parts that go around that line.
- Without a `value` it holds the size that it has now.
- Of the angles between two lines it takes the one inside their corner, or else the smaller one. With an axis it is always the smaller one, as that has no end to make a corner. `beside=True` takes the other.
- Edges and faces of earlier parts work by their names. A face has to stand straight up from the sketch.
- So do the points, lines, circles and arcs of earlier sketches, as `line_name` and `point_name` give them. See [below](#tying-a-sketch-to-another-one).
- One that clashes is refused with a `SketchError`, and so is one that says nothing new. Then nothing changes.
- `label=(x, y)` says where to draw it, from the middle of what it measures. Without it, the app finds a place.

## Moving, turning and copying

These do what the app does when you drag the middle of a shape, turn its round handle or drag it with Alt:

```python
import everydaycad as ecad

model = ecad.new("Feet")
sketch = model.add_part("Feet").add_sketch("Outline")
foot = sketch.path([(0, 0), (40, 0), (40, 20), (0, 20)], closed=True)
bottom, right, top, left = foot.shapes
sketch.horizontal(bottom)
sketch.perpendicular(bottom, right)
sketch.parallel(bottom, top)
sketch.perpendicular(bottom, left)

sketch.move(foot, by=(10, 5))
try:
    sketch.turn(foot, 30)
except ecad.SketchError as error:
    print(error)
    # This can't turn that far. It is held by c1 (horizontal). Nothing was changed.
print(sketch.let_turn(foot))  # ['c1']
sketch.turn(foot, 30)
other = sketch.copy(foot, by=(60, 0))
print(other.shapes)  # ['l5', 'l6', 'l7', 'l8']
print(len(sketch.constraints))  # 6
```

- They take what a drawing method gave back, an id, or a list of either.
- `move(things, by=(x, y))` and `turn(things, angle)` do exactly that much, or raise `SketchError` with what holds them, and then nothing has changed. What hangs together with them follows as little as possible. Sizes can be formulas.
- `turn` goes counter-clockwise, in degrees, about the middle of the things. If they are tied down in one place, it goes about that place. `about=(x, y)` is another one.
- `let_turn(things)` changes what keeps them from turning. Level and upright lines become parallel or square to one of their own lines, so the shape stays the same. An angle to an axis is measured from one of its own lines along that axis, if there is one. A tie to something else is only taken out if they can't turn with it. It gives back the ids that are gone.
- `copy(things, by=(x, y))` gives back the same as it was given, with the new ids. Constraints and dimensions inside the things come along, with new ids. Ties to anything else don't, not even to the origin or the axes, so the copy is loose. Names of lines stay with the original. With `to=other_sketch` the copy goes into another sketch of the same model, at the same x and y plus `by`.

`mirror` makes the other half of something, and keeps the two alike:

```python
import everydaycad as ecad

model = ecad.new("Vase")
sketch = model.add_part("Vase").add_sketch("Outline")
half = sketch.path([(0, 0), (30, 0), (20, 40), (0, 40)])
image = sketch.mirror(half, "y-axis")
print(image.shapes)  # ['l4', 'l5', 'l6']
print(len(sketch.areas))  # 1

sketch.drag(half.points[1], (50, 5))  # The other side goes along.
```

- `mirror(things, about)` takes a line of the sketch, `"x-axis"`, `"y-axis"` or the name of a straight edge of an earlier part or a line of an earlier sketch. It gives back the same as it was given, with the ids of the image.
- Points on the line are in both halves, so an open outline that ends there gets closed. What is its own mirror image stays as it is, and so does what has its image there already.
- `symmetric` constraints hold the image. Drag either side and the other one follows, handles of curves, the `rho` of conics and types of points too. Dimensions aren't copied, as the image has the same sizes already.
- Only what moves goes along. Bending a line, or adding a point to one, is only on that side, and so is trimming or removing something. A mirrored curve that is trimmed stops following, and it has to be in one piece to be mirrored, so take its constraint out before you add a point to it. Take the constraints out and the image is a shape by itself.

`project` brings edges of earlier parts, and lines of earlier sketches, into a sketch:

```python
import everydaycad as ecad

model = ecad.new("Lid")
part = model.add_part("Box")
outline = part.add_sketch("Outline")
box = outline.rectangle(60, 40)
sides = [box.bottom_line, box.right_line, box.top_line, box.left_line]
body = part.extrude(outline, 20, name="Body")

lid = model.add_part("Lid").add_sketch("Lid outline", on=body.top)
lines = lid.project([f"{body.id}/{line} & {body.top}" for line in sides])
print(lines)  # ['l1', 'l2', 'l3', 'l4']
print(len(lid.areas))  # 1
outline.set_dimension(box.width_id, 80)  # The lid gets as wide.
```

- It takes the name of an edge or of a line in another sketch, or a list of them, and gives back the id of the new shape or a list. Edges from `Part.edges` and the like work too.
- A straight edge becomes a line, a round one that lies flat a circle or an arc, and one along a curve of a sketch a curve. One along a conic becomes a conic, and so does any edge that looks like less than half of an ellipse from the sketch, such as an arc at a slant. A whole circle at a slant takes `quarters`, as below. For anything else it raises `SketchError`, and then nothing changes. So it does for a point, and for an edge or line that is made after the sketch, as that would go round in a circle.
- A `projected` constraint holds each shape to its edge or line, so it can't be moved or bent. Take the constraint out with `remove_constraint` and it is a shape by itself.
- Edges next to each other each get their own ends, at the same place. That still makes an area.
- `lid.project_face(body.top)` brings in all edges around a face at once, those of its holes too, and gives back the ids of the new shapes. Each follows its own edge. It is the face as it was where the sketch is made, so later steps don't count, and a hole that is made in it afterwards doesn't come in. Edges that are in the sketch already are left out.
- If the sketch can't have one of a list or of a face, it takes none of them, and the `SketchError` names each one with the reason.
- A whole circle or ellipse that the sketch sees at a slant is an ellipse there. It comes in as four conics that go on smoothly into each other: `sketch.project(sketch.quarters("peg/o1 & peg/top"))`. For a circle of an earlier sketch, pass its `line_name`. `quarters` gives their four names, such as `peg/o1 & peg/top[quarter x and z]`: the words say which way from the middle that part is, by the axes of the document. `project_face` does this by itself. The four are the ellipse to within 0.000001 mm for a circle 200 mm wide.
- If the part or the sketch turns so much that it isn't clear which part of the circle a name meant, or if the circle comes to lie flat or stand straight up, `model.problems` says so. Remove those four shapes then, and project it again.
- The wall of a straight hole has two round edges, which look the same from above. Both come in, on top of each other. For one circle, project only one of the edges.

`trace` puts a picture behind a sketch, to draw over in the app:

- `sketch.trace("side.png", 120, at=(0, 0), turn=0, fade=0.5)` makes it 120 mm wide, with its middle at `at`. A sketch has one picture at most, so another one takes its place, and keeps what you leave out.
- `save` copies it into a folder called `pictures` beside the file, under a name of its own. It can be a PNG, JPEG or WebP, of 20 MB at most.
- `sketch.scale_picture((10, 5), (90, 5), 200)` gives it its real size: those two places on it are 200 mm apart. The first one stays where it is.
- `sketch.place_picture(at=..., width=..., turn=..., fade=...)` changes only what you give it, and `sketch.picture` has what it is now.
- `sketch.remove_picture()` takes it away, and leaves the file in `pictures`, as older versions may need it.
- `sketch.picture_is_missing` says whether it isn't in that folder. Everything else still works then, and `trace` puts one there again.

### Tying a sketch to another one

Every constraint and dimension can use the points, lines, circles and arcs of an earlier sketch. Here a square goes round a circle on another plane, and a loft goes from one to the other:

```python
import everydaycad as ecad

model = ecad.new("Hood")
part = model.add_part("Hood")
round_top = part.add_sketch("Round top", on=part.add_plane("Top", offset=30))
ring = round_top.circle(40, at=(5, 3))

square = part.add_sketch("Square")
sides = square.path([(-20, -20), (30, -20), (30, 30), (-20, 30)], closed=True)
bottom, right, top, left = sides.shapes
square.horizontal(bottom)
square.horizontal(top)
square.vertical(right)
square.vertical(left)
for side in sides.shapes:
    square.tangent(side, round_top.line_name(ring.circle_id))
print(square.loose)  # []
hood = part.loft([square, round_top])

round_top.set_dimension(ring.diameter_id, 60)  # The square and the loft get as big.
print(model.problems)  # []
```

- `line_name` and `point_name` of the other sketch give the names, such as `round-top/o1` and `round-top/p1`.
- They are seen from straight above this sketch, as edges are. A line has to run along the sketch or go through it, and a circle or an arc has to lie flat in it. Curves and conics can only be projected.
- Only a sketch that comes before this one can be used, as anything else would go round in a circle. Then it raises `SketchError`, and nothing changes.
- The other sketch never moves because of it. If the line is deleted, that is in `model.problems`.

## What is loose in a sketch

A sketch with nothing loose keeps its shape when a size changes. These say what is left, and move it:

- `sketch.loose` lists the points and shapes that can still move or change size.
- `sketch.freedoms` lists each way that is left to move, as the points and circles that move together: `[['p3', 'p4']]` for a rectangle without a height. It is empty when nothing can move. `loose` can still have something then that only seems to, such as the point between two arms that are pulled straight between held ends.
- `sketch.drag("p3", (60, 55))` pulls a point, line, circle or arc as near to a place as it can go, and gives back where that is. It follows the one freedom that best fits the pull, moves as little as possible, and stays there. A pull of many times the size of the sketch may stop part of the way. So a rectangle's corner changes the width or the height, not both. Every constraint holds, and no line turns round.
- `at=(x, y)` in `drag` says where to take hold of a line, circle or arc. A circle pulled by its edge changes size, or moves if its size is fixed.
- `sketch.held_by("p2")` lists the constraints and dimensions that together keep something from moving at all. It is empty if it can move.
- `sketch.sway(0)` plays the first of `freedoms` as a list of `frames`, and changes nothing.

If constraints or dimensions can't all be true at once, these raise `SketchError`. Its message names them, and its `clashing` has the ids.

Everything between points, lines, arcs and circles can be solved, and so can points, lines, arcs and circles on a curve or conic. A distance between two lines also makes them parallel. So can ties to edges and other sketches, which never move themselves. A curve or conic can't have dimensions of its own, so give those to its points. It can mirror another one, or follow a projected edge.

## Faces

`extrude` and `cut` give back the step they made, which names its faces for you. For `revolve`, see [above](#turning-a-sketch-around-an-axis), for `sweep` [here](#running-a-sketch-along-a-path), and for `loft` [here](#going-from-one-outline-to-another).

- `plate.top` is the end on the side its sketch faces, and `plate.bottom` is the other end. For a pocket cut into a face, `bottom` is its floor.
- `plate.side(shape.right_line)` is the side that one line, arc, circle or curve made. `rectangle` gives back `bottom_line`, `right_line`, `top_line` and `left_line`, and its `corners`, which also name the upright edges of the extrude, as in `f"{plate.id}/{corner}"`. `circle` gives back `circle_id`.
- A side also has the name of its line. After `outline.rename_shape(shape.right_line, "felt seat")`, `part.face("plate/felt seat")` finds the same face as `plate/l2`, and `add_sketch` takes that name too. The id is still what the file keeps and what lists show, so renaming breaks nothing. If two lines share a name, `add_sketch` and `side` raise an error with their ids. `part.face` does too, as long as both still have a side.
- `hole.side("o1", "w1")` is the side of one of its [widths](#building-parts), and `hole.ledge("w1")` the flat ring where that ends, such as the floor of a counterbore. Both also take one of `hole.widths` in place of its id.
- Where a taper or a width opens a corner beside a curve or an arc, that can go on with a flat bit up to the corner. For the curve `s1` that is `"plate/tip(s1)"`, and its side stays `plate.side("s1")`.

In a file you opened, `model.extrudes["base"].top` does the same. Faces that end up flush are joined, unless you keep the line between them, and the joined face has all their names. Any of them works.

## Finding and measuring faces, edges and corners

`part.faces`, `part.edges` and `part.corners` list everything on a part. The names are the ones the app shows at the bottom right, so you and the person can talk about the same edge.

In the app, **Copy name** in the Edit menu copies the name of what is selected, to paste here as it is: `part.face("plate/top")`. For a part it is the id, for `model.parts["plate"]`. Several names are on a line each, so `"""…""".splitlines()` makes a list of them. The step in front says which part a face is on: `model.steps["plate"].part`.

| | Name | Measures |
| --- | --- | --- |
| `part.face("base/top")` | step and side | `area`, `radius` if round, `center`, `normal` |
| `part.edge("base/l1 & base/top")` | the two faces that meet there | `length`, `radius` and `center` if round, `ends` |
| `part.edge("base/p2")` | the sketch corner it was pulled up from | the same |
| `part.corner("base/l1 & base/l2 & base/top")` | the faces that meet there | `at` |

- Names stay the same when sizes change. When a face is cut in two, each piece is named by what it touches, such as `plate/top[near plate/l4]`.
- Two edges can lie between the same two faces, as where a wide round housing cuts the top of a plate in two. Then each says which piece it is at: `plate/top & housing/o1[near plate/top[near plate/l4]]`. Take these names from `part.edges`, and pick by where the edges are. One that faces another housing goes by that, as in `[near plate/top[near post/o1]]`, so it is the other edge if that housing moves to the other side. Where such an edge was rounded, `fillet.side(name)` says it too.
- Some edges touch all the same things, such as the two curved ends of a round bar with both sides cut flat. Their names say where they start and end, and which way they go: `bar/o1 & bar/top[from cut/l1, to cut/l5, along y]`. Take these from `part.edges` too. If a sketch is turned over, or turned by more than about 30 degrees, the name can be refused, and then the edge has to be picked again. On a copy, the direction is still that of the original, so `row.called(name, 2)` is right for a copy that is turned or mirrored.
- A name holds as long as what it says is true for exactly one thing, even if that goes by another name now. So after a big change, `plate/top[near groove/l4]` is whichever piece touches that side.
- A name that no longer fits exactly one thing raises an error that lists what there is instead. It never picks one for you.
- A sketch on a face that is lost is a problem in `model.problems`, and its `choices` are the faces it can go on at that step, with the likeliest first. Look at what was meant, then move it: `sketch.put_on("plate/top[near plate/l4]")`. The app asks the person the same thing.
- If nothing tells two pieces apart, they are only counted, such as `(1 of 2)`. These have `lasting=False` and can't be looked up.
- A round face has a seam, a line along it where its circle starts and ends. An edge that crosses it is still one edge with one name. In `exact.edges()` of a face, and in `solid`, Open CASCADE has it in pieces.
- `ecad.angle(a, b)` is between straight edges or flat faces, from 0 to 90 degrees, and None for anything else.
- The `center` of a hole's face is on its wall. For the middle of a hole, take the `center` of its edge.
- For anything else, use build123d. `exact` on a face, edge or corner is its build123d shape, and `solid` on a part is the whole part.

## Checking distances and overlaps

Compare a gap or a volume with the size you meant it to have. This checks the plates from the first example, before anything was changed:

```python
import everydaycad as ecad

model = ecad.open("two-plates.ecad.json")
base, arm = model.parts["base"], model.parts["arm"]
hole = arm.face("arm-hole/o1")

print(ecad.distance(hole, arm.face("arm/l1")))  # 17.0
print(ecad.distance(base, arm))  # 0.0
print(model.overlaps())  # []

# Now put a pin through both holes that is too big for them.
pin = model.add_part("Pin")
outline = pin.add_sketch("Pin outline")
outline.circle(7, at=("length - 10", 20))
pin.extrude(outline, 8)
for overlap in model.overlaps():
    print(overlap)
# base and pin overlap by 40.8407 cubic mm, 7 x 7 x 4 mm, around (80, 20, 2).
# arm and pin overlap by 40.8407 cubic mm, 7 x 7 x 4 mm, around (80, 20, 6).

# Look at it from the front, cut open through the middle. The overlap is red.
model.picture("pin.png", "front", cut={"y": 20}, close_up=overlap.center, across=20)
```

- `ecad.distance(a, b)` is the shortest way between two parts, faces, edges, corners or points, in mm. Pass the thing itself, as in `model.parts["arm"].face("arm/top")`, not only its name. A point is `(x, y, z)`, in numbers, so for two holes, `ecad.distance(rim.center, other_rim.center)` is from middle to middle, where each rim is an edge.
- It is 0 when they touch, and also when one is in the other. To tell those apart, use `overlaps`.
- `ecad.closest_points(a, b)` gives the two points where that shortest way starts and ends. If several ways are as short, as all round a pin, you get one of them.
- `model.overlaps()` lists every place where two parts take up the same space, biggest first. Each has `parts` (their ids), `volume` in cubic mm, `center` and `size` of its box, and `exact`, a build123d solid. Parts that only touch don't overlap.
- With many parts, `overlaps` can take a while, so it only runs when you call it. `model.overlaps(parts=[base, arm])` only compares those. Parts in different documents are never compared.
- Everything is measured where the parts are now, also after [moving them](#moving-parts). Hinges don't turn yet, so an overlap that only happens partway round isn't found.
- A face, edge or corner is a measurement of the model at that moment. After a change, ask the part for it again, or you get the old answer.

## Combining whole parts

Parts that touch stay apart. To make them one, or to use one on another, combine them:

```python
import everydaycad as ecad

model = ecad.new("Bracket")
base = model.add_part("Base")
outline = base.add_sketch("Outline")
outline.rectangle(40, 20)
base.extrude(outline, 5, name="Plate")
peg = model.add_part("Peg")
ring = peg.add_sketch("Ring")
ring.circle(8)
rod = peg.extrude(ring, 20, name="Rod")
peg.move((20, 10, 0))

joined = base.combine(peg)
print(round(base.volume, 3))  # 4753.982
print(peg.used_by.name)  # Combine 1
print(base.face(rod.top).center)  # (20.0, 10.0, 20.0)

# A hole instead, and the peg stays as a part to go through it.
joined.operation = "cut"
joined.keep = True
print(round(base.volume, 3))  # 3748.673
print(round(peg.volume, 3))  # 1005.31
```

- `base.combine([peg, pin], "cut")` takes several. The operation is `"join"`, `"cut"` or `"intersect"`, and `base` is the part that stays.
- They are used where they are now, also if joints put them there. Moving a part or a joint later doesn't change the shape.
- A part that is used up has no solid, and its joints, rigid groups and material are off. `joined.remove()` brings all of it back, where it is on the whole then.
- `keep=True` keeps the used parts too. Then `joined.called(rod.top)` is what a face is called on `base`, and `joined.place_again()` uses the parts where they are now.
- `joined.use([pin])` takes other parts instead. `model.combines` finds a step again.
- What would leave nothing or change nothing, or a join that doesn't touch, is in `model.problems`, and the solids stay as they were. Until you fix or remove the step, the others still count as used up.
- A cut or an intersect can leave a part in several pieces, as with any other cut.
- If you switch `keep` later, what was built on those faces follows.

## Rounding and bevelling edges

```python
import everydaycad as ecad

model = ecad.new("Block")
model.set_variable("soft", 2)
block = model.add_part("Block")
outline = block.add_sketch("Outline")
outline.rectangle(60, 40)
slab = block.extrude(outline, 12, name="Slab")

# Two corners by 6 mm, and the top edge between them and the back by 2 mm.
corners = block.fillet(["slab/p1", "slab/p2"], 6, name="Corners")
corners.add_edges(f"{slab.side('l3')} & {slab.top}", "soft")
print(block.face(corners.side("slab/p1")).radius)  # 6.0

# This edge runs on into the rounded corners, so the bevel goes along.
foot = block.chamfer(f"{slab.side('l1')} & {slab.bottom}", 1, name="Foot")
print(len([face for face in block.faces if face.name.startswith("foot/")]))  # 5

corners.resize(41, "slab/p1")
print(model.problems[0].message)
# "slab/p1" can't be rounded by 41 mm together with the other edges here. It works up to about 39 mm.
corners.resize(5, "slab/p1")
print(corners.sizes)  # [(5.0, ['slab/p1', 'slab/p2']), ('soft', ['slab/l3 & slab/top'])]
```

- Pass one edge or a list, as names or as what `part.edge` and `part.edges` give. Sizes can be formulas.
- Edges that meet in a corner can be in one step or in several, also when their sizes differ. Steps right after each other are made together, so their order doesn't matter much. With something else between them, one step is still the surest way to a smooth corner.
- `model.notes` says where a corner isn't smooth: "There is a crease or notch where this meets other edges." That is no problem for the part, but it can matter for a simulation. Each note has `place`, `where` and `message`.
- An edge that runs on smoothly into others takes them along, all the way round. Leave those out of the list.
- `add_edges(edges, size)` and `remove_edges(edges)` change which edges it takes, `resize(size, edge)` changes the size, `sizes` lists what there is, and `model.fillets` and `model.chamfers` find a step again.
- `side(edge)` is the name of the new face where that edge was, for a sketch or a measurement.
- An edge that can't be done is a problem in `model.problems`. The part stays without that step, never with a broken solid. If an edge is lost, `choices` has the ones to pick from.
- The message says what helps, if something does: adding the edge to an earlier fillet instead, a step of its own, or a smaller size. That was tried on this part, so it works. If nothing did, it says "No size that was tried works". A few smaller ones were tried then, down to about a thousandth.
- `where` in the problem is the edge. If a smaller size is what helps, `where` is the size, and `about` is the edge.
- Finding out which edge is to blame, and what helps, takes up to a few seconds. So try a big list of edges with a small size first.

## Hollow parts

```python
import everydaycad as ecad

model = ecad.new("Box")
model.set_variable("wall", 2)
box = model.add_part("Box")
outline = box.add_sketch("Outline")
outline.rectangle(60, 40)
block = box.extrude(outline, 20, name="Block")

hollow = box.shell("wall", block.top, name="Hollow")
hollow.set_walls(block.bottom, 3)
print(round(box.volume))  # 13728

# A post on the floor, inside.
post = box.add_sketch("Post", on=hollow.inside(block.bottom))
post.circle(8, at=(30, 20))
box.extrude(post, 10, name="Post")

hollow.resize(25)
print(model.problems[0].message)
# Between "block/l1" and "block/l3" there are only 40 mm. That leaves no room for walls of 25 mm.
hollow.resize("wall")
```

- `part.shell(thickness, open)` takes one face or a list, as names or as what `part.face` and `block.top` give. Without any, the part is hollow and closed.
- `outward=True` puts the walls around the part, so that the part as it was is the hollow.
- `set_walls(faces, thickness)` gives single walls a thickness of their own, and `None` gives them the usual one again. `open_faces` and `close_faces` change which are open, and `resize` changes the usual thickness.
- `inside(face)` is the name of the other side of a wall, for a sketch or a measurement. With `outward=True` that is its outside.
- Round corners first and make the shell after that, so that the inside is rounded too. The wall has to be clearly thinner than a rounding, or thicker. If they are about the same, it is a problem.
- A wall that doesn't fit is a problem in `model.problems`, with the faces that are in the way. The part stays without that step.
- It can't hollow out a part in several pieces, or one that is hollow and closed already.

## Threads

```python
import everydaycad as ecad

model = ecad.new("Bolt")
bolt = model.add_part("Bolt")
disk = bolt.add_sketch("Head outline")
disk.circle(10)
bolt.extrude(disk, 4, name="Head")
ring = bolt.add_sketch("Shaft outline")
ring.circle(6)
shaft = bolt.extrude(ring, 25, reverse=True, name="Shaft")

side = bolt.face("shaft/o1")
print(ecad.thread_sizes(side))  # ['M6']
thread = bolt.thread(side, "M6", length=18, start=shaft.bottom, name="Thread")

[found] = bolt.face("shaft/o1").threads
print(found.size, found.pitch, found.length, found.left_handed)  # M6 1.0 18.0 False
print([face.name for face in bolt.faces if face.threads])  # ['shaft/o1']

thread.resize(pitch=0.75)
thread.set_length(None)
print(model.problems)  # []
```

- `part.thread(face, size)` marks a round face, on a rod or in a hole. **The shape stays a plain cylinder**, also in STEP, STL and 3MF files. The pattern of a thread shows on it in Realistic, in snapshots, in pictures with `realistic=True` and in `.glb` files.
- For a real thread, sweep a sketch along a `Helix`. That is slower, and hardly ever needed.
- The sizes are the common metric ones, from "M1.6" to "M30", with their usual pitch. `ecad.thread_sizes(face)` lists those that fit a face, the most likely one first. In a hole, that is the one it is the drill size for. For any other thread, give a `pitch` in place of the size.
- All of the face is threaded. With `length`, only that much is, from the face `start` on. That has to touch an end of the round one.
- `left_handed=True` makes it go the other way.
- `resize("M6")` or `resize(pitch=1)`, `set_length(length, start)`, `move_to(face)` and `thread.left_handed` change it. `set_length(None)` threads all of the face again.
- `face.threads` says what is on a face: for each thread its `size` (`None` with a pitch of its own), `pitch`, `length`, whether it is `left_handed`, and the `step` that made it. It is empty for a face without one.
- Copies have the thread too: in an array, on the other side of a mirror, and of a whole part. In a mirror, a right-handed thread becomes a left-handed one, as in a real mirror.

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
- From a plane or a coordinate system, with a distance or `up_to`, it goes the way that faces. `reverse=True` turns it round. That goes for a plane that leans too.
- From either of those, all the way through means both ways, so `reverse` makes no difference.

## Planes that lean

A plane leans in one direction or two. A sketch on it leans along, and so does what you extrude from that. This stands a tuning pin and a bridge pin on a block:

```python
import everydaycad as ecad

model = ecad.new("Pins")
model.set_variable("tilt", 5, description="Lean of the tuning pins, in degrees")

block = model.add_part("Block")
outline = block.add_sketch("Block outline")
outline.rectangle(120, 40)
slab = block.extrude(outline, 30, name="Slab")

# One lean: from the top of the block, 5 degrees toward x.
tuning = block.add_plane("Tuning plane", on=slab.top, toward_x="tilt", at=(40, 20))
round = block.add_sketch("Tuning pin outline", on=tuning)
round.circle(7)
block.extrude(round, 60, name="Tuning pin")
print(block.face("tuning-pin/top").center)  # (45.229345, 20.0, 89.771682)

# Two leans: 20 degrees toward x and 10 toward y, from a line that marks a row of pins.
row = block.add_sketch("Row", on=slab.top)
marks = row.path([(70, 30), (110, 30)], construction=True)
bridge = block.add_plane("Bridge plane", on=row.line_name(marks.shapes[0]), toward_x=20, toward_y=10)
round = block.add_sketch("Bridge pin outline", on=bridge)
round.circle(3)
block.extrude(round, 15, name="Bridge pin")
print(bridge.normal)  # (0.33742, 0.163464, 0.927053)
print(block.face("bridge-pin/top").center)  # (75.061296, 32.451967, 43.905795)
```

- **Each lean is the angle you see from the side**, in degrees: `toward_x` when you look along y, and `toward_y` when you look along x. So the order of the two makes no difference. If you know both from a drawing with a front and a side view, those are the numbers. Together, the pin leans a little more than either: here 22 degrees.
- `at` is the point it leans about, which is also the 0, 0 of a sketch on it. x, y and the leans all go by the x and y of what it is measured from:

| Measured from, in `on` | Its 0, 0 | x goes | y goes |
| --- | --- | --- | --- |
| "XY", "XZ", "YZ", or a flat face | as for a sketch on it | as for a sketch | as for a sketch |
| another plane, or a UCS | its own 0, 0 | as for a sketch on it | as for a sketch |
| a straight line, `sketch.line_name(id)` | the line's start | along the line | to its left, in its sketch |
| a straight edge, with `face=` one of its two faces | where the edge starts | along the edge, with that face on the left | into that face |

- `offset=5` puts the plane 5 mm out from there, so without leans it is just a plane at a distance.
- Leans, `at` and `offset` can be formulas. One lean can be anything from -180 to 180. If it leans both ways, each has to be between -90 and 90.
- A sketch on it has its x along the plane's x, tipped down by `toward_x`. Its y completes that, at a right angle.
- `plane.lean(toward_y=3)` changes a lean and keeps the other, and `plane.put_on(slab.top)` measures it from something else, with the same leans and offset. `plane.origin` and `plane.normal` say where it ended up, and `model.planes` finds one again.
- The plane follows what it is measured from. If that is gone, it is a problem in `model.problems`, with `choices` if it was a face or an edge.

## Planes, axes, points and coordinate systems

These are reference geometry, like the leaning planes above: steps to build on or measure from. They add nothing to the part by themselves, and they follow what they are placed by:

```python
import everydaycad as ecad

model = ecad.new("Lever")
lever = model.add_part("Lever")
outline = lever.add_sketch("Outline")
outline.rectangle(80, 20)
hole = outline.circle(8, at=(10, 10))
arm = lever.extrude(outline, 12, name="Arm")

# An axis through the hole.
pivot = lever.add_axis("Pivot", arm.side(hole.circle_id))
print(pivot.at, pivot.direction)  # (10.0, 10.0, 6.0) (0.0, 0.0, 1.0)

# A plane halfway through the thickness.
middle = lever.add_plane("Middle", between=(arm.top, arm.bottom))
print(middle.origin, middle.normal)  # (0.0, 0.0, 6.0) (0.0, 0.0, 1.0)

# A point on top, and a coordinate system there. Its x goes by Y, turned 30 degrees.
tip = lever.add_point("Tip", on=arm.top, at=(70, 10))
wrist = lever.add_ucs("Wrist", tip, x="Y", turn=30)
print(wrist.origin, wrist.x)  # (70.0, 10.0, 12.0) (-0.5, 0.866025, 0.0)

# A sketch can go on any plane, and on a coordinate system.
peg = lever.add_sketch("Peg outline", on=wrist)
peg.circle(6)
lever.extrude(peg, 10, name="Peg")
print(lever.face("peg/top").center)  # (70.0, 10.0, 22.0)
```

| | Ways to place it |
| --- | --- |
| `add_plane(name, ...)` | `on`, with `offset`, leans and `at`, as above |
| | `between=(a, b)`: halfway between two flat things, or halfway in the angle between them |
| | `through=(p, q, r)`: through three points. The first is its 0, 0, and x goes toward the second |
| | `square_to=line, through=p`: square to something straight, at a point |
| | `touching=face, angle=30`: against a round face, that far around it |
| `add_axis(name, ...)` | `along`: an edge, a line of a sketch, or the center line of something round |
| | `through=(p, q)`: from one point to another |
| | `square_to=face, through=p`: straight out of something flat, at a point |
| | `where=(a, b)`: where two flat things meet |
| `add_point(name, ...)` | `at`: a point that is there already, or three sizes, `(x, y, z)` |
| | `on=face, at=(x, y), offset=3`: that far along something flat, and out of it |
| | `where=(a, b)`: where something straight goes through something else |
| `add_ucs(name, at, ...)` | `at`: a point that is there already. `z` and `x` say what those go by: anything straight, or anything flat, which counts as the way it faces. Then `reverse=True` turns it over, `turn` turns it around z, and `offset=(x, y, z)` moves it along its own directions |

- **Something flat** is "XY", "XZ", "YZ", a flat face, a plane or a UCS. **Something straight** is "X", "Y", "Z", an edge, a round face, a line of a sketch such as `sketch.line_name("l1")`, an axis, or a UCS, which goes by its z.
- **A point that is there already** is a corner, a straight edge (its middle), a round edge or a face (its center), "origin", a point of a sketch such as `sketch.point_name("p1")`, or a point, plane or UCS that was added.
- `axis.at` and `axis.direction`, `point.at`, and `ucs.origin`, `ucs.x`, `ucs.y` and `ucs.z` say where they ended up. `exact` has the build123d one.
- `place(...)` places one afresh, in any of the ways to add it. Nothing stays of how it was placed before, and its name does, so what is built on it comes along.
- `reverse=True` makes an axis point the other way.
- They only use what was made before them. If something they go by is gone, that is a problem with `choices`, and they never take something else by themselves.
- `model.add_plane` and the others add one that isn't in a part.

## When something is wrong

| Error | When |
| --- | --- |
| `NotFound` | Nothing has that id or name, or more than one thing has it. It says which one you most likely meant, or lists what there is. |
| `ArgumentError` | You passed the wrong kind of thing, in the wrong order, or by a name that isn't there. It says what fits, and how the call goes. It is a `TypeError` and a `ValueError`. |
| `AttributeError` | You read or set something that isn't there, such as `part.colour`, or that can't be set. It says what to use. |
| `ValueError` | What you asked for makes no sense. Most of the others are one too. |
| `FormulaError` | A formula can't be worked out. |
| `SketchError` | A sketch can't be like that. It is a `ValueError`, and `clashing` has the ids that are in the way. |
| `BuildError` | You measure, draw or export something that can't be built. |
| `ConflictError` | You and someone else changed the same thing. See [above](#one-file-for-everyone). |
| `MissingVersion` | The history doesn't have what this needs. |
| `FormatError` | The file isn't a valid EverydayCAD file. |

All of them are in `ecad`, apart from `ValueError` and `AttributeError`. When an edit raises one, the model is as it was before.

A problem says where it is by name and by its place in the file, then what is wrong, then what to do. The app has the same words for the same problem:

```
Plate, step Soft (documents/bracket/steps/soft/groups/item 1/edges/item 1): There is no edge "plate/top & plate/right" at this point. There is: plate/bottom & plate/l1, …
```

As data, each one in `model.problems` or `error.problems` has `place`, `where`, `message` and, for a lost face or edge, `choices`. Fix the first one first: what is built on it often says only that it waits.

`set_variable` with a new name that is one slip away from another, such as "thikc" next to "thick", adds it and gives a warning. Read the warnings of a script too.

Measuring a part raises `BuildError`, which says what to fix, if a step that part depends on has a problem. Problems elsewhere don't stop it. Drawing needs every part to be right. `model.problems` lists everything without raising, and `model.rebuild()` gives whatever could still be built.

After a change, only the steps it affects are built again, so asking for measurements between changes is quick. In a big model, still draw first and measure after: with 190 parts, each round of changing and measuring took about 0.2 seconds, and adding a part without measuring 0.003.

An `extrude`, `revolve`, `sweep` or `loft` that adds nothing or doesn't touch the part, and a cut that misses it, are problems too.

New steps always go at the end.

## Pictures

`model.picture("plates.png")` saves a PNG and returns its path. It needs no window or graphics card. These all go together. `close_up` points, `across` and `cut` can also be formulas, such as `cut={"x": "length - 10"}`:

| | |
| --- | --- |
| `view="front"` | From the "corner" (the default), "front", "back", "left", "right", "top" or "bottom". |
| `view=(-1, -2, 0.8)` | From any direction. It points from the model to you, so this is from the left, the front and a little above. For straight at a flat face, use its `normal`. Up in the picture is always +Z. From the very top it is +Y, and from the very bottom -Y. So the picture can turn when you tilt a view from the top a little. |
| `close_up=arm.face("arm-hole/o1")` | Puts a part, face, edge, corner or point in the middle, up close. It never shows less than 1/8 of the model, so for a small hole, give `across` too. |
| `across=20` | How many mm the picture shows from left to right. |
| `cut={"y": 20}` | Cuts everything open at y = 20, and takes away the side you look from. |
| `cut={"on": plate.top, "distance": -2}` | Cuts along anything flat, here 2 mm below the top of the plate. |
| `camera="Front"` | From a [camera](#cameras) that was saved, by its name, its id or the camera itself. It takes the place of `view`, `close_up` and `across`. |
| `parts=[arm]` | Draws only these. |
| `realistic=True` | Shows the parts as Realistic does in the app, with [threads](#threads). |
| `size=(1200, 900)` | The picture's size in pixels. |

- A picture is as in Simple: every part has the shaded color of its [material](#materials), and nothing is see-through, which is best for checking shapes. New parts all have the same color, so give those that lie on each other different materials.
- With `realistic=True`, metal reflects and acrylic is clear, as in the app's Realistic, but there are no shadows. It can take a second or two longer. The light is a white box that is dark only behind the camera. So a flat, polished face that looks straight at you is nearly black. Look at it a little from the side.
- On dark parts the edges are light instead of dark.
- Faces that a cut made have stripes, and everything else is plain. `cut={"x": 50, "y": 20}` takes out only the corner between the two.
- `"on"` can be a flat face, a plane, a coordinate system (then it is its XY plane), or a name, such as `"XZ"` or `"plate/top"`. `"distance"` goes the way that faces, and is 0 if you leave it out. XZ faces -Y, as in a sketch. Either way the side you look from goes, so there is nothing to flip. It is the same cut as Section view in the app, and neither changes the model.
- Where two parts overlap, a cut through both is solid red there.
- From the front or back, cut in y. From the left or right, x. From the top or bottom, z. From a corner, any of them. Along a face or plane, look from anywhere but its edge.
- A close-up doesn't move other things out of the way. If something is in front, pick another view, cut it away, or leave it out with `parts`.
- Without a `camera` there is no perspective, so with `across` you can measure in the picture: at 1200 pixels wide, `across=20` is 60 pixels for each mm. That only holds for what you look at straight on.

## Cameras

A camera is a view with a name, kept in the file. In the app they are in the Cameras panel, where a click takes the 3D view there. So this is also a way to show someone what you mean.

- `model.add_camera("Front", at=(20, -200, 80), look_at=(20, 15, 5), shape=(16, 9))` adds one. It is at `at`, and `look_at` is in the middle of its picture. `shape` is how wide the picture is to how high, and is 4 to 3 if you leave it out.
- The picture always shows 32 degrees from top to bottom. So at `look_at` it is 0.57 times as high as the camera is far away. To see more, move the camera back.
- `lens="orthographic"` takes the perspective away. `turn=15` turns the camera around the way it looks, counterclockwise as seen from behind it. Without that, up in the picture is +Z. If it looks straight down or up, x points to the right.
- `model.picture("front.png", camera="Front")` draws what it sees, 1200 pixels along the longer side. Another `size` has to have the same shape. Only the parts of the camera's document are drawn, unless you give `parts`. `cut` and `realistic` work as always.
- `model.cameras` has all of them by id, and `document.cameras` those of one document. With more than one document, `document=` says which one a new camera is for.
- `camera.change(at=..., look_at=..., turn=..., lens=..., shape=...)` changes only what you give it, and `camera.at`, `camera.look_at` and so on say what it is now. `camera.rename("Above")`, `camera.duplicate()` and `camera.remove()` do what they say.

## Materials

Every part has a material, and that alone decides how it looks. These are built in:

| Kind | `part.material` |
| --- | --- |
| Painted | `"plain"`, `"matte paint"`, `"glossy paint"`, `"metallic paint"` |
| Metal | `"steel"`, `"polished steel"`, `"brushed steel"`, `"blackened steel"`, `"galvanized steel"`, `"aluminum"`, `"brushed aluminum"`, `"anodized aluminum"`, `"brass"`, `"machined brass"`, `"aged brass"`, `"copper"`, `"machined copper"`, `"aged copper"`, `"bronze"`, `"cast iron"`, `"nickel"`, `"chrome"`, `"gold"`, `"machined gold"` |
| Wood | `"spruce"`, `"varnished spruce"`, `"maple"`, `"oiled maple"`, `"varnished maple"`, `"oak"`, `"oiled oak"`, `"varnished oak"`, `"walnut"`, `"oiled walnut"`, `"varnished walnut"` |
| Plastic | `"matte plastic"`, `"plastic"`, `"glossy plastic"`, `"carbon fiber"` |
| Acrylic and glass | `"acrylic"`, `"frosted acrylic"`, `"tinted acrylic"`, `"solid acrylic"`, `"glass"` |
| Cloth and leather | `"felt"`, `"wool"`, `"velvet"`, `"leather"` |
| Rubber, stone and ceramic | `"rubber"`, `"concrete"`, `"marble"`, `"ceramic"`, `"terracotta"` |

`"plain"` is a light blue satin paint, and every new part has it. Bare wood is dull, oiled wood has a soft shine, and varnished wood is glossy. The finish shows in Realistic, in snapshots, in pictures with `realistic=True` and in `.glb` files, not in Simple.

They can't be changed. For anything else, such as another color, make one of your own:

```text
red = model.add_material("Red plastic", base="plastic", color="#c0392b")
lid.material = red
knob.material = red
red.base = "glossy plastic"  # changes the lid and the knob
```

- `base` is the built-in one that it looks like in all but its color, `"plain"` if you leave it out: `model.add_material("Curtain", base="velvet", color="#335577")`. Without a `color` it has that of its base. There are no other settings, such as a roughness. You can set `base`, `color` and `shaded_color` later too.
- `color` is for Realistic, snapshots and `.glb` files. `shaded_color` is for Simple, plain pictures and `.step` files. It is `None` as long as it is the same as `color`.
- Materials have no pictures or patterns, such as the grain of wood. You can put your own on [in Blender](blender-and-gltf.md#textures).
- `model.materials` has all of them, by id or name: `model.materials["Red plastic"]`. `red.parts` are the parts that have it, also copies that have it from their original.
- `part.material` gives back the id. To set it, use an id, a name, or the material itself.
- `red.copy()` makes another one that looks the same. `red.rename("Rubber")` changes only the name.
- `red.remove()` takes it out of the file, puts its parts on `"plain"`, and gives back which those were. Copies that only follow one of them aren't in that list.
- A copy of a part has the material of its original until you give it another one. `copy.follows_material` says whether it does.
- None of this changes a shape, so nothing is built again.
- An export has the material's name and look, for Blender, Godot, or your own program: `{part.id: part.material for part in model.parts.values()}` lists them too. `"plain"` only means that nobody said what the part is made of, so exports have its color, and no name.
- It is only a name and a look. For calculations, look up stiffness, density and the like by the name.

## Importing from other programs

A STEP file brings in the parts of another CAD program, to look at and build around:

```python
import everydaycad as ecad

model = ecad.new("Gearbox")
[motor] = model.import_file("motor.step")  # a part for each solid in it
bracket = model.add_part("Bracket")
sketch = bracket.add_sketch("Bracket outline", on=motor.face("motor/flat z 40"))
sketch.circle(30, at=(0, 0))
bracket.extrude(sketch, 5)
model.save("gearbox.ecad.json")
```

- Every solid becomes a part, where the file has it and at the right size, also if the file is in inches. Its name comes along, and its color becomes a [material](#materials) of your own, such as "Red plastic", unless one that is built in looks the same. Both are yours to change after that. A solid without a name is called after the file.
- Sketches, holes, fillets, "up to face", measuring and exporting work as on any other part. How it was made isn't in a STEP file, so there are no sizes to change.
- Its faces are named after what they are and where, such as `motor/flat z 4` and `motor/hole z 20 10 d 8`. [All of them](file-format.md#imports) are in the file format. Take names from `part.faces`, and don't work them out yourself.
- `save` copies the STEP file into a folder called `imports` beside the file. Take that along when you move or send the file.
- What was left out, such as faces that no solid has, gives a warning. A solid that is broken in the file does too. It can be looked at, but building on it may not work.
- A file that can't be used raises `ValueError` with what to do about it, and changes nothing. That is one that is empty, broken, over 50 MB, takes more than 60 seconds to read, only has surfaces, or points to other files.

**A newer version** of the STEP file takes the place of the older one:

```python
done = model.update_import(motor, "motor v2.step")
print(done.added, done.lost, done.broken)  # [] [] []
```

- This is for every part that came from that file. Each keeps its id, name, look and place, and all that was built on it. It gets the shape of the solid with the same name. If both files have only one solid, the name doesn't matter.
- `parts` got a new shape, `added` are new parts, for solids that the old file didn't have, and `lost` are parts whose solid isn't there any more.
- If a solid only has another name now, say so: `model.update_import(motor, "motor v2.step", {"motor": "Motor v2"})`. You can also do it later, with `model.imports["motor"].solid = "Motor v2"`. But by then that solid is a new part too, so remove that one, and only faces that are exactly the same keep what was built on them. `solids` there lists what is in the file.
- **A face keeps its name if it is still on the same surface, and at least partly where it was**, whatever its outline is now. What was built on a face that moved, or on a hole that has another size, is in `broken` and in `model.problems`, with the faces to pick from. Nothing is guessed. That needs the old file in `imports`, to compare with. [What survives](file-format.md#imports) has it all in a table.
- `model.imports["motor"].is_missing` says whether the STEP file isn't in `imports`. Put it back there, or use `update_import`.

### Meshes from STL and OBJ

An STL or OBJ file, such as a scan, is there to look at and design around:

```python
import everydaycad as ecad

model = ecad.new("Stand for a bust")
[bust] = model.import_file("bust.stl", unit="mm")
print(bust.size)  # check it, as the file doesn't say its unit
bust.move((0, 0, 5))
stand = model.add_part("Stand")
sketch = stand.add_sketch("Stand outline")
sketch.rectangle(60, 60, at=(-30, -30))
stand.extrude(sketch, 5)
model.export("stand and bust.glb")
```

- **`unit` is needed:** `"mm"`, `"cm"`, `"m"`, `"in"` or `"ft"`. Without it you get a `ValueError` that says how big it is in the file. `model.meshes["bust"].unit = "in"` changes it later.
- All that is in the file becomes one part, up to 1,000,000 triangles and 50 MB. Colors and textures aren't used.
- **What works:** looking, pictures and cutting those open, materials, moving, rigid groups, copies with `insert_part`, `size`, `volume` if it has no gaps, `ecad.distance` from points on it, and exporting to STL, 3MF and glTF. In a `.glb` file, its UV map is laid on from six sides, so it is stretched where the mesh is slanted. Sizes are approximate, as a mesh only comes close to the shape it was made from.
- **What doesn't:** cutting, fillets, sketching on it, extruding up to it, joints, exporting to STEP, and everything else that needs exact faces. Each raises an error that says why. "Up to next" doesn't notice a mesh, and goes through it.
- `part.is_mesh` says whether a part is one. `part.mesh` has its `points`, and its `triangles` as places in those, both as NumPy arrays, in mm and where it is now. `part.mesh.nearest((x, y, z))` is the corner of a triangle that is nearest to a place. Measure from that: `ecad.distance(part.mesh.nearest((0, 0, 60)), stand)`. The whole mesh can't be measured from.
- `update_import(bust, "bust v2.obj")` puts a newer file in its place, in the same unit. It can't be a STEP file.

### Lines from DXF and SVG

A drawing goes into a sketch, to extrude or to draw around:

```python
import everydaycad as ecad

model = ecad.open("two-plates.ecad.json")
sketch = model.add_sketch("Gasket outline")
gasket = sketch.import_file("gasket.dxf")
print(gasket.size, gasket.left_out)  # look at both before going on
part = model.add_part("Gasket")
part.extrude(sketch, 2)
```

- **They are ordinary lines, arcs, circles, curves and conics.** Ends that meet are joined, so a closed outline can be extruded. [How near each kind of line is](file-format.md#lines-from-dxf-and-svg) is in the file format.
- **The whole drawing is one piece**, that moves and turns together and keeps its shape. `sketch.move`, `turn`, constraints and dimensions work on any of it. `sketch.let_go(gasket.name)` makes every line loose, to change one by itself. `sketch.drawings` has what is still held.
- **Check the size.** Many files don't say what unit they are in. Then it raises `ValueError` and asks for one: `unit="in"`, or `width=` or `height=` in mm for the whole drawing. With one known length instead, import it with any unit, and then use `sketch.scale_drawing(gasket.name, (0, 0), (40, 0), 100)`: those two places are really 100 mm apart.
- A DXF drawing stays where the file has it, unless that is far away. The middle of an SVG goes to 0, 0. `at=(20, 10)` puts the middle there.
- **What can't come in is in `left_out`**, and gives a warning: text, pictures, hatches, 3D things and so on.
- DWG files can't be read. Save them as DXF first.

## Exporting to other programs

How the name ends says what kind of file it is:

```python
import everydaycad as ecad

model = ecad.open("two-plates.ecad.json")
model.export("plates.step")  # every part
model.export("arm.stl", [model.parts["arm"]], fineness="fine")
model.export("base.svg", model.parts["base"].face("base/top"))
print(model.exported_size)  # (90.0, 40.0)
```

| | What is in it | For |
|---|---|---|
| `.step` | Exact solids in mm, with the names, shaded colors and materials of the parts | FEA, other CAD programs |
| `.stl` | Triangles in mm, and nothing else | Programs that can't read STEP |
| `.3mf` | Triangles in mm, with the names, shaded colors and materials of the parts | [Programs that take 3MF](#3mf) |
| `.glb` | Triangles with names, colors, materials, UV maps and hinges | [Blender and glTF](blender-and-gltf.md) |
| `.svg`, `.dxf` | The outline of one sketch or one flat face, in its real size | [Laser cutters, craft cutters and CNC routers](#outlines-for-cutters) |

- A [mesh](#meshes-from-stl-and-obj) can go in STL, 3MF and glTF, with the triangles it has. STEP only holds exact shapes, so with a mesh in the list it raises `BuildError`, and nothing is written.
- It replaces that file if it is there, and returns its path. Without a list of parts it takes every part that has a solid, of every document in the file.
- If a part has a problem, nothing is written, not even the parts that are fine. The `BuildError` names every such part. Give a list without them to export the rest.
- The file only says EverydayCAD made it, and when. Your name and folders aren't in it. A DXF file names ezdxf instead, the library that writes it.

**STEP** keeps round faces round, so it is the one for calculations. Several parts become one assembly, with each part where it is in the model, also if it was [moved](#moving-parts). The material is only its name, such as `steel`, without a density or stiffness, as those aren't in the model either. A part in several loose pieces stays one product with several solids. Programs that use Open CASCADE, such as FreeCAD, may not show the material of such a part, though it is in the file.

**STL** has only triangles:

- An STL file can't say what its units are. If another program asks, it is mm.
- Every part is checked before it is written, and has no gaps, except an imported mesh that has some itself. Several parts are separate meshes in one file, and most programs show them as one thing. Export them one at a time to keep them apart.

### 3MF

`model.export("plates.3mf")` has the same triangles as STL, but keeps more of the model. Where a part touches itself along an edge, there can be a few more:

- **It says that it is in mm**, so nobody has to pick a unit.
- **Each part is an object of its own**, with its name, where it is in the model. Two parts with the same name stay two objects.
- **Colors come from the [materials](#materials)**, and it is the one for Simple, as in STEP. Programs that read 3MF show a color as it is. The one for Realistic is made for light and reflections, which a 3MF file knows nothing about. How see-through the material is goes along too.
- **The material is only its name**, such as `steel`. For a part in Plain that name is `No material`, as nobody chose one, and 3MF can't have a color without a name.
- **Some programs leave out the colors and material names**, although they are in the file.
- A mesh that has gaps, is inside out or has the same triangles twice is marked as a surface and not as a solid, as 3MF asks for. Some programs skip those.

### Outlines for cutters

`model.export("lid.svg", sketch)` or `model.export("lid.dxf", lid.face("lid/top"))` saves one sketch or one flat face:

- **Look at `model.exported_size`** after it: how wide and high the outline is, in mm. If a cutter shows another size, its program didn't read the unit. Both files have it: an SVG says its width and height in mm, and a DXF that its unit is mm.
- **Construction lines are left out**, and so are points. All other lines of a sketch are in it, also those that don't close. A line that is there twice comes out once, so it isn't cut twice. But lines that only partly lie on top of each other both come out.
- **A face comes with its holes**, as seen from outside the part. So the bottom is the mirror image of the top. Moving or turning the part changes nothing. It comes out as it is by then, also if you took it before a later step.
- **In an SVG everything is one path**, so that a program that moves things around keeps the holes in place. It is a line 0.05 mm wide without a fill, which most laser cutters take as one to cut. The top left corner is 0, 0.
- **In a DXF every line is by itself**, where it is in the sketch, or in a sketch on that face.

Curves aren't broken into short lines:

| | SVG | DXF |
|---|---|---|
| Lines, circles and arcs | Exact, with arcs of a quarter circle at most | Exact |
| Curves, ellipses and parabolas | Exact | Exact |
| Conics with a `rho` above 0.5 | Curves, within 0.001 mm | Exact |
| Other curves of a face, such as where a round cut leans | Curves, within 0.001 mm | Curves, within 0.001 mm |

Exact is as near as the numbers in the file: an SVG has 6 decimals.

Not every program reads all of a DXF. Some leave out its curves (`SPLINE`) and ellipses. If something is missing, use the SVG.

### How fine the triangles are

STL, 3MF and glTF are as fine as you ask for. A hole of 6 mm gets 24 sides with coarse, 48 with normal and 144 with fine:

| `fineness` | At most this far off | At most this much turn between triangles |
|---|---|---|
| `"coarse"` | 0.5 mm | 30° |
| `"normal"`, for STL and 3MF if you don't say | 0.1 mm | 15° |
| `"fine"`, for glTF if you don't say | 0.01 mm | 5° |
| A number, such as `0.05` | That many mm | 15° |

- `model.exported_triangles` is how many triangles the last export made.
- Large parts with curves get many triangles with fine. A round ring 400 mm across took about 20 seconds, and less than one with normal. If it takes too long or the file gets too big, use normal.
- Curves smaller than about 0.2 mm can turn more than that, as triangles don't get any smaller.
