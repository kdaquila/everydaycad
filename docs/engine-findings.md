# Engine findings

Results of [issue 7, "Prove the engine"](https://github.com/kdaquila/everydaycad/issues/7). Measured on 2026-12-26 on one Windows 11 PC (Intel i5-11400) with Python 3.13, build123d 0.15.0, nanocct 8.0.2.2 and planegcs 0.9.6. The test code was throwaway.

## Choices

| Choice | Verdict |
|---|---|
| build123d for solids | **Confirmed**, with direct Open CASCADE calls (`nanocct`) for the steps that change a shape |
| Lasting names from the kernel's history | **Confirmed** for extrude, cut, join, fillet, chamfer, shell, revolve, sweep, loft, arrays and mirror, with two gaps [filled or noted below](#names-for-the-tools-still-to-build) |
| planegcs for constraints | **Confirmed for checking a sketch, not for dragging**: too slow on big slanted sketches |
| Our own small solver for dragging | **Built**, for every constraint between points, lines, arcs and circles |
| Dragging one freedom at a time, plus Rattle | **Confirmed by hand**: the user tried the test page and loved both |
| Our own small solver for joints | **Built**, for all seven kinds: see [Joints between parts](#joints-between-parts) |
| Path tracing in the browser for renders | **Confirmed** on the graphics chip of a processor: see [Rendering in the 3D view](#rendering-in-the-3d-view) |
| Local server while dragging | **Confirmed by measurement**, about 1 ms of overhead, and by hand: the lag on the 212-constraint sketch was gone once it was simplified first |
| One npm command to start | **Confirmed on Windows**, if uv is already installed |

## Installing and speed

| | Result |
|---|---|
| Installing the packages with nothing cached, Python already there | 42 s |
| Very first start, fetching Python too | page answers in 26 s, engine ready in 31 s |
| Later starts | page answers in under 1 s, engine ready in about 5 s |
| Download / disk space | about 240 MB / about 570 MB |
| Plate with a hole and a fillet | about 12 ms |
| Six-step part with names | about 18 ms |

Most of the start time is loading build123d, so the page should open first and load the engine behind it.

About 100 MB is `threejs-materials`, which build123d loads but we probably don't need. It can be left out with a small workaround: a uv override and a stub module.

## Lasting names

This is the topological naming problem (TNP): after an edit, a reference to a face or edge can land on the wrong one. Open CASCADE can report what each face came from. We name faces when a step makes them, then carry the names through every later step. A plate was built in 24 versions (resized, hole moved, fillets added, steps inserted, faces split, merged and removed), and every name was checked against the geometry.

| Method | Right face | Correctly refused | Wrong face |
|---|---|---|---|
| Kernel history | 109 | 10 | 0 |
| Numbering the faces (on 20 of the versions) | 37 | – | 32 |

- build123d keeps this history for booleans, fillets and chamfers, but in a private attribute (`_history`). Its extrude drops the link between a sketch line and the side it makes.
- Calling `nanocct` directly for these steps gives the same results without the private attribute, and fills the extrude gap.
- **Split faces:** each piece is named by what it touches, such as "the top, near the left side". If a name no longer fits exactly one face, the app flags the step that uses it and asks which face was meant. It never guesses.
- An early version of that rule did pick a wrong face, when the piece it wanted had been cut away. The fix: a lone remaining piece only counts if it still touches something the name mentions.
- **Open CASCADE only joins round faces that are measured alike.** The two halves of a hole across a mirror's plane kept lines, and a half ring came out broken when its flat faces were joined. So for a mirror, `round_faces.py` makes the round faces of both sides right-handed, with angles from 0 up, and measures the image from the same line as its original. Then they come out as if they were drawn whole. Each of the three alone wasn't enough.
- **A seam can split an edge.** Where the seam of a round face comes out in the middle of an edge, Open CASCADE has two edges with the same two faces beside them. `whole.py` makes them one again, for names, measuring, drawing and picking. Only the steps still see the pieces. A name such as `disc/o1 & slot/bottom[near slot/l1]` has to be true for one piece, as files from before that go by it, and as another edge can touch what two pieces touch together.
- **Two edges between the same faces** ([issue 122](https://github.com/kdaquila/everydaycad/issues/122)). A round housing that is as wide as its plate cuts the top in two. Both edges are then `plate/top & housing/o1`, and both end at the same two sides of the plate. But the halves of the top have names, so an edge can say which one it lies on: `[near plate/top[near plate/l4]]`.
  - Random housings, upright and lying, round and square, with and without a bore, were built and then changed: sizes, places, the side of the sketch, and fillets, bevels and grooves before them. About 4,300 of these names were found again, and none was on the wrong side. About 670 more were refused.
  - **With a second housing it can be the other edge.** The piece of the plate between the two touches nothing else of its own, so the edge there is the one that faces the other housing: `[near plate/top[near post/o1]]`. If one change moves that to the other side, the name goes along, as what it says is still true. Faces have always done the same. Another agent also saw it once in about 6,800 random lookups, with three round tools on a ring.
  - Imported parts still have the longer names of edges, such as `motor/edge at 18.82 0 2 size 4`, as files from before use them.
  - Corners can still go by a seam, as before: `plate/l1 & plate/top & housing/o1[near plate/l3]` turned into the one at the other side when the sketch of the housing was turned by 180 degrees.
  - Where the halves only just touch, each edge also touches the other half. So a piece of a face that an edge lies on has to be that very one.
  - A plain name such as `plate/top & housing/o1`, from when there was only one such edge, still fits the only one there is. If one change moves the housing from over one end of the plate to over the other, that is the edge at its other side.
  - One of the two edges had a name before: `[near plate/l1, plate/l3]`, as the seam of the housing splits the other one. If the seam came out elsewhere, that could turn into the other edge. Files that have it go on as before, but it is only given now if there is no better one.
- **Two edges that touch all the same things** ([issue 358](https://github.com/kdaquila/everydaycad/issues/358)): the curved edges at both ends of a blade, and the long edges of a round bar that lies in a plate. With the same face on their left, one goes from the first flat side to the second, and the other one goes back. So the name says that, and which way it goes: `bar/o1 & bar/top[from cut/l1, to cut/l5, along y]`. It is in [runs.py](../engine/src/everydaycad/runs.py), and the page has the same rule in `fits.ts`.
  - **Neither half is enough.** Going only by the ends, 1,596 of 1,600 names meant the other edge once a sketch was turned over in a way that swaps them. Going only by the direction, it is the other edge after half a turn. When both have to be true, all of those are refused.
  - **The direction has to be within 60 degrees.** At first, anything up to 84 degrees was fine. Then 16 names were wrong, where a blade was turned over and swung round by up to 80 degrees in one change.
  - Random blades and bars were built and changed, 300 of each. Of 1,200 names, 1,124 were found again after other sizes, places and turns, and none was on the other side. The other 76 were refused, all on blades that also turned, by up to 80 degrees. All 2,400 were refused where a sketch was turned over. `uv run python tests/test_edge_ends.py 0 300`, from the `engine` folder, does it again.
  - **Other sizes and places alone refused none** of 120 names, also with a turn of up to 30 degrees on top. With 45 degrees it was 22, and with 60 degrees 53. Then the edge has to be picked again.
  - **Near the rim there is no such name.** On a bar of 40 mm, a blade of 3 mm could be moved 17 mm off the middle. At 18 mm both ends go almost the same way, so they are only counted.
  - **At most 28 degrees from what the name says.** At first, a name had each axis that made up at least half of the direction, which could be 45 degrees off. Then a blade that was slanted along all three axes, turned over, and turned by 78 degrees in one change, came out on the other side.
  - **Pieces of a straight edge can't have such a name.** They all go the same way, so nothing would notice if their ends changed places. The same goes for any two edges whose directions are too much alike.
  - On every copy, the direction is told as on the original, so turning or mirroring it changes nothing: see [frames.py](../engine/src/everydaycad/frames.py). At first that only went for copies of parts. Then `flip.called(name)` was the other end of a mirrored blade, and so was a mirrored copy once it was combined with another part, as the ends had swapped and the direction was still true. If such an edge meets another face on the other side of a mirror, it is left out there.
  - **What didn't work:** "towards `plate/l1`" says nothing about a blade, as no flat face looks at its ends. And where the seam of a round face is changes with other steps.
  - **Still only counted:** both rims of a hole across a round bar, as they go all the way round and start nowhere. Also the corners at the ends of a blade, and the new faces where both its ends were rounded.
- **Random IDs (UUIDs) don't replace this.** Every rebuild makes new faces, so something still has to work out which new face gets which ID. They could work for steps and sketch lines, which are saved in the file.

### Names for the tools still to build

Tested later, for [issue 22](https://github.com/kdaquila/everydaycad/issues/22). These tools don't exist yet, so [test_naming_trials.py](../engine/tests/test_naming_trials.py) calls Open CASCADE directly, builds 93 versions of simple shapes in different sizes, and checks 941 names against where each face has to be. All were right. Each tool can start from its function there.

| Step | What Open CASCADE reports | Names in the trial |
|---|---|---|
| Revolve | The side each line makes. **After a full turn, flat faces are missing**, but they can be found for certain by the circles their ends make | `ring/l1`, `ring/start`, `ring/end` |
| Sweep ([built since](#sweeps), with other names) | The side for each pair of outline line and path line. Rounded turns come from the path's points | `pipe/l1(l12)`, `pipe/start` |
| Loft ([built since](#lofts), with other names) | The sides each line touches. **Outlines with different numbers of lines** get cut up, so some lines make several sides | `vase/l1(s0)`, `vase/start` |
| Shell ([built since](#shells)) | The inside of each face. What is left of an opened face keeps its name | `hollow/inside(plate/l1)` |
| Fillet, chamfer ([built since](#fillets-and-chamfers), with other names) | The face each edge or corner makes | `soft/side[near plate/l1, plate/top]`, `soft/corner` |
| Combine ([built since](#combining-whole-parts)) | The same as for an add or a cut | `peg/top` |
| Array ([built since](#arrays)), mirror (built since, as an array with one copy) | Every face of a copy | `row/3(peg/top)`, `flip/2(plate/l2)` |

- **Revolve is built since.** It uses `BRepSweep_Revol` and not `BRepPrimAPI_MakeRevol`, which refuses curves that end on the axis without a handle, and circles past it by even 0.000001 mm. It also says which line made each flat face after a full turn. Three things still have to be done around it, in [revolve.py](../engine/src/everydaycad/revolve.py):
  - Corners a hair off the axis are put on it.
  - Lines in a row along the axis are made one, as it can't turn a corner between two of them.
  - After a full turn, a hollow that is closed off by the axis gets a shell of its own. Without that the solid is broken, and nothing says so.
- **Revolving a full cross section is built since.** The area is split along the axis, and each piece turned by itself.
  - Below 180 degrees that leaves two solids that share an edge along the axis. Open CASCADE keeps them apart and finds that sound.
  - At 180 degrees the two are joined, which leaves no seam in flat faces, cylinders and cones. A ball or a dome stays in two faces, as Open CASCADE doesn't join those. So if one side is the mirror image of the other, just one is turned, by 360 degrees. Then a dome is one face. If they differ, such as with a hole on one side only, a dome that is alike on both sides has two.
  - **A ring from two halves was lost in STEP files,** also when two ordinary steps made it. Joining the halves leaves a face without any edge, not even a seam, and writing a STEP file leaves that out. A ring that is a hollow was filled in, and one on its own made an empty file, and nothing said so. Now such a face gets its seam in [naming.py](../engine/src/everydaycad/naming.py).
  - **The volume was up to 3% wrong for some shapes at 180 degrees,** and so was the area of a face, though the solid was right. That was where two sides in one straight line made one cone, also with two ordinary steps. When Open CASCADE joins cones, it can put edges at the wrong height on the new one, as it takes the way along the axis for the way along the slope. In space they are right. Now `naming.py` puts them where they are in space.
- **The names in the table are a suggestion.** They fit the file format and the way names are looked up. Each tool settles its own when it is built.
- **Fillet, chamfer and shell have to work on `raw`,** where flush faces are still apart, like every other step. On the joined shape, a name would spread over the whole face and stay there after its own piece is cut away.
- **Sweeping round a sharp turn** needs the "right corner" or "round corner" setting. The kernel's default made a broken solid.
- **A loft between a square and a triangle** can't name every side by one line. Since lofts are built, the outlines are cut to fit each other first, so every side is known by a line at each end.
- **Corners rounded on all sides** may touch only other rounded faces, so nothing told them apart in the trial. Since fillets are built, a corner is named after the faces that met there.
- **Sketch lines can be added and removed today**, and this was tested on real extrudes. Sides keep the names of their lines, whatever order those are in. The side of a deleted line is lost and flagged, and its id isn't used again while something in the file mentions it. A script that keeps names of its own can't count on that. If a line is split in two, the old name stays with the half that keeps the old id.
- **A sketch point keeps its name too.** If a new line cuts a corner off, `plate/p2` is the edge above wherever p2 is now, next to the new side.

Another agent then attacked the names of the steps that exist today, with about 3,400 random builds. Of 35,500 lookups of a face by a name from another version, none found the wrong one. What it did find:

- **Round faces that just touch can break a solid, and Open CASCADE says nothing.** Some adds came out wrong, and those steps are now flagged. More often the solid was right, and joining its flush faces broke it. That now works on a copy, and the faces stay apart if the joined shape is broken.
- **A round face can stay in two halves** where something touches it exactly. Its name is then refused, although it looks like one face.
- **After later steps join two pieces again,** a click in the view can pick the name of the other piece. Both lie in the same plane, and the panel shows the name before you confirm.

**Not tested:** fillets that swallow a whole face, and real parts with many of these steps in a row. Edges of copies were tried since: see [Arrays](#arrays).

## Fillets and chamfers

Built for [issue 27](https://github.com/kdaquila/everydaycad/issues/27), in [blend.py](../engine/src/everydaycad/blend.py) and [blending.py](../engine/src/everydaycad/blending.py), with build123d 0.15.0 and nanocct 8.0.2.2 on the same PC.

### What Open CASCADE does wrong

- **It can crash.** A 60 x 40 x 15 mm plate with a boss of radius 3 on its edge took the whole process down when the edge beside the boss was rounded by 3 mm.
- **It can go on for ever**, where two walls only just touch, such as a rod that touches a wall. We refuse those before asking. We go by two edges that leave a corner in the same direction. The end of an earlier fillet does that too, beside the next edge, and Open CASCADE can go on from there. The difference is that one of those two is an inner edge and the other an outer one. In 240 random second blends beside a first one, 21 were refused for walls that weren't there. Of those, 12 work now, and none took longer than 0.3 seconds.
- **It can say "valid" about a solid with gaps.** Out of the random ones, 98.6% had gaps below 0.0001 mm, and the rest up to 0.42 mm. Those gaps are still there after saving and opening it.
- **It can let a new face run through another one**, and call that valid. A 5 mm bevel on a box with 2 mm walls came out inside the box, with the wrong volume, and saving and opening kept it so.
- **It can leave out what is in the way.** A 14 mm fillet beside a small boss took away the whole boss.
- **It can make a bevel that drifts.** On what was turned by most of a turn, a bevel between two cones gets narrower along the edge: 0.2 mm wide at one end and 0.15 at the other, on a part 200 mm across that was turned by 350 degrees. Full turns are exact. So the width is measured, and if it changes by more than 0.001 mm and 1%, the step is refused. Then the bevel can be drawn in the sketch.
- **Close to a full turn**, such as 359 degrees, it often can't round or bevel an edge beside a cone by more than a few tenths of a millimeter. Those are refused. At 355 degrees and after a full turn, the ones that were tried work.
- **It can save something else than there is.** An arc that ends on the axis, turned by about 300 degrees or more, came back from STEP as the wrong solid: a lens of 83 mm³ as one of 15,791 mm³. Such an arc is now turned as an exact spline, which comes back right. The tests for revolves save and open a few.
- **It says that faces it never touched were deleted**, or not, so that answer isn't used for names.
- **It fails about 2 to 3% more often on `raw`**, where flush faces are apart. Then we try the joined shape, and put the lines between flush faces back afterwards. If that doesn't work out either, the step is refused.
- **A cut that ends flush with a face left lines in the way** ([issue 424](https://github.com/kdaquila/everydaycad/issues/424)). A block on a plate was cut down to the plate, and a foot edge and the upright one beside it were rounded. Open CASCADE could do both on the joined shape, and we turned that down, for two reasons:
  - **At once:** rounding an upright edge uncovers a bit of the plate that was under the block. A line between flush faces that went up to the old corner then ends in the middle of the plate, and no longer keeps the faces beside it apart. So nothing said whose face it was. Now such a line goes on to the nearest border, and a face may get a bit that none had before.
  - **The upright one first:** the line leaves the corner in the direction of the wall, so it looked like a second wall that only just touches the first. Now the joined shape decides whether there is one.
  - Of 208 tries on random blocks, 42 failed before and none do now, as on plain blocks of the same outline. In a longer run, all 360 worked. The same goes for a key that was turned down to its shaft, a round one or a cone: of 80 tries, 22 failed before that work on a shaft without a cut, and none do now.
  - **On a cone, joining the flush faces can end in an error** ("Courbes non jointives") after a fillet that worked. Nothing said so, and the part couldn't be shown. Now those faces stay apart, with a line between them.
  - The foot first and then the upright one still mostly failed, as it did [on a plain block](#in-which-order). [A sharp twin](#fillets-that-dont-depend-on-earlier-ones) helps with that now.

So it runs in a process of its own, which is started again after a crash, and is stopped after 8 seconds of work, or a bit more for many edges. That is the time that the process really worked. On a busy computer it takes longer by the clock, and nothing is wrong with the step, so the clock only stops it after six times that. If it is stopped, the step is a problem, and everything else goes on. It needs a normal Python to start, so fillets don't work in a program with Python built in, such as Blender.

### What is checked, and what it costs

Each result has to pass all of these, or the step is refused:

| Check | Small part | 458 faces |
|---|---|---|
| Open CASCADE's own check | about 4 ms | not timed alone |
| No gap wider than 0.001 mm at any edge or corner | 2–9 ms | 29 ms |
| No new face touches one that it has no corner in common with | about 0.2 ms, once 60 ms | not timed alone |
| Everything that is gone was at a rounded edge | nothing to speak of | the same |
| The faces that changed are saved as STEP, opened again, and have the same size | 24–29 ms | 344 ms if it were the whole part, so it isn't |

- Saving and opening the whole part instead gave the same verdict on all 342 random ones that were compared.
- The check for faces that touch was compared with another way of telling: along a straight line through a sound solid, going in and out takes turns. Out of about 1,100 random blends, 600 of them on hollow parts, that found no broken solid that the check had let through, and it agreed on 32 that were broken. The check also refused 19 that the lines didn't object to. In 18 of those, the new face just touched the inside, which leaves no thickness there. The other one wasn't settled.
- A fillet on a small part takes about 55 ms in all, and 60–95 ms if it needs the joined shape. The very first one waits about half a second for the other process, which the app starts ahead of time.
- When something is refused, finding the edge and a size that works takes 0.4 to 2 seconds, and at most about 4 seconds of work more than one try.
- **After a change to a part with four rounded corners**, the page waits about 70 ms longer (one of 88 parts with 24 steps). For a part of 162 steps with 44 rounded edges at the end, a change near the end takes 1.9 s instead of 0.9 s. Undo takes 0.2 s, as rounded parts are remembered like any other step. `rebuild_speed.py` measures both.

### Names of edges

Random parts of boxes and rods were filleted and chamfered, changed, and blended again. Every name of an edge or a face from one version was then looked up in another, and compared with where it has to be: about 1,100 versions, 31,000 edges and 13,000 faces found, and none on the wrong line or surface. With revolves among the parts, it was done again for 460 versions, 17,000 edges and 7,000 faces, and again none was wrong. `uv run python tests/test_blend_names.py 0 1000`, from the `engine` folder, does it again, and a small part of it runs with the tests.

- **Another piece of the same line** was found 5 times out of 31,000. If an edge was cut in two and the piece you picked is cut away later, `plate/l1 & plate/top` can fit what is left. That was so before there were fillets, and what the name says is still true.
- **After a turn of exactly 180 degrees**, areas that touch the axis leave both ends in one flat face. Edges on either side of that can look just the same, so the step is a problem and says that nothing tells them apart. Edges of any other turn have a name, also the one on the axis.
- **An old face can grow a little** when a corner standing on it is rounded, as that uncovers some of it. It keeps its name.
- **A new face that nothing can name** didn't come up. If two would share a name, they say what they touch, or are counted, like any other.

**Not tested:** real parts with hundreds of rounded edges, and curves drawn with handles beyond a few shapes.

### Edges that only work another way

Built for [issue 360](https://github.com/kdaquila/everydaycad/issues/360). On a round bar with both sides cut flat, down to a round foot, Open CASCADE gave up on edges that there is room for. It wasn't the size or the shape, but how it goes about it:

- **Edges that run on into each other are followed in the direction of the first one.** The rounding around the top of the blade failed in one direction for each size from 0.1 to 0.5 mm, and worked for each of them in the other, on the same solid. Moving, turning, scaling or mirroring the part, other tolerances, and the three kinds of fillet that Open CASCADE has made no difference.
- **Edges that are apart can be too much at once.** The edges at the foot of the blade go inwards, and the rims of the foot beside them go outwards. Those of both sides failed together, and either side alone worked. It is the same if the blade has straight ends.
- **Which edge comes first can matter** where several meet. A rim before the foot beside it left gaps, and the foot before the rim didn't.

So after everything else has failed, it is tried in the other direction, in the opposite order, and one half after the other. Which edges were picked first makes no difference to that. Only edges that don't share a corner are taken apart, and those are done in both orders. If that doesn't give the same faces, they are in each other's way, as two edges with only a short arc between them, and the step is refused. So the result is that of one step. Taking the foot before the rim it touches as a step of its own is something else, as the rim then runs on into the upright edges. Each half has to pass all the checks.

- **Names are those of one step.** For names, Open CASCADE is asked which edge each new face came from. It gets one wrong in each stretch of faces that it can't make exactly: what belongs to the last edge, it says of the one before. In the other direction that is the first one. So the answers are turned into those of the usual direction, and if that isn't certain, as on a closed loop, the step is refused.
- **Checked:** 125 random single picks that worked in both directions had the same faces from the same edges. 169 random blends of several edges, which worked at once and in the other ways, had the same volume, and the same faces from the same edges and corners. 16 blends that had been refused were compared with the next sizes up and down, and all had a volume in between.
- **What it costs:** nothing where the first try works. On the real part, the end of the blade takes 0.9 s with 0.5 mm, and 0.2 to 0.3 s with 0.3 or 0.1 mm, about as long as refusing it took before. With 2 mm it is still refused, in 3.4 s instead of 2.6 s, but the message now says that about 0.53 mm works. All the fillets of that part in one step take 0.9 s, where the refusal took 0.4 s. On a small blade like it, a refusal went from 5.0 to 1.4 s, as a size that works is found sooner.
- **What still can't be done:** more than about 0.5 mm there, where the edges before it were rounded by 0.5 mm. The new rounding has to go around those corners, and they are no larger. And a bevel on the foot and the rims of a blade in one step is still refused, also on one side alone.

### Fillets that don't depend on earlier ones

Built for [issue 430](https://github.com/kdaquila/everydaycad/issues/430), in [blend_ways.py](../engine/src/everydaycad/blend_ways.py), for what the tables on [the order](#in-which-order) show: edges at once mostly work, and one after the other often don't. A step now tries all together, then the part as it is, and then a sharp twin. [The decisions](decisions.md) say what each does.

- **The sharp twin** is the part with every step but the fillets, or but the chamfers for a chamfer. If the part has both, one without either is tried last, as a fillet can also be in the way of a bevel. A twin is only built when something needs it, and is remembered like any other part.
- **Which edge is which** goes by place: some points of the edge on the real part have to be on one edge of the twin. An earlier fillet can have cut a bit off it, or have made it longer, as the wall beside it goes on.
- **An edge that goes round a rounded corner** is two edges with a sharp corner on the twin. That corner is rounded there first, and then both, so the sliver goes round as well.
- **The sliver** is the difference between the twin with and without the new fillet. The edges beside it that are round already are rounded on both, which makes a smooth corner. If that can't be put on the part, they are left out, and that leaves the crease or the notch.
- **Edges that meet go together.** If that doesn't work, they go one by one.
- **Every boolean is checked.** Open CASCADE sometimes gives back most of the part as the sliver, or nothing. So its volume has to be the difference of the two, it has to lie along its edge, the part has to change by just that, and the solid passes the same checks as any other fillet.
- **Poor corners** are found by looking at what is there: a wall at the end of the sliver that wasn't there before, or for fillets two round faces that don't run on into each other smoothly. Bevels always meet in a line, so only the wall counts for those. On 21 corners of a block and an L that were looked at by eye, the note was on the 9 poor ones and on no other.

**How often it helps.** One edge after the other around a corner of random small parts, half of them with something else in between, by the old way and the new one on the same parts:

| | Picks | Worked before | Work now | Parts where all work, before and now | With a note |
|---|---|---|---|---|---|
| Fillets | 527 | 450 | 475 | 194 and 215, of 235 | 7 |
| Chamfers | 722 | 661 | 672 | 216 and 227, of 246 | 1 |

- One that worked before fails now. There, an edge before it had failed, and works now, so the part isn't the same. An edge that still fails mostly fails on the twin too, also alone. So the kernel can't do it, and no order would help.
- **Chamfers get all three as well.** They fail less to begin with, so they gain less.
- **On plain parts it nearly always helps.** One edge at the foot of a block, a hole, and then the upright edge: that worked in 6 of 120 tries before. On such blocks and on an L, with two or three edges of random sizes around one corner and a hole in between, 88 of 90 sets of fillets and 317 of 323 sets of bevels work now. 5 and 13 of them have a note.

**What it costs.** With six of these runs at once on one PC, per pick:

| | Before, median | Now | Before, 95% within | Now |
|---|---|---|---|---|
| Fillets | 38 ms | 50 ms | 137 ms | 236 ms |
| Chamfers | 32 ms | 39 ms | 82 ms | 182 ms |

- Where the old way works as well, that is 50 and 40 ms. What takes longer is mostly what failed before.
- The worst took 10 s, as before. In another run that was 15 s and 10 s before. Open CASCADE was stuck in those. The new ways wait for it 3 s at a time and not 8, and the rescue starts nothing new after 4 s.
- The rescue is only tried where something round is near or on a face beside the edge, or where some of the edges are near each other. Without that, a part of 164 steps with a fillet of 40 edges that is too big took 6.6 s to say so, and not 3.0 s as before. Now it is 3.3 s.

**Names.** `uv run python tests/test_blend_names.py 0 75 meeting` rounds the edges of one corner in turn, changes sizes and order, and looks up each name from one version in the next. In 672 fillets and chamfers, 307 of them all together, 8,498 edges and 3,612 faces were found, and none in the wrong place.

- A corner has another name if it is made at once than if one edge runs on over the other. So it gets both.
- In a notch, a bit of an edge that was round already can show up again. It doesn't get its old name back, as nobody means that by it.

**Not tested:** real parts with many fillets and other steps in turn.

### Beside a curve without a handle

Built for [issue 179](https://github.com/kdaquila/everydaycad/issues/179). The pen makes such a curve in a corner, as in an arch. It stands still at that end and is infinitely bent there, and Open CASCADE refuses every edge beside it.

- **A tiny other end is enough.** If the first try fails, the last 0.001 to 0.03 mm of the curve gets an even bend, on a copy in the helper process. That moves it by less than 0.00001 mm. Then it is tried again. What worked on the first try is as it was.
- **Only a nudge isn't enough** for the curve's own edge. With a handle of 0.000001 mm, the edges beside it work, but the curve is still bent more tightly there than the fillet is round.
- **Which amount works is a matter of luck.** On 120 rims of random outlines, each of four amounts did about 95, and one of them did 116. So they are tried in turn.
- **It can't be done for all parts.** At first, every extrude was made with such an end. Then 4 of 8 random tapers came out broken, others took ten times as long, and volumes were measured up to 0.013% wrong. So a changed side becomes a free surface after the fillet, as Open CASCADE measures those piece by piece.
- **With a taper** the curve only gets the nudge, as the bend doesn't fit a slanted side. The edges beside it work, and mostly not its own, where the corner is.
- **Checked:** the rim of an arch, against a volume worked out by hand. 26 random rims also kept their volume in STEP, and could be cut, added to and rounded again. The names are those of an arch with handles.
- **A bevel along a curve is often refused as uneven**, with handles too. That has nothing to do with this.
- **A short handle doesn't help.** The curve's own edge does worse with one of 1 or 5 mm than with none. A smooth point does help. The message only says what is in the way, as it advises nothing that was not tried on the part (issue 371).
- **Two such curves that meet in a corner,** as at the tip of a drop, look as if they ran on into each other smoothly. So that refusal is tried again too.
- **A hole all the way through** has other curves at its rims. The cut goes on past the face there, so Open CASCADE works them out again, in 86 points instead of 4. They get the curve of the side back first. A hole with a depth doesn't need that.
- **Turned parts** work in the same way. An end on the axis stays as it is, as with another one Open CASCADE calls the tip there broken.
- **Still refused:** the curve's own rim in a loft, and where the end has another size, and mostly with a taper. The message names the curve, or a size that works.
- **What is left of a changed curve** can still be used in a sketch, which gets its old points, and its side can still be cut through.

### What can be rounded, and what can't

Tried for [issue 369](https://github.com/kdaquila/everydaycad/issues/369) on 2026-12-30 and 31, with Open CASCADE 8.0.2, build123d 0.15.0 and the app's own checks. The scripts are in [experiments/fillets](../experiments/fillets/). The parts are random ones: a base, with up to three things on it or in it, and often a fillet from before. **So these are not the rates on real parts.** They show which cases are harder than others.

**Room** here is what the geometry allows: the largest ball that touches both faces all along the edge, before it gets to the next edge. For a chamfer it is how far both faces go. It is a careful guess and not a hard limit, as Open CASCADE often gets past it.

#### What to know first

- **Up to the room it mostly works.** Of 1,387 single edges, 97% could be rounded with 0.05 of the room, 91% with 0.8 of it, and 88% with 0.95. Between two flat faces those were 98%, 94% and 92%.
- **Past the room it often still works.** The largest size was within 5% of the room for 52% of the edges, but larger for 37%, and more than twice the room for 21%. For 497 chamfers those were 61%, 23% and 9%. So the room must not be used to refuse a size. See [the largest size](#the-largest-size).
- **In all, 94% of 6,935 fillets that there was room for worked,** and 91% of 2,485 chamfers.
- **A corner should not be left half rounded.** That did the most harm of all, see [the order](#in-which-order).
- **A smaller size often doesn't help.** Of 407 fillets that failed though there was room, 127 worked with at least half the size, 80 more with a quarter or a tenth of it, and 200 with none that was tried.
- **The angle alone makes no difference.** On plain wedges with two flat faces, from 10 to 340 degrees, all worked up to 0.95 of the room, and none at 1.05 (8 parts for each of 27 angles). From about 174.3 to 185.7 degrees there is nothing to round, as Open CASCADE takes that for smooth. On the random parts it was a little harder with an angle under 75 degrees: 255 of 285 fillets worked, and 104 of 140 chamfers. Other things may play a part there.
- **The other ways that the app tries hardly ever help on these parts:** 2 of the 6,935 fillets, and 2 of the 2,485 chamfers. They are for special parts, such as [the blade](#edges-that-only-work-another-way).

#### The largest size

For each edge, the largest size that works was looked for to about 2%, by going up from the largest one that worked until one failed. An even larger one could still work after that.

| What the room ends at | Fillets: edges | Largest is under 0.95 of the room | About the room | Over 1.05 times | Over twice |
|---|---|---|---|---|---|
| The far end of the edge where the fillet ends | 874 | 9% | 57% | 33% | 19% |
| A bend tighter than the ball | 200 | 15% | 26% | 60% | 37% |
| Another sharp edge | 167 | 12% | 60% | 27% | 15% |
| The seam of a round face | 92 | 6% | 46% | 48% | 21% |
| An edge behind the faces | 33 | 18% | 42% | 39% | 21% |
| All, with the few others | 1,387 | 11% | 52% | 37% | 21% |

Seen by eye on eight of those that went past it: the fillet swallows a short edge or a whole narrow face beside it, or goes on over the next face. That is valid, and mostly what a person would expect. Many are also poor: 37% of those that worked at 1.05.

#### By what the edge is like

Each edge counts in the first row that fits. "All sizes" are 0.05, 0.2, 0.4, 0.6 and 0.8 of the room.

| The edge | Fillets: edges | All sizes work | No size works | Chamfers: edges | All sizes work | No size works | What helps |
|---|---|---|---|---|---|---|---|
| Runs on into the end of an earlier fillet, and so runs out to nothing | 24 | 12% | 83% | 10 | 10% | 80% | Nothing afterwards. Do it in the same step as the earlier one, or before it |
| Ends at another smooth seam | 9 | 56% | 33% | 10 | 10% | 20% | For chamfers a smaller size, 14 of 25 times |
| Ends where four or more edges meet | 5 | 4 of 5 | 1 of 5 | 0 | | | Too few to say. See [tips](#where-many-edges-meet) |
| Open rim of a cylinder or cone, up to a round face, such as a hole through the rim | 65 | 63% | 12% | 15 | 53% | 13% | For fillets, the edges beside it in the same step, 35 of 81 times. Or a smaller size, 44 of 81 |
| Inner edge, and at its end one inner and one outer edge | 97 | 88% | 1% | 30 | 77% | 7% | A smaller size: 20 of 25 fillets, 15 of 22 chamfers |
| Outer edge, and at its end one inner and one outer edge | 222 | 91% | 1% | 80 | 82% | 5% | A smaller size: 45 of 51 fillets, 21 of 44 chamfers |
| Beside a free curve | 86 | 85% | 0% | 37 | 70% | 8% | A smaller size: 25 of 26 fillets, 5 of 25 chamfers |
| Closed loop, such as the rim of a hole | 157 | 99% | 0% | 60 | 85% | 0% | A smaller size |
| All other inner edges | 92 | 95% | 0% | 18 | 89% | 0% | A smaller size |
| All other outer edges | 630 | 95% | 1% | 237 | 97% | 1% | A smaller size: 54 of 85 fillets, 8 of 20 chamfers |

The first rows are few edges, so take those shares as rough. "What helps" counts tries and not edges.

- **A chamfer isn't easier than a fillet.** In place of the 407 fillets that failed, a chamfer of the same size worked 46 times.
- **Something behind the face is in the way too.** A corner of a plate can be rounded until it gets to the pocket behind it. That can be worked out before, and is part of the room here. A flat look at the two faces misses it.
- **The invisible seam of a round face can be in the way,** as the line where a cylinder closes on itself is an edge for Open CASCADE. For 92 of the 1,387 fillets, that line was the nearest one. On a blade, 0.95 of the room up to its seam worked, and 1.05 didn't.
- **A cone's seam can spoil its rim.** With a hole through the rim of a cone, 19 to 23% of 26 rims failed at each size up to 0.4 of the room if the seam was anywhere else. With the seam inside the hole, none of 14 did up to 0.2. On one cone, turning the seam made the difference between no size and all three that were tried. On cylinders 0 to 7% failed, wherever the seam was.
- **Such a hole through the rim takes away room.** At 0.8 of it, 14 to 65% worked on cylinders and cones.
- **A size that works doesn't always mean that smaller ones do:** on 12 of 1,387 edges for fillets, and 16 of 497 for chamfers. So looking for the largest size by halving can miss some, but seldom.

**The plainest parts that still fail.** The first failure of each edge, up to 0.8 of the room, was tried again on parts with less on them. Of 210, 28 still failed on the bare base, and 131 with one thing on it. 147 needed no fillet from before. What came up most:

- One of the curved or straight edges at the ends of a bare blade or flat rod, where a flat side cuts the round one: 8.
- An edge along the wavy side of a bare plate: 5.
- A plate or disc with a round boss that sticks out over its edge, and the edge that runs into the boss: 17.
- A cone with a hole or a pocket through it: 10.
- An edge that runs out beside an earlier fillet: 30. All of these need that fillet.

#### In which order

This is how Open CASCADE does on its own. [Later the app got ways around it](#fillets-that-dont-depend-on-earlier-ones).

The plainest case is a block on a plate, with two edges at its foot and the upright one between them. 60 random sizes, both ways round:

| Steps | Worked, of 120 |
|---|---|
| All three in one step | 120 |
| The upright one, then one or both of the foot | 120 and 120 |
| Both of the foot, then the upright one | 120 |
| One of the foot and the upright one, in one step | 120 |
| **One of the foot, then the upright one** | **6** |
| One of the foot, then the other two in one step | 0 |

The end of the first fillet leaves a curve that the upright edge runs on into, and mostly that is where Open CASCADE gives up. The other direction and a chamfer didn't help either, in 144 tries each on two such blocks, and a chamfer in none of the 234 that failed here. What does is to take the first one back.

Two to four edges of the random parts that share a corner or a face, 592 sets, each at once and one after the other in up to six orders:

| Fillets | Tries | Clean | Poor | Fails |
|---|---|---|---|---|
| All outer or all inner, one size: at once | 204 | 95% | 0.5% | 4% |
| The same, one after the other | 924 | 76% | 6% | 17% |
| All outer or all inner, several sizes: at once | 146 | 91% | 8% | 1% |
| The same, largest first | 129 | 81% | 9% | 11% |
| The same, smallest first | 129 | 74% | 1% | 25% |
| Inner and outer ones, one size: at once | 75 | 89% | 0% | 11% |
| The same, all the inner ones first | 121 | 55% | 5% | 40% |
| The same, all the outer ones first | 123 | 36% | 2% | 62% |
| The same, mixed up | 138 | 17% | 2% | 81% |

- **At once is best for fillets.** Of 448 sets that worked at once, 30 worked in no order at all. Of the 25 that didn't work at once, 9 did in some order.
- **Chamfers are different.** At once, 14% of 119 sets failed, and mostly those with inner and outer edges: 11 of 27. With the best order, 4% did. So for chamfers it is worth trying one after the other. With several sizes, the largest should come first: 76% clean, and 35% with the smallest first.

#### Poor corners

These pass all of the app's checks, but look bad: valid and closed, with a tiny edge or a notch at the corner. What counts here:

- **A sliver:** a new edge shorter than a tenth of the size.
- **A step:** a short new piece in the border of an old face, less than half the size long, that turns off by 8 to 60 degrees and ends more than a fiftieth of the size off the line.

Between two faces that are nearly flush, the width of the new face counts in place of the size, if it is less.

What is left of an old edge doesn't count. The first known case was a round bar with both sides cut flat. Its four upright edges and one long top edge were rounded by 0.5 mm in one step, and the curved ends of the top in the next. That left edges as short as 0.014 mm and steps of 0.045 mm.

80 random parts with upright edges and a top were rounded in five ways, each with five sizes for the top:

| Steps | Tries | Clean | Poor | Fails |
|---|---|---|---|---|
| All at once | 400 | 85% | 13% | 2% |
| Upright edges, then all of the top | 400 | 84% | 8% | 8% |
| All of the top, then the upright ones | 400 | 54% | 1% | 45% |
| **Upright ones and part of the top, then the rest** | 400 | **25%** | **32%** | **43%** |

The fifth way, the upright ones, part of the top and then the rest, came out just like the second. Once the upright edges are round, the top is one run, and Open CASCADE takes all of it anyway.

- **It is the same rule again:** what makes poor corners is a corner that is done in part.
- **One of the first two ways was clean for 384 of the 400.**
- **One order crashes Open CASCADE.** With the top 1.1 times as large as the upright edges, doing those and part of the top first, and then the rest, crashed it on 17 of 80 parts. Each was tried twice. The app survives that, as it asks another process.
- **The top a little larger than the upright edges is bad in one step.** With 1.1 times the size, 65% of 80 were poor, and none with the same size or half of it. The edges are tiny, 0.04 to 0.1 of the size, and hard to see. Upright edges first, then the top, was clean for 90% there.
- **On slanted sides, the upright edges first leave a notch.** That is easy to see. Of 55 tries on such parts 24 were poor, nearly all with that notch, and no other part had it. In one step, only those with a slightly larger top were poor.
- **Single edges are seldom poor:** 1.0% of the fillets that worked, up to 0.8 of the room. At 0.95 it is 12%, as only a narrow strip is left beside the fillet.
- **It can be told from the finished shape.** The two measures above need nothing else than the shape before and after, and which faces came from which. Seen by eye in close-ups: the blade in both orders, two tapered blocks, a blade and a rod with a slightly larger top, and tips with five and six edges.
- **At a tip of five or more edges the measure is too strict.** One rounded edge cuts its neighbors short there, which is right.

#### Where many edges meet

The reference for [`Build`](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/BRepFilletAPI/BRepFilletAPI_MakeFillet.hxx#L290-L306) names two cases that it can't do: a fillet that ends in a corner of four or more edges, and one that isn't fully inside the face it ends at. The first is only partly true. Tried on tips where all sides are alike, and on uneven ones, where each side has its own direction and slant. One edge up to the tip nearly always worked, up to 0.8 of the room: 1 of 130 uneven ones failed at 0.8, and none of the 200 even ones. Several of them at once, with a tenth of the room, failed this often:

| Edges at the tip | Even: tips | Two of them | All of them | Uneven: tips | Two of them | All of them |
|---|---|---|---|---|---|---|
| 3 | 40 | 0% | 0% | 40 | 0% | 0% |
| 4 | 40 | 10% | 0% | 38 | 8% | 3% |
| 5 | 40 | 8% | 0% | 33 | 33% | 36% |
| 6 | 40 | 0% | 0% | 15 | 40% | 33% |
| 8 | 40 | 0% | 0% | 4 | 3 of 4 | 3 of 4 |

So with five or more uneven edges, about a third fail. Even tips are the lucky case.

#### Why Open CASCADE gives up

Read in its code, at the tag `V8_0_2`. It rounds each run of edges by itself, then the corners between them, and corners only if all runs worked. One failure stops all of it.

| When | Why | Where |
|---|---|---|
| Taking an edge | It has only one face, as a seam does | [Builder_1](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_1.cxx#L908) |
| | Its faces are within 0.1 rad (5.7 degrees) of smooth | [Builder_1](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_1.cxx#L914), [ChFi3d](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d.cxx#L256) |
| Along a run | It finds no place where the ball touches both faces, to start from. Mostly the size is too large | [Builder_2](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_2.cxx#L1112) |
| | The ball gets to the end of a face, and there is no face to go on to, or that one goes on smoothly | [Builder_2](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_2.cxx#L1338-L1346), [and here](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_2.cxx#L2624) |
| | It loses its way while rolling along | [Builder_2](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_2.cxx#L2938), [FilBuilder](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_FilBuilder.cxx#L1812) |
| | The new face would be twisted, as its two borders cross | [Builder_2](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_2.cxx#L3451) |
| | No smooth surface goes through the points it found | [FilBuilder](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_FilBuilder.cxx#L1643) |
| | A few exact cases of flat and round faces aren't written | [ComputeData](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFiKPart/ChFiKPart_ComputeData.cxx#L211) |
| A run that ends at a corner | The fillet doesn't cross the face at its end, or is too large for the edges there | [Builder_C1](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_C1.cxx#L1008), [and here](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_C1.cxx#L1172) |
| | With four or more edges it goes from face to face around the corner. That stops if there are too many, or if it doesn't cross one of them | [Builder_C1](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_C1.cxx#L2478), [and here](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_C1.cxx#L2689) |
| Two runs at a corner | The two fillets don't meet, or the way they do isn't one that it knows. Mostly an inner and an outer one | [FilBuilder_C2](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_FilBuilder_C2.cxx#L866), [and here](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_FilBuilder_C2.cxx#L1003) |
| Three chamfers | A corner that lies on several faces isn't written | [ChBuilder_C3](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_ChBuilder_C3.cxx#L424) |
| More runs | It can't put the edges and faces around the corner in order | [Builder_CnCrn](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_CnCrn.cxx#L1391) |
| At the end | Two fillets cross each other on a face | [Builder_0](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_2/src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_0.cxx#L3440) |

**It can say where it stopped, and the app doesn't ask.** After a fillet that failed, `NbFaultyContours`, `StripeStatus` and `NbFaultyVertices` give the runs and corners that went wrong. For all 154 single fillets that it gave up on, that named the place: a corner 111 times, and somewhere along the edge 43 times. A chamfer has nothing like it.

**But most failures aren't its own.** Of the 407, the other 253 came from the app's checks: Open CASCADE said it was done, and the solid was broken (89), had gaps (38), left something out (25) or couldn't be saved (16). For 85 the app didn't even ask, as the edge runs out between two faces that touch.

#### How long it takes to find out

On 40 of the small parts here, with one process (`trials.py times`):

| | Half of them | 95% of them |
|---|---|---|
| One try, with all checks | 18 ms | 52 ms |
| The largest size, by halving 7 times | 126 ms | 520 ms |
| Working out the room, and how each edge ends, in Python | 107 ms | 443 ms |

A try that fails takes no longer than one that works. Trying several edges at once took 36 ms for half of the sets and 165 ms for 95%, with a second process at work.

#### What this can't tell

- **It isn't a complete rulebook.** On the end of [a blade](#edges-that-only-work-another-way), the direction alone made the difference. Even with all that is known here, only trying tells for certain.
- **Why the end of an earlier fillet stops the next edge** is only known from trying. The code says that it finds no place to go on, not what would have to be different.
- **Why a cone's seam matters** and a cylinder's doesn't isn't known.
- **Not tested:** real parts, shells and drafts, sizes that change along the edge, revolves of less than a full turn, more than four edges of a random part in one step, and Linux.

## Arrays

Tried for [issue 41](https://github.com/kdaquila/everydaycad/issues/41), before the tool was built.

**Can edges of copies have lasting names? Yes.** Every face of a copy says which copy it is on, as in `row/3(peg/top)`. So an edge between a copy and the part is different from that of every other copy, without anything more: `plate/top & row/3(peg/l1)`.

- Random plates with a row or a ring of round and square pegs or holes were built, 529 in all. Copies overlapped, touched, cut the top in two, crossed a groove, hung over the side or were skipped. Then the count, the spacing, the size, the plate or the groove was changed, 1,587 times.
- Of the names of edges on copies, 26,278 were found again, and none was on the wrong edge. About 5,300 were refused, mostly as that copy or that edge wasn't there any more.
- **Copies that lie flush share a face.** Their tops become one, and that goes by its oldest name, as all flush faces do. So an edge at the far end of a row of touching pegs can be called `peg/top & row/2(peg/l2)`. That was so for 770 more of the names that were found.
- About 6% of all edges were only counted, as nothing told them apart. Those can't be picked, as before.
- **The number has to stay with the copy.** The original is 1 and the first copy is 2, whatever the count is. A copy that is skipped leaves its number free.

**What does a cut do on a copy?** Moved as it is, it can stop too early. In a part with steps of 10, 20 and 30 mm, a hole through the lowest one only got 10 to 12 mm deep in the others. So a cut through all, to the next face or up to a face is worked out again where the copy is. One with a distance is only moved.

**Speed.** All copies have to go in one cut. One after another, 100 holes take 1.4 s, and not 0.12.

| Round holes in a plate | 100 | 400 | 900 |
|---|---|---|---|
| Making the copies | 0.005 s | 0.02 s | 0.05 s |
| Cutting them all at once | 0.12 s | 0.57 s | 1.8 s |
| Checking the solid | 0.02 s | 0.19 s | 0.9 s |
| Joining flush faces | 0.03 s | 0.26 s | 1.2 s |
| Naming everything | 0.02 s | 0.09 s | 0.4 s |
| A bevel on every rim, in one step | 0.5 s | 3.7 s | not tried |

In the app, a change of the count or the spacing shows after 0.3 to 0.6 s for about 100 holes, and about 2 s for 400. That was measured with a grid, which is an array of an array.

## Shells

Built for [issue 206](https://github.com/kdaquila/everydaycad/issues/206), in [shell.py](../engine/src/everydaycad/shell.py) and [blending.py](../engine/src/everydaycad/blending.py), with the same versions and in the same helper process as fillets.

- **Uneven, outward and closed walls all come out exact, if they fit.** That is with `BRepOffset_MakeOffset`, sharp corners and the setting that looks for every crossing. For a closed one it only gives the new skin, so we put the two together.
- **If they don't fit, it often gives a wrong solid and calls it valid.** A box with walls that are too thick came back whole. So every wall is measured: there has to be something in the middle of it, nothing behind it, and no new face may be nearer to an old one than its wall is thick.
- **Uneven walls at a blunt corner** make that measuring hard, as one wall goes on over the face beside it. The first version refused 17 of 39 random outlines, many of which did fit.
- **Random outlines:** 355 prisms with 3 to 8 sides, uneven walls, inward and outward, with the top open, were compared with walls that were worked out from moved lines. All had the right volume, or were refused where the lines leave no room. Forty of them are in `test_shell.py`. The others were run once, by hand.
- **Curved ones** were only tried one by one: rods, balls, rings, cones, ellipses, tees and rounded boxes, about 60 shapes. The volumes that could be worked out by hand were right.
- **A rounding with the same radius as the wall** fails, up to about 0.01 mm apart. It is refused, and says so. Clearly thinner or thicker works.
- **A curve that ends at a point without a handle** can't have a wall, as nothing tells which way it goes there. That is refused too, with the curve.
- **Flush faces can fold.** Where two of them meet at a corner, a bit of the new skin can lie on itself, looking the wrong way. The volume is still right, so `_check_folds` looks at which way each new face points. The joined shape then gives a good one, with sharp corners.
- **A wall can't stand on an open face**, such as the side of a post on an open top. The rim would face up on one side of that corner and down on the other. If both are open, it works.
- **Two things had to be put right afterwards.** With outward walls and an open face, the solid comes back marked as reversed, and then none of its edges can be rounded. And where a bottom rounding is half as big as that of the corners, its inside comes back as a surface that a STEP file can't hold, although it is a plain torus.
- **Refused, although it could be thought of:** faces that run on smoothly into each other with different walls, or with one of them open. Also a part in several pieces, one that is hollow already, and one that would fall apart, such as a blind hole in a face that is opened.
- **Time:** mostly 60 to 250 ms. Rounded boxes take 0.4 to 1.4 seconds and curves like an ellipse up to 3, as measuring those is slow. It is stopped after 25 seconds of work, or a bit more for many faces, as walls outward from a curve take 2 to 8.

## Widths that change along the way

Built for [issue 107](https://github.com/kdaquila/everydaycad/issues/107), in [moved.py](../engine/src/everydaycad/moved.py), [profile.py](../engine/src/everydaycad/profile.py) and [tapering.py](../engine/src/everydaycad/tapering.py), with build123d 0.15.0 and nanocct 8.0.2.2 on the same PC.

Open CASCADE has two ways to lean the sides of an extrude. Both were tried on random outlines of lines, arcs and curves, some with holes, that got 0.6 mm narrower over 10 mm:

| Way | Outcome |
|---|---|
| `BRepOffsetAPI_DraftAngle` | 41 right, and 60 gave an error |
| `LocOpe_DPrism`, which is what `extrude(taper=)` in build123d uses | the whole process crashed at about the 30th outline |
| Our own | 101 of 101 right |

So the solid is built by hand. The outline is moved in the plane first, with corners kept sharp, and the faces are put between the outlines of each height.

- **Lines make planes, and arcs make cones and cylinders**, all exact, so other programs see them as what they are. Only curves need splines, within 0.000001 mm where they are checked.
- **Checked** on 280 random outlines with random widths. All 173 shapes that were built were valid, came back whole from STEP, had gaps up to 0.0000006 mm, and had the volume that was worked out without Open CASCADE.
- **What was refused** was checked too, in the last 140. In 39 of 50 cases, some part of the outline did come too close to another part, a little beyond where it was said to stop working. The others were nearly all corners between curves that bend away from each other as they move. One of those was looked at closely, and was right.
- **It takes** 30 to 70 ms on average, and up to half a second for a long outline with curves.
- **Refused:** an outline that closes up, a line or arc of which nothing is left, one that runs into itself or into a hole, and corners sharper than 1 degree. How far it can go is found by trying. A single curve that ends where it starts needs a point somewhere on it first.
- **Exactly to a point doesn't work**, such as the tip of a drill. It has to stop just before.
- **An end size is exact, and made in the same place** ([issue 168](https://github.com/kdaquila/everydaycad/issues/168)). Handles and conic weights are scaled, so no spline has to come close to anything. A circle that isn't scaled about its own center has a slanted cone for a side, which Open CASCADE has no surface for. It is an exact spline, between edges that are still real circles.
  - `BRepGProp` without a precision is 0.1% off for the volume of such a side, so [measure.py](../engine/src/everydaycad/measure.py) asks for one.
  - To end at the right size when something stops it, `settle` first pushes the outline at its end size straight on. The farthest place where that is stopped is where the real one ends. Then it checks, and tries again if something was only in the way of one of the two.
- **Reused like any extrude.** The taper and widths are in the text of the step, and so in its key. In 108 random sessions of eight edits each, with tapers and widths in the files, every rebuild was the same as one from scratch.

### Where a corner runs into a curve

Built for [issue 123](https://github.com/kdaquila/everydaycad/issues/123). The pen makes a curve without a handle in a corner. Such a curve is infinitely bent at that end, so there is nothing beside it to move it to.

- **Where a corner opens, both sides go on straight** along their tangent until they meet, whatever handles are there ([issue 180](https://github.com/kdaquila/everydaycad/issues/180)). At first, a curve went on along itself and an arc along its circle if that worked, and only otherwise straight. So the shape jumped where one took over from the other: a block with an arc that bends in got 1.9 mm less wide when it moved out by 2.2 mm instead of 1.9.
- **A corner that opens one way closes the other way.** So an outline has other straight bits for what is wider than the sketch than for what is narrower. A piece that goes from one to the other is made of both halves, but each side is still one face all the way up.
- **Too short to see:** a straight bit shorter than 0.00001 mm is left out, and its two ends are one place. Otherwise a tiny move at a nearly flat corner was refused, or came out broken. Corners that turn less than 0.0001 radians get none at all, as it makes no difference there.
- **An upright edge beside a curve** can be 0.000002 mm off, as the side it is on is a spline. At first it had to be exact, so a width without a taper was refused as broken at some sizes and not at others.
- **Checked that nothing jumps** on 53 outlines, 24 of them random, at 22 tapers and widths each. All 869 solids that were built are valid, and each one that worked before still does. 60 more work now, most of them with a piece from wider to narrower. Volumes changed by up to 0.9%, at a taper of 60 degrees, and by up to 0.04% at 8 degrees or less. It takes as long as before.
- **How far the straight bits run** is `distance * tan(turn / 2)`, for curves as for lines. In the sharpest corner that is allowed, 1 degree, that is 115 times the distance. Sharper ones are refused, as before.
- **The straight bit is a flat face of its own**, `tip(s1)`. At first it was part of the spline of its curve. That was exact by itself, but a spline that is suddenly straight has a jump in its speed or its bend, and Open CASCADE is bad at crossing those: a cut that went on past the part was up to 0.2% off, with edges that were loose by up to 4 mm, or was refused. All of it still counted as valid. With two faces the edges are within about 0.0001 mm, and arcs stay real cones.
- **Sometimes a curve folds over right at its end**, when it bends toward the side it moves to. What folds is cut off, where the flat bit or the other side crosses the rest.
- **That only works without a handle.** A very short one makes a curve fold over a bit past its end, which stops it there. With 0.01 mm that is after 0.2 mm, and it says so. A curve that bends the other way, as in an arch, can go on.
- **Near such an end, a corner can't be worked out**, as the two sides are nearly in line. In the first 0.0003 of the curve it is scaled down from where it can be.
- **What folds has to be cut off from the edges too**, not only hidden behind their ends. Otherwise 5 of about 70 solids came back broken from STEP, as another place on the edge was taken for the corner.
- **Checked** on about 110 random outlines with curves that miss a handle, 56 with arcs beside such curves, and 85 that were cut right through a plate. Those that were built were valid, before and after a hole was cut through them, and came back whole from STEP. Their volumes were compared to [Clipper](https://www.angusj.com/clipper2/), which moves an outline of short lines. Most are within 0.02% of it. At a very sharp corner the short lines point a bit off, which makes a long tip much shorter or longer. The three that were off the most for that reason, up to 1.2%, were compared with a count of all the places within that distance on a fine grid, and are within 0.002% of that. GEOS, which Shapely uses, was up to 6% off for such outlines, and worse with shorter lines.
- **It takes** 0.2 to 1.5 seconds. Curves with a tiny handle took over a minute when they got narrower, and now take 2 seconds, as only the hard places of a spline get more pieces.

**Not tested:** handles shorter than 0.001 mm. They are rounded in the file, so they can point the wrong way.

## Sweeps

Tried out for [issue 204](https://github.com/kdaquila/everydaycad/issues/204), before and while [sweep.py](../engine/src/everydaycad/sweep.py) was made. Everything goes through `BRepOffsetAPI_MakePipeShell`. The volume of a sweep is known without it: the area times the way that its middle goes, plus or minus what the turns make. About 950 random ones, with rectangles, circles and tubes along lines and arcs, were built and compared with that. The others were refused with a plain message.

**"Valid" isn't enough.** Open CASCADE calls many sweeps valid that run into themselves, or that miss half of their volume. So each one is checked in three ways: the volume, that every face has a name, and `BRepAlgoAPI_Check`, which finds a shape that crosses itself. That takes 0.01 to 1.5 seconds along a path. On a coil of 30 turns it took over 40 seconds, so a helix is checked by its outline instead: whether the next turn touches it, in the plane through the axis.

### Along a path

- **The setting for turns has to be given.** The default is silently wrong at every sharp turn. "Right corner" (cut at an angle) and "round corner" are exact between straight lines.
- **A turn cut at an angle beside an arc or a curve comes out broken**, so that is refused. A rounded one works, also beside an arc. Beside a curve it works with a rectangle, but not always with a circle.
- **Below 0.573 degrees no turn is made**, and the pieces just come apart. From 0.05 degrees on that is refused. Smaller ones count as smooth.
- **An outline that crosses the line that a rounded turn pivots on** can come out broken, and so can a side with both ends on that line. Such sides are cut there first, and halfway in between, and get one name again after it. For a circle with its middle on the path, it depends on where its seam is. If the best place fails, up to three others are tried.
- **A circle that crosses that line off its middle** keeps two faces on each rounded turn. They share their name, so nothing can go by one of them alone, and the message says so. Joining them breaks the solid.
- **Rounded turns come as trimmed revolved surfaces**, even where they are plain cylinders. Those of straight lines are made real cylinders, so that a sketch or an axis can go by them. `ShapeCustom_SweptToElementary` should do that, but leaves them alone, or crashes the process if the surface isn't trimmed.
- **A closed path** works if it is flat, or if the outline comes back as it left. Going around some paths in space turns it a bit, so the ends don't fit, and that is refused.
- **An edge of a coil can be a path too.** A circle or a tube along it took about a second. A rectangle ended within 0.013 mm of where the least twist would put it.
- **A curve that comes back exactly the way it went**, like the top of a handle, makes nothing. At 179.9 and 180.1 degrees it works. So it is swept in two halves.
- **A curve without a handle** has no direction at its end, so it is refused with that reason.
- **On a closed path of curves, the sides of the longest one are in two faces**, as it starts in the middle of that. Those share a name, so no later step can use them. Another size can make another one the longest.
- **Known gap:** with a rectangle on a closed path of just two pieces with rounded turns, two edges on the inside can't be told apart. Both are refused as names.

### Along a helix

- **It has to be told which way is up** (`SetMode` with the axis). With the default, the outline slowly tips over, and at 50 turns nothing was built. With it, 10 to 30 turns are exact to 0.00000004 of the volume.
- **A helix has to be made in quarter turns.** Each line of the outline then makes a face for every quarter. With longer pieces Open CASCADE often misses where a side meets something else:
  - As one long face, a thread that ran out of the end of a rod or a nut mostly wasn't cut at all. A rod that ended inside a coil went wrong 8 times out of 8. All of it was "valid", and in some cases "what is left" and "what is shared" still added up to the whole.
  - With a face for each turn, a flat cut through a round coil was off by half a turn in 3 of 10 cases.
  - With quarter turns, all of about 70 cuts and adds came out right, or as something that isn't valid and is refused. It is also faster. Tolerance, turning the rod's seam away and making the coil turn by turn into one curve didn't help.
  - One long edge also loses turns by itself: at 50 turns, 42% of the volume was gone.
- **Every add and cut of a helix is measured**: what is left has to be the part without what the two share. If it isn't, the step is refused. So is any other step where the volume stays the same although the two overlap.
- **The seams between the quarters don't show in the app** (a picture from Python still has them), as they are treated like the seam of a round face (`first_piece` in [naming.py](../engine/src/everydaycad/naming.py)). So edges along a coil are whole and have lasting names. Its sides are only counted, as in `coil/o1 (3 of 32)`.
- **A thread leaves a strip of the rod for each turn, and Open CASCADE ends each one at the seam of the round face.** They can't be joined into one face, as that would go round more than once. So those ends are hidden in the same way, and the long edges of a thread are whole. An edge that is such a seam has two curves on its surface (`BRep_Tool.IsClosed`).
- **A ridge whose foot lies exactly on the rod** only touches it along a curve. That often gives a broken solid, and is refused. With the foot a little inside the rod it works.
- **A coil that was drawn crashes the converter** that is used to measure it exactly (`BRepBuilderAPI_NurbsConvert`), and the engine with it. A copy without its triangles works.
- **Adding it to something, or cutting it out, is the slow part.** With a rod through the middle, by the number of turns, and with measuring it:

| Outline | 3.3 turns | 12 turns | 50 turns |
|---|---|---|---|
| Thread shape, straight lines | 0.6 to 0.8 s | 2.5 s | 11 s |
| Circle | 1.2 s | 4.4 s | 20 s |

- A coil on its own takes about 1 second for 200 turns. A hollow one of 50 turns takes 1.3 seconds, as the hollow is put into the solid as a shell. Cutting it out took 14. Drawing takes seconds more for long ones.

## Lofts

Made for [issue 205](https://github.com/kdaquila/everydaycad/issues/205). [meeting.py](../engine/src/everydaycad/meeting.py) says which places meet, and [loft.py](../engine/src/everydaycad/loft.py) builds the solid with `BRepOffsetAPI_ThruSections`.

- **Open CASCADE can match outlines with different numbers of lines itself** (`CheckCompatibility`), but doesn't say which piece came from which line, and it twists. So both outlines are cut into as many pieces first, and that is turned off. Then the sides come in a known order, and get their names from that.
- **Which corners meet:** sharp corners go to sharp corners, whichever way round twists the least. Those left over end up along a line of the other outline. An outline without sharp corners, such as a circle, is turned to where all of it is nearest. What a person matched comes first, and the rest goes by that.
- **A side goes by a line of an outline and its neighbor**: `vase/l1(s1-s2)`. So a name stays when a size changes, and when the order does, as long as those two are still neighbors. Through all outlines in one smooth surface, it is `vase/l1(s1)`.
- **"Valid" isn't enough here either.** A loft with its outlines in the wrong order runs through itself and is still "valid". So each one is checked with `BRepAlgoAPI_Check`, by the volume, and by whether every side has a name.
- About 220 random ones, with corners, circles, curves, stars, tilted planes and points at the end, were built and compared with their volume worked out another way. None was more than 1% off. About 5 to 8 in 100 were refused, some of which might have worked.
- **Smooth ones are refused more often**, above all with outlines like a star, as the surface swings out between them. A smooth one through complex outlines can take a few seconds.
- **Not every loft can be hollowed out.** From a square to a circle, Open CASCADE's shell doesn't come out right, and is refused. A second loft inside, as a cut, does it.

## Areas and curved outlines

Tested for [issue 24](https://github.com/kdaquila/everydaycad/issues/24).

- **Areas are found without Open CASCADE**, in `flat.py` and `areas.py`. Its own way of splitting faces gives pieces without saying which side of which line they are on, and that is what their names are made of.
- **What is picked is joined in the sketch**, before anything is pushed out. So there are no booleans between neighbors, and no seams to clean up.
- **Two shapes count as touching within 0.000005 mm.** Curves are halved until they are that close to straight. Where two only just touch, that is one place and not two.
- **Curves become solids as they are**, as Bézier edges. A curve that is straight makes a flat side, or a sketch couldn't go on it.
- **Taking a piece out of a line** (`trim.py`) uses the same crossings as areas, and construction lines count too. What is left keeps its id. When two pieces are left, only one can, so that is the first one, unless solids are only built on the other. A plane that is measured from the line needs its start, so then it is always the first. Picked areas are followed by a place inside each. Areas that became one are only followed if all of them were picked. A bigger area can have the very same name as the one that was picked, about once in 600 random cuts, so that is refused.
- **An end that was cut against a curve stays on it** since [issue 117](https://github.com/kdaquila/everydaycad/issues/117). How is under [Curves in the solver](#curves-in-the-solver).
- **Open CASCADE measures curved solids badly by default.** Asked for 0.0000001, volumes were up to 4 millionths off, and 20 millionths for a part in several pieces, though the solids were right. It is now asked for much more, one piece at a time.
- **An edge between two sides that cross without a point** is named by those two. If the same two cross again, their edges are only counted, and a later step can't use them. A point where they cross fixes that.

- **Open CASCADE can lose a loop.** When one curve crosses itself, the loop was made as a part of that longer curve. The solid was right, but cutting or adding with it did nothing in some cases, without an error. Now a loop gets a curve of its own, and that works.

Checked on about 1,300 random sketches against [Shapely](https://shapely.readthedocs.io), and about 8,700 random solids of lines, arcs, circles and curves: volume, names, and where each side is. About 950 more were cut from a plate or added to it, with loops and with circles that almost touch. The few differences with Shapely were places where shapes exactly touch, which it draws as short straight lines.

## Dragging a constrained sketch

Every move goes from the browser to a local Python server over a WebSocket, through planegcs and back. Target: 16 ms typical, 33 ms for the slowest 1%. Round trips measured in a browser, sent back to back:

| Sketch | Typical | Slowest 1% | Target |
|---|---|---|---|
| 11 constraints | 0.7 ms | 1.4 ms | Pass |
| 48 constraints | 2.0 ms | 11.5 ms | Pass |
| 212 constraints | 46 ms | 1,600 ms | **Fail** |
| 212 constraints, simplified first | 2.3 ms | 10.2 ms | Pass |

The solver takes nearly all the time, so moving it into the page would save only about 1 ms.

**Simplifying first** means giving equal values one shared unknown, and turning everything already fixed into plain numbers before the solver sees it. Sharing alone barely helps; the second part makes the difference. The user's constraints don't change, and every one was rechecked after each move with separate formulas.

**The limit:** it only helps when most lines are horizontal or vertical. For outlines made only of slanted lines with fillets (solver time, gentle dragging):

| Constraints | Typical | Simplified |
|---|---|---|
| 101 | 27 ms | 24 ms |
| 181 | 137 ms | 128 ms |

### A solver that only follows real links

planegcs treats every point as if it could affect every other one, and redoes a large matrix calculation several times per move. A prototype in Python (numpy and scipy) works only with the links that exist, and moves as little as possible. Solver time per move, including fast and unreachable pulls:

| Sketch | planegcs, typical | FreeCAD 26.3, typical | Prototype, typical | Prototype, slowest 1% |
|---|---|---|---|---|
| Straight, 212 constraints | 45 ms | 46 ms | **2.2 ms** | 12 ms |
| Slanted, 181 constraints | 137 ms | 179 ms | **2.5 ms** | 13 ms |
| Mixed, 192 constraints | not measured | not measured | **4.4 ms** | 13 ms |

- The prototype needs no simplifying first. Constraints held to about 1e-10, and no shapes flipped.
- The slanted planegcs and FreeCAD runs used 60 gentle moves. The prototype's 250 moves on that sketch also included hard ones.
- FreeCAD was run without its window, through the same function its sketch editor calls. It is as slow as planegcs on these sketches, so there is no trick there to copy.
- Speeding up planegcs itself helped by about three times at best, to 43 ms on the slanted sketch. That isn't enough.
- **Not tested:** the prototype's round trip through the browser, and constraint types beyond those in the test sketches. planegcs would still be used to find conflicts.

### The design: show what's loose, one freedom at a time

People mostly drag a constrained sketch to find out what is still loose, so the design starts from that. Exact changes are made by typing a number. A test page was built on the prototype solver's equations, and the user tried it and loved both Rattle and the dragging.

- **Color** shows which parts can still move.
- **Rattle** plays the remaining freedoms one after another as a gentle sway. Stopping puts everything back, and nothing is saved.
- **Dragging is Rattle by hand.** Pull a point and it follows the one freedom that best fits the pull, moving as little as possible, close to the selection. It stays where you leave it, and undo takes it back.
- **A held point says so.** Still to build: lighting up what holds it.

Checked by script on seven sketches, from a plain rectangle to 181 slanted constraints:

- The number of freedoms matched planegcs every time (0 to 70), and together they covered every possible movement.
- Constraints held to about 2e-11 in every sway and drag, nothing flipped, and the starting shape was left untouched.
- Choosing what a pull moves took at most 28 ms, once per drag. After that the page follows a path it already has, with no server trip per mouse move.

Still rough:

- Playing all 70 freedoms of the slanted sketch takes about two minutes. Playing only the selected part would help.
- A few freedoms on the large sketch move 48 points at once.
- Pulling a rectangle's corner changes its width or its height, not both.
- A circle's size can be rattled but not dragged.

**Not tested:** a steady 60 frames per second, touch, other browsers, and shapes that start in an awkward position, such as perfectly lined-up links.

### The solver that was built

[Issue 14](https://github.com/kdaquila/everydaycad/issues/14) built the solver for real, in `relations.py`, `equations.py`, `motion.py` and `paths.py`. planegcs still solves after an edit, and names most of what clashes. Milliseconds per pull, measured on 2026-12-27 on the same PC, while other work kept its processor busy. Each is the slowest of four runs:

| Sketch | Typical | Slowest 1% | Through the server, typical | Through the server, slowest 1% |
|---|---|---|---|---|
| Straight, 210 constraints | 0.7 | 2.6 | 1.5 | 4.8 |
| Slanted, 206 constraints | 1.7 | 9.2 | 2.5 | 11.7 |
| Mixed, 200 constraints | 2.6 | 14.3 | 2.5 | 10.6 |

- **The target is met:** 16 ms typical, 33 ms for the slowest 1%. "Through the server" is the message, the solver and the reply, with a Python program in place of the browser.
- **These leave out the start of a drag.** Taking hold took 7 to 45 ms, and the first pull, which chooses the freedom, 3 to 106 ms. Each happens once per drag.
- Every constraint held to 1e-9 mm or better, checked with separate formulas, and nothing flipped. Another 7,900 random pulls on small sketches, many of them far too long, broke nothing either.
- **planegcs sometimes miscounts what is loose**, such as when a point mirrors an end of the mirror line itself. So the app shows our own count. The two agree on all the sketches in the table.
- **One thread is far quicker.** The matrices are small, and on a busy PC the maths library's threads wait for each other. One step went from 400 ms to 0.7 ms with a single thread. So `threadpoolctl` keeps the solver to one.
- That made a plain solver without scipy fast enough. Only what a drag moves goes into the equations.
- Listing every freedom took 0.2 to 0.5 s, and one sway up to 0.4 s when it moves 180 things. Most move 2 to 6.
- After typing another size, solving takes up to 0.2 s on the slanted sketch. That is planegcs. A sketch that is already solved skips it.

planegcs can't be trusted with sides. It turned rounded corners inside out, gave circles a radius below 0, and met clashing sizes by shrinking a line to nothing. So every answer is checked for that. If it fails, our own solver tries from where things are drawn, and if that fails too, the sketch is refused with the names of what clashes.

Two things it doesn't do well:

- Refusing a sketch can take long: 1 to 6 s on the three large sketches when an added triangle could only fold flat.
- A few contradictory sketches with arcs are accepted, with an arc many metres wide. Such an arc is so flat that the error is too small to notice.

What it does in the awkward cases:

- An arm that was pulled straight bends back the same way, because a drag retraces its steps.
- A line can't be made shorter than 0.01 mm by dragging, so nothing is pulled through itself.
- Nothing jumps far in one pull. Near a dead point the drag lags behind the mouse instead.
- **Perfectly lined-up links** start off sideways. A straight arm pulled exactly along itself doesn't move, although it could fold.

`engine/tests/solver_speed.py` repeats the measurement, with curves too. **Not tested:** slower PCs.

### In the page

[Issue 17](https://github.com/kdaquila/everydaycad/issues/17) joined the solver to the page. Milliseconds in the built page, in Edge without a window, with a mouse script that drags in circles for 2.5 s. Same PC (Intel UHD 730 graphics), busy with other work, on 2026-12-27:

| Sketch | A pull and its answer, typical | Slowest 5% | A frame, typical | Slowest 5% | Taking hold | First pull |
|---|---|---|---|---|---|---|
| Rectangle, slot and hexagon | 4 | 5 | 16.7 | 17 | 10 to 18 | 6 to 14 |
| Slanted, 122 constraints and 84 dimensions | 13 to 18 | 17 to 25 | 16.8 | 19 to 24 | 67 to 192 | 20 to 130 |
| Mixed, 140 constraints and 60 dimensions | 23 to 28 | 31 to 39 | 18 | 29 | 69 to 70 | 36 to 43 |

- 16.7 ms is 60 frames a second, so dragging is smooth. Only one pull is on its way at a time, so on the mixed sketch the shape is up to two frames behind the mouse.
- One of the runs on the mixed sketch was far slower (42 ms a pull, some frames of 100 ms), while other work kept the PC busy.
- The first version took 70 ms a frame on the slanted sketch in the development page. Nearly all of that was drawing: every line got a new material, and every icon was drawn again. Now only what moves is.
- After letting go, checking what is loose takes 0.1 to 0.2 s on the large sketches, and once took 0.7 s. The page doesn't wait for it.

What trying it turned up in the solver:

- **A line that is exactly level couldn't become upright**, and two lines at exactly 90° couldn't become parallel. Exactly in between, neither way to turn is better, so the solver stood still and said it was impossible. Now it turns the lines a quarter and tries again.
- **Clashes over a direction** only named the new constraint. Now they name every one in the chain, such as Horizontal, Perpendicular and Parallel.
- **planegcs calls it a clash when two mirrored points meet on the mirror line**, as in a roof. So for sketches with Symmetry, our own solver gets a try before anything is refused.
- **Joining the far end of a free line to something** was refused in 28 of 150 random tries, as the line would have to turn round. Now the line slides there instead. Midpoint, and an end that goes on a line, can still be refused for that.
- **A new Tangent made a circle three times as big**, because that was the least movement. Now what you tie keeps its size if it can.

### If planegcs is ever used for dragging

The first four notes are for that. The others still hold.

- Pull the dragged point with constraints added as `driving=False`. planegcs then treats them as a wish, and the real constraints win.
- Accept only `Success`. `Converged` can leave constraints unmet.
- Check for flips, and go back to the last good shape when one happens. Without this, 29 of 400 moves on the large sketch flipped.
- When a move fails, the point currently stops instead of sliding.
- Run `diagnose()` when constraints change, not on every move (40 ms on the large sketch).
- Show a small solver indicator while sketching: quiet when solving is fast, noticeable when it struggles, with the timing and constraint count on hover. It covers slower PCs and very big sketches.

**Not tested:** slower PCs.

### Curves in the solver

Built for [issue 117](https://github.com/kdaquila/everydaycad/issues/117): points on a curve or conic, lines, circles and arcs that touch one along its length, and curves that go on smoothly.

**What planegcs 0.9.6 can do.** It knows splines, and a curve or conic can be written as one.

- `point_on_bspline` puts a point on a curve or conic to about 1e-13 mm in 0.1 to 0.4 ms, and counts what is loose correctly.
- **It goes past the ends.** The point ended 5 to 8 mm off the drawn curve, and planegcs still said `Success`.
- With a conic of rho 0.3 and a point beyond its ends, it failed.
- `angle_via_point_and_param` makes a line touch, but moved one end of it a long way.
- It has nothing for handles that are worked out, as those of automatic points are.

So planegcs isn't used for curves. A sketch that ties something to one is solved by our own solver, and the count of what is loose is our own anyway.

**How ours does it** (`tracks.py`):

- Where on the curve something is, is never a number to solve. The nearest place, or the one that runs the right way, is found anew each time. So nothing can wander along the curve by itself.
- Each tie has a second equation, which is only there past an end. That keeps things on the piece that is drawn. In a drag, what reaches an end is held right there for the rest of that pull, so it gets pushed along if the curve goes on moving.
- Handles that are worked out move with their points in the sums as well, so they are right at every step.
- **A joint of two curves is smooth by its type of point**, as before, and needs no equation. A constraint is only needed where a conic meets a line, an arc or another conic, or where more than two things meet.
- While a handle or the dot of a conic is dragged, the ends of that curve hardly count as something that can move. So what is tied to it moves instead.
- **Then something may have nowhere to go**, such as a level line on a hump that gets flat. The nearest answer can be far away. So a big step is done again in halves, and refused if nearly all of the movement is in one of them.

Milliseconds on 2026-12-29, on the same PC while other work kept it busy. The sketch has 154 constraints and dimensions, 32 of them on curves or conics, and 199 ways to move:

| | Typical | Slowest 1% | Slowest |
|---|---|---|---|
| A pull, in the engine | 1.5 | 24 | 29 |
| A pull and its answer, through the server | 2.3 | 31 | 40 |
| Bending a curve that things are tied to, in the engine | 14 | | 17 |

- With a mouse script in the development page, a pull took 4 to 6 ms, and bending 25 to 41 ms with 98 at most. Nearly every movement of the mouse was shown. Nothing moved more than 0.5 mm from one to the next.
- Every tie held to 1e-10 mm, checked by walking along the curve as it is drawn.
- Sketches without curves are as quick as before.
- Selecting a curve asks whether it can turn, which took 0.2 s there. A pull right after that waits for it. It can take a second when something in the sketch is squeezed to nearly nothing. So it does for a line of the large straight piece.

- **At the very top of an arch a point can only go sideways for a moment.** Going by that alone, a drag slid it straight off, also on a plain circle. So before everything simply slides along, it is tried a long way out.
- Giving a curve another rho, handle or type of point works as dragging does: the curve stays, and what is tied to it comes along. Only a variable goes through the ordinary solving, so then a loose curve can move a little too.

- **A projected conic gets its rho before anything is solved** ([issue 161](https://github.com/kdaquila/everydaycad/issues/161)), as what is tied to it goes by that. `with_outside` puts it in, along with the top of the edge as a point. Where only the places of points are known, that point says what the rho is.
- **An edge is a conic if places along it say so**, and not by what Open CASCADE calls it. The ends and the ways they leave give the corner, and seven places in between have to be within 1e-6 mm of that conic. That covers a conic that was cut short, one with extra knots, the splines of degree 7 or 8 that Open CASCADE makes where a step cuts across a wall along a conic, and parts of circles, ellipses, parabolas and hyperbolas. Seen at a slant, the rho stays the same.
- A parabola is a cubic curve too. An edge from a conic with rho 0.5 comes in as a conic, so that it still fits when the rho changes. One from a curve comes in as a curve.

**Not done:** dimensions to a curve, and ties to curved edges of parts other than round ones.

## Rebuilding only what changed

Built for [issue 64](https://github.com/kdaquila/everydaycad/issues/64), with build123d 0.15.0 on the same PC. This is how long the page waits for new shapes after one change. The PC was busy with other work, so only big differences count. `uv run python tests/rebuild_speed.py`, from the `engine` folder, measures it again.

| File | What changed | Before | After | Undo, after |
|---|---|---|---|---|
| 190 simple parts | one part | 8.7 s | 0.3 s | 0.3 s |
| 88 parts of 24 steps | one part | 41 s | 2.4 s | 1 s |
| One part of 162 steps | near the end | 9.5 s | 1.3–1.9 s | 0.1–0.2 s |
| | in the middle | 12 s | 6–10 s | 0.1–0.2 s |
| | near the start | not timed, but everything was rebuilt | 10–14 s | 0.1–0.3 s |
| One part with 1,444 holes | only a note | 26 s, as everything was rebuilt | 0.35 s | not timed |

- **It was measured again** with picked areas, notes and constraints in. Nothing got slower: one of the 190 parts took 0.3–0.4 s, one of the 88 took 1.1 s, and the long part took 0.8 s near the end, 4.5 s in the middle and 6 s near the start. The faster times for the long part may only mean that the PC was less busy.
- **Before, building took about 60% of the time in the file with 190 parts, and drawing 30%.** Now both are done only for what changed. Most of what is left is reading and checking the file.
- **An early change to a long part is still slow.** Every step after it has to be redone, and the last ones take longest, as the part has the most faces by then.
- **Opening a file is as slow as it was.** Nothing is remembered on disk.
- **The page** was blocked for about 200 ms per change with 190 parts, and is now blocked for less than 60 ms. It leaves parts alone that are the same as before.

**The step you change first.** Since [issue 332](https://github.com/kdaquila/everydaycad/issues/332) a tool panel only waits for the step that it changes. This is how long the page waits after one change of a distance, measured on 2026-12-30 with the old and the new way taking turns:

| File | Step | Whole file first | That step first |
|---|---|---|---|
| One part of 302 steps | the first | 23 s | 0.2 s |
| | in the middle | 18–21 s | 0.4 s |
| | the last | 1.6–1.8 s | 0.9 s |
| 190 simple parts | one part | 0.4 s | 0.4–0.6 s |

- **The first step was measured on another run**, so its two times didn't take turns.
- **The rest catches up afterwards,** in as long as it took before: up to 25 s after a change to the first step of the long part. What is there from later steps is faded until then.
- **A new shape doesn't wait for a save.** Every change is saved now, and saving a file with 760 steps takes 3.5 s. The server answered one thing after the other, so a second change showed only after 3.4 s. Shapes have a line of their own now, and it shows after 0.4–0.75 s.
- **The page was blocked for up to 1 s at every save** of the file with 190 parts, as the Variables panel went through the whole file each time. It remembers what each step uses now, and the longest block is 0.2 s.
- **Not better:** saving itself. Most of it is reading and checking the file several times over.

**A part with hundreds of steps.** For [issue 293](https://github.com/kdaquila/everydaycad/issues/293), on a plate with 75 pegs and 75 holes, each in a sketch of its own on its top: 302 steps. Measured on 2026-12-31 in the app, in Chrome, while the PC was busy with other work. The time for the thickness is only the engine's:

| | Before | After |
|---|---|---|
| Open the file, until it shows | 27–39 s | 13–17 s |
| Change the thickness of the plate, until all of it is built | 32 s | 11 s |
| Delete the last hole, until it is gone from the list | 1.2 s, and then a click in the panel | 0.02 s |
| The new picture after that | about 2 s | 2.1–2.7 s |

Where the time goes when opening, in the engine, both measured right after each other while the PC was less busy:

| | Before | After |
|---|---|---|
| The outline of the face under each sketch, for the page | 10.1 s | 1.6 s |
| Looking for something broken in each solid | 5.5 s | 1.9 s |
| Joining and cutting, in Open CASCADE | 3.1 s | 3.0 s |
| Measuring the volume | 1.8 s | 0.9 s |
| Names, copies, joining flush faces and all else that builds | 2.3 s | 2.2 s |
| Drawing | 0.6 s | 0.5 s |
| All of it | 23.6 s | 10.3 s |

- **The outlines** were worked out with build123d's vectors, 740,000 points in all. Plain numbers give the same.
- **A solid is looked over once for each step.** It was done again after joining flush faces, also if there were none. build123d's `is_valid` also asks for several cores only when the work is done already, so it never used them. Ours does.
- **Its volume is remembered,** as the next step compares with it.
- **Deleting doesn't ask the engine if nothing comes after what goes,** and the file has no joints, copies or arrays. In 1,354 files, from the tests and random ones, taking out a last step never changed anything else.
- **What is sent is the same to the last byte,** and so are the solids and names, in 1,425 files with all kinds of steps but imports, and in this one. It takes as much memory as before.
- **Tried, and not worth it:** Open CASCADE's settings for joins and cuts, such as several cores, took 38 instead of 45 ms at best.
- **What is left grows with the square of the number of steps,** as each one works on the whole part. For much more, steps that don't touch each other would have to be joined and cut all at once.
- **Saving this file takes about 0.9 s,** and a new picture after deleting waits for it. All outlines are sent each time, 18 MB here.

How it works, in [memory.py](../engine/src/everydaycad/memory.py):

- **Nothing is ever marked as out of date.** Each result is stored under a key made from everything it was worked out from: the text of the step, what its variables come to, where its sketch lies, and the key of the part before it. If any of that changes, the key does too, and nothing is found under it. So a result can be missing, but never old.
- **A sketch tied to an edge of an earlier step** has where that edge lies in its key, and whether it was found. An extrude has the areas it takes in its key, with the rest of its text. A revolve also has where its axis lies, and which way it points.
- **Checks, the order of steps and problems aren't remembered.** They are worked out every time, so a message is never about an earlier file.
- **Only refusals of our own are remembered.** After an error from Open CASCADE, the step is tried again each time. So is a fillet or chamfer that ran out of time, as the PC may just have been busy.
- **Memory has a limit.** The solids of all steps can have 60,000 faces together, and the ones not used for the longest go first. Changing the long part 21 times levelled off at about 310 MB for the whole process.
- **It is all in the CAD worker.** If that crashes or is stopped, the next one starts with nothing and builds everything.
- **A new kind of step** has to put everything it depends on in its key. The random edits in [test_memory.py](../engine/tests/test_memory.py) compare each rebuild with one from scratch, so add the new step there.

It was compared with building from scratch after about 4,000 random edits, including undo, renaming, moving steps and broken files. Solids, names, problems and everything sent to the page were the same. Making keys leave something out on purpose showed that these tests notice it.

Another agent then tried to get an old shape out of it, with about 2,900 more comparisons: random changes to the files, hardly any memory, builds stopped halfway, errors in the middle, and the worker killed. It found none in the app. **From a Python script it did:** changing the result of `model.rebuild()` also changed what was remembered. Scripts now get copies.

**After picked areas, notes, constraints and curves were added**, about 1,900 more random rebuilds were compared, with those in the files. Another agent compared about 3,800 more, most of them with files and scripts of its own. None had an old shape, name, area, problem or note.

One mistake is left, and it isn't about reuse: an add that changes nothing is accepted on a rod 0.01 mm thick, 1,000 km from the origin. At 300 km it is refused.

**Not tested:** files with hundreds of steps in each of many parts, slower PCs, and working on one file for hours.

## Joints between parts

**Built** for [issue 125](https://github.com/kdaquila/everydaycad/issues/125), in `joints.py` and `assembling.py`, measured on 2026-12-28 on the same PC. `uv run python tests/joint_speed.py`, from the `engine` folder, measures it again:

| | One small move | Everything after a size changed | What is still free |
|---|---|---|---|
| Linkage of 10 parts, with loops | 1.3 ms | 4 ms | 6 ms |
| Chain of 10 parts | 1.3 ms | 3 ms | 6 ms |
| Chain of 100 parts | 35 ms, 47 ms for the slowest 5% | 29 ms | 875 ms |

- **A single mechanism of 100 parts is too slow to drag at 60 pictures a second.** It solves for all its parts at once, though each only touches a few. Using that is the first thing to try. Mechanisms that only share a grounded part are solved apart, so many small ones are fine.
- **It has to run on one thread.** With NumPy's own threads, one solve for 100 parts took 2.2 s here instead of 12 ms, as they wait for each other. `one_thread` in `equations.py` sees to that.
- **It never drifts.** A changed size writes nothing. The parts are put together from the places in the file each time, so after 40 changes back and forth every digit was the same.
- **Sizes a rounding apart** leave a small gap instead of a clash, up to 0.01 mm. A four-bar like that still has its one freedom, and stays where it is when solved again.

**Relationships** were built for [issue 131](https://github.com/kdaquila/everydaycad/issues/131), in `relating.py` and as more kinds of joint in `joints.py`. Measured on 2026-12-28, one solve and one whole pull of 2 degrees, before them, after them, and with two of them in place of every hinge:

| | Before | After, with only joints | With only relationships |
|---|---|---|---|
| Linkage of 10 parts: a solve, a pull | 1.1 ms, 5.2 ms | 1.1 ms, 5.3 ms | 1.2 ms, 5.4 ms |
| Chain of 10 parts: a solve, a pull | 1.1 ms, 18.7 ms | 1.1 ms, 18.6 ms | 1.1 ms, 25 ms |

- **From anywhere at all, every kind goes together.** 40 random starts for each of the nine ways to hold, and 60 for boxes with two or three of them, found their place every time. The boxes took 4 to 8 ms, and 18 ms at most.
- **Turning half a turn needs help.** Two faces that look exactly the wrong way give the solver no direction to turn. So it first lines the parts up by whole angles, only if there are relationships.
- **A distance is always one equation,** above 0 when the two are apart. A relationship that can open would make that a stop, as limits are, in place of an equation.

**Custom joints** were built for [issue 223](https://github.com/kdaquila/everydaycad/issues/223). Each picks its rows from the ones that the solver had. Measured on 2026-12-28 with `joint_speed.py`, a move of the mouse while dragging:

| | Before | After |
|---|---|---|
| Linkage of 10 parts | 3.9 ms | 3.9 ms |
| Chain of 10 parts | 6.4 ms | 6.5 ms |
| Linkage of 10 parts, with relationships | 4.1 ms | 4.2 ms |
| Chain of 10 parts, with relationships | 6.6 ms | 6.7 ms |
| Geared linkage | 4.4 ms | 4.4 ms |
| Chain of 100 parts | 23.7 ms | 23.9 ms |
| Chain of custom joints | | 2.6 ms, 4.7 ms for the slowest 5% |

The differences are no more than between two runs of the same code.

**Rigid groups** were built for [issue 130](https://github.com/kdaquila/everydaycad/issues/130). To the solver, all parts of a group are one body. Measured on 2026-12-28 with a gear on a shaft that is dragged by 2 degrees at a time, and turns a second gear through a Motion Link (those are gone since, with [issue 236](https://github.com/kdaquila/everydaycad/issues/236)):

| Second gear turns | Gear held to the shaft by a rigid joint | By a rigid group |
|---|---|---|
| As fast | 2.0 ms, 0 mm behind | 1.6 ms, 0 mm behind |
| 10 times as fast | 5.8 ms, 0.003 mm | 1.6 ms, 0 mm |
| 50 times as fast | 7.4 ms, 40 mm | 4.3 ms, 0 mm |
| 200 times as fast | 8.2 ms, 40 mm | 7.6 ms, 8.4 mm |

- **Use a group for what sits on a fast shaft.** With a joint there, the solver has to bring two bodies along at once, and stops before it gets there.
- **At 200 times as fast, everything lags,** also a single part without a group. That was a limit of Motion Links, which are gone since #236, and not of groups.
- Four more parts in the group cost nothing that shows. Dragging without groups takes as long as before.

**Dragging in the app** was built for [issue 126](https://github.com/kdaquila/everydaycad/issues/126), in `dragging.py`. From a move of the mouse to the picture that shows it, with real mouse input in a browser on the same PC, whose graphics are built in:

| | Median | Slowest 5% |
|---|---|---|
| Walking legs, 14 parts with solids, in loops | 36 ms | 49 ms |
| Chain of 10 parts | 16 ms | 25 ms |
| Chain of 30 parts | 40 ms | 52 ms |
| Chain of 100 parts | 155 ms | 240 ms |

What follows is the trial from before that. A trial for [issue 42](https://github.com/kdaquila/everydaycad/issues/42), measured on 2026-12-27 on the same PC. The scripts are in [experiments/joints](../experiments/joints/).

**Recommendation: a small solver of our own, in Python with NumPy, and no new dependency.** Every part has a position and a turn, and every joint is a few equations between two parts. A drag moves along what the joints leave free, by as little as possible, and then puts the parts exactly together again. The trial's version is about 530 lines.

| | Our own | MuJoCo 4.2.0 | SciPy 1.18.1, least squares |
|---|---|---|---|
| Piano action, one mouse move, typical / slowest 1% | 2.9 / 4.9 ms | 0.7 / 1.2 ms | 6.0 / 11.6 ms |
| Four-bar, the same | 2.4 / 4.5 ms | 0.7 / 1.2 ms | 3.7 / 5.6 ms |
| Largest gap in any joint | 0.0000000001 mm | 0.0002 mm | 0.001 mm |
| Furthest behind the mouse, beyond what the joints allow | 0.001 mm | 2.4 mm | 0.001 mm |
| Right side after a fold | 60 of 60 runs | 60 of 60 | **0 of 60** |
| Says what is free, does nothing or clashes | yes | no | no |

- **MuJoCo would do for dragging alone.** It is four times faster, and also stayed on the right side in the folds. What speaks against it:
  - It can't say what is free or what clashes. We would have to write that anyway, and it is most of a solver.
  - It simulates weights and springs, so it lags behind the mouse, and a drag depends on how fast the mouse moves.
  - It has to be tuned. Of nine settings, three threw parts far away from the mouse, and three went wrong in slow folds. The numbers above are from one of the best two. The other lags 1.9 mm at most.
  - It would be a new dependency of about 60 MB.
- **SciPy** is quick enough, but ended on the wrong side in every run through a fold.
- **Through a local server and back**, a move of the piano action took 3.4 ms, and 4.2 ms for the slowest 1%, with a Python program in place of the page. The aim was well under 16 ms.
- **The PC was about 30% busy** while these times were taken, partly with the test itself. When it was fully busy, a move of the piano action once took 6 ms, and 14 ms for the slowest 1%.
- **Bigger mechanisms** take longer. A scissor lift of 20 bars took 7 ms a move, and 12 ms for the slowest 1%.
- **A mouse thrown across the screen** takes about 15 ms for one move, and up to 30 ms. The number of steps per move has a limit, and the next move carries on.

### How each mechanism did

Each was dragged with 360 mouse moves. All stayed together to 0.0000000001 mm, checked with separate formulas.

| Mechanism | Freedoms found | Typical | Slowest 1% |
|---|---|---|---|
| Hinge | 1 | 1.0 ms | 1.5 ms |
| Chain of 6 hinges | 6 | 2.7 ms | 5.7 ms |
| Four-bar, all the way round | 1 | 2.4 ms | 4.5 ms |
| Slider-crank, all the way round | 1 | 2.3 ms | 3.2 ms |
| Five-bar | 2 | 3.0 ms | 5.4 ms |
| Piano action, by the key | 1 | 2.9 ms | 4.9 ms |
| Piano action, by the hammer | 1 | 2.9 ms | 4.2 ms |
| Piano action, without the jack's link | 2 | 2.8 ms | 5.2 ms |

- **Least movement:** the chain moved at most 2% more than the least possible for a pull of 10 mm, and 8% more for 30 mm.
- **Folds:** a four-bar whose sides are equal in pairs folds flat twice a turn, and can come out on either of two sides. Near there, the solver carries on in the direction it came by. Another agent tried 432 random runs with other sizes. Two went wrong, both with moves of 10° or more, and it isn't known why.
- **In space:** all seven kinds of joint gave the right number of freedoms, and held while dragged, leaning over. The other agent also tried a universal joint and three linkages that move in space, and all were right.
- **At a dead point,** with crank and rod in one line, pulling the piston does nothing. From 0.01° beside it, it moves. Turning the crank always works.
- **After a change of sizes**, with every joint shifted by up to 3 mm, the four-bar and the piano action went together again 100 times out of 100, in about 2 ms.

### Too much, clashing, or stuck

| Put in on purpose | What it said |
|---|---|
| A second hinge on the hammer's pin | Either of the two frees nothing if removed |
| The same, 5 mm away | Those two clash |
| A four-bar with a rod that is too short | Its four hinges clash |
| A hinge between key and hammer, a second Motion Link that disagrees, or a brace | Nothing can move, but not why |
| A straight arm between two pins, which seems able to move sideways | Nothing can move |
| A third crank beside two parallel ones | It still turns, as the sizes fit |
| The same, one pin 0.0000001 mm off | Nothing can move |
| The same, 0.00001 mm off | All six hinges clash |

- **Counting equations isn't enough.** Every flat loop has some that repeat others, as four hinges with the same direction do. A warning for that would come with every four-bar. So the question is whether a whole joint can go without freeing anything.
- **Counting has to happen in more than one position.** A straight arm seems to have a freedom that it doesn't have. So the solver also tries to move a little.
- **Sizes that only just fit are touchy,** as the third crank shows. Rounded numbers in a file are enough to lock it. The real thing needs a rule for how far off still counts as fitting.
- **With two separate clashes,** only one is named at a time.
- **It takes** about 15 ms for the piano action, 0.1 to 0.15 s to name a clash, and happens when joints change, not while dragging.
- **MuJoCo says nothing** about the two hinges 5 mm apart, and leaves a gap.

### Solved again from the file

- **Nothing moved** by more than 0.000000001 mm when positions were saved with 9 decimals and solved again. With 3 decimals it was 0.0003 mm.
- **The file stays the same, byte for byte,** in all 180 tries, if parts that are together within 0.000001 mm are left alone.
- **With one freedom, the way there doesn't matter.** After five different drags, setting the same joint to the same value gave the same positions to 0.0000000001 mm.
- **With more freedoms it does,** as in a chain, which can reach one spot in many ways. So the file has to hold the position of every part, and not only the value of one joint.
- **A position doesn't say how often something has turned.** For a Motion Link, the file also has to keep the number of full turns. *When Motion Links were built (#129), that turned out not to be needed: a link ties how far the joints move from where the file has the parts, and not their angles. Turns are only counted while something moves.*
- **Saved exactly flat in a fold,** the side it came from is lost. It then takes the way that moves the least.

### The libraries

Looked up on 2026-12-27, for Python 3.13:

| Library | License | Windows | Linux | Verdict |
|---|---|---|---|---|
| [MuJoCo](https://github.com/google-deepmind/mujoco) | Apache 2.0 | yes | yes | Tried. The best of the libraries, and well looked after |
| [SciPy](https://scipy.org) | BSD | yes | yes | Tried. Goes wrong in folds, and takes about 110 MB |
| [OndselSolver](https://github.com/FreeCAD/OndselSolver), which FreeCAD uses | LGPL 2.1 | no | yes, as `pyondsel` | Not tried: no Windows package |
| [Pinocchio](https://github.com/stack-of-tasks/pinocchio) | BSD | no | yes | Not tried, for the same reason |
| [Drake](https://github.com/RobotLocomotion/drake) | mostly BSD | no | yes | Not tried, for the same reason |
| [Exudyn](https://github.com/jgerstmayr/EXUDYN) | its own, like BSD | yes | yes | Not tried. Simulates forces over time. It can count freedoms and repeats, but doesn't seem to name clashes |
| [Rapier](https://github.com/dimforge/rapier) | Apache 2.0 | yes | yes | Not tried. Made for games, and also simulates |
| python-solvespace, py-slvs | GPL | | | Ruled out by the license |

**Not tested:** limits, contacts that open, real CAD parts, drawing in the page, many mechanisms in one file, slower PCs, Linux, and MuJoCo after a change of sizes.

## Cuts that go wrong

Built for [issue 261](https://github.com/kdaquila/everydaycad/issues/261), in [doubting.py](../engine/src/everydaycad/doubting.py), with build123d 0.15.0 and nanocct 8.0.2.2. A cut can take away the wrong amount, and Open CASCADE still says that it worked and that the solid is valid.

**When it happens:** the side of a curve that gets wider or narrower on the way is a spline of about 200 pieces. Where such a side crosses a face, Open CASCADE finds the line between them only to about 0.007 mm. Now and then it then loses the corner where that line meets the next one. The corner becomes a loose spot of 0.01 to 31 mm, and all that is near it is taken for the same place. So a bit of the hole is missing, or all of it. The solid that is cut away is right.

- 5 of 256 cuts with random outlines through a plate were wrong, all with a taper, by 0.6 to 89 mm³. For one of them nothing was taken away, and it said that the cut misses the part.
- For some outlines it goes wrong at nearly every taper, so a slightly different one doesn't always help.
- **A very short handle sets it off.** Triangles with one curved corner were cut through the same plate at random tapers. With a handle of 0.01 to 0.07 mm, 211 of 230 had one of the signs below, and more than 50 were wrong. With both handles 1 mm or longer, none of 879 had one. The outlines above that went wrong and were kept for the tests have such handles too.
- None of about 100 curved outlines without a taper went wrong, and none of 729 pairs of boxes, balls, rods, cones, tubes, rings and rounded boxes, cut and joined, many of them flush or only touching. One join of those came out broken, which was refused before too.

**How it is noticed:** a wrong result always had a sign, and looking for those takes 0.04 to 1.3 ms for all of a sample file, and 4.5 ms for a part of 162 steps that takes 7 seconds. No join or cut in the samples has one.

| Sign | Wrong results with it |
|---|---|
| A warning that Open CASCADE keeps to itself, other than `UnableToOrientTheShape` | all 5 above |
| A corner that is loose by more than 0.01 mm, and wasn't there before | all of them, and 2 more that had no warning |

`UnableToOrientTheShape` is common with whole balls and rounded corners, and all 26 results with it were right. Of 136 cuts that were measured, the ones with no corner looser than 0.01 mm were right to 0.0015 mm³.

A sign alone doesn't mean that it is wrong: many with a corner loose by up to 0.19 mm are right. So only then, more is done:

1. **A cut is made again with a solid that stops right at the flat face where the part ends.** That solid has an edge there already, so there is nothing to find. This was right each time. Copies and mirror images of a cut get the same. Only what is above and below the cut counts, so a higher block beside it doesn't matter.
2. **If that can't be, or is doubtful too, it is measured.** What is left and what both have in common has to add up to the part. Open CASCADE knows already where the solids meet, so making those is quick, but measuring curved sides can take seconds. If the part can't be measured, the solid that is cut away has to add up instead. What is right is kept. That lets through what is off by about 0.002%: up to 0.16 mm³ of 8380 was seen. If the two have nothing in common, it looks whether an edge of one runs through the other, as whole holes were lost that way.
3. **What is wrong is refused**, with a message to change the taper, the widths or the size.

The same check is on whole parts that are combined, on `model.overlaps()`, and on parts that a picture cuts open. Those can't be made again in another way, so there it only refuses. Before, `overlaps()` found nothing where two parts share 7607 mm³, and one picture showed 13,596 mm³ of a piece of 7607.

A cut that is made again takes about a second longer, and one that is measured up to about 3 seconds. Both are remembered like any other step.

**Tried at the end** on 133 random models, with holes, bosses, widths, end sizes and arrays on plates, wedges and rods, each measured on its own as well. Five were doubtful: two were made again, and three were right and kept. None was refused, and none without a sign was wrong. Outlines that close up on the way don't get this far.

**What didn't help:** a tolerance of 0.00001 to 0.001 mm, the two solids in the other order, turning both, cutting off what is past the plate first, a hole that goes farther past the plate, sides made as another kind of spline, and splines of fewer pieces. The last one helped for half of them.

**Measured each time instead**, a cut with curved sides would take 0.4 to 2 seconds longer, and it wouldn't find more.

**Not solved:** where such a hole comes out through a round or slanted face, or where something with such sides is joined on, there is no other way to make it yet. Those that are wrong are refused. A part that comes with corners loose by 1 mm or more can hide a new fault near them. That was only seen with a box made that way on purpose.

## Combining whole parts

A combine goes the same way as an add or a cut: on `raw`, with what Open CASCADE reports for each face. So faces keep the names they had on their own parts. The code is in [combining.py](../engine/src/everydaycad/combining.py).

**Tried:** 440 joins, cuts and intersections of random boxes, cylinders, tubes and boxes with a boss, at random places and angles. Each result was compared with the two parts at 60 random points. None was wrong, and no face was without a name.

- **A cylinder that only touches a flat face along a line** can't be joined. Open CASCADE gives a broken solid, with a wrong or negative volume, and doesn't say so. The check of the result finds it, and it is refused. That happened twice.
- **Flush faces of parts that were turned become one.** Two blocks on a leaning plane were put flush by three aligns, at 120 random places. All of them joined to 6 faces and exactly the right volume, although their places are rounded numbers.

**Not tried:** large imported parts, faces that are almost but not quite flush, and spline surfaces that cross at a very flat angle.

## Imported STEP files

Measured on 2026-12-28 for [issue 141](https://github.com/kdaquila/everydaycad/issues/141), on the same PC while other work ran on it. The file is a plate with 324 holes: 330 faces, 660 edges, 1.3 MB.

| | Time |
|---|---|
| Picking the file in the app, until the panel shows what is in it | 1.7 s |
| Opening a model with it in a new Python process, and building it. Loading the CAD libraries takes 3 s more | 3 to 5 s |
| Building again after changing a boss on its top face | 0.24 to 0.39 s |
| Building again after changing another part | 0.01 s |
| `model.picture` of it, most of which is for its 42,000 short edge lines | 12 to 19 s |

- **With 906 faces**, reading takes 6 s, and drawing 8 s after every change to that part, of which 7 s is one step of Open CASCADE that nothing can stop. So a build with an import gets 30 s before the CAD process is started again, where others get 5. Comparing it with a newer version of the file takes about 7 s, before Update can be pressed.
- **Big files hit the time limit.** A plate with 4,900 faces and a file of 20 MB would take 80 s, so it is stopped after 60 s. The next file is read as usual.

## Imported DXF and SVG drawings

Measured on 2026-12-28 for [issue 142](https://github.com/kdaquila/everydaycad/issues/142), with the built page in Edge, on the same PC while other work kept it busy. The drawing is a panel with 150 holes: 458 lines, arcs, circles and conics.

| | Time |
|---|---|
| Picking the file, until the app asks for a plane | 0.3 to 3 s |
| Import, until it is in the sketch | 0.1 to 0.5 s |
| Dragging it by any line or point | 60 frames a second, 1 in 20 up to 0.07 s |
| Dragging one corner after letting go of it | 60 frames a second, 1 in 20 up to 0.08 s, the slowest 0.4 s |
| Building the file with it extruded | 2.5 s |

- **Holding it is what keeps it quick.** With 306 shapes, the solver takes 0.08 s to pull it the first time and next to nothing after that. The same shapes loose take 1.6 s when all of them move, and 810 loose shapes 30 s.
- **What reads the files** is [ezdxf](https://ezdxf.mozman.at) (MIT) for DXF, which build123d already brings along, and Python's own XML parser for SVG.

## The triangles of the 3D view

The 3D view and snapshots show triangles, and round outlines had small teeth. Measured on 2027-01-02 for [issue 477](https://github.com/kdaquila/everydaycad/issues/477), on the same PC and its graphics chip (Intel UHD 730). `SMOOTHNESS` in [drawing.py](../engine/src/everydaycad/drawing.py) says how far one flat piece may turn along an edge. It was 0.25 radians, and is 0.14 now. `SMOOTHNESS_INSIDE`, for the inside of a face, stays at 0.5.

How far the outline of a fillet around a rim is off at most, if the rim is 720 pixels wide. 170 random rims of discs and holes, in parts of many sizes:

| One piece may turn | Worst | Rims that are off by more than half a pixel |
|---|---|---|
| 0.17 | 2.27 px | 58 of 170 |
| 0.155 | 2.27 px | 38 of 170 |
| 0.15 | 0.34 px | none |
| **0.14** | 0.30 px | none |
| 0.12 | 0.22 px | none, with a third more triangles than 0.14 |

- **Between 0.155 and 0.15 the teeth go all at once.** Above that, a little finer only costs more: at 0.25 the worst was 2.23 px too, on 24 discs. So 0.14 keeps some distance.
- **Only the edges have to be finer, not the inside of a face.** With 0.14 and 0.5, 60 rims came out the same to the last triangle as with 0.14 for both. But with 0.14 for both, a spring of 8 turns had 887,720 triangles instead of 107,304, and dragging its wire took 2.9 s instead of 0.45 s.
- **The anti-aliasing is on,** with 4 samples for each pixel. It wasn't the cause.
- **A flat face with many holes took most of the time.** Open CASCADE's usual way (Watson) needed 0.3 s for one with 88 edges. Its other way (Delabella) makes as many triangles in a small part of that.
- **Delabella can leave a face empty, and says nothing.** That was so for 69 of 12,045 faces, from 1,487 solids of the tests. The one that was looked at is the curved side of an extruded curve. So only flat faces are done with it, and everything else after that in the usual way, which also fills in what is missing.

What the rest of the app takes, before and after. The view had 1066 × 670 pixels, and the times are typical ones of 5 to 40, in Chrome without a window. Dragging is from a new value until the page has the new shape:

| | Flange with 3 fillets | Part with 80 studs and holes, 40 fillets | 200 simple parts | 200 parts of 24 steps, with fillets | Spring of 8 turns |
|---|---|---|---|---|---|
| Triangles | 9,568 → 15,684 | 16,700 → 29,340 | 85,600 → 148,000 | 496,800 → 872,000 | 107,304 → 123,532 |
| Rebuild after a change, in the engine | 0.61 → 0.62 s | 2.99 → 2.95 s | 0.40 → 0.40 s | not timed alone | not timed alone |
| Of that, cutting it into triangles | 16 → 26 ms | 129 → 76 ms | 3 → 4 ms | not timed alone | 173 → 214 ms |
| Dragging a value | 417 → 415 ms | 715 → 660 ms | 450 → 454 ms | 5.9 → 5.9 s | 0.45 → 0.48 s |
| A picture while turning, Simple | 11 → 12 ms | 12 → 12 ms | 18 → 17 ms | 22 → 24 ms | 11 → 11 ms |
| A picture while turning, Realistic | 13 → 13 ms | 13 → 13 ms | 20 → 20 ms | 32 → 35 ms | 14 → 15 ms |
| Finding what is under the mouse | 0.3 → 0.3 ms | 0.8 → 1.3 ms | 4 → 6 ms | 19 → 31 ms | 0.2 → 0.4 ms |
| Numbers that the page holds | 27 → 27 MB | 28 → 29 MB | 33 → 37 MB | 56 → 77 MB | 29 → 30 MB |
| First picture of a snapshot | 2.2 → 1.5 s | 1.5 → 1.4 s | 1.9 → 1.5 s | 3.4 → 2.3 s | 3.4 → 1.7 s |

- **Nothing got noticeably slower,** so there are no fewer triangles while dragging, or for big parts.
- **Opening a file** takes as long as before: 70 and 72 s for the last one. The CAD process had 0.98 and 0.94 GB then.
- **The snapshots aren't faster.** The one after always came second, when the browser had its programs ready.
- **Every side of a triangle is still shared by two,** in 45 parts: the examples and two of these. So there are no gaps between faces.

**Not tested:** other graphics chips, Linux, screens with more than one pixel for each CSS pixel, and how much memory the graphics chip takes.

## Rendering in the 3D view

Tried on 2026-12-30 for [issue 153](https://github.com/kdaquila/everydaycad/issues/153), in a page of its own, with the triangles that the 3D view gets. Chrome 159 on Windows 11, with only the graphics chip of the processor (Intel UHD 730), at 1200 × 800 pixels.

**It works, and looks good.** It needs no better graphics card, only a little patience.

### How long it takes

Until a whole picture without grain is there, counted from opening the page:

| Model | Triangles | 8 samples | 32 samples | 128 samples |
|---|---|---|---|---|
| Hammer, 8 parts | 9,058 | 13 s | 26 s | 65 s |
| 50 walkers, 700 parts | 493,000 | 15 s | 31 s | not tried |

- **The size of the model hardly matters.** The number of pixels and samples does.
- 2 to 5 s of it is the browser preparing the programs for the graphics chip, and about 4 s each time is removing the grain.
- 8 samples without grain are already a good picture. More of them mostly make soft shadows and reflections cleaner.
- The page stays usable. The longest it stood still was 0.26 s.

Measured again on 2026-12-31 for [issue 393](https://github.com/kdaquila/everydaycad/issues/393), in the app, with the same graphics chip. The view had 1066 × 856 pixels, the render 64 samples, and the programs for the graphics chip were already there from an earlier render. Other programs were running too, but little else used the graphics chip.

| What | 13,140 triangles | 64,548 triangles |
|---|---|---|
| Getting ready | 1.7 s | 2.1 s |
| 64 samples | 29.4 s, so 0.46 s each | 29.7 s, so 0.46 s each |
| Removing the grain, after 8 samples and at the end | 3.4 s and 3.3 s | 3.4 s and 3.3 s |
| All of it, with some waiting in between | 38 s | 39 s |

- **Only fewer pixels or samples would make it faster.** 3, 4, 8 or 32 bounces of light take equally long, and so do more or less work at a time (0.41 to 0.46 s for each sample).
- **A render nearly stood still when its page was covered.** A browser then gives a page one frame a second, or none, and there was one step per frame: 29 samples took 91 s. Now `pace.ts` goes on as soon as the graphics chip is done, and those times above are from a page like that. A page that was in view the whole time was not measured, nor one in a background tab of Chrome.

Measured again on 2027-01-01 for [issue 464](https://github.com/kdaquila/everydaycad/issues/464), when the picture began to show while the samples come in, also with Denoise. Two small parts, a view of 846 × 420 pixels, and the same graphics chip. The times are from the first sample to the picture without grain, in seconds:

| Samples | Only at the end | Twice a second | Twice a second, and only with 10% more samples |
|---|---|---|---|
| 64 | 9.7 to 13.6 | 13.0 to 16.7 | 9.7 to 11.1 |
| 256 | 35.3 to 38.7 | 45.0, once | 36.3 and 37.5 |

- **Showing a picture seemed to take time from the next samples.** So the later ones came less often: 28 with 256 samples. With the measurements below, that isn't needed any more.
- With 16 samples there was no difference either: 5.5 to 6.4 s from Start to the end before, and 5.8 to 6.1 s with a picture twice a second. 1024 samples weren't measured.
- Other programs were running, so a difference of a second or two says little.

Measured once more on 2027-01-01 for [issue 474](https://github.com/kdaquila/everydaycad/issues/474), as a shiny part with holes showed nothing until it was done. A brass block with three deep holes and a thread, a view of 1286 × 770 pixels, and the same graphics chip. The times are from the first sample to the last, in seconds, without removing the grain:

| Samples | Only at the end | As it was for issue 464 | After each sample |
|---|---|---|---|
| 16 | 8.2 and 12.7 | 7.5 and 7.7, with 3 pictures | 7.9 and 9.6, with 13 and 16 pictures |
| 64 | 28.5 and 71.2 | 28.2 and 59.2, with 6 pictures | 28.2 and 28.6, with about 50 pictures |
| 256 | 135.5 | not tried | 112.3 and 197.2, with more than 200 pictures |

- **Steps piled up on the graphics chip.** A page that shows has 60 frames a second, and there was one step for each, although one takes about 45 ms. Up to 132 of them waited, for 7 s. A count of the samples waited behind all of them, so only about 6 came back in a whole render. Now there are never more than two. The tests before were in a page that was covered, which has hardly any frames, so they didn't show it.
- **The slowest pixel held up the rest.** Each pixel has one path of light at a time. In a hole that can have 32 bounces, while the others get on with their next samples. The first picture waited until the average was at 3 to 5 samples. At one sample on average, only 774 of 990,000 pixels had none.
- **With that, a picture after each sample costs next to nothing.** The long times are from when other programs used the graphics chip too.
- The frames of a page that shows were imitated for the table, as the page was covered. Then it was tried in Chrome on a page that did show, with a view of 1486 × 715 pixels. The first picture came 1.4 to 2.8 s after Start, and then one about every 0.6 s. 16 samples took 10.4 s from Start to the end, and 12.1 s with removing the grain. The page kept its 60 frames a second.
- **In a tab that is hidden, the samples go on, but the picture is only finished when someone comes back.** The tracer counts the samples by a clock that stands still while the page is hidden.

### The shadow and the background

Changed on 2027-01-02 for [issue 479](https://github.com/kdaquila/everydaycad/issues/479), so that the color behind the parts can be chosen after the render.

- **It is two renders, put together at the end** in `compose.ts`. One has the light on the ground, and one the parts, with how much of each pixel they cover. Before, the ground was in the same render as the parts, and had the color of the view.
- **The ground is a little brighter than it needs to be for pure white,** by 5%. So it is white wherever no part keeps light from it, and there is no horizon. What is left of the light in a shadow makes the chosen color darker. The curve alone stops at light gray there, so the ground is made brighter after it (`GROUND_BRIGHTER`).
- **In that render, the camera looks through the parts, and light doesn't.** That takes an `opacityNode` that is 0 for a ray that comes straight from the camera. The camera has to get through every surface, so `maxTransparentBounces` is high.
- **No part mirrors the ground.** Metal shows little but what is around it, and over a ground its upright sides came out nearly black. What a part gives up for that is a mirror image of its own shadow.
- **The shadow is soft, so a quarter of the pixels and 32 samples are enough.** At 960 × 540 pixels that took 5.8 s, with the same Intel graphics as above. With all pixels and 64 samples it took 42 s, and 99% of the picture was the same to 1 of 255.
- **Inputs of a shader that start with the same picture become one.** three.js 0.188 merges `textureLoad` nodes that hold the same texture, also if each gets another one later. So the clean colors were taken for how much the parts cover, and solid parts turned see-through. In `compose.ts` each input starts with an empty picture of its own.
- **Edges are mixed as light,** and only then turned into colors for the screen. The curve is done before that, for the parts and for the background apart. So the part looks the same over every color.
- **The denoiser doesn't know about clear pixels.** It would mix the black of an empty pixel into the edges. So the colors run on a little over the edge first (`makeSpreader`).
- **The tracer gives back 0 for how much is covered both where there is nothing and where there is no sample yet.** So "nothing" is a tiny bit more than 0 (`NOTHING`), which can't be seen.
- Nodes that need a function, such as `positionView`, fail with three-gpu-pathtracer 0.0.31 and three.js 0.188: "unresolved call target". So `scene.ts` uses names from inside the tracer. **Try a render after each update of one of the two.**
- **Dark streaks on a smooth, shiny tube can come from the file, not from the light.** In Blender, merging the vertices of an imported part makes it work out anew which way the surface faces, and long thin triangles then mirror the wrong things. The same part freshly imported has none.

### Does it match Realistic?

Yes, on every surface in the open that isn't clear. Compared on 2026-12-31, on 12 blocks with a hole through them: steel, polished steel, brass, copper, chrome, nickel, glossy and matte paint, bare and varnished oak, plastic and glossy plastic. The same spots were read from the screen in Realistic and in a render, in the three lights that there were then. It wasn't measured again with the light box.

| Most that red, green or blue differs, of 255 | Studio | Workshop | Outdoors |
|---|---|---|---|
| On top | 7 | 8 | 4 |
| Upright sides | 11 | 13 | 10 |
| In the hole | 125 | 123 | 118 |

- **[Clear parts](#clear-parts) only come close.**
- **Holes can't match.** In Realistic, a spot in a hole is lit as if the part around it weren't there. In a render, light bounces from wall to wall, and metal keeps some of it each time: brass keeps a good part of the red and hardly any blue, so its holes turn dark red. That isn't the ground: without any, they come out the same.
- **32 bounces of light** instead of 8 took away black spots in the hole in chrome. The other holes stayed as they were.
- **Parts that are close mirror and shade each other,** which Realistic doesn't show either.

### Curves

They look smooth with the triangles of the 3D view, also close up, as each corner has the direction of the real surface. Only the outline of something round is made of short straight lines, as it is in the 3D view. Since 2027-01-02 those are [too short to see](#the-triangles-of-the-3d-view) at a usual zoom.

### Clear parts

With `opacity`, some of the rays go straight through. So clear parts are only see-through, and nothing bends. They cast a light shadow.

- **The same `opacity` looks far less clear in a render.** The 3D view mixes colors as they are on the screen, and a render mixes light, where a quarter of a bright surface is a lot. In the white light box, clear acrylic came out milky and nearly solid over a dark color. So with a clear part, `compose.ts` mixes the parts and the background as the 3D view does.
  - **It is still more solid than in the 3D view on upright sides.** Measured on 2027-01-02 on blocks over the default gray, when the light was a little brighter: red, green and blue differ by up to 45 of 255 there, for frosted acrylic. On top they are the same to 2.
  - What is behind a clear part, such as its own back or another part, is still mixed as light. So that shows through less than in the 3D view.
  - **Glass that bends light was tried, and doesn't work here.** Every ray ends somewhere in the white box, so all of the part counts as solid, and the chosen color doesn't show through it at all.
  - **Over white, clear and frosted acrylic nearly disappear.** They mirror a white box and stand in front of white. Another background color helps, or less exposure, or tinted acrylic.
  - **Clear parts have hardly any reflections to see,** as in the 3D view: a reflection counts only as much as the part covers.
- **Some grain stayed on clear parts, whatever the samples.** The two pictures that guide the denoiser had grain there too, as every ray goes through or stops by chance. `guides.ts` now draws those two without grain if anything is clear.

### Browsers

| | WebGPU |
|---|---|
| Chrome and Edge on Windows | yes. Tried in Chrome only |
| Firefox on Windows | yes, since 141. Not tried |
| Chrome on Linux | with Intel graphics from the 12th generation, and with NVIDIA on Wayland. Others need a setting. Not tried |
| Firefox on Linux | only in Nightly. Not tried |

From the [list of the WebGPU group](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status), read on the same day. `navigator.gpu` can be there without a graphics chip that works, so the app has to ask for one (`requestAdapter`) before it offers a render.

### The libraries

| Library | License | What for |
|---|---|---|
| [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer) 0.0.31 | MIT | The renders. It only runs on WebGPU now |
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) 0.10.1 | MIT | Finds what a ray hits. The tracer says to keep it at one version |
| [oidn-webgpu](https://github.com/pissang/oidn-webgpu) 0.7.1 | MIT | Removes the grain |
| Its weights, `rt_hdr_alb_nrm.tza`, from [Open Image Denoise](https://github.com/RenderKit/oidn-weights) | Apache 2.0 | What it learned. They aren't in the npm package |

Together they add under 4 MB: 1.6 MB of code, 0.2 MB for a worker, and 1.8 MB of weights. Nothing is fetched from the internet, and it all loads on the first render.

**Not tested:** other graphics cards, Firefox, Linux, and windows much bigger than 1200 × 800.

## Textures and the UV map

Materials have no textures. They had simple ones for a while, from [issue 243](https://github.com/kdaquila/everydaycad/issues/243), and better ones were tried for [issue 379](https://github.com/kdaquila/everydaycad/issues/379) on 2026-12-31. No way to lay them on looks right on every shape, so they were taken out. The UV map stayed in glTF files, for textures that are put on in Blender.

Three ways were measured on 23 shapes. This is how much of the surface has its real size, give or take 10%:

| Shape | Face by face, as in the UV map | As if cut from a block | In narrow strips |
|---|---|---|---|
| Flat parts | all | all | all |
| Pin, cylinder, cone | all | 55 to 67% | all |
| Box with rounded edges | 93%, and it breaks at every rounded edge | 74%, but the edges fit | all, and it breaks at every rounded edge |
| Loft | 35% | 85% | all, with breaks |
| Thin spring | 65% | 39% | all, with many breaks |
| Turned vase | 28% | 28% | all, with many breaks |
| Ring | 18% | 40% | all, with many breaks |
| Ball | 40%, and pinched at the poles | 27% | all, with many breaks |

- **What is bent two ways can't be laid flat** without stretching or cutting it, as with a map of the globe. So other numbers don't help.
- **The direction jumps.** It follows the longest side, so a plate that grows from 60 by 50 to 60 by 70 mm turns its grain by 90 degrees.
- **Meshes have no faces to go by.** On those from an STL or OBJ file, 67% of a cylinder was right, and nothing of a box at an angle.
- **What is left to try:** a pattern that is worked out in space for each spot, which glTF files can't have, or pictures that are baked for each part. For textures that someone picks for a part, a direction that is set by hand would solve the jumps.
- **Threads can have a pattern,** as they are only on cylinders, where the size is exact.

About the UV map, tried on Windows 11:

- **It takes up to about 15% longer to export a part.** A plate with 400 holes and 229,612 triangles took 1.4 seconds with and without it, and its `.glb` went from 8.4 to 10.2 MB.
- **The size is right in Blender 5.3.** The area of the UV map was that of the real faces to 1 in 10,000, for flat faces, cylinders and cones. A checker of 10 mm gave 6 by 4 squares on a plate of 60 by 40 mm.
- **Triangles come last.** `bounding_box()` of build123d throws away the triangles that a shape has, so what needs the size of a part has to ask before it is cut into them.
- **Blender counts v from the bottom.** So v is 1 at the part's origin in the file, which Blender turns into 0. Otherwise a texture that is scaled doesn't start there.
- **Around a cylinder, u or v grows by exactly 2πR** in one turn, also over several faces, and goes on from one to the next. Only where the round closes is there a line, unless the texture happens to fit.

**Not tested:** how it looks in Godot.

## Starting with npm

`npx everydaycad <folder>` is built, and works from a locally packed copy. Nothing was published, and release 0.1 is [started from a clone](../README.md#install) instead. `npm run check:package` tests the packed copy on Windows and Linux.

- **uv must already be installed.** There is no official uv package on npm. The launcher starts with a clear message. Later, it could offer to download a pinned uv release and check it against a known checksum.
- **An interrupted install stays broken**, because uv reports it as fine. The launcher writes a note when an install finishes, and installs again in a new folder if that note is missing.
- **The Python environment is in a per-user folder**, not inside `node_modules` or the npx cache. It is replaced whenever anything in the engine changes.
- **Platforms:** planegcs has ready-made builds for Windows and Linux on x86-64. Mac support is not planned.

**Not tested:** slow or offline networks, and closing the terminal window. Ctrl+C was simulated, not pressed by hand.
