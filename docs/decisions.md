# Design decisions

What EverydayCAD should be, settled before the build. The [mockup](mockup/) shows the general look. Where the two disagree, this page wins.

## Principles

- It's for modeling things as a hobby. It doesn't manage production.
- You click what you have, and the tool works out what you mean.
- Anything that can't be used right now is greyed out, and hovering says why.
- Nothing you've done is thrown away without asking. Esc never discards work.
- **A change is saved as it is made.** No tool has an OK. The X of a panel only closes it, and undo takes a change back. Something that can't work isn't saved, and its field says why.
- **No tool is held back because a sketch or another panel is open.** One panel is open at a time, and another tool takes its place without a question.
- Parts stay based on sketches and steps. Imported parts without history are for looking at and building around.

## Changing something

Until [issue 332](https://github.com/kdaquila/everydaycad/issues/332), every panel had an OK and a Cancel, and other tools waited for one of them.

- **A step is made as soon as it has what it needs,** with the usual sizes, and only changed after that. An extrude needs an area, a fillet an edge, a combine two parts, a joint both of its places. A panel that would have all of that as it opens, such as Shell, waits for a choice or for Enter. If a panel is closed before that, nothing was made.
- **Something typed is saved after half a second,** or right away on Enter, on leaving the field, or when the panel closes in any way. Something dragged is saved when the mouse lets go. Each of these is one step to undo.
- **Undo goes on working while a panel is open,** and the panel then shows what is in the file. If it takes back the making of the step itself, the panel closes, as there is nothing left to change. Redo brings the step back, without the panel.
- **What is picked goes by the part as it was before the step,** also once the step is in the file. So an edge that a fillet took away can still be taken out of it.
- **If an agent changes the same step meanwhile,** the panel shows that. Only a field that is being changed right then wins. A shortcut that makes several steps, such as Quick hole, closes instead.
- **Actions that happen once keep a button:** Export, Import, Duplicate, the way to size a drawing in a sketch, and the question before deleting something that is used.
- **The step that is changed is built first,** and shown at once. What later steps made of the part is faded until they are built too.

## Architecture

- A local app, started from a terminal, that opens in the browser. No Electron or Tauri.
- React, Vite and TypeScript for the page. A Python engine behind a local server: build123d (on Open CASCADE) for solids and `planegcs` for checking constraints.
- The page uses three.js through React Three Fiber, Zustand for state, Tailwind CSS for styling, and shadcn/ui (on Base UI) for its controls. [Interface](interface.md) says how to use them.
- Checked with Vite+ (Vitest, Oxlint, Oxfmt) for the page, and Ruff, Pyrefly and pytest for the engine.
- Release 0.1 is on GitHub only, for people who code. You clone the repo and start the app from there with npm, and uv fetches Python and the CAD libraries. It can also be packed as an npm package. That is still built and tested, but not published.
- GitHub gives every pull request a quick check: format, lint, types and build. The tests run on `main` after each merge, on Windows and Linux, so that finished work doesn't wait for them. If they fail, nothing else lands until that is repaired.
- The tests have a fixed number of machines. The slowest one has a budget of 4 minutes, and over 6 they fail. Tests that add the least are dormant: kept, and run every night. [The rules](../CLAUDE.md).
- The Python API is the engine itself, and can do everything the app can. A thin version comes early and is used to test every later piece. No MCP server.
- Steps that change a shape call Open CASCADE directly through its bindings (`nanocct`), so faces keep their names. build123d does the rest.
- A small solver of our own handles dragging and Rattle, because `planegcs` is too slow for that on big slanted sketches. Solving stays in the local server.
- Windows first. Linux should work but is untested. Mac is not planned.
- The tests behind these choices are in the [engine findings](engine-findings.md).

## File format

- Plain JSON controlled by a JSON Schema. Python and TypeScript types are generated from it.
- The file is the only source of truth. It holds decisions, never calculated shapes. Where you happen to look from isn't in it either. Cameras that you save on purpose, with a name, are.
- Easy to diff: permanent ids, and always the same order and layout.
- Two checks on opening: the schema, then the meaning (a step that points at a missing sketch, a fillet too big for its edge).
- A version number, with older files upgraded automatically.
- A file says in `needs` which release can open it, but only if it uses something that came after 0.1. That is worked out on every save, from a list of what came in which release, which is made from the schema. So nobody has to remember it, and files without anything new still open in older releases. A number that goes up with each release would block those too. Guessing from what a file has that isn't known would tell people to update when a field is only misspelled.
- A file that needs a newer release is never replaced, not even when a script says `overwrite`.
- A page that was open before an update saves what it has, and then has to be loaded again.
- Each file has its unit, millimeters or inches, and one that doesn't say is in millimeters. It only decides how sizes are shown, and what a plain number is that someone types. All numbers in the file stay in millimeters, so changing the unit changes no part, and scripts go on working.
- What someone types in an inch file is saved with its unit: `2` as `2 in`, and `width + 2` as `width + 2 in`. So a formula means the same wherever it is read.
- Exports stay in millimeters, and threads keep their metric sizes.
- Sizes are a number in millimeters or a formula in text. Variables, parts, steps and joints can have a description.
- Faces and edges have readable names, such as `plate/top`. When a face is split, each piece is named by what it touches.
- If a name no longer fits exactly one face or edge, the step that uses it is flagged and you pick again. The app never guesses.
- People and agents work on the same file. Every version is kept in a hidden `.everydaycad` folder beside it, with who made it and what it changed. [How saving works](shared-file.md).
- The history stays on your computer. It follows a file that is renamed, and moves along with its folder. A file that is moved alone, copied or sent to someone starts a new one.
- Clean-up: every version of the last 3 days stays, and of older days the last one. The newest 50, the ones with a name, and the ones that weren't used always stay.
- A second file is only made on purpose. It says which version it came from.

## Documents

- The app opens in an empty draft, a file that isn't saved yet, unless the address or the start command names a file. So the first click can already draw something, and nobody has to choose a name for what may come to nothing.
- One file open at a time, holding one or more documents. No tabs, and no links between files.
- A file can be opened from any folder on the computer. The page has its own window for that and asks the server what is on the disk, so the server never opens a window of the system. The page then works in that folder. Only a person at the app can choose a folder, never a website or a file that is opened.
- Documents in a file can use each other's parts. Importing another file copies it in as a new document.
- Documents are listed in a searchable dropdown at the top of the Outline, with new, rename, duplicate and delete. They are not in the File menu, as that is about files. The search finds them too.
- The app saves by itself after each change. Undo is the safety net. A draft is the one exception: it is only in memory until you save it, and then goes on as any other file. The page's own window asks for the name and the folder.
- There is one draft at a time, in the memory of the local server, and never on the disk. Kept in a tab, it would be gone after a reload, or each tab would have its own and the last to save would win. In the browser's storage, tabs would need a second way to combine changes, and old drafts would pile up out of sight. The server already does all that for files. So a reload keeps the draft, and a second tab shows the same one and combines its changes. [How it works](shared-file.md#drafts).
- A draft with work in it only goes after a question: save it, throw it away, or stay. Closing its tab gives the browser's own warning. Stopping the app loses it, unless a tab still shows it when the app starts again.
- Saving a draft never takes the place of a file. A name that is taken is refused, and the draft stays as it was.
- Save as makes a copy in any folder, and goes on in the copy, as in Blender and most other apps. The file from before stays as it was at that moment. The same window asks for the name and the folder, and a name that is taken is refused here too.
- Agents and Python can't see a draft. They work on files, so save it first.
- When an agent or another program changes the open file, the app shows it, says in plain words what changed and who did it, and has an Undo that only takes back that change. Changes made at the same time are combined.
- The app also shows when a script is working on the open file, before anything is saved, so a person can hold off. It is a hint and not a lock, and there is no Stop button. Agents don't have to do anything for it: opening the file is enough, and it ends with the script. It stays for about 60 seconds after that, as an agent runs one script after another. [How it works](shared-file.md#scripts-at-work).
- If both changed the same thing, nobody guesses. The file keeps what was saved first, and the one who saves second sees both values and picks. The app then has both versions, and pictures of them.
- History, a tab in the panel at the bottom, lists every version. Going back to one is a change like any other, so it can be undone.

## Window

- **The bar at the top is one line,** to leave the room for the view. It has the mug and the name of the app, the menus (File, Edit, View, Create, Modify, Assemble), the open file in the middle, and Search. Undo and Redo are in the Edit menu, without buttons. It doesn't say "Saved", as that is always so, but only "Not saved" when something is in the way.
- **The logo is an orange mug with nothing behind it,** so that it works on light and dark browser tabs. The name is text, with "CAD" in the same orange.
- **Messages float at the top of the view, in the middle,** such as "Claude changed this file". They don't cover the menus, the view cube, the name of a camera or "Back to sketch". A problem that can't be closed stays until it is solved.
- **Every panel has one place, and nothing else can go there.** Tools is at the left and the Outline at the right. At the bottom are the tabs Steps, Variables, Materials, History and Cameras. Until [issue 450](https://github.com/kdaquila/everydaycad/issues/450), the name of a side panel was a menu that swapped it with any other.
- Panels can be folded, and made larger or smaller. The browser remembers that, and **Reset panels** in the View menu puts it back to how it is at first. There are no saved layouts. There is no separate panel for snapshots.
- The tools panel has the everyday tools in sight. The rarely used ones of a section are behind "More", in a flap-out that opens beside the panel on a click. Construction (Plane, Axis, Point in space and UCS) is a flap-out of its own. While every tool in one is grey, its row is grey too, but it still opens, so that each can say why. New tools start in one, and all of them stay in the menus at the top.
- **Customize**, the last line of every flap-out, chooses which tools of that section are in sight, and in which order. That is why the row of a flap-out always stays, even with nothing in it. A tool never leaves its section, so everyone finds it under the same heading. The browser keeps the choice, as it does how the panels are arranged, and it is the same for every document. A tool that is new in a later version shows up in its default place.
- **The Outline shows what there is, and the Steps panel shows how it was made.** They are two panels, as one list could only be good at one of these. Selecting, renaming and deleting something in one does it in both, and what is selected is scrolled into sight in both.
- **The Outline has a folder for each kind:** Origin, Parts, Sketches, Construction, and Joints if there are any. Sketches has all sketches and Construction all planes, axes, points and coordinate systems, whatever uses them. A part has no steps under it. If one of its steps has a problem, it only has a mark that says which.
- **The Steps panel has every step in the order of the file,** also sketches and construction, each with its icon and name, and the part that it shapes under that. They go from left to right. It is the first tab at the bottom, and open at first. It starts at the last step, as that is where the work is.
- A filter shows all steps, only sketches, only construction, or those of one part, together with the steps of other parts that it needs. "Show its steps" in the menu of a part does that too.
- **Steps that come right after each other can be in a group** with a name, which folds. They can be of more than one part. Steps of a group that aren't next to each other stay where they are, as a group of their own there, because the panel never shows another order than the real one.
- **A part that a Combine uses up isn't in the Outline,** as it is a piece of another part by then. Its steps are in the Steps panel, so it can still be changed there. While the marker in the Steps panel is before that Combine, it is back. With "Keep the used parts too" on, it stays in the Outline as a part of its own. Only the Outline does this: the file and Python have the same parts as before.
- **The icons of rows in the same list are in one column.** All rows of the Outline leave room for the button that folds a row.
- **Origin** is at the top of the Outline, and folded at first. It has the origin point, the X, Y and Z axis, and the XY, XZ and YZ plane.
- **A sketch that only one part uses goes with that part,** also if it was drawn in none: when that is hidden, moved or deleted. Once a second part uses it, or nothing does any more, it is on its own again. This is worked out from what uses it and isn't in the file, and Python says the same. Where it is listed doesn't change with it.
- What is under Origin is always there. It isn't in the file, and can't be deleted, renamed, grouped or changed. It has the names that files and scripts use: `origin`, `X` and `XY`.
- **A click in the Outline or the Steps panel counts** wherever a tool asks for a plane, an axis or a point. What the tool can't use is greyed out there.
- **Parts, sketches, planes, axes, points and coordinate systems can be hidden** in the 3D view with an eye: one, all others, or none. The folders Origin, Parts, Sketches and Construction have an eye for all that is in them. These eyes are in the Outline. Like the section view and where you look from, that is only in the window, not in the file. So it makes no version, scripts and agents never see it, and it is gone after a reload. Exports have all parts, a snapshot only what shows. What is hidden is greyed out in the Outline, and can't be clicked in the view.
- At first the planes and the point of the origin are hidden, and its axes are shown. A sketch that something was made from is hidden too. The eye changes that for each, so a used sketch can be brought back. **Show all** brings everything back to how it is at first. The open sketch always shows, and so does what a tool needs.
- **Bodies, Sketches and Construction each have one switch** in the View menu over the 3D view, next to Grid and Axes, and in the one at the top. Bodies are the shapes of all parts. A switch is on top of the eyes and changes none of them, so turned on again, everything is as it was. Without bodies, the sketches and planes of the parts still show. In the Outline, what a switch hides is greyed out with its eye, which says which switch it is. Axes is only for the three axes of the origin, and is grey while Construction is off. Show all turns on all of these too. They are only in the window as well.
- **One marker in the Steps panel rolls the whole document back.** It is a line between two steps, at the end at first. Drag it, and everything after it is left out, in all parts. The 3D view and the Outline show the document as it was there, and the steps after it are grey. What was made later isn't there, and a part that a later Combine uses up is back. The menu of a step puts the marker right after it, or back at the end. While it has the keyboard, the arrow keys, Home and End move it. The view says what is left out, with a button that brings it back, and so does Show all. It takes the place of an eye on each step for its own part. The eyes in the Outline only show and hide.
- **The marker is only for looking.** It is only in the window, not in the file. What shows is what is measured and in a snapshot, but exports have the whole document. An open tool or sketch works with all steps, so the marker is at the end until that is closed. New steps still go at the end, and then all of them show again. What is picked while steps are left out has to be there at the end as well, or a tool can't start with it.
- **Joints are about finished parts,** so the marker doesn't work them out again. Every part stays where the joints have it in the whole document, and nothing jumps. A part that is back is where the part that used it up is. In the Outline, a joint or rigid group is grey while one of its parts isn't finished at the marker, and the view doesn't draw it.
- A sketch or plane is in the list once, in the part it was made in. When other parts use it, it says so there. A sketch that was made in none and that several parts use stays under Sketches, and says which ones.
- Before a delete, all that needs it is named and lights up. It goes too, unless you choose to keep it and pick something else for it. If nothing needs it, it goes right away.
- Fusion-style view cube, Blender's number pad shortcuts, orthographic or perspective.
- **The mouse works as in Blender,** with and without a middle button. Both ways always work, everywhere in the view, and while a tool is open too.

  | | Without a middle button | With one |
  |---|---|---|
  | Select | left click | left click |
  | Draw a box | left drag | left drag |
  | Turn the view | `Alt` + left drag | middle drag |
  | Slide the view | `Alt+Shift` + left drag | `Shift` + middle drag |
  | Zoom | scroll | scroll |

  A right drag slides the view too, and a right click opens the menu. In an open sketch it selects instead, as all that can be done is in a panel. Where no box can be drawn, a left drag does nothing.
- **A box selects all that is in it.** In a sketch that is points, lines and other shapes, but not constraints and dimensions. In the 3D view it is whole parts, also those behind others, but not hidden ones. From left to right it takes only what is completely inside, and its edge is solid. From right to left it also takes what it touches, and its edge is dashed. Shift adds to the selection, and Esc gives the box up. There is no box while a tool asks for something in the view. A drag that starts on something that can be dragged moves that instead.
- **The view looks through a saved camera, or it is free.** A click on a camera goes there, with its name and a way out at the top of the view, and the edge of its picture. Whatever moves the view leaves the camera, and never moves it along. "Move camera here" is for that.
- Turning the view goes around the place on the parts that is under the mouse, as Blender does with Auto Depth. That place stays still, and a small dot shows it until the drag ends. With nothing under the mouse, and on the view cube, it is the middle of the view.
- A readout at the bottom right measures the selection. Click a number to copy it.
- Near the mouse, edges win over faces.
- Variables sit in a grid, are shared across the file, and work in every number field.
- Every part has a material, which alone decides how it looks. New ones have Plain, a real material with a name, and there is no None. It says nothing about what a part is made of. Parts have no color of their own, and don't get different ones by themselves.
  - About 50 are built in, in groups by kind, such as Metal and Wood. Many have more than one finish, such as oak that is bare, oiled or varnished. A search finds them by name, kind and look. They can't be changed.
  - **Custom material** makes one of your own, which is in the file. It has a name, a base and two colors, and nothing else. The base is a built-in material, and says all but the color. The colors are named after the two kinds of shading, Simple and Realistic, and the one for Simple is the same as in Realistic until it is set. Any part can have it, and changing it changes all of them.
  - **The Materials tab has all of them in one table**, your own and the built-in ones, with the family, the base, both colors and how many parts use each. Your own are changed right in the table. A built-in one is copied to customize it. A click on a head sorts, with the most used on top at first. Rows never move while you work, only after such a click or when the tab is opened again.
  - **A material goes on all selected parts at once.** A selected face, edge or corner stands for its part. The table has a button for that only on the row that you are at. The menu of a right-click in the 3D view has the material too. Selecting something there opens no panel, as a material is set once, but things get selected all the time. With nothing selected, the table says to select parts first.
  - There are no numbers to set, in the app, in files or in Python: no roughness, metallic, opacity, coat or sheen. A look that is missing becomes a new built-in one.
  - A copy has the material of its original until it gets another one.
  - They have no pictures or patterns, only a color, a roughness and the like. Three ways to lay textures on parts were tried, and none looks right on every shape. [What was found](engine-findings.md#textures-and-the-uv-map) is written down. The pattern of a thread is the only one. For textures, export to glTF and put them on in Blender: the file has the names of the materials, and a UV map at real size.
- **There is one light, the light box,** and nothing to choose between. It is a white box around the parts with three upright lamps, and it is dark only behind the camera, as where a photographer looks in. Polished metal needs that: it shows little but what is around it, and looked flat or muddy in the lights that were there before. So the three of those, Studio, Workshop and Outdoors, are gone. Snapshots, Realistic and realistic pictures from Python have the same box and the same curve from light to color.
  - **The dark opening and the lamps go with the camera.** So does the shadow in Realistic: it falls to the same side as in a snapshot, but it is shorter, darker and sharper. A flat, polished face that looks straight at you is nearly black, as a real one is in a photo. From anywhere else it isn't.
- **Two menus over the 3D view, View and Display,** have all there is to choose about it, in words and not as a row of icons. Both stay open while things change. View has snapping, where you look from, the section view and what there is to see. Display has how the parts are drawn:
  - **Edges** are on or off, with a strength, in Simple and in Realistic. They are dark or light, whichever can be told from the part.
  - **Shading** is Simple, which has plain colors, or Realistic. **Light angle**, only in Realistic, turns the three lamps around the vertical axis, with their reflections and shadows, also in a snapshot. Pictures from Python always have it at 0°.
  - **Transparency** goes from 0 to 100%, on top of how clear a material is by itself. With any of it, you can select through the parts. Alt+Z switches between 0 and the last one. What is see-through has no shadow.
  - At 100% only the edges are left, and the View menu at the top and the search call that Wireframe. Without edges there is nothing to see, so the view says why, with a button that turns them on.
- **Take snapshot** makes a slow, good-looking picture by path tracing, right in the 3D view, with the same materials and light as Realistic. It is a button in Display and not a mode: it goes to Realistic, and once it is started it locks the view, gets better step by step, and can be saved as a picture. It shows the shapes as they are, so rounded edges come from fillets and chamfers, and no lines are drawn. Clear parts are only see-through: light doesn't bend in them. It is only in the app, not for Python or agents, and needs a browser with WebGPU. Without that, its button is hidden.
- **A snapshot only starts with Start.** "Take snapshot" first shows its toolbar, with Samples, Denoise, Background, Exposure and Start, and computes nothing. The view is still free then, to set up the picture: it can be moved, a camera can be gone to, and the light can change. Start has the keyboard, and Enter starts it from the view, Samples and Denoise too. Esc closes the toolbar, and so does starting a tool or a sketch. Samples, Denoise, Background and Exposure stay as they were chosen last, for the person at this computer.
- **You choose the color behind a snapshot.** It starts as the gray of the 3D view, and a button goes back to that. Another color shows at once, also when the picture is done, as nothing is computed again. What is saved has the color that shows.
  - The soft shadow on the ground stays, and makes the chosen color darker. On a dark color it is hard to see.
  - Only the background changes. The parts still mirror the white box, also over a dark color.
  - The 3D view keeps its gray.
  - Clear parts show the color through them. Over white, clear and frosted acrylic nearly disappear, as they are white themselves. Less exposure helps. [What else doesn't work](engine-findings.md#clear-parts) is written down.
- **Exposure makes the parts of a snapshot darker or brighter,** from -2 to +2, and each whole step halves or doubles their light. So white parts keep their shape, and metal can shine more. It works like the background: it shows at once, and what is saved is what shows. The background keeps its color. 0 is the light of Realistic and of pictures from Python, which have no exposure to set.
  - It starts soft: a white sheet is light gray at 0, so that what shines can still be brighter. That was a choice between two, and the other one made a white sheet pure white.
- **You can watch a snapshot get clearer,** with and without Denoise. The picture shows as soon as there is about one sample for each pixel, and is drawn anew after each further one, or about twice a second if they come faster. It doesn't wait for slow pixels, such as in a deep hole: those that have nothing yet get the colors around them. It has grain until the last sample, and then Denoise removes it once, so it never goes from clean back to grain by itself. Stop does that with the samples that are there. After "Go on", the clean picture stays until there is one with more samples. What is saved is what shows.
- **Save picture asks for a name and a folder,** in the window that Save as has, with the pictures that are there already. The app never opens a window of the system, and a snapshot isn't put into the browser's downloads.
  - The name counts up by itself. The first picture of the file "lamp" is offered as `lamp-1`, and after one that was called `hero` comes `hero-2`. It is the next number that is free in that folder, whether as a PNG, a JPEG or a WebP. So Enter right away always makes a new file. Nothing is ever written over, and a name that is taken is refused.
  - It is a PNG, unless JPEG or WebP is chosen. Those have a high quality, without a setting for it. The type and the folder stay as they were the last time, for the person at this computer.
  - What is saved is what showed when the window was opened. The snapshot can go on behind it.
- **The icon of a snapshot is a photo camera,** and a saved camera is a film camera, so that the two are easy to tell apart.
- **The picture of a snapshot can be zoomed and moved,** to look at the details. The mouse and keys are those that zoom and slide the view, and a plain left drag moves it too. What turns the view does nothing. It goes from the whole picture up to where single pixels are clear to see, and they aren't smeared. Under the toolbar of the snapshot it says how far it is zoomed in, and "Whole picture" or `Home` goes back. The zoom stays when the snapshot goes on or is taken again, unless the picture has another size. The 3D view stays where it is, and what is saved is always the whole picture.
- **A view can be saved as a camera while its snapshot is open,** as a picture that turned out well is when you want to keep it. The camera gets all of the view that the snapshot was made from, also while the picture is zoomed. The snapshot and the 3D view stay as they are, so the new camera isn't looked through yet. "Move camera here" does the same for another camera. What would change the picture has to wait until the snapshot is closed: going to a camera, and the lens, shape and edge of the one that is looked through.
- The panel for the current tool can be dragged by its title bar.
- What someone sets for themselves is in the Settings window, in the Edit menu. It is kept for the person at this computer, and never in a file. The first section is Units: the unit of new files, and whether inches are shown as fractions or decimals.

## Sketching

- Start with New sketch, on a face or on the XY, XZ or YZ plane, or open one with Edit sketch. Without an open sketch, the drawing tools are grey, like the constraints. The document's origin and the face's outline are there to build on, for reference only.
- Leave with the X, Enter or Esc, or by starting any tool, such as Extrude, which then takes that sketch. All that was drawn stays. A new sketch with nothing in it goes away. "Back to sketch" appears at the top left when the view has turned away.
- Snapping only helps with placing. Hold Ctrl to flip it.
- Constraints are only added on purpose, with one exception: an end left by trimming stays attached to what it was cut against.
- If the thing a constraint is tied to disappears, the shape stays put, the sketch is flagged, and you pick a new target.

### Pen

- One pen draws lines and curves. Click for a corner, click and drag for a curve.
- Every point is real once clicked. Enter, Esc and double-click all stop drawing and keep everything. Clicking the first point closes the shape. Ctrl+Z takes back one point at a time, even while drawing. A hint by the cursor says how to finish.
- Point types: Corner, Automatic, Symmetric, Smooth (in line, each with its own length) and Free. Each point remembers its type, so there are no keys to hold.
- Selecting a whole shape shows its handles.
- What can be done with what is selected is in one panel, under the sketch's own. It shows as soon as something is selected, and has only what fits that. There is no right-click menu in a sketch, and no controls beside the shape apart from the handle that turns it.
  - For a point: its type, draw from here, move by, delete and leave a gap (Del), and dissolve with no gap (Shift+Del).
  - For a line or curve: construction line (Q), add a point, straight or curved, move by, turn, and delete.
  - For a dimension or constraint: its size and label, what it is tied to, and delete.
  - For several things: what works for all of them.
  - Hovering over a delete choice lights up all that would go too.
- Construction is in that panel and not among the tools. With nothing selected, Q makes the lines that are drawn next construction lines.

### Other shapes

- Rectangle, circle, arc, polygon, slot, point and conic curve. All but the last two have several ways to draw them, and so does a line, such as a rectangle from its center or a circle through three points.
- These ways are only shortcuts. They leave the points, lines, construction lines and constraints that someone could have added by hand, and nothing new in the file. Every piece can be changed or deleted afterwards.
- Each way is a tool of its own, with its own name and icon. They are together in the one "More" menu, under a label for each shape, and the Create menu has a submenu for each.
- A shape tool adds only the constraints that keep its own shape, and none that says the same twice. It never adds dimensions. It is tied to other things only where they were clicked: a point it goes through, or a line, arc or circle that it touches or goes on from.
- Construction lines only, with no separate centerline. Dimensioning to one offers the diameter.
- Mirror, copy and paste, project outside edges, and trace a picture.
- Constraints, dimensions and Project can use the points and lines of an earlier sketch, as they can with edges of parts. Only an earlier one, so nothing goes round in a circle.
- Project takes one edge, or all edges around a face in one click. Each then follows its own edge, and the file says nothing of the face, so a hole that comes later doesn't come in by itself. If one of them can't be in the sketch, none come in.
- A circle or ellipse that a sketch sees at a slant comes in as four conics, joined smoothly where it is longest and shortest. A sketch has no ellipse of its own. If it turns so much that it isn't clear which of the four is which, it is flagged, and picking it again replaces all four.
- Constraints and dimensions can also use corners of parts, and planes, axes, points and coordinate systems made before the sketch. A plane has to stand straight up from it, and is a line there. A coordinate system is only its point. These show while a tool can use them, and one that can't be used says why.
- A distance to a line outside the sketch, such as an edge, or a horizontal or vertical one to a point there, stays on its side of that when the part changes. If that can't be, it is flagged, and it never jumps over.
- Pictures to trace stay beside the file, in a folder called `pictures`. The file only has their name and place, so it stays small. Whoever moves the file has to take that folder along.

### Trimming and moving

- No Trim tool. Click once for the whole line, again for the piece between the nearest crossings, then press Delete.
- Crossing lines split a sketch into areas, and Extrude takes the areas you click.
- No Move tool. Drag the filled middle or a full selection, or type an exact distance in the panel of what is selected. A round handle turns the shape. Alt-drag copies what is selected already. Anywhere else it turns the view.
- Dragging something constrained follows one freedom at a time, whichever best fits the pull. It moves as little as possible, close to what you grabbed, and stays where you leave it.
- If it can't move at all, what holds it lights up. A blocked turn handle offers to fix it.

### Seeing what's loose

- Color shows which parts of a sketch can still move.
- Rattle is a play button that sways each remaining freedom in turn, with next and back. Stopping puts everything back, and nothing is saved.
- A small solver indicator stays quiet while solving is fast and stands out when it slows down. Hover for the details.

### Constraints

- Coincident covers midpoint, concentric, collinear and pierce, decided by what you click.
  - On two ends of lines, arcs, curves or conics it makes one point of them, without a constraint. Separate, in the panel of a point, takes it apart again. The line that was drawn first keeps what held the point.
- Also Horizontal / Vertical, Tangent, Equal, Parallel, Perpendicular, Symmetry and Polygon. Polygon keeps a closed shape's sides equally long and its corners equal.
- One Dimension tool works out horizontal, vertical or direct distance, radius, diameter and angle.
- Every constraint has an icon you can click, and every dimension is drawn in full.

## Solids

- Extrude, Revolve, Sweep and Loft all start with the same choice: Add, Cut or New part. The panel shows only what fits that choice, with the rest under More.
- Sweep can follow a helix.
- The sketch of a sweep has to be square to its path. What can't be built for certain is refused with the reason, such as a turn cut at an angle beside a curve, or a closed path that twists.
- A loft goes straight from one outline to the next, or smoothly through all of them. It finds out which corners meet, and shows that. If it comes out twisted, you turn it or match two places yourself. What would run through itself is refused.
- Box, Cylinder, Sphere, Pipe and Coil are shortcuts that leave ordinary sketches and steps.
- Revolve takes a full cross section as well as half of one, for turns up to 180 degrees. An area that crosses the axis is split along it by itself, and the sketch stays as it is. The two sides don't have to be alike. Over 180 degrees it would run into itself, so it refuses and says that 180 degrees are enough. A line that crosses the axis makes a side on each, and those are named after the end of the line that they have.
- A step is named after its tool, whatever it does: Extrude 1, Extrude 2, Revolve 1. So a cut made with Extrude is an Extrude too, and its name stays right when it changes from Add to Cut. The icon in the Steps panel shows whether it cuts.
- "Quick" is the prefix of every tool that only runs other tools for you, such as Quick hole. They stand among the other tools, under no heading of their own.
- Extrude can do all that Quick hole does: under More it can get narrower or wider, and have other widths on the way. Quick hole is a shortcut to there, and leaves an ordinary sketch and an ordinary Extrude.
- Thread marks a round face as threaded, on a rod or in a hole. The shape stays a plain cylinder, and a thread pattern shows on it. It is a step of its own, and not an option of Extrude. For a real thread, use Sweep along a helix.
  - Close up, in Realistic and in a snapshot, it shows real grooves. They are only for show: the part stays a plain cylinder for everything else, and for files and pictures from Python.
  - Only a plain, whole cylinder has them. Where there is a slot, a flat or a hole in the threaded length, or a wall too thin for grooves, the flat pattern stays. Tapered and rounded ends have no grooves.
  - Threads never have to match. Those of a bolt and its nut may cross in the picture.
- Extrude gets narrower or wider in one of two ways, and never both:
  - **Taper** leans every wall by the same angle. The shape of the cross section changes a bit, so an ellipse doesn't stay an exact one. Holes in the outline do the opposite of its outside.
  - **End size** ends the outline at a percentage of the sketch, such as 90%. Every cross section has the same proportions, so an ellipse stays an ellipse, and the walls lean by different angles. Holes scale along. It works for outlines that can't taper too, and is exact.
- An end size scales about the middle of the area, or a point of the sketch that you pick. The middle is the center of gravity of its outline, without the holes, so that adding a hole doesn't shift anything. With several areas, each has its own middle, unless a point is picked.
- An end size is always reached right where the extrude ends:
  - **A distance:** at that distance. Going both ways, both ends have the end size, each at its own distance, and the sketch is 100%. A taper is on both sides too.
  - **Up to something:** at the farthest place of the end. For a flat end that is all of it. For a slanted or round one, the rest of the end is somewhere on the way, so it never goes past the end size.
  - **Through all:** where it comes out of the part, on each side that it goes to. If it gets narrower than a hole that is already there, nothing is around its end. Then it is where the outline as drawn would come out.
  - **With other widths:** those stay as they are, and it goes from 100% after the last one to the end size at the end. A taper starts there too. If they leave nothing for that, it is refused.
- Shapes never join because they touch or line up. They only join when someone chooses to, with Add or Combine.
- Faces that end up flush after an Add become one, unless you choose to keep the line where the shapes meet.
- One Fillet / Chamfer tool, with a switch between the two that keeps the picked edges and sizes. In the file and in Python they are two kinds of step, and each is named after its kind: Fillet 1, Chamfer 1. A step that is there already can't be switched, as what goes by its faces could break or move without a word.
- In the Fillet / Chamfer panel, the size comes first, and then its edges. Edges with the same name are one row with how many there are, such as "Between Extrude 2 and Extrude 3 ×4". It unfolds to each of them, and by itself when there is something to say about one. Rows and edges light each other up, both ways. The panel is wider than the others, so that such a name fits on one line.
- While a fillet or chamfer is open, a picked edge only shows where nothing is in front of it, and so do those on copies. What is in front goes by the part as it was before the step, with what later steps add. Three things still show through: the edge whose row has the mouse or the keyboard, edges that fail, and all of them with any Transparency.
- A fillet or chamfer that can't be made says honestly why, and that it is a limit of Open CASCADE.
  - **Advice only shows if it was tried on this part and worked,** and a size only if exactly that one was tried, together with the other edges of the step, or with those that work at all. A size isn't blamed where none that was tried works.
  - What is better for the part goes first: adding the edge to the earlier fillet that is in the way, or a step of its own, and only then a smaller size.
  - The message is right under the edge that fails, which is red. The size only turns red if a smaller one works.
  - No fillet algorithms of our own, no other kernel, and no buttons that rearrange the steps.
- **Fillets and chamfers don't depend on earlier ones,** as far as that can be done ([issue 430](https://github.com/kdaquila/everydaycad/issues/430)). Combining them behind the scenes was ruled out before, and is what happens now. A step tries three ways, and takes the first sound solid:
  1. **All together.** If it meets edges that steps of the same kind right before it have rounded, it goes back to the part from before those, and does all of them in one go.
  2. **On the part as it is.**
  3. **The rescue.** The same part without any fillets is rounded there, and the sliver which that takes away or adds is cut from the real part, or added to it. For a bevel it is the part without bevels. If that doesn't work, it is the part without both.
  - They stay separate steps in the Steps panel, each with its own edges and sizes. A step only fails if none of the three works.
  - The rescue can leave a crease or notch where it meets other edges. Then the step has a quiet note, in the Steps panel, in its own panel and in `model.notes`. It isn't a problem, but it matters for a simulation.
  - A name means the same in all three, so what is built on a fillet stays there if another way takes over.
- Shell, Combine and Move/Copy.
- Combine works on whole parts: Join, Cut or Intersect. It is a step of the part that stays.
  - **It takes the parts where they are at that moment**, and writes that down. Moving a part or a joint later never changes the shape.
  - **A part that is used isn't deleted.** It only has no solid of its own any more, and its joints, rigid groups and material are off. Undoing or deleting the step brings all of it back. The panel says so.
  - The used parts can be kept too, as with a tool that cuts several others.
- One Array tool, which repeats features or whole parts along a line, a circle or a curve, by a move and turn from one to the next, or at the points of a sketch. Mirror is separate.
  - **Copies go one way or both ways,** along a line or over a part of a circle. Both ways, the original is the middle one, so a hole on the center line makes a centered row, whatever the count and the distance are.
  - **Both ways needs an odd count,** as there is no middle one otherwise. The row is never shifted to make an even count fit, because earlier steps have made the original where it is already.
  - Both ways, a length or an angle over all copies is from end to end. The copies are numbered from the middle out, by turns, so a larger count only adds some at the ends.
- Mirror, outside a sketch, works on a part or on features of one, across a flat face, a plane or a UCS. It is the same button as in a sketch.
  - **Join** makes the other half one with the part, without a line between them. It starts on this.
  - **New part** makes a linked, flipped part, such as a left bracket of a right one.
  - Features always join.
  - The original leads, as in Array: a fillet or chamfer on it goes on the other side too.
- Plane, Axis and Point work from what you click.

## Assemblies

- A UCS (user coordinate system) is a point with its own directions. Joints attach to it, and sketches can start on it. Ready-made ones appear while picking.
- One Joint tool, for everything that holds two parts to each other. Its panel says for each way to move whether it is held or free: a slide along x, y and z, and a turn around none, one or all of them. Until issue 223 there were two tools, Joint and Create Relationships, and it was hard to tell which one was needed.
  - Rigid, Revolute, Slider, Cylindrical, Pin-Slot, Planar and Ball are presets that set the switches, and the name follows from the switches. What has no name is Custom.
  - With everything free a joint would do nothing, so none is made, and the panel says why.
  - Center is a way to pick a place, halfway between two flat faces, for any joint. Angle, Tangent and Edge on a face are in the same tool, under Special, as they aren't about slides and turns.
  - A new joint starts with everything held. It is made as soon as both places are picked, and the panel says what it moved. One undo puts that back. It moves the parts as little as it can, so what is free stays where it is. Which way round was nearer is written down, so it never changes by itself later. What turns around x or y also gets its 0 where that is nearer, so limits such as -30 to 30 don't throw a lid over that lies on its box.
  - A switch says whether parts move into place or stay where they are.
- How a joint is written: there is one way for each. What has a name is saved under that name, also if it turns or slides along another axis than z. Then `z_is` and `x_is` say which directions of its places those are. Only what has no name is `custom`, with a list of what is free.
  - `z_is` is in the joint, and not worked into its places, as a place that was picked has to stay as it was picked: the panel shows it again, and the switches keep their colors.
  - `custom` lists what is free and not what is held, as the Python functions and the names say what can still move. What is left out is held.
  - Older files and scripts are the same as before, as z is what counts if nothing else is said. The older Python functions still turn two flat faces against each other.
- `align`, `angle`, `center` and `tangent` stay kinds in the file, with their Python functions. They open in the same panel and are written back as they were. An `align` or `center` only becomes a joint once a switch or its kind is changed. An edge on a face is saved as one of these two.
- The solver has one row for each way that is held, so a custom joint needs nothing of its own: it picks its rows from the same ones. Places are turned by `z_is` once, when the parts are put together, and never while dragging. So the other joints are as quick as before.
- The joint's panel has limits, offset and a slider. Planar has no limits for its slides, and Custom has no limits at all.
- All joints are in one list, and the newest one is the problem if several can't be met together.
  - For Angle, Tangent and Edge on a face, faces count as endless. A tangent is for flat faces and cylinders, and two cylinders have to lie along each other.
- Rigid Group, Ground, Duplicate With Joints, and dragging parts to move them.
  - A rigid group holds its parts as the file has them, and has no places of its own. To the solver it is one body.
  - A part can be in several groups. All parts of those are then one.
  - If one part of a group is grounded, all of them stay. Only that one says so in the file.
  - A joint that is already between two parts of a group stays in the file and rests. A new one there is refused, as it could do nothing.
- **One pose at a time.** An assembly shows how its parts sit and how far they can go, and the file holds where they are now. There are no animations, and no parts that are tied to move together by a set amount. What happens over time belongs in other programs, such as Blender, a game engine or a simulation. The glTF file has the joints for them.
- Joints are solved by our own small solver.
- Dragging a mechanism changes the file. Parts stay where they are left, and one undo takes back the whole drag.
- The first part of an assembly is grounded, unless that is changed.
- Sketches and "up to face" use parts as they were drawn, so moving a part never changes a shape. A new sketch on a moved part shows that part back where it was drawn, and the app says so.

## Import and export

- One Export: STEP, STL, 3MF, and glTF with parts named and pivoting at their joints. SVG and DXF are of one sketch or one flat face, for cutters, and the size is shown before exporting.
- One Import that goes by file type: STEP as solids, STL or OBJ as a mesh to look at, DXF or SVG as lines in a sketch.
- Insert part places a copy of a part, from the same document or another one in the same file. It follows the original. A copy that its original needs, straight away or by way of others, is refused with the reason.
- Duplicate with joints copies parts with the joints and relationships between them. An inserted part gets another copy of the same original, and a part drawn in the document gets steps of its own, so it doesn't follow the one it was copied from.
  - A rigid group is copied along with its parts. If only some of them are copied, they go into the same group if that leads to what is grounded, and otherwise get one of their own.
- An imported STEP file stays beside the file, in a folder called `imports`, as pictures do. The file only has its name and which solid each part is. Whoever moves the file has to take that folder along.
- Faces of an imported part are named after what they are and where, such as `motor/flat z 4`. A newer version of the STEP file takes the place of the older one, and whatever was on a face that isn't there any more is flagged. Nothing is guessed.
- An imported DXF or SVG drawing becomes ordinary lines, held as one piece until someone lets go of it. Hundreds of loose points would make a sketch slow and confusing. The size is shown before it goes in, and can be set from one known length.

## Left out on purpose

Bill of materials, 2D drawings, sheet metal, surfaces, sculpting, simulation, motion studies, and editing parts that have no history.

**Notes pinned to a spot** on a part are left out too. They were built, and taken out again before 0.1 with issue 244, as a screenshot in the chat with an agent does this better. Files that have some still open, without them.

For assemblies also:

- **Motion Link**, which tied two joints together, such as two gears or a screw. It was built, and taken out again before 0.1 with issue 236. Files that have some still open, without them.
- **Contacts that open**, such as a hammer that leaves its string.
