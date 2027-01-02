# File format

An EverydayCAD file ends in `.ecad.json`. It is plain JSON that the app, the Python API, you and an AI agent can all edit. It holds what you decided, never the shapes worked out from it.

The full list of fields is in the [JSON Schema](../schema/ecad.schema.json). There are complete files in [examples](../examples/).

```json
{
  "version": 2,
  "needs": "0.2",
  "variables": [
    { "name": "width", "value": 60 }
  ],
  "documents": [
    {
      "id": "coaster",
      "name": "Coaster",
      "parts": [
        { "id": "disc", "name": "Disc", "material": "plain" }
      ],
      "steps": [
        {
          "id": "outline",
          "name": "Outline",
          "kind": "sketch",
          "on": "XY",
          "points": [
            { "id": "p1", "at": [0, 0] }
          ],
          "shapes": [
            { "id": "o1", "kind": "circle", "center": "p1", "radius": 30 }
          ],
          "constraints": [
            { "id": "c1", "kind": "coincident", "items": ["p1", "origin"] }
          ],
          "dimensions": [
            { "id": "d1", "kind": "diameter", "items": ["o1"], "value": "width" }
          ]
        },
        {
          "id": "disc",
          "name": "Disc",
          "kind": "extrude",
          "description": "Thin enough to stack.",
          "part": "disc",
          "operation": "new",
          "sketch": "outline",
          "extent": { "kind": "distance", "distance": 4 }
        }
      ],
      "joints": []
    }
  ]
}
```

- **`version`** is 2 since release 0.2. Files of version 1 open as always, and the next save makes them version 2. What changed is that a part had a `color` before, see [materials](#materials).
- **`needs`** is the oldest release that can open the file. As release 0.1 only knows version 1, that is `"needs": "0.2"` or newer. EverydayCAD works it out from what is in the file each time it saves one. An older release then says to update. If you write a file by hand, you can leave it out.
- **Sizes** are in millimetres and angles in degrees. Each is a number, or a formula in text.
  - A length in a formula can have a unit: `"2 in"` or `"width + 2 mm"`. Inches can be fractions, as `"3/4 in"` and `"1 1/2 in"`. Those need release 0.2. A plain number in a formula is in mm, whatever `unit` says.
- **`unit`** is what the app shows sizes in, and what a plain number is that someone types there: `"mm"` or `"in"`. A file without it is in mm. It changes nothing in the file: every number stays in millimetres. So whoever types 2 in the app in a file with `"unit": "in"` gets `"2 in"`.
- **Ids never change**, even when the name does. No two parts in the file share an id, and the same goes for documents, steps, joints and cameras. A part and the step that makes it can. Ids inside a sketch are unique in that sketch.
- **Faces and edges** are named after the step that made them, such as `disc/top`.
  - An extrude's `top` is the end on the side its sketch faces, even when it goes the opposite way. The other end is `bottom`, and each side is named after the line, arc, circle or curve that made it, such as `plate/l1`. If that made several sides, each says what it touches, like a piece of a face that was split.
  - A revolve's `start` is the end where its sketch is, and `end` the other one. If it turns both ways, `start` is the one behind the sketch. After a full turn there is neither. Its sides are named as in an extrude. A line that lies on the axis makes no side.
    - A line, arc or curve that crosses the axis makes a side on each side of it. Those say which end of the line they have: `knob/l1(start)` and `knob/l1(end)`, or `knob/l1(middle)` between two crossings. That doesn't depend on the angle, or on which way the axis points.
    - A whole circle has no ends. Its halves go by where they are in the sketch: `ball/o1(left)` and `ball/o1(right)`, or `ball/o1(above)` and `ball/o1(below)` if the axis is more than 40 degrees away from upright.
    - The flat ends of what crosses the axis say it in the same way as a circle: `knob/start(left)` and `knob/end(right)`.
    - If a line no longer crosses the axis, it has only one side. Then `knob/l1(start)` and `knob/l1(end)` both mean that one, so what goes by them stays there.
    - `knob/l1` on its own fits both. It only finds something where the two are one face, as at 180 degrees if both sides are alike. Lines that don't cross the axis keep their plain names.
    - Below 180 degrees, an edge or face that was one all the way round is two, and what goes by it stays on one of them.
  - A sweep's `start` is the end where its sketch is, and `end` the other one. A closed path has neither. Its sides say which line of the outline made them, and along which piece of the path: `pipe/l1(s1)`. A rounded turn has both pieces, as in `pipe/l1(s1-s2)`. Along a helix it is just `coil/l1`, for all four faces of every turn, so no later step can use one of those. The ends and the edges along it can be used.
  - A loft's sides say which line of which outline they are at, and which outline they go to: `vase/l1(s1-s2)`. If it is smooth, a side goes through all of them, and is `vase/l1(s1)`. An edge that starts at a corner is named after that in the same way, as in `vase/p1(s1-s2)`. Turning smooth on keeps the names of the sides, and turning it off gives them others. The flat ends are `vase/end(s1)` and `vase/end(s3)`, after the outlines there.
  - An imported part's faces are named after what they are and where: `motor/flat z 4`. See [imports](#imports).
  - A piece of a face that was split says what it touches, such as `plate/top[near plate/l4]`.
  - An edge is named after the two faces that meet there, such as `plate/l1 & plate/top`. An edge between two sides of the same extrude or revolve is named after the sketch point it starts from, such as `plate/p2`, and keeps that name when other steps change the faces beside it. Where two lines cross without a point, it goes by the two sides: `plate/l1 & plate/o1`.
  - If an edge is cut in two, each piece says what it touches: `plate/l1 & plate/top[near plate/l2]`. What a name says can come to fit another piece of the same line, if the first one is cut away.
  - What it touches can be one piece of a face, and then says so in the same way. A round housing that is as wide as its plate cuts the top in two, and meets both halves. The edge at the half with side l4 is `plate/top & housing/o1[near plate/top[near plate/l4]]`, and the other one has `plate/l2` there.
    - If the piece is of a face that the edge lies on, as here, it has to lie on that very piece. Touching it at one end isn't enough.
    - Only one piece deep: `[near a[near b]]`, and never a third one inside.
    - When the housing gets so small, or moves so far to one side, that the halves become one, so do the edges, and both names fit that one.
    - Between two housings, the piece is only known by the other one: `[near plate/top[near post/o1]]` is the edge that faces the post. If one change moves the post to the other side of the housing, that is the other edge, and nothing is flagged.
  - Some edges touch all the same things, such as the curved edges at the two ends of a blade, which is a round bar with both sides cut flat. Those say where they start and end, and which way they go: `bar/o1 & bar/top[from cut/l1, to cut/l5, along y]`. That needs release 0.2. To read or write one by hand:
    - Look at the part from outside, and follow the edge so that **the first face of the name is on its left**. Here that is `bar/o1`. With the two faces the other way round, `from` and `to` change places as well, and so do the signs behind `along`.
    - `from` and `to` are faces that it touches only at its start and only at its end.
    - `along` is the direction from its start straight to its end, by the axes of the document. It is `x`, `y` or `z`, with a minus for the other way, or halfway between two or three of them, as in `along x and -y`: whichever is closest.
    - All of it has to be true. The direction can be up to 60 degrees off, so sizes can change, and the part can be turned by 30 degrees. If a sketch is turned over, the ends change places and the direction doesn't, so the name is refused. Only if it is turned over and also by more than 90 degrees, all in one change, does the name mean the other edge.
    - On every copy, also a mirrored one, left and `along` are as on the original. So only the names of the faces change: `row/2(bar/o1) & row/2(bar/top)[from row/2(cut/l1), to row/2(cut/l5), along y]`. An edge where a copy meets the rest goes by the copy, and one between two copies has no such name.
    - Only edges with a round or curved face beside them have such a name, and only if nothing else tells them apart.
  - Edges that nothing tells apart are only counted, as in `(1 of 2)`, and can't be used.
  - A step whose name no longer fits exactly one face is a problem to fix, and isn't built. It never moves to another face by itself.
- **A line, arc, circle or curve can have a name** too, such as `"name": "felt seat"`, and the side it makes shares it. Going by names is only for looking things up: the file itself always uses the id.
  - So `plate/l1` stays right when the name changes, and `"on": "plate/felt seat"` is a problem that says to write `plate/l1`.
  - Two lines can share a name. Using that name to put a sketch on a side, or in the file, is refused, and the error says which ids have it.
  - A name can't be `top`, `bottom`, `start` or `end`. The last two are fine in a file that has them already, as long as no revolve or sweep uses that sketch. It can't look like an id (`seat2`; use `seat 2`) either, or have `/`, `&`, `,`, `[` or `]` in it.
- **A curve's handles** are measured from their own points: `start_handle` from `start`, and `end_handle` from `end`. One that is left out has no length, unless its point is `automatic`. Then it is worked out, and follows when things move:
  - It is a third as long as the distance to the curve's other end.
  - Between two curves, the one towards the next point goes along the direction to that point minus the direction to the previous one, each with length 1. The other one goes the opposite way. Beside a straight line or an arc, it carries on in line with that.
  - If the point isn't shared by exactly two lines, it has no length. Construction lines and other lines don't count for each other.
- **A conic curve** (`"kind": "conic"`) is part of an ellipse, parabola or hyperbola from `start` to `end`. It leaves both of them towards its `corner`, which is a point like any other. `rho` says how far it goes: its top is that part of the way from halfway between the ends to the corner. Less than 0.5 is an ellipse, 0.5 a parabola and more a hyperbola. It can be a formula, such as `"rho": "full"`. A version from before that doesn't open a file that has one. Nothing solves it: it is only what the file says.
  - With the corner on the straight line between the ends, it is a line. In line with them but beyond one, it would fold back, which is a problem.
  - Two of them can mirror each other, as curves can. Then the second one gets the `rho` of the first.
- **Things can be held to a curve or conic.** A `coincident` constraint with a point and a curve keeps the point on it, never past its ends. A `tangent` one lets a line, circle or arc touch it: at the end they share, or else somewhere along it. Two conics can be `tangent` at an end that they share. The file doesn't say where along the curve it is, as that is always the nearest place. A version from before this opens the file, but calls the constraint a problem. Curves and conics have no dimensions of their own.
- **Shapes that meet share a point.** Then nothing has to hold them together. Two points in the same spot with a `coincident` constraint between them work as well. Files that have those stay as they are until someone selects both with a box and uses Coincident on them again, or `join` in Python. An edge that comes from such a spot goes by the point that is listed first.
- **Shapes with the same `drawing` are held as one piece**, such as `"drawing": "gasket"` on every line of a drawing that was [imported](#lines-from-dxf-and-svg). They keep their shape, their size and their places beside each other, so the whole piece only moves and turns. The solver never turns it by itself.
  - Any of it can be used: its points and shapes in constraints and dimensions, and its areas in steps. A dimension between two places in it has to be true already, or the sketch has a problem.
  - Take `drawing` off a shape to let go of it. The rest stays one piece. A version from before this doesn't open a file that has it.
- **A curve can be the mirror image of another one**, with a `symmetric` constraint that has both. It holds the ends. The engine also gives the second curve the handles of the first, and its ends the same types. Both are in the file, but what the second one has there doesn't count. A version from before this opens the file, but calls the constraint a problem.
- **A `description`** can go on variables, parts, steps and joints, also on relationships and rigid groups. It is text for people, and can have several lines. It changes nothing that is built. Names in it are only words, so renaming a variable or a part leaves it as it is.
- **Every part has a `material`**, which alone decides how it looks. It changes no shape. See [materials](#materials).
  - The light in the view isn't in the file.
- **A sketch can be in no part**, which is one without `part`. While only one part uses it, the app and Python treat it as that part's own: it is listed there, and goes along when the part is hidden or deleted. That is worked out from the steps, so nobody has to write it in the file.
- **A part can be somewhere else than where it was drawn.** `place` says where: `"place": { "moved": [40, 0, 0], "turned": { "angle": 90, "around": [0, 0, 1] } }`. It is only there for such parts, and either half can be left out.
  - First the part is turned around a line through 0, 0, 0 of the document, and then moved. `angle` is in degrees. `around` is the direction of that line. When it points at you, the part turns counter-clockwise.
  - These are always plain numbers, never formulas.
  - Steps always build the part where it was drawn. So its place changes no shape and no name, and nothing is built again. Sketches, and extrudes that go up to a face, also use every part as it was drawn.
  - All that looks at the finished model uses the place: the view, measuring, overlaps, cuts, pictures and exports.
  - When two versions are combined, the whole place is one value. If joints hold parts together, and each version moved some of them, all those places are one choice.
  - A version from before places can't open a file that has one. Other files stay as they were.
- **An extrude can go both ways** from its sketch. `distance` is how far it goes forward, and `back` how far the other way: `{ "kind": "distance", "distance": 5, "back": 5 }`.
- **An extrude can stop at something** instead of after a distance: `{ "kind": "face", "face": "lid/bottom" }` goes up to a face that an earlier step made, of any part, and `{ "kind": "next" }` up to whatever comes next. `{ "kind": "all" }` goes through everything, which only a cut can.
  - A flat face stops it as if it went on for ever, and a round one as a whole cylinder. Any other face has to be in the way of all of it.
  - For `next`, a new part stops at the other parts, an add at its own part, and a cut goes through the first wall it meets.
  - Its end is still its `top`, or its `bottom` when it goes the opposite way, whatever shape stopped it. If the face is lost, the step is a problem at `extent/face`, and isn't built.
- **An extrude can get narrower or wider on the way**, whatever its outline is.
  - `taper` is how many degrees its sides lean. More than 0 makes it narrower on the way from the sketch, and less than 0 wider, up to 89 either way. If it goes both ways, that is so on both sides.
  - `end_size` is how big the outline is where it ends, in percent of the sketch, from 1 to 1000: `"end_size": 90`, or a formula such as `"ratio * 100"`. All of it scales in proportion, with the holes in it, so an ellipse stays an ellipse. An extrude has this or a `taper`, but not both.
    - `about` is the point of its sketch that stays where it is, such as `"about": "base/p1"`. Left out, each area scales about its own middle: the center of gravity of its outline, without the holes.
    - Going both ways, both ends have that size. Up to something, it has it at the farthest place of its end, and through all, where it comes out of the part. With `widths`, it scales after the last of them, from 100% on.
  - `widths` are pieces with another width, one after another from the sketch. After them it goes on with the outline as it is drawn, and any `taper` or `end_size` of the extrude starts there. They are only on the side it goes to, not on the one of `back`. A counterbore is `"widths": [{ "id": "w1", "depth": 6, "diameter": 11 }]`, and a countersink `"widths": [{ "id": "w1", "diameter": 12.6, "taper": 45 }]`.
  - `out` is how far the outline moves out, the same on every side. Less than 0 moves it in. Corners stay corners. Where one opens, both sides go on straight until they meet. The straight bit that a curve or an arc then goes on with is a flat face of its own, `plate/tip(c1)`, and the rest is still `plate/c1`. Holes in the outline do the opposite, so more always means a bigger area. For circles without a hole in them, `diameter` can say it instead. With neither, the piece starts as wide as the outline.
  - `depth` is how deep that piece is by itself. It can be left out if the piece has a `taper` that gets it to the next width. The width is the one at the end nearest to the sketch.
  - Sides and corners on a width have its id in brackets: `hole/o1(w1)`, `plate/p2(w1)`. The flat ring where a width ends is `hole/ledge(w1)`. If a taper, an end size or widths make the way back from the sketch different, `(back)` stands there: `plate/l1(back)`, `plate/ledge(back)`. A flat bit has all of that inside: `plate/tip(c1(w1))`. Only ids work with these, not the names you gave to lines. A width keeps its id when others come and go, and one that a name still mentions isn't used again.
  - An outline that closes up, loses a line or runs into itself on the way is a problem at the field that does it, such as `widths/w1/out`, with how far it can go. So are widths that are deeper together than the whole. The step isn't built then.
  - A version from before tapers, widths and end sizes can't open a file that has one of them. Other files stay as they were.
- **A fillet rounds edges and a chamfer bevels them**, inside corners as well as outside ones. Each has `groups`, one for every size: `{ "id": "soft", "name": "Soft edges", "kind": "fillet", "part": "plate", "groups": [{ "edges": ["plate/p1", "plate/p2"], "radius": 5 }, { "edges": ["plate/l1 & plate/top"], "radius": "edge / 2" }] }`. A chamfer has a `distance` instead of a `radius`, the same on both sides.
  - An edge that runs on smoothly into others takes those along, all the way. They aren't in `edges`. Two sizes in one such row is a problem.
  - The new faces are named after what was there: `soft/side(plate/p1)`, `soft/side(plate/l1+plate/top)` for an edge between two faces, with the older face first, and `soft/corner(plate/l1+plate/l2+plate/top)` where rounded edges meet in a corner. Inside the brackets, only ids work, not the names you gave to lines.
  - The faces beside them keep their names, and so do the edges that are left. The edge that was rounded is gone, and a step that uses it later is a problem.
  - If an edge can't be done, the whole step is a problem at that edge or its size, and isn't built. The part stays as it was before the step.
- **A shell hollows out a part and leaves walls**: `{ "id": "hollow", "name": "Hollow", "kind": "shell", "part": "plate", "thickness": "wall", "open": ["plate/top"], "walls": [{ "faces": ["plate/bottom"], "thickness": 3 }] }`. The faces in `open` are taken away, and without any it is hollow and closed. `walls` has the faces with another thickness. With `"outward": true`, the walls go around the part, and the part as it was is the hollow.
  - The other side of a wall is named after its face: `hollow/inside(plate/l1)`, or `hollow/outside(plate/l1)` if it is outward. An upright edge between two of those is `hollow/inside(plate/p1)`. The faces that were there keep their names, and what is left of an open one, the rim, does too. Where outward walls go around a corner as an arc, the arc is named like a fillet: `hollow/side(plate/p1)`. They are sharp wherever that works, and arcs if it doesn't. That goes for all corners of the part together, so a change in one place can turn the others, and a step that uses such an edge then needs another one.
  - Each face moves by its own thickness until it meets the next one. So near a blunt corner, a thick wall can end where the thinner one beside it goes on.
  - Faces that run on smoothly into each other need the same thickness, and are open together or not at all.
  - If a wall doesn't fit, the whole step is a problem at that thickness, and isn't built.
  - A version from before shells can't open a file that has one.
- **A thread marks a round face as threaded**: `{ "id": "thread-1", "name": "Thread 1", "kind": "thread", "part": "bolt", "face": "shaft/o1", "size": "M6" }`. The shape stays the plain cylinder that it was, also in STEP, STL and 3MF files. Only the way it is drawn changes.
  - It has a `size` or a `pitch`, and never both. The sizes are the common metric ones from `M1.6` to `M30`, each with its usual pitch. The size has to fit the face: a rod is about as wide as the thread, and a hole is anything from the drill for it to its full width. The numbers are in `engine/src/everydaycad/threads.json`. `pitch` is how far one turn goes, and can be a formula.
  - `reach` is there if only part of the face is threaded: `{ "face": "shaft/bottom", "distance": 18 }`. The face is the one where the thread starts, and it touches an end of the round face.
  - `"left_handed": true` turns it the other way.
  - Arrays, mirrors and combines take threads along (but a threaded rod cuts a plain hole), whether the thread comes before or after them in the list. So do copies of the whole part. On the other side of a mirror, a right-handed thread is left-handed.
  - A face can have one thread. If the face is gone, or something split it before this step, that is a problem at `face`. What a later step leaves of the face keeps the thread.
  - A version from before threads can't open a file that has one.
- **A combine uses whole parts on another one**: `{ "id": "combine-1", "name": "Combine 1", "kind": "combine", "part": "base", "operation": "join", "others": [{ "part": "peg", "place": { "moved": [10, 0, 5] } }] }`. A `join` makes them one, a `cut` takes the others out of `part`, and an `intersect` keeps only what is in all of them.
  - `place` is where the other part is, seen from `part` as it was drawn. It is written down when they are combined, and doesn't follow when a part or a joint moves later. Left out, both are where they were drawn.
  - **The others are used up.** They stay in the file with their steps, but have no solid, and are wherever `part` has them. Joints that need them are off, and rigid groups go on without them. If one of them was grounded, `part` is instead, unless it has `"grounded": false`. All of it is back when the step is gone. What takes the step out has to write down where the parts are then, as the app and Python do.
  - With `"keep": true`, they stay parts of their own too, and nothing is off.
  - A part can be used up only once, and no step after that can build on it. Build on `part` instead.
  - Faces keep their names, such as `peg/top`. With `keep` there are two of each, so those on `part` are `combine-1/from(peg/top)`. Whoever changes `keep` has to change those names as well, in later steps and joints, as the app and Python do.
  - `"keep_lines": true` keeps the lines where a join meets the part, between flush faces.
  - If nothing would be left, nothing would change, or a join doesn't touch, it is a problem at that part, such as `others/item 1/part`, and the step isn't built.
  - A version from before combines can't open a file that has one. Other files stay as they were.
- **A revolve turns areas of a sketch around an axis**, and adds, cuts or makes a part, as an extrude does: `"kind": "revolve"` with `"axis": "pulley-side/l9"`.
  - `axis` is anything straight or round that a step can go by: a line of a sketch, an edge, an axis step (`hinge/axis`), or `X`, `Y` or `Z`. All of them are under `StraightName` in the schema. It has to lie in the plane of the sketch. The areas can touch it. The sketch's own `x-axis` and `y-axis` are only for its constraints and dimensions, so draw a construction line along one instead.
  - `extent` is `{ "kind": "full" }`, or `{ "kind": "angle", "angle": 90 }` with at least 0.001 and less than 360 degrees. With `"both_ways": true`, half of that goes each way.
  - It turns by the right-hand rule around the way the axis points, and `"reverse": true` turns it the opposite way.
  - An area can also go across the axis, for turns up to 180 degrees. It is split there by itself, and the sketch stays as it is. Each side of the axis sweeps its own side, and they don't have to be alike. So a full cross section makes the whole solid at 180 degrees, the same as half of it at 360. Below that, the two pieces only meet along the axis. Over 180 degrees they would run into each other, so that is a problem at `axis`. A version from before this refuses any area that crosses the axis.
  - If the axis is lost, isn't in the plane or is crossed in a longer turn, the step is a problem at `axis`. If an area is lost, it is one at `areas`. Then it isn't built.
  - At exactly 180 degrees, areas that touch the axis leave `start` and `end` in one flat face, which has both names.
  - A version from before revolves can't open a file that has one. Other files stay as they were.
- **A sweep runs areas of a sketch along a path**, and adds, cuts or makes a part, as an extrude does: `"kind": "sweep"` with a `path`, which is one of two kinds.
  - `{ "kind": "along", "items": [{ "id": "s1", "on": "route/l1" }, …] }` goes along lines, arcs, circles and curves of sketches, and edges. They have to meet end to end, but can be in any order. The ids of the pieces are in the names of the faces, so they never change, and one that was taken out isn't used again while a name mentions it. With `"corners": "round"`, sharp turns go round the outside. Otherwise they are cut at an angle.
  - The sketch has to be square to the path at one of its ends, or anywhere on a closed one. Areas can be beside the path.
  - `{ "kind": "helix", "axis": "Z", "pitch": 5, "turns": 8 }` goes around an axis, which is found and has to lie as for a revolve. It has either `turns` or a `height`. `"left_handed": true` turns it the other way, and `"reverse": true` lets it go against the way the axis points.
  - A piece that is lost, bends too tightly or is too short for the turns beside it is a problem at `path/items/s1`, and an axis at `path/axis`. Then the step isn't built. Neither is a sweep that would run into itself.
  - A version from before sweeps can't open a file that has one. Other files stay as they were.
- **A loft goes from one outline to the next**, and adds, cuts or makes a part, as an extrude does: `"kind": "loft"` with 2 to 50 `sections`, in order.
  - `{ "id": "s1", "kind": "outline", "sketch": "foot" }` is an outline. It takes all of the sketch, or the area in `areas`. Each sketch can be in a loft once. The first and the last section can be a point: `{ "id": "s3", "kind": "point", "at": { "kind": "point", "on": "tip" } }`.
  - The ids of the sections are in the names of the faces, so they never change, also in another order. One that was taken out isn't used again while a name mentions it.
  - `"smooth": true` makes one smooth surface through all of them. Without it, it goes straight from each to the next.
  - `matches` says which places meet. The rest is worked out. `{ "id": "m1", "places": [{ "section": "s1", "item": "p1" }, { "section": "s2", "item": "o1", "along": 0.25 }] }` has a point of one outline, and a place on the circle of the next. `along` goes from 0 to 1 by length, from the start of a line, and from the right of a circle. A match between outlines that aren't neighbors now does nothing.
  - All outlines need as many holes, and none if it ends in a point. An outline that is lost or doesn't fit is a problem at `sections/s1`, its area at `sections/s1/areas`, a point at `sections/s3/at/on`, and a match at `matches/m1`. Then the step isn't built. Neither is a loft that would run through itself.
  - A version from before lofts can't open a file that has one. Other files stay as they were.
  - A cylinder or cone has no edge where it curves out of sight, but a sketch beside it can use the line that is there. It is named after the face and the side it is on: `head/o1[side x]`. It only goes in constraints and dimensions of a sketch, also a `projected` one, and needs release 0.2. To write one by hand:
    - After `side` comes the way from the axis of the face to the line, by the axes of the document, in the same words as `along` above. A round face seen from beside it has two such lines, and those are opposite: `[side x]` and `[side -x]`. The side can be up to 60 degrees off.
    - It means the side that is toward x, and not a spot on the part. If the part is turned, it is another line of the surface, which is on that side by then.
    - It is as long as the face. If a slot or a hole cuts it in pieces, all of them have this name. A constraint or dimension goes by the line that they are on, and `projected` refuses them.
    - It is a problem if the sketch looks along the axis, if that side is cut away, or if the words fit both sides or none. Balls, rings and other curved faces have no side lines.
  - A whole circle or ellipse that a sketch sees at a slant is an ellipse there, and a conic can only be less than half of one. So it is projected as four conics, and each has a `projected` constraint with a name of its own: `peg/o1 & peg/top[quarter x and z]`, or `ring/o1[quarter x and y]` for a circle of an earlier sketch. Such a name only goes in `projected`, and needs release 0.2. To write them by hand:
    - The four meet where the ellipse is longest and shortest. After `quarter` comes the way from the middle to that quarter, halfway between those two axes, by the axes of the document and in the same words as `along` above.
    - A name is for the quarter that is nearest to what it says, and all that a sketch has of one circle decide together. If they could about as well be for others, all of them are a problem. If two come to the same quarter, one of them is.
    - It is also a problem if the circle comes to lie flat in the sketch or to stand straight up from it, or if something is cut out of its edge.
- **Shapes never join because they touch or line up**, only when a step adds one to a part. Flush faces then become one. With `"keep_lines": true` on that step, they stay apart, with a line where the new shape meets the part. Where the two overlap, the face counts as the part's. A line lasts while it keeps two faces apart: a later step without `keep_lines` that lies flush with both sides, past the line's end, makes them one.
- **Dimensions** are never negative. A horizontal or vertical one keeps its two points on the sides where they are drawn.
  - `label` is where the label was put, from the middle of what it measures. It only says how to draw it, so moving one never rebuilds anything.
  - An angle is more than 0 and less than 360 degrees. It goes counter-clockwise from the first line to the second. `"reverse": true` takes the second line the other way round, which gives the angle beside it.
  - A distance to a line outside the sketch has a `side`: `{ "id": "d3", "kind": "distance", "items": ["p2", "plate/l2 & plate/top"], "value": 2, "side": "x" }`. That is the way from the line to what is in the sketch, by the axes of the document, in the same words as `along` in the name of an edge. Here p2 is 2 mm past the edge, toward x. It stays so when the plate grows past the place where p2 was drawn, and also if the sketch looks from behind. That needs release 0.2.
    - It goes with `distance` and `diameter`, to anything outside that is a line there: a straight edge, a side line, a rim, a face, a plane, an axis, or a line of another sketch.
    - `horizontal` and `vertical` have one too, to a point outside or the middle of something round there. A plain `distance` to a point has none, as what it holds can be anywhere around that point. So if the point can move past what you draw, use a horizontal or vertical one.
    - Nothing within the sketch has one, and neither has a distance to its origin or axes. Those go by where the sketch is drawn. A distance of 0 has none. If a variable makes it more than 0 later, it gets one at the next change of its sketch.
    - If the sketch can't be solved on that side, that is a problem. It never goes to the other one. It is one as well if the edge has turned so far that it runs along the way that `side` says, to within 6 degrees.
    - To put it on the other side by hand, change `side`. Where the points are drawn doesn't matter then.
    - Without it, the side is where the sketch is drawn, as in older files. The app and Python add it once the dimension or its sketch is changed, and not when a file is only opened.
  - A `diameter` between something and a line is twice the distance, as if it went all the way around that line. The line comes last.
- **A constraint or dimension can go outside its sketch**, to an edge that an earlier step made, or a face that stands straight up from the sketch: `{ "id": "c5", "kind": "tangent", "items": ["o1", "plate/l4 & plate/top"] }`. It is seen straight onto the sketch, and it never moves. If it can't be found, that is a problem, and the shapes stay where they are.
  - A `tangent` to something outside has a `side` too, in the same words as a distance: `{ "id": "c5", "kind": "tangent", "items": ["o1", "plate/l2 & plate/top"], "side": "x" }`. So o1 stays past the edge, toward x, when the plate grows. That needs release 0.2.
    - From a line outside, it is the way to the center of a circle or arc, or the way that a curve or conic bends away from it. From something round outside, it is the way from its center to the line, to the place where a curve or conic touches it, or to the center of the other circle or arc.
    - Between two circles or arcs there is `touches` as well, about the one in the sketch: `"outside"` if they are side by side, `"inside"` if it lies in the one outside, and `"around"` if it goes around that. Two of the same size on one center have neither.
    - If the sketch can't be solved that way, that is a problem, and nothing jumps over.
    - Next to the side of something round there can be `toward`, such as `[0.9801, 0.1987, 0]`: the exact way, where the side only says `"x"`. If two answers are both on that side, the one nearest to it counts. More than 90 degrees from there is a problem. It is ignored if the side says something else, so you can leave it out, or change the side by hand.
    - Without them, it goes by where the sketch is drawn, as in older files. The app and Python add them when the sketch is changed, and write them again when you roll something along a circle yourself.
    - A tangent within the sketch has neither. Neither has one to a shape that was projected, such as the four conics of a tilted circle, as that is in the sketch.
  - It can be a point, line, circle or arc of an earlier sketch too, by the same names as in the path of a sweep: `"items": ["l1", "round-top/o1"]`, or `round-top/p1` for a point. Construction lines count as well. A line has to run along the sketch or go through it, and a circle or an arc has to lie flat in it, as with edges.
  - A circle or arc that stands straight up from the sketch, such as the rim of a cylinder seen from beside it, is a line there. A whole circle is as long as its diameter. That goes for edges and for other sketches.
  - A corner of a part is a point: `"items": ["p2", "plate/l1 & plate/l2 & plate/top"]`. Its name has all the faces that meet there. Where only two do, that is the name of the edge between them, so it means the edge. An edge that goes through the sketch is a point as well, and its name lasts longer than that of the corner at its end.
  - So can planes, axes, points and coordinate systems that a step made, by the same names as everywhere: `wall/plane`, `beam/axis`, `tip/point` and `frame/ucs`.
    - A plane that stands straight up from the sketch is a line. If it leans or lies flat, that is a problem.
    - An axis is a line if it runs along the sketch, and otherwise the point where it goes through.
    - A point is a point, seen straight onto the sketch. A coordinate system is only its 0, 0, 0. For one of its directions, make an axis there.
    - These lines have no ends, like the sketch's own axes. So nothing can be as long as one, it has no middle, and it can't be `projected`.
  - Corners, planes, axes, points and coordinate systems need release 0.2.
  - All of these have to come before the sketch in the steps, so that nothing goes round in a circle.
  - A version from before this can't open a file that has one. Other files stay as they were.
- **A sketch can have a picture behind it** to draw over, which is never part of a solid: `"picture": { "file": "side-view-3f9a1c2b.png", "at": [0, 0], "size": [120, 80], "turn": 5, "fade": 0.5 }`.
  - The picture itself is in a folder called `pictures` beside the file, so take that along when you move or send the file. `file` is only its name there. A path that leads anywhere else is refused.
  - `at` is its middle, and `size` how wide and high it is in mm. These are numbers and not formulas. `fade` is from 0, when nothing shows through it, to 1.
  - It is a PNG, JPEG or WebP, of 20 MB and 100 million pixels at most. The end of its name comes from what is in it, so another picture never has the same name.
  - One that is missing is no problem: the file opens and builds as always. Nothing deletes pictures, as older versions of the file may need them. You can delete those that you don't need yourself.
- **An edge can be projected into a sketch**, as a shape with a `projected` constraint: `{ "id": "c6", "kind": "projected", "items": ["l5", "plate/l4 & plate/top"] }`. The shape comes first, then the edge. A line, circle, arc, curve or conic of an earlier sketch works in place of the edge: `["l5", "round-top/o1"]`. A point doesn't.
  - The shape is all of the edge, ends included, as seen straight onto the sketch, and it follows the edge. A straight edge is a line, a round one that lies flat a circle or an arc, and one along a curve of a sketch a curve. One along a conic is a conic, and so is any edge that looks like less than half of an ellipse from there, such as an arc that leans. A whole circle or ellipse that leans is four conics, with names as above: `peg/o1 & peg/top[quarter x and z]`. No other edges can be projected.
  - Handles of a projected curve and the `rho` of a projected conic are in the file, but the ones that count come from the edge. A line, curve or conic keeps the direction it is drawn in.
  - An edge that is gone, or has become another kind, is a problem at the constraint. The shape stays where it is. Without the constraint, it is a shape by itself.
  - A version from before this can't open a file that has one. Files without them stay as they were.
- **It can also use the sketch's axes**, called `x-axis` and `y-axis`: `{ "id": "d4", "kind": "angle", "items": ["x-axis", "l1"], "value": 15 }`. They are lines through 0, 0 along the sketch's x and y. They never move, and point the way that x and y grow, which matters for angles.
  - They have no ends. So nothing can be as long as one, and there is no middle to put a point on. Two things that can't move, such as both axes or an axis and `origin`, can't be tied to each other.
  - `symmetric` takes one as the line to mirror across (`about`), and a `diameter` as the line it goes around.
  - A version from before this can't open a file that uses one. Files without them stay as they were.
- **Steps run in order**, and can only use what comes before them.
- **Steps can be in a group**, with `"group": "Bolts"` on each of them. Steps with the same group that come right after each other are shown together in the Steps panel, under that name, and can be of more than one part. Others with that group stay where they are, as a group of their own. It changes no shape and not the order they run in, and a group is gone once nothing is in it.
  - A version from before groups can't open a file that has one. Files without them stay as they were.
- **A plane is a step** too, with the kind `plane`. A sketch goes on it by its name, such as `"on": "pin-plane/plane"`.
  - `place` says where it is: `{ "kind": "lean", "on": "slab/top", "at": [40, 20], "toward_x": 5, "toward_y": 0 }`. What is 0 is left out. The other kinds are below.
  - It is measured from `on`: XY, XZ, YZ, a flat face, another plane, a coordinate system, a straight line of a sketch (`row/l1`), or a straight edge. An edge also needs `face`, which says which of its two faces the leans are measured from.
  - Each lean is the angle seen from the side, so the plane faces along (tan `toward_x`, tan `toward_y`, 1) in the x, y and facing direction of what it is measured from. The rest is under `LeanPlace` in the schema. `offset` is how far out from there the plane is.
  - Files without planes stay as they were. A version from before planes can't open a file that has one.
- **Axes, points and coordinate systems are steps** as well, with the kinds `axis`, `point` and `ucs`. Their names are `hinge/axis`, `tip/point` and `wrist/ucs`. Each has a `place`, and so has a plane:

  | Step | `kind` of its `place` |
  | --- | --- |
  | `plane` | `lean`, `middle` (between two flat things), `through` (three points), `square` (to something straight, at a point), `touching` (a round face, at an `angle`) |
  | `axis` | `along` (something straight or round), `through` (two points), `square` (to something flat, at a point), `meeting` (where two flat things meet). `"reverse": true` turns any of them round |
  | `point` | `point`, `corner`, `middle` or `center` (a point that is there already), `measured` (`at` and `offset` from something flat), `meeting` (where something straight goes through something else) |
  | `ucs` | No kind: `{ "at": { "kind": "corner", "on": "..." }, "z": "slab/top", "x": "slab/l1 & slab/top", "turn": 30 }`. Only `at` is needed |

  - A point inside a place is always `{ "kind": ..., "on": ... }`, as an edge alone could mean its middle or its center.
  - A coordinate system can be used wherever a plane, a point or something straight can: as its x and y, its 0, 0 or its z. Something flat, where a direction is asked for, is the way it faces.
  - Which way each one points, and where its 0, 0 is, is under the places in the schema, and under `StraightName`.
  - If a name in a place no longer fits exactly one thing, the step is a problem at that field, and isn't built. The same goes for places that can't be worked out, such as three points in a line.
  - A version from before these can't open a file that has one, or a plane of the new kinds. Other files stay as they were.
- **Joints** are in a document's `joints`. Each holds two `parts` together. Its `kind` is `rigid`, `revolute`, `slider`, `cylindrical`, `pin-slot`, `planar`, `ball` or `custom`:

  ```json
  {
    "id": "main-pin",
    "name": "Main pin",
    "kind": "revolute",
    "parts": ["base", "crank"],
    "places": [
      { "at": { "kind": "center", "on": "base-bar/o1 & base-bar/top" }, "z": "base-bar/o1 & base-bar/top" },
      { "at": { "kind": "center", "on": "crank-bar/bottom & crank-bar/o1" }, "z": "crank-bar/bottom & crank-bar/o1" }
    ],
    "limits": { "min": -90, "max": 90 }
  }
  ```

  - `places` has one place on each part, in the order of `parts`. Each is written like the `place` of a `ucs` step, and is found on the part as it was drawn. The joint brings the two together: their z point the same way, so of two flat faces that meet, one has `"reverse": true`. A single place is on both parts, where that was drawn.
  - The parts turn around z and slide along it. In a `pin-slot`, they slide along x of the first place. An angle is how far x of the second place is turned from x of the first, and a distance how far the second is along from the first.
  - A place can have `between` in place of `at`, with two flat things: `{ "between": ["block/l1", "block/l3"] }`. It is halfway between their middles, and z goes the way that the first one faces.
  - **`z_is`** is for a joint that goes by another direction of its places than z. With `"z_is": "x"`, a `revolute` turns around the x of its places. A `pin-slot` also has `x_is`, the direction that it slides along. Left out, they are z and x.
  - **`custom`** is for what none of the other kinds does. `slides` lists the directions of the first place that the second part can slide along, and `turns_around` is the one it can turn around, or `free` for every way. What is left out is held:

    ```json
    {
      "id": "stage",
      "name": "Stage",
      "kind": "custom",
      "parts": ["table", "stop"],
      "places": [
        { "at": { "kind": "center", "on": "table/top" }, "z": "table/top" },
        { "at": { "kind": "center", "on": "stop/bottom" }, "z": "stop/bottom", "reverse": true }
      ],
      "slides": ["x", "y"]
    }
    ```

  - There is one way to write each joint. A `custom` that has a name, such as one that only leaves a turn, isn't valid, and nor is one that leaves everything free. A `custom` has no limits.
  - What a place names has to be on its own part. Planes, axes, points and coordinate systems can be on another part, or on none.
  - A `revolute` can have `at` and `direction` in place of `places`: a point and a way in numbers, for the parts as they were drawn.
  - `limits` are the lowest and the highest angle in degrees, for a `revolute`, `cylindrical`, `pin-slot` or `planar`. They need both `min` and `max`. If those are 360 or more apart, the joint doesn't stop, as nothing counts full turns.
  - `slide_limits` are the same for the distance in mm, for a `slider`, `cylindrical` or `pin-slot`. There, one of `min` and `max` is enough.
  - Nothing moves past the limits. A joint whose place in the file is outside them goes to the nearest one, as after a size changed. If other joints hold it outside, that is a problem of the joint.
  - **`place` of each part is where they were left,** and that fits the joints. After a size changed it may not, until someone moves something. Then the engine puts the parts together again starting from there, each time the file is opened, and always with the same result. A program that only reads the file sees the old places. `document.settle()` in Python writes the new ones.
  - A part with `"grounded": true` stays, and joints move the others. If none has that, it is the first part of the document, unless that says `"grounded": false`.
  - A joint that names something that is gone is a problem, and holds nothing. The same goes for the last of several joints that can't all be met. A gap of up to 0.01 mm at each joint, or about 0.01 degrees, still fits.
  - A version from before these can't open a file with `places`, `grounded` or one of the new kinds. The same goes for `custom`, `between`, `z_is` and `x_is`, which came later. Older files stay as they were.
- **Relationships** are in `joints` too, with the `kind` `align`, `angle`, `center` or `tangent`. Each says one thing about two parts, and leaves them free in every other way:

  ```json
  {
    "id": "lid-down",
    "name": "Lid down",
    "kind": "align",
    "parts": ["box", "lid"],
    "sides": [{ "on": "box-block/top" }, { "on": "lid-block/bottom" }],
    "reverse": true,
    "offset": "gap"
  }
  ```

  - `sides` has what it is about on each part, in the order of `parts`. Each has one of three: `on` is all of something flat, straight or round, `at` is a point, written as in a place, and `between` is halfway between two flat things, only for `center`.
  - `align` puts the two on one another. Flat things go in one plane, straight and round ones on one line, and points in one spot. A line or a point can go on something flat, and a point on a line.
  - `angle` keeps the `angle` in degrees between two directions, from 0 to 180. Something flat has the direction that it faces. Between something flat and a line it is from -90 to 90, and 0 lies along it.
  - `center` is an `align` with the middle of something: `between` two flat things, or the line through something round.
  - `tangent` lets a round face touch something flat or another round face, all along a line. A pin touches a hole from inside, and everything else touches from outside.
  - `reverse` left out lets both face or point the same way. With `true`, they face opposite ways, as two faces do that lie against each other. For a `tangent`, it is the other side.
  - `offset` in mm is how far the other thing is from the flat one, the way that it faces. With two flat ones, it is measured from the first. For a `tangent` it is a gap. `angle` and `center` have none.
  - Everything is taken as endless: a face goes on past its edges. What else goes for joints goes for these too, such as `place`, `grounded`, and that the last one is the problem if several can't be met together. They have no `places` or `limits`.
  - A version from before these can't open a file that has one. Older files stay as they were.
- **Rigid groups** are in a document's `rigid_groups`, which is left out if there are none. Each holds two or more parts together as one:

  ```json
  { "id": "rotor", "name": "Rotor", "parts": ["shaft", "blade", "cap"] }
  ```

  - The parts stay to each other as their `place`s in the file have them, also when a size changes. So whoever moves one of them in the file has to move the others along, or the group holds them in the new way.
  - A part can be in several groups. All parts of those are then held together as one.
  - If one of them is grounded, all of them stay.
  - A joint, a relationship or limits between two parts that are held together can be in the file, and rest. That is a problem only if the parts are somewhere that the joint doesn't allow.
  - A group that names the same part twice, one that is gone, or fewer than two parts, is a problem.
  - A version from before these can't open a file with `rigid_groups`. Older files stay as they were.
- **Cameras** are views that someone saved with a name. They are in a document's `cameras`, which is left out if there are none:

  ```json
  { "id": "front", "name": "Front", "at": [20, -200, 80], "look_at": [20, 15, 5], "shape": [16, 9] }
  ```

  - The camera is `at` one place, and `look_at` is in the middle of its picture. Both are x, y and z of the document. They have to be at least 0.01 mm apart.
  - The picture always shows 32 degrees from top to bottom. So at `look_at` it is 0.5735 times as high as the camera is far away. To see more, move the camera back.
  - `shape` is how wide the picture is to how high. Neither can be more than 10 times the other.
  - `"lens": "orthographic"` has no perspective, and shows everything as big as it is at `look_at`. Without `lens` it is `"perspective"`.
  - Up in the picture is +Z. `"turn": 15` turns the camera around the way it looks, counterclockwise as seen from behind it. If it looks straight down or up, x points to the right before that.
  - All of these are plain numbers, never formulas. A camera changes no shape.
  - Where the 3D view is right now isn't in the file.
- **`links` is gone.** Before release 0.1, a document could have Motion Links there, which tied how one joint moves to how another one does. A file that has some still opens, without them.
  - The app and Python say which ones were left out. All parts stay where they are, and the joints still work. A variable that only a link used stays too.
  - Opening changes nothing on the disk. The first save that changes something writes the file without `links`, and the version before that is in the history with them. Going back to that version leaves them out again, and says so.
  - Such a file has no `needs`. If something else in it needs a newer release, it isn't opened at all, as with any other file.
- **Areas** are what the lines of a sketch close off, cut up wherever they cross. An extrude or a revolve takes the ones in `areas`, each by the shapes around it: `"areas": [{ "around": ["l1", "l6", "-o1"] }]`.
  - The shapes are in order, walking round the outside with the area on the left. A minus sign means that the area is on the right of a line, going from its start to its end, or outside a circle. Which one comes first doesn't matter, but the order does: a band across a ring leaves two pieces with the same shapes around them, in another order.
  - Only the outside counts. So a hole can be added, moved or taken out, and the name stays. What is inside the hole is an area of its own.
  - So a picked area survives new sizes, and lines elsewhere. When a line cuts it in two, or a shape beside it goes away, no area may have that name any more. Then the step is a problem at `areas`, and isn't built. It never takes the closest one.
  - Two areas can have the same name, if a curve crosses something several times. Neither can be used, until a point on the curve gives them different ones. **This is the one way a name can move:** if a single change takes away the picked one of the two and makes the other, its name fits just that one, and nothing can tell. Moving a circle from one side of a U-shaped curve to the other does it.
  - Areas side by side become one, without a line between them. Areas that only meet in one point can't be used together, as the solid would have no thickness there.
  - Without `areas`, it takes the whole sketch, and an outline inside another is a hole. That only works when nothing crosses, touches or has a loose end. A line that is drawn across it later makes it a problem too.
  - Lines on top of each other count as one. In `around` only the first one in the sketch is named, and the side has the names of all of them.
  - An area with a loose line floating inside can't be used, as that may be a hole that was meant to be closed. Loose ends that stick out of an outline are ignored.
- **`notes` in a document is gone.** Before release 0.1, it had notes that were pinned to a spot on a part. A file that has some still opens, without them. All else in it stays.
  - The app and Python say which ones were left out. Opening changes nothing on the disk. The first save that changes something writes the file without them, and the version before that is in the history with them.
- **`note` is called `description` now.** Before release 0.1, variables, parts, steps, joints and dimensions had a `note`. A file that has some still opens.
  - On all but dimensions, the text becomes the `description`.
  - Dimensions have none any more. The app and Python say which notes were left out, with their text. To say what a size is, give it a variable, which can have a description.
  - Here too, opening changes nothing on the disk, and the version with the notes stays in the history.
- **A copy can say what it came from**, in `based_on`: the name of the other file and the SHA-256 of its bytes. `based_on(path)` in `everydaycad.format` makes the entry. Older versions are never in the file itself. They are in [its history](shared-file.md).
- **Two files can be compared and combined** without the app or the CAD libraries: `compare` in `everydaycad.changes`, and `merge` in `everydaycad.merge`.

Which way each sketch plane faces, and where its 0, 0 is, is written under `on` in the schema.

## Materials

The `material` of a part alone decides how it looks. It is one of these, or the `id` of one in the list `materials` of the file:

- Painted: `plain`, `matte paint`, `glossy paint`, `metallic paint`
- Metal: `steel`, `polished steel`, `brushed steel`, `blackened steel`, `galvanized steel`, `aluminum`, `brushed aluminum`, `anodized aluminum`, `brass`, `machined brass`, `aged brass`, `copper`, `machined copper`, `aged copper`, `bronze`, `cast iron`, `nickel`, `chrome`, `gold`, `machined gold`
- Wood: `spruce`, `varnished spruce`, `maple`, `oiled maple`, `varnished maple`, `oak`, `oiled oak`, `varnished oak`, `walnut`, `oiled walnut`, `varnished walnut`
- Plastic: `matte plastic`, `plastic`, `glossy plastic`, `carbon fiber`
- Acrylic and glass: `acrylic`, `frosted acrylic`, `tinted acrylic`, `solid acrylic`, `glass`
- Cloth and leather: `felt`, `wool`, `velvet`, `leather`
- Rubber, stone and ceramic: `rubber`, `concrete`, `marble`, `ceramic`, `terracotta`

```json
"materials": [
  {
    "id": "red-felt",
    "name": "Red felt",
    "base": "felt",
    "color": "#c0392b",
    "shaded_color": "#d04a3c"
  }
]
```

- **`plain` is what every new part gets.** It says nothing about what the part is made of, so exports don't name it.
- **Only a copy of another part can have no `material`.** It then has that of its original, and follows it. If you leave it out anywhere else, the part is plain.
- **`base`** is one of those that are built in. A material of your own looks like that one in all but its color: how much it shines, how clear it is, a coat of varnish. There are no other settings.
- **`color`** is for Realistic, pictures that ask for it, and glTF. **`shaded_color`** is for Simple, for plain pictures and for STEP. If it is left out, it is the same as `color`. Both are always `#` and six digits or small letters.
- **Those that are built in** aren't in the file, and can't be changed. What they look like is in `engine/src/everydaycad/looks.json`. None of your own can have such a name as its id.
- A part with a material that isn't there is a problem at `material`, and looks plain until you pick another one. The file still opens.
- There are no physical properties, such as density, yet.
- **In version 1, a part had a `color` of its own**, and could be without a material. When such a file is opened, a part without either gets `plain`. A color becomes a material that is named after it, such as "Red plastic", and parts that looked the same share it. `wood` becomes `oak`.
- **Files from between release 0.1 and 0.2** can have materials with `shaded` and `realistic`, and a roughness and the like in there. They still open. Such a material keeps its colors. Its base is the built-in one whose texture it had, or else `plain`, and its other settings are gone. The next save writes it the new way. In some of those files, `base` is still called `finish`. Such a file doesn't open, and the message says to change the name.

## Copies of a part

A step of the kind `insert` makes a part that is a copy of another one in the same file, in this document or another one:

```json
{ "id": "crank-2", "name": "Crank", "kind": "insert", "part": "crank-2", "original": "crank" }
```

- **`original`** is the id of a part. The copy has the finished shape of that part, where that was drawn, and follows it when it changes. It is the first step of its part.
- **What is its own:** the name, `place`, joints, `grounded`, and any steps after this one, such as a hole that only this copy has. A copy without a `material` has that of its original, and follows it.
- **Faces, edges and corners** have the names of the original, with the id of this step in front of each: `crank/top` is `crank-2/crank/top` on the copy, and the edge `crank/l1 & crank/top` is `crank-2/crank/l1 & crank-2/crank/top`. A copy can be the original of another one. Then there is one more in front.
- **It looks ahead.** Every other step sees the parts as they are at its own place in the list. A copy has what its original is after all its steps, also if those come later in the list or in another document. If a combine uses the original up, the copy has what it was right before that.
- **An original can't need its own copy,** straight away or by way of others, as neither could be built first. That goes by single steps: a pin on the copy that is part of the original is such a circle, and a copy of one part with a pin on another copy of it is none. A circle is a problem at `original`, and so is a part that is gone. The rest of the file is still built.
- Sketches, planes, axes, points and coordinate systems of the original don't come along.

A file without such steps is as it was before there were any.

## Arrays

A step of the kind `array` repeats something, and stays live. With a `part`, it repeats steps of that part, and the copies become part of it:

```json
{ "id": "row", "name": "Row", "kind": "array", "part": "plate", "repeats": ["peg", "hole"],
  "shape": { "kind": "line", "count": 5, "axis": "X", "distance": 20 }, "skip": [3] }
```

- **`repeats`** has the ids of extrudes, revolves, sweeps and lofts that add or cut, and of other arrays, which makes a grid. They come before it in the list and are all on the same part. The step that makes the part can't be repeated, and a fillet, chamfer, shell, thread or combine can't either. A thread on something that is repeated goes along by itself.
- **`shape`** says where the copies go. `count` is with the original. Where the original is matters for a `distance` on a circle, and for where a `curve` starts. That goes by the center of gravity of the first thing that it repeats: of the areas that are drawn for an extrude, and of the solid for anything else and for whole parts.

  | `kind` | Where the copies go |
  |---|---|
  | `line` | `count`, and either `axis` with `distance`, or `by`, which is x, y and z. With `"to_last": true` that is how far the last one is from the original. `"reverse": true` goes against the axis. `"both_ways": true` is below |
  | `circle` | Around `axis`, and turned along. `count` or `distance`. `angle` is how far around the last one is, and without it they go all the way. `"both_ways": true` is below, and needs an `angle` |
  | `curve` | Along `path`, which has the same pieces as that of a sweep. `count` or `distance`. It starts where the path is nearest to the original. `"align": false` doesn't turn them along |
  | `transform` | Each one is turned by `angle` around `axis` and then moved by `by`, seen from the one before. Has a `count` |
  | `points` | At the points of `sketch` that nothing is drawn with. `first` is the point where the original is |

- **Both ways.** With `"both_ways": true` in a `line` or a `circle`, the original is the middle one, with as many copies on one side as on the other. So a hole on the center line makes a centered row.
  - The `count` has to be odd. An even one is a problem, also if it comes from a formula. With a `distance` on a circle, as many go on each side as fit in half of the `angle`.
  - With `to_last`, `distance` or `by` is the length of the whole row, from end to end. The `angle` of a circle is from end to end too.
  - 2 and 3 are next to the original, 4 and 5 next to those, and so on. The even ones are on the side that the axis or `by` points to, and for a circle on the one that the right-hand rule goes to. `reverse` makes no difference.
  - In a grid, each of the two arrays has its own.
- **Numbers.** The original is 1, and the copies go on from 2. A number stays with its copy, whatever the count is. At points, a copy goes by the id of its point. `skip` has the copies to leave out. In a grid a copy is a whole row or column, so it can't leave out a single spot.
- **Names.** What the original calls `peg/top` is `row/3(peg/top)` on copy 3, and `row/p4(peg/top)` at the point p4. For an edge, that goes for each of its faces that is on what is repeated: `plate/top & row/3(peg/l1)`. A grid puts one in another: `grid/2(row/3(peg/top))`.
- **The original leads.** A fillet or chamfer on an edge of the original goes on that edge of every copy as well, whether it comes before the array or after it. One on an edge of a copy is only there. If a copy has no such edge, as where it hangs over the side, it goes without. If one on the original can't be found, the step is a problem, as always.
- **A cut** or an extrude through all, to the next face or up to a face is worked out again where the copy is. Everything else is moved as it is. An added copy that touches nothing is a problem, which says its number. A cut copy can miss, as long as not all of them do.
- **A copy that goes away,** as the count gets smaller, takes its names along. What was built on it has a problem then, and never lands on another copy.
- An array makes at most 1,000 copies, and arrays of arrays at most 2,500 solids.

**Without a `part`, it repeats whole parts:** `"parts": ["bolt"]`, or in `repeats` other arrays of whole parts. It changes no solid. Each copy is a part of its own with an `insert` step, which also says which copy it is:

```json
{ "id": "bolt-3", "name": "Bolt 3", "kind": "insert", "part": "bolt-3", "original": "bolt", "array": "ring", "number": 3 }
```

- **Whoever writes the file keeps these in step,** as the app and Python do. How many there are can come from a formula or a sketch, so only the engine knows. It says which are missing and which are too many, and the app adds or removes them as part of the same change. An array whose copies aren't there yet is no problem.
- Everything under [Copies of a part](#copies-of-a-part) goes for them too. So a face of the third bolt is `bolt-3/bolt/top`.
- It goes by where the parts are now, and not by where they were drawn. The `place` of a copy is the one of its original, and the array comes on top. So a copy goes along when the original is moved, and one that was moved by itself stays off by as much.
- To delete a copy is to skip its number. A copy that the array doesn't make any more stays if it has something of its own, such as a hole or a joint, and has a problem that says so.

A version from before arrays can't open a file that has one. Other files stay as they were.

## Mirrors

A step of the kind `mirror` makes the other side of a part, and stays live:

```json
{ "id": "whole", "name": "Whole", "kind": "mirror", "part": "plate", "across": "plate/l2" }
{ "id": "flip", "name": "Flip", "kind": "mirror", "part": "plate", "across": "YZ", "repeats": ["peg"] }
```

- **`across`** is the name of something flat: a face, `XY`, `XZ`, `YZ`, or a plane or UCS that a step made. It doesn't have to be on the part. It goes by where that was drawn, as every step does.
- **Without `repeats`, it mirrors all that the part is by then,** and joins the two halves without a line between them. If the part crosses the plane, the halves overlap and are still one solid.
- **With `repeats`, it puts those steps on the other side too.** They are what an array can repeat: steps that add or cut, arrays, and other mirrors that have `repeats`. An array can repeat such a mirror as well.
- **It has the rules of an array with one copy, number 2.** A face on the other side is `flip/2(peg/top)`. The original leads, so a fillet or chamfer on it goes on the other side too, whether it comes before or after the mirror.
- What goes up to a face, or through everything, does the same on the other side. So it can be longer or shorter there.

**A mirror image that is a part of its own** is an `insert` step with `across`:

```json
{ "id": "left", "name": "Left", "kind": "insert", "part": "left", "original": "right", "across": "YZ" }
```

- It follows its original as any copy does, and its faces have the same names, such as `left/hole/o1`.
- The solid is flipped where the original was drawn. The `place` of the part puts it on the other side of where the original is now. The app and Python work that out when they make it. After that it has a place of its own, and doesn't go along when the original is moved.
- It can't have `array` too.

What turns one way comes out turning the other way, so a right-handed thread is left-handed on the other side.

A version from before mirrors can't open a file that has either of these.

## Imports

A step of the kind `import` makes a part from one solid of a STEP file:

```json
{ "id": "motor", "name": "Motor", "kind": "import", "part": "motor", "file": "motor-3f9a1c2b.step", "solid": "Motor" }
```

- **The STEP file is in a folder called `imports`** beside this file, so take that along when you move or send the file. `file` is only its name there. A path that leads anywhere else is refused, and so is a link.
  - The end of its name comes from what is in it, so another version never has the same name. If what is in it doesn't fit its name, it isn't used. Line ends don't count, as Git may change those.
  - One that is missing is a problem at `file`. The file still opens, and everything that doesn't need it is built. Nothing deletes these, as older versions of the file may need them.
- **`solid`** is what the solid is called in there. If several have the same name, or none, where the middle is comes after it, such as `Screw at 10 20 5`. If that is the same too, its size and something short that stands for its shape come after that. One that isn't in the file is a problem at `solid`.
- **The part is where the STEP file has it**, in mm, whatever unit the file uses. Its name was copied to the part once, and its color and material became a [material](#materials). Both are like those of any other part after that.
- **Only solids come in.** How they were made isn't in a STEP file, so there are no sketches or sizes to change.

Its faces have no sketch to be named after, so they are named after their surface, in thousandths of a mm:

| Name | What it is |
|---|---|
| `motor/flat z 4` | Flat, facing up, at z = 4. `flat -z 0` faces down, at z = 0 |
| `motor/flat 0.6 0 0.8 12` | Flat and at a slant: which way it faces, and how far along that way it is |
| `motor/hole z 20 10 d 8` | The wall of a hole of 8 mm across, along z, through (20, 10) |
| `motor/round z 20 10 d 8` | The same from outside, as on a pin |
| `cone`, `ball`, `ring` | Other simple surfaces. With `inner` before it, it is the inside |
| `motor/curved at 1 2 3 size 40` | Anything else: where its middle is, and its area |

- Edges are named after the two faces that meet there, as everywhere. Pieces of one surface say what they touch. If that isn't enough, where the middle is and the size come after it. An edge that has only one face beside it is `motor/edge at 1 2 3 size 40`.
- If two flat or round faces lie on one surface and touch, with only a line between them, they are one face here.

**What survives a newer version of the STEP file:** a name holds if exactly one face still lies on that same surface, and at least partly where the old one was.

| In the newer file | Names |
|---|---|
| The face has another outline, or more holes in it | Hold, unless the name already ends in `at … size …` |
| Something was added or taken away elsewhere | Hold |
| Another face was added on the same surface, such as a second post of the same height | Lost, as the short name fits both now |
| The face moved, even by 0.01 mm | Lost, and so are its edges |
| A hole has another size or place | Lost, and so are its edges |
| The whole part was moved or turned | All are lost |
| A curved face without a simple surface has another shape | Lost |
| Only a face somewhere else on the same surface is left, such as when two posts swap heights | Lost |
| Another face now lies where this one was | Goes to that one. The two can't be told apart |

Whatever used a lost name is a problem, and isn't built until you pick again.

A name alone doesn't say where on its surface a face was. So when a newer file comes in, the app and `update_import` compare the two files. A name whose face is gone, or that would come to mean a face somewhere else, gets the middle and size of the old face as well, such as `motor/flat z 14 at 10 10 14 size 64`. So it stays lost in later versions too, unless one has a face with exactly that surface, middle and size. Then the name is short again, and what used it works. **This needs the old file.** If it is missing, or if you change `file` in the text yourself, nothing is compared, so look closely at what was built on the part.

Open CASCADE repairs small errors in a STEP file while it reads it, and doesn't say so. If a corner is a little off in the file, the part can have a slightly different shape than in the program that it came from.

### Lines from DXF and SVG

The lines of a DXF or SVG file become shapes of a sketch like any other. The sketch doesn't point at that file, so it isn't needed any more.

| In the file | In the sketch | How near |
|---|---|---|
| Lines, polylines, circles and arcs | Lines, circles and arcs | Exact |
| Ellipses and parts of them, and circles that are stretched | Conics, each at most a quarter of the way round | Exact |
| Cubic and quadratic curves of an SVG, and most splines of a DXF | Curves | Exact |
| Other splines, with weights or of a higher degree | Curves | Within 1/100,000 of the size of the drawing |

- **Exact** is as near as the file's own numbers. All of them are rounded to 1/1,000,000 mm.
- **Ends that are within 1/10,000 of the size of the drawing become one point**, so that a closed outline has an area. That is 0.03 mm in a drawing of 300 mm. Bigger gaps stay open.
- Transforms, `viewBox`, `use`, blocks, and units in the file are all worked in. Colors, line widths, layers and groups are not kept. A shape that is there twice comes in once.
- **Left out, and said so:** text, pictures, hatches, sizes and leaders, arrowheads of an SVG, 3D things, drawings in other files, what is hidden, and blocks that are more than 16 deep.
- **Comes in, but can look different, and said so:** what a clip path, a mask or a frame inside an SVG cuts off, and styles with rules that are more than plain ones such as `path.thin`.
- **The limits** are 20 MB, 3000 shapes and 30 seconds. Files are read in a process of their own, and nothing outside the file is ever opened.

### Meshes from STL and OBJ

A step of the kind `mesh` makes a part from all that is in an STL or OBJ file:

```json
{ "id": "bust", "name": "Bust", "kind": "mesh", "part": "bust", "file": "bust-3f9a1c2b.stl", "unit": "mm" }
```

- **The file is in `imports` too**, under the same rules as a STEP file.
- **`unit`** is what 1 in the file stands for: `mm`, `cm`, `m`, `in` or `ft`. Neither kind of file says so. Another unit is all it takes to correct the size.
- **It stays triangles.** It has no named faces, edges or corners, so no other step can be on that part or use it, except `insert`, for a copy. No joint can hold it, but a rigid group can. A step that tries is a problem that says why. All the reasons are in one table, `engine/src/everydaycad/works.json`.
- "Up to next" doesn't notice a mesh, and goes through it.
- Corners at exactly the same place are joined, and triangles with two corners in one place are left out. One that is inside out is turned right side out. If it has gaps it has no volume, and everything else works.
- Colors, textures and the names of pieces in an OBJ file aren't used. All pieces become one part.
- At most 1,000,000 triangles and 50 MB.

## Reading and writing

This is the plain way, for programs that only want the data. To build and measure parts, use the [Python API](python-api.md).

Only Python writes files, always in the same order and layout, so changing one thing changes one line.

```python
from everydaycad.format import read, write

file, problems = read("coaster.ecad.json")
file.variables[0].value = 80
write(file, "coaster.ecad.json")
```

A file that needs a newer EverydayCAD isn't opened, and never replaced. `read` and `write` raise `TooNew` then, which is a `FormatError` too.

A file that doesn't fit the schema isn't opened either. The `FormatError` has all that doesn't fit in `problems`, not only the first. A file that fits but doesn't make sense, such as a step using a missing sketch, still opens, and the second thing that `read` gives back is what is wrong.

Either way, each problem says where it is by name (`place`) and by its place in the file (`where`), and then what is wrong and what to do (`message`). Printed, that is:

```
Plate, step Hole outline (documents/bracket/steps/hole-outline/on): has to be "XY", "XZ", "YZ", or something flat that a step made, such as "plate/top", not "plate". Say what of that step you mean: "plate/top".
```

Things in a list go by their `id` there, variables by their `name`, and what has neither by its number, from 1.

## Changing the format

Edit `schema/ecad.schema.json`, then run `npm run generate`. It remakes the Python and TypeScript types, and writes down in `engine/src/everydaycad/since.json` which release each new thing comes in. The checks fail if you forget. Commit that file too.

That is all for a new field that can be left out, a new kind of something, a new word to choose from, or another type of value. A file that uses it gets `needs` when it is saved.

`npm run generate` stops and says so when it can't work out what a change means:

- **A rule changed**, such as a higher limit, another pattern, or a field that can now be left out. The same goes for a new function or unit in formulas, and for what a constraint or dimension that is there already can hold. Add it to `BY_HAND` in `engine/src/everydaycad/since.py`, with a function that says whether a file uses it.
- **Something is gone**, or older files don't fit any more, such as when a new field is always needed. Raise `version` in the schema, and add a function to `UPGRADES` in `engine/src/everydaycad/format.py` that turns an older file into a new one. From then on, every file that is saved needs the new release. Before release 0.1, something could also go without a new number. `left_out` there still opens files with `links` or `notes`, and tells people what is left out.

Nothing notices a change that is in neither the schema nor those lists, such as a new way to name a face. If older versions can't use a file with that, give it a line in `BY_HAND` as well, under any name with a colon in it, such as `"names: seam"`.

**With a release:** set `next` in `since.json` to the one after it. A test fails until you do. A release with something new in the format has to get the number that is in `next`, as files already say that they need it.
