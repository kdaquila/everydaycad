# EverydayCAD: a guide for AI agents

EverydayCAD is a CAD app with a Python API. You build and change parts with Python scripts. A person works on the same `.ecad.json` file in the app, maybe right now. This page is all you need to start. The details are in `docs/python-api.md` in the clone, and [on GitHub](https://github.com/kdaquila/everydaycad/blob/main/docs/python-api.md): search it for the word you need. `help(ecad.Part.fillet)` works too, as do `ecad.Model` and `ecad.Sketch`.

Run a script with the engine in the person's clone of the repo, from any folder. The first time also installs what it needs, which can take a few minutes.

```
uv run --project path/to/everydaycad/engine python path/to/script.py
```

If you were given a command that printed this guide, use the same one, with your script in place of `-m everydaycad`. In the clone's own folder, it is only `--project engine`. Paths in a script start from the folder that you run it in.

## How to work

1. **Look first.** Read what the person changed, and what is in the file. Look at a picture.
2. **Change what is there.** Never build an existing file again from nothing. That loses the person's work and every name that they know.
3. **Take small steps.** One or two features, then check. When something is wrong, you know what did it.
4. **Check the numbers and the picture** before you say it is done. Open the picture and really look at it.
5. **Ask, don't guess**, when a request can mean two things, a name is lost, or you and the person changed the same thing. If nobody can answer now, do the rest, leave that as it is, and say so.
6. **Say what you did**, what you measured, and what you left open.

## A new part

```python
import everydaycad as ecad

model = ecad.new("Wall plate")
model.set_variable("width", 80)
model.set_variable("height", 50)
model.set_variable("edge", 10, description="From the middle of a hole to the edge")

plate = model.add_part("Plate", material="steel")
outline = plate.add_sketch("Plate outline")  # on XY, unless you say on="XZ" or a face
box = outline.rectangle("width", "height")
slab = plate.extrude(outline, 5, name="Slab")
plate.fillet([f"{slab.id}/{corner}" for corner in box.corners], 6, name="Round corners")

holes = [("edge", "height / 2"), ("width - edge", "height / 2")]
plate.hole(slab.top, holes, 6.6, name="Screw holes")

# Check it. This prints any problem, and then stops.
assert not model.problems, "\n".join(map(str, model.problems))
assert not outline.loose, outline.loose
print(plate.size)  # (80.0, 50.0, 5.0)
for edge in plate.edges:
    if edge.radius == 3.3 and edge.center[2] == 5:
        print(edge.center)
# (10.0, 25.0, 5.0)
# (70.0, 25.0, 5.0)
model.save("wall-plate.ecad.json", by="Claude", note="First version")
model.export("wall-plate.step")
model.picture("wall-plate.png")
```

Sizes are in mm and angles in degrees. Each is a number, or a formula in text such as `"width / 2"`. That is so in every file, also if `model.unit` is `"in"`: then the app shows inches, but the number 2 in a script is still 2 mm. For inches, write `"2 in"`, `"3/4 in"` or `"1 1/2 in"`. A part's `material` is "plain", "matte paint", "glossy paint", "metallic paint", "steel", "polished steel", "brushed steel", "blackened steel", "galvanized steel", "aluminum", "brushed aluminum", "anodized aluminum", "brass", "machined brass", "aged brass", "copper", "machined copper", "aged copper", "bronze", "cast iron", "nickel", "chrome", "gold", "machined gold", "spruce", "varnished spruce", "maple", "oiled maple", "varnished maple", "oak", "oiled oak", "varnished oak", "walnut", "oiled walnut", "varnished walnut", "matte plastic", "plastic", "glossy plastic", "carbon fiber", "acrylic", "frosted acrylic", "tinted acrylic", "solid acrylic", "glass", "felt", "wool", "velvet", "leather", "rubber", "concrete", "marble", "ceramic" or "terracotta".

The material alone decides how a part looks, and new parts are all plain. For other colors, make your own, which several parts can share: `part.material = model.add_material("Red plastic", base="plastic", color="#c0392b")`. Its `base` is a built-in material, and says all but the color: how it shines and how clear it is. There are no other settings. `model.picture` is shaded, and with `realistic=True` it shows the finish too, such as varnish and the glow of velvet.

## Changing a file

```python
import everydaycad as ecad

path = "wall-plate.ecad.json"
try:  # What they changed since your last save. Read it before you save.
    for change in ecad.changes_in(path, by="Claude"):
        print("They changed:", change)
except ecad.MissingVersion:  # You never saved this file, so see who did what.
    print(*ecad.history(path), sep="\n")

model = ecad.open(path, by="Claude")  # The app shows that you are working on it.
print(model.variables, model.problems)
for step in model.parts["Plate"].steps.values():
    print(step.id, "|", step.name, "|", step.data.kind, "|", step.description)
model.picture("before.png")

model.set_variable("height", 60)
plate, slab = model.parts["Plate"], model.extrudes["Slab"]
on_top = [edge for edge in plate.edges if slab.top in edge.name.split(" & ")]
long = [edge for edge in on_top if edge.length > 30]
plate.chamfer(long, 1, name="Soft top edges")  # It goes on around the round corners.

assert not model.problems, "\n".join(map(str, model.problems))
print(plate.size)  # (80.0, 60.0, 5.0)
model.save(by="Claude", note="Taller, with soft edges on top")
model.picture("after.png")
```

- Once a file is saved, go on with `ecad.open`, also to fix your own first version. `ecad.new` with `overwrite=True` would replace what the person did since.
- `save()` without a path changes the file you opened. There is one file with a history, so don't make numbered copies.
- What the person has open can be a draft that isn't saved yet. It says "Unsaved draft" at the top of the app. It is not on the disk, so you can't see or change it. If you can't find the file they talk about, ask them to click Save. For a file that is saved, Copy file path in the File menu copies its path, to paste into the chat.
- Use one name in `by` every time, also in `ecad.open`, and say in `note` what you did. The person sees both, with an Undo button.
- To say what a thing is for, give it a `description`: `set_variable`, `add_part`, every step and every joint take one. The person sees it when they hover over it in the app. Read those that are there before you change something, and correct one that isn't true any more.
- `model.parts`, `steps`, `sketches`, `extrudes` and so on find by id or name. A loop over them gives ids, so use `.values()`.

## Sketches that hold

A sketch is done when `sketch.loose` is `[]`. Then it keeps its shape when a size changes.

- `rectangle`, `circle`, `slot`, `polygon` and `arc` come with every size and place set. `at=("edge", 10)` places a rectangle by its lower left corner, and a circle by its middle.
- `path([(0, 0), (60, 0), ...], closed=True)` with plain numbers has none. Start it at 0, 0 and give it, in this order: `horizontal` and `vertical` for its lines, `coincident(path.points[0], "origin")`, then `dimension(line, value="width")` until nothing is loose. If `dimension` says that it clashes or says nothing new, that size is already decided by the others. If it can't start at 0, 0, give its first point a place as below, in place of `coincident`.
- A point has its place by `dimension(point, "origin", value=20, kind="horizontal")`, and the same with `"vertical"`. For a curve, do that for its end points. Its handles stay as you set them, also if you gave `set_handle` a formula. `knob.py`, below, has one.
- For a smooth outline that follows the variables, use `conic(start, end, corner, rho)`. Its three points can be formulas, and so can `rho`. If that is a number, the person can pull at the dot on it to make it fuller. Two of them run on smoothly where their corners and the point between them are in line. Start the second one at the first one's `end`, and they share that point.
- Lines that meet should share a point, as in a `path`. For ends that you drew apart, use `sketch.join(a, b)`, and not `coincident`, which leaves two points in one spot. The first one stays, unless later steps only go by the other: `sketch.join(a, b).point` says which. `sketch.separate(point)` takes it apart again. The shape that comes first in the sketch keeps the constraints.
- When both halves are alike, draw one and `mirror` it: `sketch.mirror([id, ...], axis)`. The axis is a line of the sketch, such as one from `path(..., construction=True)`, or `"y-axis"`. Then the person only has to pull at one side. Two halves that you draw apart can drift apart.
- To make one sketch follow another, tie it to that one by name. For a square around a circle in another sketch: `square.tangent(side, round_top.line_name(ring.circle_id))` for each of its sides. Every constraint and `dimension` takes `line_name` and `point_name` of an earlier sketch, also a construction line in it, and `sketch.project(round_top.line_name(ring.circle_id))` brings the circle itself in. The other sketch has to be made first.
- `sketch.project_face(body.top)` brings in all edges around a face, its holes too, such as for a lid or a gasket. Each follows its own edge. A hole that is made in that face after the sketch doesn't come in.
- A round edge that the sketch sees at a slant is an ellipse there, and comes in as four conics: `sketch.project(sketch.quarters("peg/o1 & peg/top"))`. `project_face` does that by itself.
- A sketch beside a round part can use its sides. `side.side_lines("head/o1")` gives `["head/o1[side x]", "head/o1[side -x]"]`, the lines where that cylinder or cone curves out of sight. They go in constraints, `dimension` and `project` like an edge, and follow the part. A rim seen from beside it, such as `"head/o1 & head/top"`, is a line too. So two flats on a head are `side.dimension(outer, "head/o1[side x]", value=2)` for how far past the side, and the rims for the height. `[side x]` is the side toward x, by the axes of the document. It isn't a fixed spot on the part: if the part turns, it is another line of the surface.
- A sketch can go by corners of parts and by planes, axes, points and coordinate systems that you made: `sketch.dimension(point, "plate/l1 & plate/l2 & plate/top", value=8, kind="horizontal")`, or `"wall/plane"`, `"beam/axis"`, `"tip/point"`, `"frame/ucs"`. A corner and a point are points. A plane has to stand straight up from the sketch, and is a line without ends. An axis is one too, or the point where it goes through. A coordinate system is only its 0, 0, 0. For one of its directions, add an axis. They have to be made before the sketch.
- To a point outside, use `kind="horizontal"` and `kind="vertical"`. A plain distance to a point doesn't say on which side of it something goes, and can jump over when the point moves.
- A distance to a line outside the sketch, such as an edge, a rim or a side, stays on its side of that, also when the part grows past it. `dimension` writes that down, as in `"side": "x"`: the way from there to your sketch. So draw things on the right side first. `sketch.set_dimension(id, 2, side="-x")` puts it on the other one. If the sketch can't be solved on that side, that is a problem, and it doesn't jump over. `tangent` to something outside does the same, and `sketch.set_tangent(id, side="-x")` changes it.
- In a sketch that the person drew, change what you were asked for and leave the rest, also if it is loose. `sketch.places` says where each point is now, the list `sketch.data.shapes` what goes between them, and `sketch.dimensions` which sizes there are. To change a size that has no dimension, move the side that should go: `sketch.move("l2", by=(20, 0))`. A new dimension on a loose sketch can move both ends, and what is built on it then sits somewhere else. So compare `sketch.places` before and after.
- Make a size that matters a variable, and let other sizes follow it: `"width - edge"`. Then the person can change it in one place. Don't make one for every number.
- A sketch on a face measures from the document's origin, straight onto that face, not from the face's corner. Some faces turn a direction round: on one that looks down, y goes to -Y, on one that looks to the back, x goes to -X, and on one that looks left, x goes to -Y. The whole table is in `docs/python-api.md`, under "Which way a sketch points".

## Solids

- **A part is one solid piece.** Anything that comes off, moves, or is made separately is a part of its own: a lid, a pin, a wheel. Start it with `model.add_part("Lid")`, also in a file that has other parts. What you extrude into a part becomes one with it.
- The first `part.extrude(sketch, 5)` makes the part. Later ones add to it, and have to touch it. `part.cut(sketch)` goes all the way through, `part.cut(sketch, 3)` 3 mm deep. A cut is an extrude too.
- `part.revolve(sketch, "Z")` turns a sketch around an axis, all the way round. Draw half of the cross section for that. A full cross section, with the axis through it, takes `part.revolve(sketch, "Z", 180)`: over 180 degrees it would run into itself. `part.sweep(ring, route)` runs one along the lines of another, square to the start of it, as for a pipe or a handle. `part.sweep(wire, ecad.Helix("Z", pitch=5, turns=8))` makes a coil. `part.loft([foot, belly, neck])` goes from one outline to the next, each on a plane of its own, and `smooth=True` rounds it. Look at a picture of it: if it is twisted, `matches=[("foot/p1", "neck/p3")]` says which corners meet. `part.fillet` and `part.chamfer` do what they say. `part.shell(2, slab.top)` hollows out the part, with walls of 2 mm and the top open: round the corners before that. `part.hole` is Quick hole in the app, a shortcut for a sketch with circles and a cut of it, with `countersink=9` for a countersunk screw. `ecad.screw("M6")` has the hole sizes for screws. `part.thread(face, "M6")` marks a rod or a hole as threaded, so that it looks like a screw. It stays a plain cylinder, which is quick and right for nearly everything.
- Parts that touch never join by themselves. `base.combine(peg)` makes them one, and `base.combine(peg, "cut")` cuts one with the other, where they are now. The peg is used up by that, unless you give `keep=True`, and its joints are off. Remove the step to have it back.
- To make a part that fits another, build its first sketch on a face of the other one: `lid.add_sketch("Lid outline", on=slab.top)`. Use the same variables. Then check that `model.overlaps()` is empty, as `model.problems` says nothing about that, and measure the gaps with `ecad.distance(lid.face(rim.bottom), box.face(slab.top))`.
- For layers around each other, such as felt on wood, draw one closed outline for each, and cut the inner one's sketch out of the outer part: `felt.cut(wood_outline)`. Then they fit, whatever anyone changes. The same curve drawn in two sketches comes apart as soon as someone pulls at one. `hammer.py` does this.
- Where one part turns on another, add the hinge too. For parts drawn where they belong: `pin = model.add_revolute("Pin", base, arm, at=("reach", 0, "thick"), direction=(0, 0, 1), limits=(0, 90))`. With formulas in `at`, the hinge follows the variables. In place of `at` and `direction`, `(base.edge(name), arm.edge(name))` takes a round edge of each part, and brings the arm there. Then `pin.drive(angle=90)` swings the arm, so look at a picture and at `model.overlaps()` there too, and drive it back to 0. It never goes past `limits`, and driving it further raises `Stuck`. What is glued to the arm moves along with `model.add_rigid("Glue", arm, head, "origin")`, for parts drawn where they belong. Several parts that never move against each other are one with `model.add_rigid_group("Rotor", [shaft, blade, cap])`. The first part of a document stays while others move, unless `part.grounded = True` says that another one does. Other joints, such as a slider, are in `docs/python-api.md` under "Joints". For any mix of what is free, use `model.add_joint("Stage", base, arm, ("base/top", "arm/bottom"), slides="xy")`. If you know what lies flat, lines up or touches, and not which joint that is, use `model.add_align`, `add_angle`, `add_center` or `add_tangent`, one for each thing: they are under "Relationships" there.
- If a program of the person's needs to know where the joints are, such as a simulation, `where = joint.where` has the numbers, with the parts where they are now: `where.at`, `where.axis`, `where.slides`, `where.limits` and `where.slide_limits`. They say how the second part of `joint.parts` moves, seen from the first one, in mm and degrees. `where` is None if the joint has a problem, and `joint.problem` says which. The signs are in `docs/python-api.md` under "Where a joint is, for other programs". Take them from there and don't guess.
- For the same part several times, draw it once and put in copies: `wheel = model.insert_part(original, name="Front wheel")`, or with `document="Cart"` in another document. They follow the original, so don't make that one need its own copy, as with `original.combine(wheel)`. A copy calls a face of it `wheel.called(disc.top)`, so use that for joints and for what you build on the copy. `scissors.py` does this.
- For a row, a ring or a grid of the same thing, make one and repeat it, and don't draw them all: `part.array_line(hole, "X", 20, count=5)`, `part.array_circle(hole, "Z", count="bolts")`, and an array of an array for a grid. `array_curve`, `array_transform` and `array_points` are the other shapes. `count` is with the original, which is number 1. To center a row, draw the original on the center line and add `both_ways=True`, with an odd `count`: don't work out where the first one goes. Add a fillet or chamfer to the original only, and it goes on every copy. `array.called(hole.side("o1"), 3)` is the name on copy 3. On `model` instead of a part, the same methods repeat whole parts, as linked copies: `model.array_circle(bolt, "Z", count="bolts")`. `vent_cover.py` does both.
- For something that is the same on both sides, make one half and mirror it: `part.mirror("YZ")` joins the other half, `part.mirror("YZ", hole)` does it for one step, and `right.mirrored_copy("YZ", name="Left")` makes a linked left part of a right one. `across` can be any flat face or plane.
- For a whole mechanism several times, such as the keys of a piano, build one, and then `made = document.duplicate_parts([key, hammer], (0, 24, 0))`. The joints, relationships, rigid groups and limits between those parts come along, and so do the joints to what is grounded. `made.joints["Hammer hinge"]` is the joint of the copy. A part drawn in the document gets steps of its own, so a later change to the original isn't in the copies. Get the first one right before you copy it. A part that is a copy itself still follows its original.
- A STEP file from another CAD program comes in with `parts = model.import_file("motor.step")`, a part for each solid in it, where that file has it. Build on it and measure it as on any part, but don't guess the names of its faces: take them from `part.faces`. For a newer version of the file use `model.update_import(part, "motor v2.step")`, never a second import, and read what it gives back: `broken` has what lost its face, and `lost` the parts whose solid is gone.
- An STL or OBJ file comes in as one part that is only triangles, to look at and design around: `[bust] = model.import_file("bust.stl", unit="mm")`. The file doesn't say its unit, so ask the person if the size doesn't make it clear. Color, move, measure and export it (not as STEP), but nothing can be built on it. `part.is_mesh` says so, and each error says what to do instead.
- A DXF or SVG drawing goes into a sketch: `drawing = sketch.import_file("gasket.dxf")`. Look at `drawing.size` (mm) and `drawing.left_out` before you go on. If the file doesn't say its unit, ask the person, and give `unit="in"` or `width=120`. It stays one piece that moves together, until `sketch.let_go(drawing.name)`.

## Names

- A face goes by the step that made it and a side: `slab/top`, `slab/l2`. An edge goes by its two faces: `slab/l2 & slab/top`. An upright edge of an extrude goes by its corner in the sketch: `slab/p1`. The app shows the person the same names.
- The person can paste such names into the chat, with Copy name in the app: `slab/top`, or several on a line each. Use them exactly as they are, in `part.face`, `part.edge`, `part.corner` or `on=`. The step in front says which part it is on: `model.steps["slab"].part`. One without a `/` is the id of a part, as in `model.parts["plate"]`. If you can't tell which face or edge they mean, ask them to select it and paste its name.
- Don't guess ids such as `p1` or `l2`. What drew the shape gives them back, such as `box.corners` and `box.right_line`, and a step gives the names of its faces: `slab.top`, `slab.side(box.right_line)`. For what is there, print the `name`, `length` and `ends` of each edge in `part.edges`. Only a round edge has a `center` and a `radius`. For a straight one they are `None`.
- If two edges lie between the same two faces, each says which piece of a face it is at: `slab/top & hub/o1[near slab/top[near slab/l4]]`, for a round hub that cuts the top of the slab in two. If they touch all the same things, each says where it starts and ends, and which way it goes: `bar/o1 & bar/top[from cut/l1, to cut/l5, along y]`. Never put such a name together yourself. Take it from `part.edges`, by where the edge is. One that ends in `(1 of 2)` can't be used.
- They stay the same when sizes change. An id stays after a rename. Only when you and the person both added something with the same id does `save()` give yours a new one, and a warning says so. Then look it up again.
- Give steps and parts names that say what they are for, such as "Screw holes". A step without one is named after its tool, as in the app: "Extrude 1" or "Revolve 1", also if it cuts. Leave the person's names alone.
- When a name is lost, the error or problem lists what there is instead. Take one only if it is clear from a picture that it is what was meant. Otherwise ask.

## Look before you say it is done

- `model.problems` has to be empty, unless a problem was there before you. Then say so.
- Look at `model.problems` before you measure. A part with a problem can't be measured, and a picture needs every part in it to be right. Both raise `BuildError`.
- Measure what was asked for: `part.size`, `part.volume`, `part.face(name).radius`, `part.edge(name).center`, `ecad.distance(a, b)`. Compare each with the number in the request. `size` is that of the part as drawn, also once a joint has turned it. Centers and distances go by where it is now.
- `model.picture("p.png", "front")` looks from "corner", "front", "back", "left", "right", "top" or "bottom". `cut={"y": 20}` cuts it open there, for what is inside. `close_up=part.face(name), across=20` shows 20 mm around it.
- The person can save cameras: views with a name, in `model.cameras`. `model.picture("p.png", camera="Front")` shows what one sees, with perspective. `model.add_camera("Hinge", at=(90, -120, 70), look_at=(20, 15, 5))` adds one that they can click in the Cameras panel.
- If a size you were asked for can't be made, such as a fillet that is too big, the problem says what works. Use that only if it makes no real difference, and say so.
- If sizes are variables, try each a bit smaller and bigger. `model.problems` and `model.overlaps()` have to stay empty. Set them back before you save.

## Exporting

`model.export("hinge.glb")` saves every part for other programs. How the name ends says what it is:

- `.step`: exact solids, for FEA and other CAD programs.
- `.glb`: triangles with names, colors, materials, UV maps and hinges, for Blender and Godot.
- `.3mf`: triangles with names, colors and materials, in mm. For programs that take 3MF.
- `.stl`: only triangles.
- `.svg` and `.dxf`: the outline of one sketch or one flat face in its real size, for laser cutters, craft cutters and CNC routers. Pass that instead of parts: `model.export("lid.svg", lid.face("lid/top"))` or `model.export("lid.dxf", sketch)`. Construction lines are left out. Tell the person `model.exported_size`, in mm, so they can compare it with what the cutter's program shows.

`model.export("arm.stl", [arm])` takes only those parts. It replaces a file that is there. Save the `.ecad.json` as well, as only that keeps the steps and variables.

## Saving, and clashes

- What the person changed while your script ran stays. It is in your model after `save()`, and a warning says what it was. Read it, then check `model.problems` and the sizes again, as both changes together may not fit.
- If you both changed the same thing, `save()` raises `ConflictError` with both values, and saves nothing at all. Tell the person both values, and ask which one. Then run the same script with their choice, by the key in the message: `model.save(by="Claude", choose={"variables/height/value": "theirs"})`. "theirs" is what is in the file, and "ours" is yours. The rest of your changes go in either way. What you measured before was with your value, so look and measure again after.
- Without `choose`, the same script only asks again. **Don't get around that** with another name in `by`, or by saving something else first: then your value replaces theirs without a word.
- If nobody can answer, choose "theirs" and say what you would have set.
- The history also keeps what you tried to save, marked "not used". It was never in the file.

## Errors and warnings

- An error says what is wrong and what to do, and the model is as it was before that call. Do what it says before you try something else.
- A problem in `model.problems` says where, what and what to do. Fix the first one first: the others often only wait for it.
- Read the warnings a script prints. One can say that a variable has a name that looks like a slip, or that someone changed the file.

What agents get wrong most:

| Wrong | Right |
| --- | --- |
| `part.fillet("slab/top", 2)`, a face | a list of its edges |
| `circle(5)` for a radius of 5 | `circle(10)`, the diameter |
| `model.variables["width"] = 90` | `model.set_variable("width", 90)` |
| `add_plane(..., angle=15)` to lean it | `toward_x=15` or `toward_y=15` |
| `revolve(sketch, "Y")` for a sketch on XZ | `"Z"` or `"X"`: the axes of the document |
| `sketch.dimension(line, 80)` | `sketch.dimension(line, value=80)` |
| `ecad.distance(slab.top, rim.bottom)`, two names | `ecad.distance(box.face(slab.top), lid.face(rim.bottom))` |

Use the API rather than writing the JSON yourself. It checks each step, and keeps ids and names right.

## More examples

In [examples/scripts](https://github.com/kdaquila/everydaycad/tree/main/examples/scripts): `bracket.py` (a bent plate from a path with constraints, slots, a chamfer), `knob.py` (a turned part), `four_bar.py` (four parts on hinges), `scissors.py` (four copies of one part on hinges), `hammer.py` (layers with curves that follow the variables, glued together and swinging on a pin), `vent_cover.py` (a grid of vents, and holes and bolts in a ring) and `change_a_file.py` (a clash with the person).
