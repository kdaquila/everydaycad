# Engine findings

Results of [issue 7, "Prove the engine"](https://github.com/kdaquila/everydaycad/issues/7). Measured on 2026-12-26 on one Windows 11 PC (Intel i5-11400) with Python 3.13, build123d 0.15.0, nanocct 8.0.2.2 and planegcs 0.9.6. The test code was throwaway.

## Choices

| Choice | Verdict |
|---|---|
| build123d for solids | **Confirmed**, with direct Open CASCADE calls (`nanocct`) for the steps that change a shape |
| Lasting names from the kernel's history | **Confirmed** for extrude, cut, join, fillet, chamfer, shell, revolve, sweep, loft, pattern and mirror, with two gaps [filled or noted below](#names-for-the-tools-still-to-build) |
| planegcs for constraints | **Confirmed for checking a sketch, not for dragging**: too slow on big slanted sketches |
| Our own small solver for dragging | **Confirmed as a prototype**, on the constraint types in the test sketches |
| Dragging one freedom at a time, plus Rattle | **Confirmed by hand**: the user tried the test page and loved both |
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
- **Random IDs (UUIDs) don't replace this.** Every rebuild makes new faces, so something still has to work out which new face gets which ID. They could work for steps and sketch lines, which are saved in the file.

### Names for the tools still to build

Tested later, for [issue 22](https://github.com/kdaquila/everydaycad/issues/22). These tools don't exist yet, so [test_naming_trials.py](../engine/tests/test_naming_trials.py) calls Open CASCADE directly, builds 93 versions of simple shapes in different sizes, and checks 941 names against where each face has to be. All were right. Each tool can start from its function there.

| Step | What Open CASCADE reports | Names in the trial |
|---|---|---|
| Revolve | The side each line makes. **After a full turn, flat faces are missing**, but they can be found for certain by the circles their ends make | `ring/l1`, `ring/start`, `ring/end` |
| Sweep | The side for each pair of outline line and path line. Rounded turns come from the path's points | `pipe/l1(l12)`, `pipe/start` |
| Loft | The sides each line touches. **Outlines with different numbers of lines** get cut up, so some lines make several sides | `vase/l1(s0)`, `vase/start` |
| Shell | The inside of each face. What is left of an opened face keeps its name | `hollow/inside(plate/l1)` |
| Fillet, chamfer | The face each edge or corner makes | `soft/side[near plate/l1, plate/top]`, `soft/corner` |
| Pattern, mirror | Every face of a copy | `row/3(peg/top)`, `flip/copy(plate/l2)` |

- **The names in the table are a suggestion.** They fit the file format and the way names are looked up. Each tool settles its own when it is built.
- **Fillet, chamfer and shell have to work on `raw`,** where flush faces are still apart, like every other step. On the joined shape, a name would spread over the whole face and stay there after its own piece is cut away.
- **Sweeping round a sharp turn** needs the "right corner" or "round corner" setting. The kernel's default made a broken solid.
- **A loft between a square and a triangle** can't name every side by one line. A name that fits several sides is refused, as always.
- **Corners rounded on all sides** may touch only other rounded faces, so nothing tells them apart. They are counted, and can't be used by a later step.
- **Sketch lines can be added and removed today**, and this was tested on real extrudes. Sides keep the names of their lines, whatever order those are in. The side of a deleted line is lost and flagged, and its id isn't used again while something in the file mentions it. A script that keeps names of its own can't count on that. If a line is split in two, the old name stays with the half that keeps the old id.
- **A sketch point keeps its name too.** If a new line cuts a corner off, `plate/p2` is the edge above wherever p2 is now, next to the new side.

Another agent then attacked the names of the steps that exist today, with about 3,400 random builds. Of 35,500 lookups of a face by a name from another version, none found the wrong one. What it did find:

- **Round faces that just touch can break a solid, and Open CASCADE says nothing.** Some adds came out wrong, and those steps are now flagged. More often the solid was right, and joining its flush faces broke it. That now works on a copy, and the faces stay apart if the joined shape is broken.
- **A round face can stay in two halves** where something touches it exactly. Its name is then refused, although it looks like one face.
- **After later steps join two pieces again,** a click in the view can pick the name of the other piece. Both lie in the same plane, and the panel shows the name before you confirm.

**Not tested:** edge names after a shell, fillet, chamfer or copy, a helix, a sweep that isn't flat, curved outlines, fillets that swallow a whole face, shells with uneven walls, circular patterns, and real parts with many of these steps in a row.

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

### For the constraint solver issue

The first four notes apply if planegcs is ever used for dragging.

- Pull the dragged point with constraints added as `driving=False`. planegcs then treats them as a wish, and the real constraints win.
- Accept only `Success`. `Converged` can leave constraints unmet.
- Check for flips, and go back to the last good shape when one happens. Without this, 29 of 400 moves on the large sketch flipped.
- When a move fails, the point currently stops instead of sliding.
- Run `diagnose()` when constraints change, not on every move (40 ms on the large sketch).
- Show a small solver indicator while sketching: quiet when solving is fast, noticeable when it struggles, with the timing and constraint count on hover. It covers slower PCs and very big sketches.

**Not tested:** ellipses and splines, slower PCs.

## Starting with npm

`npx everydaycad <folder>` is built, and works from a locally packed copy. Nothing was published. [The README](../README.md#as-it-will-be-installed) says how to try it, and `npm run check:package` tests it on Windows and Linux.

- **uv must already be installed.** There is no official uv package on npm. The launcher starts with a clear message. Later, it could offer to download a pinned uv release and check it against a known checksum.
- **An interrupted install stays broken**, because uv reports it as fine. The launcher writes a note when an install finishes, and installs again in a new folder if that note is missing.
- **The Python environment is in a per-user folder**, not inside `node_modules` or the npx cache. It is replaced whenever anything in the engine changes.
- **Platforms:** planegcs has ready-made builds for Windows and Linux on x86-64. Mac support is not planned.

**Not tested:** slow or offline networks, and closing the terminal window. Ctrl+C was simulated, not pressed by hand.
