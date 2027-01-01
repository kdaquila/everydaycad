# Interface

How to build a panel that fits in. Run `npm run dev` and open `/gallery.html` to see every piece in every state.

## Words for faces and edges

- **People never see a name that scripts use**, such as `plate/top`. `describe` in `model/names.ts` has the words: "Top of Slab" for a face, "Between Slab and Hole" for an edge. Use it, or `nameOf` in `plane/bases.ts` for what can also be a sketch line, a plane or an axis. Text from the engine goes through `Said`, which puts the same words in.
- Two things can have the same words. So anything in a panel or a list lights up in the view while the mouse or the focus is on it (`lit` in `pieces/lit.ts`).
- The exact name only shows where someone needs it: in the message after Copy name, in a message on how to write a name in a file by hand, and in one about something that isn't in the file.
- At the bottom of the view, what the mouse is over is at the left. What is selected is at the right, with its measurements, and it isn't at the left as well while the mouse is on it. Long words are cut off with "…".

## Pieces

They are in `web/src/pieces/`. Use these before writing anything new.

| For | Use |
|---|---|
| The panel of the current tool | `ToolPanel` |
| A size, which may be a formula | `NumberField`, or `NumberInput` where its label doesn't fit |
| Other text | `TextField` |
| Any other control with a label | `LabelledRow`, with `stacks` if it has text in it and is in a side panel, which can be narrow |
| A button for a command | `CommandButton` (in `window/`), joined up with `ToolGroup` |
| A button for something else on a toolbar | `ToolButton` |
| A row among tool buttons that opens a menu beside the panel | `FlapOut` |
| A line in a menu | `MenuAction` |
| A line in the panel of what is selected in a sketch | `PanelAction` (in `sketch/selected/`) |
| A thing in a list, in a group or not, with its problem | `ListRow` |
| Another name for a thing in a list | `RenameField` |
| A list with nothing in it | `EmptyState` |

- Every tool is a command in `commands/commands.ts`. Menus, toolbars, search and shortcuts read from there, so add it once. Say in `commands/inPython.ts` how a script does the same, or why it can't. The same goes for a new edit in `state/`. The types and a test check that list.
- Colors, sizes, corners and type come from `theme.css`. Never write a color value. Tailwind's own colors are switched off. A size that only one piece needs, such as how wide it is, can stay in that piece. As soon as a second one needs it, name it in `theme.css`.
- `h-control` (32 px) is for controls and rows, `h-tool` (36 px) for tools and title bars. The top bar is `h-bar` (54 px), and each of its two lines `h-bar-line`. Text is `text-base`, or `text-small` for hints, headings and problems.
- Every change to the file is a function in `state/edits.ts`, from one file to the next. Call it through `state/file.ts`, which saves the result and makes it something to undo. Do that when an action is finished, never during a drag or while typing. If the Python API can make the same change, add it to `edits.python.test.ts`.
- Sketch lines are `held`, `loose` or `moving`. Things you picked are `selected`. A constraint's icon is on `rule`, `rule-hovered`, `rule-selected` or `rule-wrong`.
- Controls from shadcn/ui are in `components/ui/`. After adding one, swap its colors and sizes for ours and drop the parts you don't use.

## Panels and layouts

- The window has four places for panels: `left`, `right`, `under` (below `right`, in the same column) and `bottom`. A side is a `SidePanel` with one panel, and its name is the menu for another one. The bottom is `BottomPanel`, with a tab for each of its panels. All of them go in a `PanelGroup`.
- `useWindow` says which panel is where: `shows` for the sides, `tabs` for the bottom, and `front` for the tab in front. Every panel is in exactly one place, and `choosePanel` swaps two of them. Sizes and folding belong to the place, not to the panel.
- To show a panel, call `showPanel(name)`. It finds the panel, unfolds its place and brings its tab to the front. `isShown(name)` says whether it can be seen. Never count on a panel being in a certain place.
- To add a panel, put its name in `PANELS` and in `tabs` in `state/window.ts`, and its title, icon and content in `window/panels.tsx`. In a layout that was saved before it existed, it is the last tab.
- `commands/toolPlaces.ts` says which tools are in the tools panel, and which of them are in the column or in the flap-out of their section, until someone customizes it. A new tool starts in the flap-out. A section with nothing in its column is only the row of its flap-out, without a heading. That row is grey while all of its tools are, but never `aria-disabled`, as it still opens. With `groups`, the flap-out has a label above each group, and what is in none of them is under Other. With many tools it has two columns.
- **Customize** in a flap-out is in `web/src/customizing/`. Whatever shows the tools reads `useTools` in `state/toolChoice.ts`, and not `TOOL_SECTIONS`.
  - The browser keeps both lists of each customized section in `localStorage`, under the `id` of the section. So never change that `id`. A section that is as it is by default isn't kept, and follows `toolPlaces.ts`.
  - To add, rename, move or remove a tool, only change `toolPlaces.ts`. A tool that a kept choice doesn't know goes after its neighbor in the default list. One that is gone, or in another section by now, is left out. Whatever is damaged counts as the default. A tool whose command gets another id counts as a new one.
  - Each place is kept as soon as a tool is put down there, and so is Reset.
  - `FlapOut` shows its `box` instead of the menu, in a popover, as a menu can't hold buttons or stay open. It stays level with where the row was, so it doesn't move while tools come and go.
  - `drag.ts` drags without a library: a tool goes to the nearer of the panel and the flap-out, and to the row that the mouse is level with. Near the top or bottom of a list that scrolls, it scrolls. Under labels, a tool always goes to its own group.
  - With the keyboard, the arrow keys go through the tools, and Space or Enter picks one up. Then the arrow keys move it, left and right to the other list. Space puts it down, and Esc puts it back. Esc without a held tool closes it, unless the panel is folded.
- What is in a panel is drawn once, in an element that moves along with it, so half-typed text survives a swap. That element is a container: use `@md:` and `@max-lg:` for how wide the panel is. Every panel has to be usable from 150 px wide to the full width of the window.
- `useWindow` also has which places someone wants `open`, and the `sizes` that they dragged them to, in pixels. `PanelGroup` arranges the panels by that, again whenever the window changes size. If there isn't enough room, `fitPanels.ts` makes them smaller, and then folds some. That never changes `open` or `sizes`, so they come back when there is room.
- `state/layouts.ts` saves, picks and changes layouts. "Model" isn't saved anywhere, so it can't change. The menu is `LayoutMenu.tsx`.
- The browser keeps the layouts, and how the panels were left, in `localStorage`. Nothing of it goes in a file or to the server. Whatever is kept there may be damaged or from another version, so only what makes sense is used. What was kept before panels could change places is carried over by `fromBefore`.
- The panel of a tool always opens in the same place: beside the view cube, or under it if the view is narrow. Either way it is to the right of the middle, where the origin of a new sketch is (`startingPlace` in `pieces/ToolPanel.tsx`).

## The top bar

`TopBar.tsx` has the app's name and the open file's name on the first line, the menus under it, and what is always at hand on the right.

- The app's name is plain, quieter text, and not part of the menu. It is the first thing to go: in a window under 1024 px, and in a wider one as soon as the file's name needs the room.
- `FileMenu.tsx` is the rest of the first line: the file's name, and "Saved" beside it. That is only "Not saved" while something is in the way, as every change takes a moment to save. A draft is called "Unsaved draft", and has a Save button there instead (Ctrl+S). It is quiet while the draft is empty, and blue once there is work in it. The name also goes in the browser's tab. It never makes the bar wider: it takes what is left, is cut short when that isn't enough, and then a tooltip has all of it.
- Its menu renames the file, opens another, and has the last few that were open. `state/recent.ts` keeps those in `localStorage`, with their folder. It names the folder of those from another one, and leaves out the ones that are gone.
- The name of the folder is in front of the name of the file, and the menu has its whole path. It is in the title of the browser's tab too. In a window under 640 px only those two say it.
- **Open from another folder** (`FolderBrowser.tsx`, with its state in `leaving/browsing.ts`) shows one folder at a time. Typing searches in it, and a path that is typed or pasted goes there. Enter opens the line that is lit, and Backspace in the empty field goes up. A problem shows in that window, and the list stays. The server (`browsing.py`) only gives names of folders and of files it can open, and only to the app's own page: such a request needs the right `Host`, `Origin` and `Sec-Fetch-Site`. It gives up on a drive after 10 seconds, in a thread of its own, so saving never waits for that.
- Renaming goes through `renameFile` in `state/file.ts`. The new name comes back as news, just as when something else renames the file. So whatever remembers the file's name has to follow `name` in the server store, and only let go of its work if `file` changed as well.
- The app opens in an empty [draft](shared-file.md#drafts), with nothing over the view, so every tool that works in an empty file works right away. New draft, in the File menu, starts another. There is always a file or a draft, apart from the moment it takes to open.
- **Saving a draft** uses the window of Open from another folder, with a field for the name under the list. It opens on the folder that the page works in.
- **Save as** (Ctrl+Shift+S) uses that window too, and starts with the name and the folder of the open file. `saveAs` in `state/file.ts` makes the copy, and the page goes on in it without loading again, with all there is to undo. So here too, let go of your work only if `file` changed as well as `name`. For a draft it is the same as Save.
- The File menu is only about files. What is done to documents is in the dropdown at the top of the Outline (`DocumentPicker.tsx`). Those commands have a `where` and no `menu`, so the search still finds them.
- Whatever would leave a draft with work in it goes through `goOnWithoutDraft` (`leaving/leaving.ts`), which asks first. Whatever needs a folder calls `askToSave` (`state/askToSave.ts`) with the reason. It is false if the person didn't save.
- Where it matters, the app says that a draft has no history, and that agents and Python can't see it: in History, and in the window that saves it.
- News (`NoticeBar`) is between the name and the buttons. In a window under 1024 px it goes on the first line, beside a shorter name. The logo (`web/src/logo.svg`, also the icon of the browser's tab and in the README) is left out under 768 px. All of it fits down to 520 px.

## Parts and picking

- `model/open.ts` says what is shown: the open document, its solids and its problems. Read them from there, so nothing else depends on where they come from.
- `model/selection.ts` holds what is selected and what the mouse is over, by the engine's names. Call `select` and `hover`; never keep a face's number, as the next rebuild changes it. The selection stays through a rebuild while its name is still true, by the rule in `model/fits.ts`, which is the same as in `shapes.py`.
- `model/pickAgain.ts` asks for another face when a step's own is lost. The engine's problem lists the `choices`, as the faces at that step can differ from those in the view. A click only counts if it can be just one of them. Only sketches use it. It can't start while a sketch is open, and starting or opening a sketch ends it, as both need the mouse.
- Planes, axes, points, coordinate systems, extrudes, revolves, fillets, chamfers, shells and threads have "Pick again" too, but it opens their own panel, as those can also go by an edge, a line, an area or each other.
- **Areas of a sketch** are picked with what is in `web/src/area/`. The engine finds them and sends them with each sketch, so the page never works any out. A panel that needs some calls `showAreas(sketch, chosen)`, puts `<AreaList />` in, and reads `chosenIn(picking)` when it is done. Then `hideAreas()`. The view does the rest: areas light up under the mouse, and a click picks one or leaves it out. Without `chosen`, it starts with what an extrude takes that names no areas, which is nothing if lines cross.
- **The Extrude panel** is in `web/src/extrude/`. It makes extrudes, also those that cut, and changes them. What is in it is a `Draft` (`state.ts`), which `makeSaver` saves as it changes. See [Tool panels](#tool-panels).
  - `choices.ts` turns the draft into the file that it would be. `look.ts` sends that to the engine as a `preview`, and `model/preview.ts` shows what comes back in place of the saved parts. It has `wantSaved`, which is what goes in the file, and `want`, which is what the view shows. They differ while a face is being picked. Once saved, a preview stays in the view until the saved version is built.
  - The engine also says what is wrong with it, and which later steps would stop working. The first isn't saved, the second is, with a warning. Closing doesn't wait for a preview: before the engine has looked, it saves, and the step is flagged if something is wrong.
  - While a face is being picked for a step that is there already, the view shows the parts as they were before that step.
  - The arrow in the view (`arrow.ts`) is there for a plain number. It isn't for a formula, as dragging would throw that away.
  - `Widths.tsx` has the taper, the end size and the widths, which are only under More. `Narrowing` is the choice between the first two, and shows only the fields of the chosen one. What was typed for the other one is kept until the panel closes, and never saved. `pickAbout.ts` picks the point that an end size scales about. `tapering.ts` turns what is typed into what the file gets. A new width starts with sizes that work, so it shows at once. For circles it asks for a diameter, and for anything else how far the outline moves out, with a line that says what that means. With widths, every piece has the same kind of block, and the last one is "As drawn". It has the taper or the end size of the extrude, and shows how deep the widths leave it.
  - What the engine finds wrong with one of these is said at its field, by `problemAt`. More opens by itself then. Everything else is said at the bottom.
- **The Revolve panel** is the Extrude panel with other fields. The draft's `kind` says which one it is, and all that is about areas, parts, previews and saving is shared. What an extrude goes up to and what a revolve turns around are both the draft's `target`.
  - Only the axis and the angle are its own, in `web/src/revolve/`. `pickAxis.ts` finds the line, edge or axis under the mouse, with what the Plane panel uses for that. It takes only what lies in the plane of the sketch.
  - If the sketch has exactly one construction line, the panel starts with that as the axis.
  - The axis is drawn with an arrow, as that decides which way it turns.
- **The Sweep panel** is the Extrude panel too, with the path in `web/src/sweep/`.
  - The switch "Along lines / Helix" is the draft's `follows`. A helix goes around the draft's `target`, and shares the axis of a revolve with all that belongs to it. `goesRound` is for both.
  - After the outline is chosen, clicks go to the path (`isPickingPath`), and it is built after each one. A click on a line of a sketch takes all that goes on from it until that ends or splits (`chainFrom`). A click on one that is in takes it out. Edges are picked one by one.
  - A new sweep picks edges from the parts as they are saved, and not from the preview, which has the sweep in it. For one that is there already, "Change the path" shows the parts from before that step. "Clear the path" takes all of it out, to pick another one.
  - A piece that is lost or doesn't work turns red, with "Pick again" below it. Another one takes its place then and keeps its id (`replacing`), so the names of the faces stay.
  - Sketches that a sweep goes along are hidden like those that something was made of. `keptSketches` says which ones the open panel needs.
- **The Loft panel** is in `web/src/loft/`, and has a draft of its own, as it takes several sketches.
  - A click on an area adds its sketch, one on another area of that sketch takes that one, and one on an area that is in takes it out. The list has the order, with buttons to move and remove. A point can only be at an end, so moving it takes it to the other one. All sketches stay in the view while the panel is open (`EVERY`), as an outline can be one of another loft.
  - The draft's `active` says what a click is for: outlines, a point to end in, or corners. A click on a dot starts to match corners from there. The second place has to be on an outline next to the first one.
  - The lines between the corners that meet come from the engine with the preview (`lofts` in the message), also when the loft can't be built, so that you can see what is wrong. Those that a person matched are blue.
  - The two arrows beside a pair turn it by one corner, or by an eighth between two circles. That only sets a match, so the file has nothing else for it. It counts from the match that is there, not from the preview, so quick clicks all count.
- **The Fillet / Chamfer panel** is in `web/src/blend/`, and works the same way. `Draft` has a group for each size, and one of them is active: a click in the view adds an edge to it, or takes one out. What the engine's `problems` of the preview say about an edge is right under it. That edge is red there and in the view, and the panel scrolls to it.
  - A size that is too big is said there too: then `where` in the problem is the size, `about` is the edge, and `isSize` of the `Trouble` turns the field red.
  - Until the reason is known, "This doesn't work so far. Looking for the reason…" is under the edge that was picked last. `isFailing` in `pickLook.ts` says when, from the early news of the engine.
  - `blend_reasons.py` finds the reason, and `_say` in `rebuild.py` has the words. It tries an earlier fillet that ends beside the edge, by building the file again up to there with the edge moved over. Then a step of its own, and then smaller sizes. All of that stops at the next pick.
  - The draft's `kind` is the switch at the top, which is only for a new step (`whyNotKind`). Both kinds give their faces the same names, so names aren't in the way of switching an old one. But only some of what goes by those faces gets a problem, such as a sketch on a bevel that becomes round. The rest changes without one: a later fillet that ran on around round corners stops at the first bevelled one, a joint on the face moves its part, and an axis or a coordinate system on an edge of it turns.
  - Edges are always picked on the part as it was before the step (`solidsBefore` in `look.ts`), as the picked ones are gone after it. They are drawn over the preview.
  - `model/asking.ts` asks for a preview and waits for the answer. It is for any tool that changes a solid, and Extrude uses it too.
- **The Shell panel** is in `web/src/shell/`, and works like that of Fillet / Chamfer. Both use `model/pickLook.ts`, which asks for the preview and keeps the part as it was before the step, and `pieces/picked.tsx`, the row of something that was picked.
  - `Draft` has the open faces and a list for each other thickness, and one of these is active. A face is in one list only, so a click can move it over.
  - The part is known from the first click, from what was selected, or because there is only one. Otherwise a new shell has a list to pick it from, for one without open faces.
- **The Thread panel** is in `web/src/thread/`, and works in the same way. It takes one round face.
  - `sizes.ts` offers the common sizes that fit it, by the same rules as `threads.py`, and starts with the most likely one. `ends.ts` finds the faces where the thread can start, and which end is the free one.
  - The pattern only shows in Realistic. So while the panel is open, `crests.ts` also draws the crests as lines, which show the pitch and the way it winds in every other view.
- **The Combine panel** is in `web/src/combining/`. The first part that is clicked stays, and every other click adds a part or leaves it out, in the view or in the list.
  - `state/combining.ts` knows which parts are used up (`usedUp`), and gives the document without them and without all that is off meanwhile (`awake`). Use that for anything that works on parts, joints or groups as they are now. `combining.python.test.ts` compares it with Python.
  - `restingWith` in `choices.ts` lists what will be off, for the panel. `bringBack` writes down where the parts are when they aren't used any more, and every edit that can free one goes through it.
- **The Array panel** is in `web/src/array/`. It repeats features of one part, or whole parts.
  - `picking` in `state.ts` says what the next click is for: what to repeat, an axis, the path or the point of the original. Without any, a click on a copy skips it. `pick.ts` has the mouse. Originals, axes and lines are picked from the parts as they are without the array, and copies from the preview.
  - `state/repeating.ts` has the rules for names on copies, for what an array repeats and for which edges a fillet goes on. `repeating.py` has the same ones, and `repeating.python.test.ts` and `array.python.test.ts` compare them.
  - Only the engine knows which copies of whole parts there have to be. It says so in `synced`, with every build and preview. `withSynced` puts that in the file, for a preview in `model/pickLook.ts`, and for the file itself in `state/file.ts`, as part of the last change. So it is never something to undo by itself.
  - Parts are moved with `placedIn`, which brings the copies along that arrays make of them.
- **The Mirror panel** is in `web/src/mirror/`, and the Mirror button opens it when no sketch is open. It mirrors a part or features of one.
  - Join and features are a `mirror` step, and go by where the parts were drawn. So the view has them there while the panel is open. New part is an `insert` step with `across`, and goes by where the parts are now.
  - `across.ts` works out where a mirror image goes, and `mirror.python.test.ts` compares that with Python.
  - Dots show where copies are, up to 200 of them. Skipped ones always have one, as there is nothing else to click.
  - In Fillet / Chamfer, `blend/copies.ts` lights up the edges on copies that a picked edge brings along, and the panel says how many there are.
- **The Quick hole panel** is in `web/src/hole/`, and is only a shortcut for a sketch with circles and an extrude that cuts them out. The first spot makes both at once (`addHoles` in `state/edits.ts`), and the panel goes on to change them until it closes. They have ordinary names and open in their own panels, so there is no panel for a hole that was made before, and nothing in the file says "hole".
  - `pickSpot.ts` has the mouse. A click adds a spot, or takes out the one that is there. Spots land on the centers of round edges, the middle of the face, the origin and the grid, but nothing ties them there. All of them are on one face, picked on the part as it is saved.
  - `model/worth.ts` asks the engine what the formulas come to, to compare the sizes: a head has to be wider than its hole, and holes can't touch.
  - The first circle has the diameter, and the others are kept equal to it. So changing one number changes them all.
  - A counterbore and a countersink are a width of the cut. `sizes.ts` fills in the sizes for a screw, from `screws.json` of the engine. They are plain numbers from then on. `screws.py` says which standards they are from.
- **The panel of Quick box, Quick cylinder, Quick sphere, Quick pipe and Quick coil** is in `web/src/quick/`, and is a shortcut for a sketch and a step: an extrude for a box and a cylinder, a full revolve for a sphere, and a sweep for a pipe and a coil. It leaves them as one undo step, with ordinary names, just as Quick hole does. `SIZES` in `state.ts` has the sizes of each.
  - The first click only chooses a plane or a flat face (`base` in the draft), so that nothing is in the way yet. Then the outline follows the mouse on it, also behind other parts, and the second click puts the solid there (`spot`), with sizes that work. More clicks move it. `pickStart.ts` has the mouse, and `askFor` in `choices.ts` says what the next click is for.
  - What is selected when the panel opens counts as the first click, and so does a plane that is clicked in the Outline, also in place of one that was chosen already. The square of the plane, or the lines around the face, stay in the view until the solid has a place. A double click does too, as the view leaves out its second click. The row "On" has a button to choose something else. Esc does the same until the solid has a place, and then it closes the panel, as the solid is saved by then.
  - There are arrows for the main sizes that are plain numbers, from `extrude/arrow.ts`. A pipe goes along lines and edges instead, picked with the same `PathDraft`, `PathRow` and `PathView` as in Sweep.
  - Until you choose one, Add or New part follows from what was clicked, as in Extrude. The buttons are the ones of the Extrude panel.
  - `choices.ts` makes the sketch with the tools of the sketch, and holds it fully. A rectangle has a construction line from corner to corner, and the middle of that has the dimensions from the origin. So the solid stays centered when a size changes. The wall of a pipe is the length of a construction line across it, as there is no dimension between two circles.
  - A pipe and a coil leave a plane as well, as the outline has to be square to the path, or in a plane with the axis of the helix. `pipe.ts` finds where a pipe can start. At a straight piece the plane goes by the path and follows it. At a circle or a curve it goes by a construction line, which `guide.ts` adds: in the sketch of that curve, or for an edge in a sketch of its own with the edge projected into it. So the pipe follows those too. For a conic the line goes to its corner. Only for a curve with handles that line has the numbers of the handle, so it has to be changed as well if the curve starts another way later.
  - `model/stepLook.ts` shows the preview and says what is wrong with it. Quick hole uses it too.
- A panel that can get long has `scrolls` on its `ToolPanel`, so that it never runs out of the window. Its scrollbar goes over the padding, so nothing moves when it appears. A list in a panel with buttons at its right has `scrollbar-room` beside `overflow-y-auto`, for the same reason.
- `view/pick.ts` finds what is at a pixel. Corners win over edges, and edges over faces.
- **A sketch in the view** can be selected by its lines while no sketch is open and no tool has the mouse. It lights up as a whole, and a click, Shift+click, double click and right click do what they do on its row in the Outline. They share `selectRow`, `openerOf` and `showMenu` in `list/actions.ts`.
  - `sketchUnder` in `sketch/pickClosed.ts` finds it, among `shownSketches()`, so never one that is hidden. Only its lines, curves and loose points count, and not the area inside, so what is behind it can still be clicked.
  - Its lines are drawn over the parts, also where they are behind one. So they win over corners, edges and faces. Of two sketches the closest line wins. If they look like one line it is the front one, and if they lie in the same place, the first in the file.
  - A point that no shape is drawn with has a dot, or a sketch with only points couldn't be seen. The middle of a circle, an arc or a polygon has none, and can't be picked either.
  - The first click of a double click can hide a sketch, as a used one only shows while it is selected. So the double click goes by what that first click was on.
  - It has to stay quick, as it runs for every mouse move. `flatScreenOf` in `view/pick.ts` works with plain numbers, and what is in a box far from the mouse is skipped.
- **What each mouse button does** is in `view/mouse.ts`, and nowhere else. `dragOf(event)` says what a drag that starts with this press is for. Whatever can be dragged in the view asks `isForTools(event)`, so that Alt and the other buttons are left to the view. `useMouse.ts` turns, slides and zooms. Something small that lies over the view gets `{...IN_VIEW}`, and then the view can be turned from there too.
- **A box** is drawn by `view/useBoxSelect.ts`, after everything else that can take a press. `canBoxParts` in `usePicking.ts` and `canBoxItems` in `useSketchMouse.ts` say whether one can start. A new tool that picks in the view needs nothing for that. `view/box.ts` finds what is in the box, among `visibleSolids()` or in the open sketch. Until the button is let go, that is only in `useBox`, and lights up as what is under the mouse does.
- **What the view turns around** is in `view/pivot.ts`. A drag looks for it once, in `visibleParts()`, and `letGo` ends it. `PivotDot.tsx` draws the dot in `accent`, over everything else in the 3D view.
  - `turn` in `view/orbit.ts` keeps that place where it is in the picture. The `distance` stays the same too, so the grid doesn't change its size, and `ahead` in the `Pose` says how much nearer than the target the place is. `heading()` works that in (`settled`), so that zooming, the keys and saved cameras go by a middle that is as far away as the parts. Use that, and not `pose`, to move the view from where it is.
- A part the engine sends again unchanged has the same `key`, and stays the same object (`server/shapes.ts`). So `Parts.tsx` only draws the parts that changed. Never change a solid in place.
- `state/materials.ts` says which material a part has and how that looks, and has all that changes them. `materials.py` is the same for Python. The numbers for the materials that are built in, and for lights, are in the engine's `looks.json`, which both read, so pictures from Python look the same. To add a material, put it there and in the schema, with its group and the words that the search finds it by. Then look at it next to its neighbors in every light. The guide for agents lists them all, and a test says if one is missing.
- **The pattern of a thread** is two small pictures in `engine/src/everydaycad/patterns/`, drawn by `tools/thread_pictures.py`: which way the surface seems to lean, and how little light gets to it, which its color and its reflections are multiplied with. For the 3D view, `threadPictures.ts` makes smaller versions that turn plain before a turn is under two pixels, or a thread far away would show stripes that are not there. Where a point is on them comes from the engine too, as `turns` in a `Solid`, and `thread_pattern.py` says how. In each face, the triangles with a thread come last. `Parts.tsx` draws those with materials of their own. Its sides are flat and its edges sharp, as soft ones look like wire wound around a rod. For the same reason a thread is never as smooth as polished metal (`onThread`, and `SMOOTHEST` in Python).
- **Close up, a thread has real grooves,** in Realistic and in a render. They are only drawn: the engine knows nothing of them, and the mouse, the edges and the section view go by the plain cylinder.
  - `view/threadGrooves.ts` makes their triangles in the page, from the `turns` of the pattern, so every crest stays where it was. The cylinder is at the crests, and the grooves go into the part. The numbers for the crest, the root and the lean are those of `thread_pattern.py`.
  - Only a plain, whole cylinder gets them: `roundThreads` adds up how much of it is there. With a slot, a flat or a hole in the threaded length, or after a section view that cuts along it, the flat pattern stays. So it does on a thread of more than 400 turns, on a coarse one on a thin rod, and where the wall behind it is thinner than the grooves are deep (`groovesFit.ts`).
  - They are there once a turn is 5 pixels where it is nearest to the camera (`closeFaces`), and only made for a face that is in view. It goes by the whole face. `Grooves.tsx` looks at that for every picture.
  - They start out as flat as the pattern, with the same lean, and get deeper until a turn is 14 pixels (`growth`), by morphing. So there is no jump. They also get darker farther down, as Realistic has no shadows that small. A render has, so there they are always deep, and only as dark as the light makes them.
  - Each thread is made in a place of its own, where the axis is z. So all copies share one set of triangles, wherever they are. `holdGrooves` counts who draws them, and frees them after the last one.
  - Where the cylinder ends, they end at a small wall. It leans inwards a little, as it would show through a flat end.
- **Realistic** is one of the ways to show the parts (`shading` in `view/view.ts`). `view/realMaterial.ts` has its materials and lights. They do their own exposure, so the grid, lines and dots keep their colors in every light. A selected part keeps its look and gets a wide outline, so you can see what you pick for it. Everywhere else, a part has the shaded color of its material and nothing else of it, with edges in `edge`, or in `edge-on-dark` if the part is dark.
- **Render** traces the paths of light, in `web/src/render/`. It needs WebGPU, which `findOut` in `mode.ts` asks the browser for. Without it, the command `isHidden` everywhere.
  - `tracer.ts` has the two big libraries, `three-gpu-pathtracer` and `oidn-webgpu`, which removes the grain. Only `mode.ts` loads it, for the first render. What the second one goes by is in `web/public`: `rt_hdr_alb_nrm.tza`, from [Intel's Open Image Denoise](https://github.com/RenderKit/oidn-weights), with its license in `denoiser-license.txt`. So nothing comes from the internet.
  - `scene.ts` makes a scene of its own from `visibleParts()`, so what is cut off or hidden isn't in it. `room.ts` makes the light. Both read the same looks and numbers as Realistic.
  - **What a look can do later has to show in a render too.** It goes from `Look` in `state/materials.ts` into `surfaceOf` in `scene.ts`: `layersOf` in `view/realMaterial.ts` gives coat and sheen to both. Threads are there as `normalMap` and `map` (which also dims the coat and what plastic reflects), on a mesh of their own. Those that are close up have real grooves instead, with only the `map`.
  - The ground in `scene.ts` is only there for the camera, so that metal doesn't mirror it. [Why, and what breaks easily](engine-findings.md#the-sun-and-the-ground).
  - `pace.ts` keeps it going while the page is covered.
  - Only Chrome on Windows was tried, with Intel graphics.
  - `guides.ts` draws what helps the denoiser with clear parts. What changes the plain color of a surface has to be in there as well.
  - The picture is a plain canvas over the 3D view, and only whole pictures are copied into it. So with Denoise on, nobody sees grain.
  - While the edge of a camera's picture shows, a render is only of the picture, and the PNG too. `size.ts` gives it as many pixels as the whole view has, so it can be larger than on the screen. `useZoom` in `zoom.ts` puts it where the edge is.
  - `zoom.ts` is how the picture is looked at: how far it is zoomed in, and what of it is in the middle of the view. The edge of a camera's picture goes by it too, so it stays around the picture. `onMouse` in `view/useMouse.ts` has the drags and the wheel for both the 3D view and the picture. The commands Zoom in, Zoom out and Zoom to fit are for the picture while there is one.
  - `whyNotWhileRendering` in `state.ts` says which commands wait, as the view is locked. What the trial of it showed is in [engine-findings.md](engine-findings.md#rendering-in-the-3d-view).
- **The toolbar of the view** (`window/ViewBar.tsx`) has only snapping and the ways to show the parts, and Render while Realistic is on. The rest is in the dropdown at its right end, "View options" (`window/ViewOptions.tsx`): the camera, the section view, the grid with its size, the axes, the switches for bodies, sketches and reference geometry, the edge opacity and the light. That is a popover, so it stays open while you change things, and only closes for what opens a panel. All of it always shows there, and none of it changes the way the parts are shown. A line has its icon, name, key and tick in the same places in every section. One that can't be used is grey, with a card that says why. The others have no card, as it would cover the rest.
- **The view cube** (`view/ViewCube.tsx`) is only for turning. Reset view is in the dropdown.
- **Edge opacity** (`edgeOpacity` in `view/view.ts`) is how strong the lines of Shaded with edges are. `view/Edges.tsx` draws them, and says in which order. Lines that cross or lie on each other are never stronger there. That needs the stencil of the canvas.
- **Section view** cuts what is drawn, in `web/src/section/`. It is part of the view, like the light: never in the file, and it builds nothing.
  - `cut.ts` cuts the triangles, and the result is a solid like any other. So shadows, outlines, picking and the Realistic mode need nothing extra. What it was cut through is one more face, without a name, as the engine doesn't know it. A click there picks the part, and it has the same stripes as in pictures from Python (`view/stripes.ts`).
  - Draw and pick from `visibleParts()` or `useVisibleParts()` in `section/shown.ts`, which are cut, and without the hidden ones. `shownParts()` in `model/open.ts` are all of them and whole, for looking up a name or where something is.
  - Only its panel needs the mouse, and it closes when another tool starts. The cut itself stays on in every tool, also in a sketch, as you may have picked a face inside. In a sketch it can be switched and flipped, but not moved.
- **Hiding** is in `web/src/hiding/`. `state.ts` has the ids of the hidden parts, and in `eyes` what someone did with the eye of a sketch, plane, axis, point or coordinate system. Like the section view, that is never in the file, and it is gone after a reload.
  - `eyes` only has what is different from how it is at first. `hiddenAtFirst()` in `sketch/shown.ts` says which steps are hidden then. `alone` is for one that shows although its part is hidden.
  - `eyes.ts` says what the eyes in the list show, which is what someone chose. `look.ts` also has what the open tool needs to show. `mode.ts` is what the eyes, the commands and the keys do.
  - `hiddenNow()` and `useHidden()` in `look.ts` say which parts to leave out right now. A part that the open tool or sketch works on shows until that is closed. `model/twins.ts` finds it from the `draft` of the tool, so add a new tool to its `STORES` and to `useAtWork`.
  - `off` in `state.ts` has the kinds that are switched off in the view options: `bodies`, `sketches` and `reference`. That never changes an eye. `kindOf()` in `steps.ts` says which one a step goes by. In `eyes.ts`, `isOff()` is about the eye alone, `switchOf()` says which switch hides something, and `isGone()` is either of them.
  - Without bodies, `hiddenNow()` has all parts, and `hiddenByEye()` only those that someone hid with an eye. What is in a part goes by the second one, so its sketches and planes stay.
  - `wholeParts()` in `section/shown.ts` are the parts that aren't hidden, not cut. The light goes by those. Zoom to fit and the frame of a section go by `partsAround()`, which also has them while bodies are switched off.
  - What is in a hidden part goes with it: its planes, axes, points, and the sketches that nothing uses yet. Selected in the list, they still show. A tool that picks from them goes through `notHidden()`, which also leaves out what was hidden by its own eye or by the switch of its kind.
  - Hiding lets go of what is hidden and all that was selected on it, or the next tool would start with something that nobody sees.
  - **The steps that shape a part** have eyes about its last steps. `until` in `state.ts` has, for each part, the first step that is left out. `steps.ts` works out which ones that means, and what comes of it when the file changes: a new step brings all of them back.
  - `keepUp.ts` asks the engine for the part as it was (`show_after`), and `leftOut.ts` holds the answers. The engine still has those solids in its memory, so it only draws them. That can take most of a second with hundreds of faces, so the page asks ahead: for the row under the mouse, and for the steps nearby.
  - `shownParts()` has a part as it shows, and `partsAtEnd()` with all of its steps. What goes in the file has to come from the second one. While a tool or sketch is open, both are the same. **Add a new tool to `TOOLS` in `leftOut.ts`,** or it would work with what is left out.
  - `atEnd.ts` keeps a tool from starting with a face, edge or corner that isn't there at the end of the part.
- **Move part** moves and turns whole parts, in `web/src/move/`. `mode.ts` has the tool, `usePartMouse.ts` drags a part in the view, and `MoveControls.tsx` has the arrows, the rings and the box to type in. That one says **Move by** and **Turn by**, as what is typed is an amount and not a place.
  - Every drag and every typed amount is in the file right away, as one step to undo. During a drag only `moving` in `state.ts` has where the part is.
  - `placing.ts` does the same maths as `placing.py`, and `placing.python.test.ts` checks that. `placedSolid.ts` gives a solid in its place, for whatever works with triangles.
  - Joints can put a part somewhere else than the file says, such as after a size changed. The engine then sends its place in `placed`, and `model/open.ts` uses that until the file has a new place for that part.
  - Parts that are joined are dragged in `joined.ts`. The page takes hold of a spot with `hold_part`, and then sends one `pull_part` at a time, always with the newest place of the mouse. The engine answers with the places of all parts that hang together. All of them are written as one step to undo. The arrows, the rings and typed amounts go the same way.
  - If the file changes during such a drag, it takes hold again of the same spot, and the drag goes on. The server answers these messages beside all others, so a drag never waits for a save.
  - While Move part is on, edges in `loose` are on parts that can still move, `held` on parts that are held, and `moving` on those that move right now. `useHoldLook` in `joined.ts` says which.
  - In `model/open.ts`, a shown part has `drawn`, and `solid`, which is where it is now. While a sketch is open, or something is made from faces, every part is shown as it was drawn. The footer says so, and a thin outline shows where the part really is. A new tool that picks faces to build from has to be added to `isAsDrawn`.
- **Joint** makes and changes joints, in `web/src/joint/`. A new one is made once both places are picked and the engine has said where the parts go, so closing the panel or starting another tool waits for that too. `movedParts` says what it moved, and one undo puts that back along with the joint.
  - `mode.ts` has the tool, `choice.ts` turns what is in the panel into a joint and back, `pickPlace.ts` is the mouse, and `JointView.tsx` draws the lines and what is picked. A place is picked like one for a coordinate system, with the same code.
  - `look.ts` asks the engine twice. A preview says where the joint sits on both parts, and `meet_joint` then says where the parts go. The view already shows that (`look.places`), and the same places are saved with the joint. The page never works them out itself.
  - With Stay, no part moves. If only its numbers change, 0 stays where it was too, as its limits count from there. With another place, 0 is where the parts are now. The engine answers what the joint has to say for that: one place for both parts if they are as drawn, and otherwise two with an offset, turn and flip. It can't if the parts are at an odd angle, with nothing that points the same way, and says so. A ball always can.
  - A joint that is changed leaves its parts as far slid and turned as they were, unless one of its places is picked anew. For that, the page also sends where the joint sat before.
  - **The sliders** are in `slide.ts`, and `Movement.tsx` shows them with the limits. `drive_joint` moves the joint that `meet_joint` was last about, one question at a time. A slider changes `draft.to`, so it is saved once the mouse lets go. `joinedPlaces` says which of the places counts. The engine keeps to the limits, also to those of other joints, and says where the joint really is.
  - A joint can be outside of a limit that was just typed. It then goes to the nearest one, and the view shows that.
  - A joint that can't be met together with others is a warning, as in Python. One that names something that is gone can't be kept. "Pick again" in the list opens it at that place.
  - To add a field to a joint, put it in `Choice`, read it in `choiceOf`, write it in `jointOf`, and add it to `contentOf`, or a change of it alone isn't noticed.
  - **What is held and free** is `slides` and `turns` in `Choice`, and `Switches.tsx` shows them. `freeing.ts` says which kind that makes, and which directions of the places it goes by. It is the same as `freeing.py`, and `freeing.python.test.ts` compares the two for every mix. Never look at `kind` to know what can move: ask `freeIn`.
  - A place halfway between two faces has the other face in `slot` 2 or 3, and the red line is slot `"x"`. The file has it as `between`.
  - Which way round a new joint goes is up to the engine (`draft.isNearest`): the page asks for `nearest`, and the answer has `flips`, which goes in the file. For what turns around x or y, `halves` says that its 0 is half a turn further (`draft.isHalf`), or two faces that meet would be at 180. For an angle between two faces it never flips. Flip turns off `isNearest`, and picking something else turns it on again.
  - **Angle, Tangent and Edge on a face** are under Special in the same panel. In the file they are `angle`, `tangent`, and `align` or `center`. `relating.ts` has what is different for them: what can be picked, `withRelatedPick`, and how it is written. A side is a whole face or line, or a point, and has no directions. `isRelated(kind)` and `isRelationship(joint)` tell them from the others.
  - An `align` or `center` from a file keeps its kind until a switch or the kind is changed. `withFree` in `choice.ts` then turns its sides into places.
  - The answer has `left` for every joint, which `leftInWords` turns into the sentence at the bottom.
  - The engine sends what one with `sides` holds as the `tie` of its seat. It has to go back with every question about joints, or that one is left out.
- **Rigid group** is in `web/src/grouping/`. The selected parts are the ones in it, so the view and the list both pick them. `state/bodies.ts` says what groups make one and what stays, by the same rules as `format.py`. Ask it instead of looking at `grounded` or `rigid_groups` yourself.
  - A group is selected as a `Picked` with the kind `rigid_group`. `Parts.tsx` lights up all of its parts.
  - Making a group, and **Ground**, first write down where the joints have the parts, as both go by that. So they wait until the parts are built.
  - Ground changes the selected parts at once, and has no panel. The mark for what stays is in the list, once something in the document can move.
- The Material panel is in `web/src/material/`. What is still being picked or dragged is in `trying.ts` and only the view shows it, on every part that has the material. The file gets it once, at the end. A built-in material only shows its picture and name. One of your own has a name, a finish and two colors, named after the ways to show parts.
  - `MaterialField.tsx` is the field that shows the material, and `MaterialPicker.tsx` what it opens: a search, the file's own materials, **Custom material**, and then the built-in ones by group. The finish of a custom material is picked in the same way, from only those that are built in.
  - The search has the keyboard at once, and Enter picks the first one it found. The arrow keys go through the balls, also from one group to the next. A letter goes back to the search, and Esc closes the picker without a change. `finding.ts` says what a search finds: every word has to be the start of one in the name, the group or the `words` in `looks.json`.
  - The balls are drawn once, a few at a time, and kept (`view/swatches.ts`), so that the picker opens at once.
  - While a color is picked, `wear` in `view/realMaterial.ts` changes the surface that is there. A new one for each move would be slow.
  - If the parts differ, the field says so, and no ball is marked. A copy that follows its original has "(as original)" behind the name, and the last ball in the grid goes back to that. It is there whenever all selected parts are copies, as a dashed ring if their originals differ.
  - The balls are only drawn when the grid is open, as each takes a moment. The field only needs its own.
- The Cameras panel is in `web/src/cameras/`. The cameras are in the file, and `state.ts` has only which one someone went to last, and whether the edge of its picture shows.
  - `pose.ts` turns a camera into a `Pose` and back. `picture.py` does the same for a picture, and `pose.test.ts` has numbers from there.
  - `PictureEdge.tsx` is an element over the view, not a part of it, so it stays whatever the view draws, also over a render. Whatever changes the view from the panel is refused during a render. While it shows, a render is only of what is inside it, as `model.picture(camera=…)` is, also after the view was turned away from the camera. It puts the shape of the picture in `useView` as `frame`. The view then shows more than usual on all sides (`Pose.wide`), and the picture keeps its 32 degrees. `moveTo` and `flyTo` see to that, so never work out `wide` yourself. Zoom to fit goes by the picture then.
  - The edge stays while the view moves, so you can find a better view and update the camera from it. It is hidden while a sketch is open.
- Every measurement comes from the engine. Never measure the triangles, as those are only close.

## The list of parts and steps

`window/PartsList.tsx` draws it. What is in it and what can be done with it is in `web/src/list/`.

- `rows.ts` turns the document into rows, and has no state. `state.ts` holds what is folded, which row is being renamed and which one the keyboard is at. Only the page knows that, never the file. `actions.ts` is what the mouse, the keys and the commands share.
- A description shows when the mouse is on a row, and it takes no room there. `ListRow` does that for every kind of row. It is edited where the name is: `RenameField` has a second field for it, which rows of steps, parts and joints use. "Add description" in the menu of a row opens the same two fields.
- A part from a STEP, STL or OBJ file has a tag with that type beside its name, or under it in a narrow panel, and so do all copies of it. `importedIn` in `state/copies.ts` goes by the steps, so nothing about it is in the file.
- At the top is the row `reference`, with the rows `origin` and, if there are any, `sketches` in it. They hold what is in no part. What every document has at its origin is a `Picked` with the kind `origin`, and `model/origin.ts` has the names. It isn't in the file, so tools that take whatever is selected have to skip it or use its name.
- The rows of parts, sketches, planes, axes, points and coordinate systems have an eye that hides them, under the mouse. It comes last in the row, so all eyes are in one column at the right edge. For what is hidden it is always there, and the row is greyed out, with the steps of a hidden part. The steps that shape a part have one as well, which leaves out that step and all later ones of the part. While a switch in the view options hides something, its eye is grey and says which one.
- **A part that a combine has used up** is listed inside that step, by `usedUp`. `sectionsOf` has those in `inside`, by the id of the combine, and `partRows` in `PartsList.tsx` calls itself for them, as one can hold another. Two parts that use each other stay where they were, as they would hold each other.
  - Such a part has no eye, as it shows and hides with the part that stays. Its steps keep theirs. Closing the eye of the combine, or of a step before it, greys out all that is listed inside it (`lostWith` in `hiding/eyes.ts`).
  - What is picked in the view, gets a problem, or lights up before a delete, unfolds the used parts that it is in (`unfoldUsed` in `actions.ts`). Other folded parts only stand out.
  - A combine with parts inside can be folded (`canFold` in `rows.ts`). While it is, its row stands out for what is selected or related inside, and counts what has a problem there, as that of a part does (`heading` in `PartsList.tsx`).
  - `indentOf` in `ListRow.tsx` has the indent for each level. In a narrow list it is less, and the deep rows leave out their Edit button when there is no room for it.
- **Icons are in one column in each list of siblings.** If any of the rows right inside the same thing can fold, all of them get `hasFoldRoom`, which leaves room for that button. Joints, rigid groups and "Other steps" have a heading, so each is a list of its own. Anything else that has to line up with a row, such as the field to rename it, uses `indentOf` with the same `hasFoldRoom`.
- **A sketch that only one part uses** is listed in that part, although `part` in the file is empty. `state/belonging.ts` works out which ones those are, and `belonging.py` does the same for Python. So ask `homeOf(step, document)` which part something goes with, for its eye, its place or what is deleted along with it. `step.part` is only what the file says, and a `Picked` has that one, so that it stays the same thing when another part starts to use it.
- `taking.ts` says whether the open tool asks for a plane, an axis or a point. Then a click on one in the list goes to that tool, and so does Enter. The arrow keys only go through the list meanwhile, without selecting. What the tool can't use is grey, and says why. A tool that asks for such a thing needs a line in `takerNow`.
- The mouse on a plane, axis or point in the list lights it up in the view, also a hidden one (`hiding/pointed.ts`). That is a store of its own, so that the list isn't drawn again for it.
- Selecting goes through `model/selection.ts`, like everywhere else. A group isn't a thing of its own there: clicking it selects its steps.
- It has to stay quick with 200 parts. Every row is remembered (`memo`), so give it things that stay the same object while nothing about it changes, and never look through all steps or problems for each row.
- **Copy name** (`model/copyName.ts`) is in the Edit menu and in the menu of a part in the list. It copies what Python calls the selected parts, faces, edges and corners, so that people can paste it into a chat with an agent or into a script. That is a name such as `plate/top` for a face, edge or corner, and the id for a part, as two parts can have the same name. Steps and joints are left out: a step can have the same id as a part, so nobody could tell which was meant. Several go on a line each. Something that is only counted, such as `(1 of 2)`, has no name that lasts, so the command is grey and says that. Its message says what was copied, letter for letter.
- To let a new kind of step be opened from the list, add it to `openerOf`.
- Rigid groups have a list under the joints, with the kind `rigid_group`. What goes for joints here goes for them too.
- Joints have one list of their own under the steps, with relationships in it, in the order of the file. `nameOfKind` says what kind each is. A joint is selected as a `Picked` with the kind `joint`, so tools that take whatever is selected have to skip it.
- What no row can show is above the list. Problems in another document are under its name, with the names of the things they are about, and a click goes there.

**Deleting** is in `web/src/deleting/`, and `state/removing.ts` works out what goes along, by the same rules as `removing.py`.

- `startDeleting` also lets the engine try it, because some things only show then, such as an extrude that goes up to whatever comes next. If nothing else is affected, it is deleted right away. It doesn't ask the engine if nothing comes after what goes, as with the last step, and the file has no joints, copies, mirrors or arrays. If something is affected, or the engine can't say, `DeleteTool` names it first.
- Joints go along with their parts. A joint that only loses its place stays, and is named under "Won't work any more".
- What is in `doomed` lights up in the list and in the view. Anything new that a step can draw in the view should look at that too.
- `model/effects.ts` compares two builds: what moved, what changed shape and what is broken. `sketch/afterwards.ts` uses it once a change is built, to say what else it moved. Call `watchOthers` right before a change that can do that, to the lines of a sketch for example. Deleting does it when someone doesn't wait for the engine.

## Sketch mode

Everything about it is in `web/src/sketch/`. `mode.ts` starts, opens and leaves a sketch, and `state.ts` holds what is open.

- A new sketch is saved as soon as you pick its plane or face. So leaving never has to save, and Undo can take it away at any time, also while drawing.
- Esc goes back one thing at a time: what is being drawn, then the tool, then the sketch. Enter stops what is being drawn, and otherwise closes the sketch. So does the X, right away. All that was drawn stays, and the closed sketch is selected. A new sketch with nothing in it is taken away, unless something uses it.
- Any tool can start while a sketch is open, and any other sketch or step can be opened. The sketch then closes in the same way. Starting an extrude, a revolve or a sweep takes that sketch. Only a drawing from a DXF or SVG file and a new variable go beside it, and the cut of a section can be switched and flipped meanwhile.
- Points and lines are drawn where the engine solved them (`built.ts`), except the ones that were added or moved since.
- Your own lines are never in the colors of the origin (`origin`) or the outline of the face (`reference`).

**Planes, axes, points and coordinate systems** are in `web/src/plane/`. `mode.ts` makes and changes one, `bases.ts` says what it can go by and where that is, and `pickBase.ts` is the mouse. One is made as soon as what is picked says where it is.

- You never choose a way to place one. `reading.ts` reads it from what is picked: a round face and nothing else is a plane that touches it, two flat faces a plane halfway. A new way is a line in its `WAYS`, and a sentence in `PlaneTool.tsx`.
- A pick that doesn't go with the others takes the place of the last one. In a coordinate system, each pick fills a slot: where it is, then z, then x. Only the first is needed.
- While making a coordinate system, the ready-made one of what is under the mouse shows before you click. Joints can use the same.

- At first, one that is in no part shows, faintly. One inside a part is hidden once something uses it. Its eye in the list changes that. It also shows while it is selected, or while the mouse is on it in the list. While a sketch is open they are all hidden, apart from the one that the mouse is on in the list.
- If something else changes the plane while its panel is open, the panel takes that over, except in the fields that were changed there too. It also follows new ids, like an open sketch does. If what the plane is measured from goes away and comes back, the panel goes on with it.
- `maths.ts` and `lean.ts` work out where one would lie for the preview, by the same rules as `places.py`. Once it is saved, the engine's answer is what counts. Formulas have no preview, as only the engine works those out.
- Sketch lines and edges win over the squares of the planes, and those win over faces. The squares of XY, XZ and YZ are there while one can be picked, for a sketch or something new to place. Otherwise the view has what is shown of the origin by its eyes, which is only the axes at first (`view/Origin.tsx`).
- A sketch on such a plane rolls the view (`roll` in `view/orbit.ts`), so that its x points right. The first turn levels it again.

**A drawing tool** only works in an open sketch, and is grey without one. It is a file of its own in `web/src/sketch/tools/`, so two people can each build one without touching the same files:

1. Export a list called `tools`, of the type `DrawingTool` in `sketch/tools.ts`. The comments there say what each part of it is for.
2. Give the tool the id of its command. It is found by itself, and the button, menu line and shortcut start working. The id `select` is for what the mouse does when no tool is in use. There can be only one of each.
3. Use `spot.at` for where a point lands, as it is already snapped. If `spot.id` is there, use that point instead of adding one.
4. When something is finished, put all of it in the file with one `changeSketch(id, (sketch, file) => ...)`. `newItemId` in `state/edits.ts` makes the ids, one at a time: put a point in the sketch before asking for the next id. A click of the Pen is something finished, so it is saved and can be undone by itself. Only what still follows the mouse stays with the tool, drawn in `Preview` with the color `moving`.
5. `remove` gets Delete and Shift+Delete. While drawing, only take back what the tool drew itself, as the pen does. A click can land on something that was there before. That stays, and looks as it did before the click. `usePixel` says where to put a control that goes beside a point.
6. Put tests beside it. `tools/editing/mouseForTest.tsx` opens a sketch in the whole page, and presses and moves the mouse over it.
7. A shape that takes a few clicks is one entry in `sketch/tools/shapes.ts`. `byClicks` does the clicking, dragging, preview and stopping, so the shape only has to say what it adds to the sketch. With `touches`, the first clicks pick lines, arcs or circles, with `goesOn` the first one is the end of a line or arc, and with `turns` it matters which way the mouse went around. `tools/shapes/touching.ts` has the sums for those. The tool stays in use after a shape, until Esc or another tool.
8. While `isConstruction` in `state.ts` is on, all that a tool adds are construction lines. `drawnNow` does that to what is new in a sketch, and `WideLine` draws the preview dashed with `isDashed`.
9. Another way to draw a shape is one more entry in `shapes.ts`, a command, and a place in `SHAPE_TOOLS` in `commands/toolPlaces.ts`. That gives it its label in the flap-out and its submenu in Create. It only adds plain points, lines and constraints (`tools/shapes/shapes.ts`). Give it a line in `shapes.python.test.ts`: the engine then checks that no constraint says the same as the others, and that the shape stays right with another size.

**Construction**, on `Q`, is in `sketch/construction.ts`. With something selected and no tool in use, it switches that. Otherwise it switches `isConstruction`, also while a tool is in use, and that goes off when the sketch closes. The hint says so in front of what it says otherwise. Its button is in the panel of what is selected, and not in the Tools panel. What is copied or pasted stays as it was. It is selected afterwards, so `Q` can switch it then.

**Selecting, dragging and deleting** are done for every kind of shape by `tools/select.tsx`, so a tool that draws needs none of it. What it is made of is in `tools/editing/`, for other tools to use as well:

- `editing.ts` holds what is selected in the open sketch, what is being dragged, and what a delete choice would take with it (`doomed`). Dimensions and constraints that go too are in there by id, so whatever draws them can light them up. It is a store of its own, because a change in `state.ts` makes the page look at the mouse again.
- A right click selects what is under the mouse, and keeps the selection if that is in it already (`sketch/rightClick.ts`). With the pen in use, `rightClick` of the tool says what it takes, and the tool is put away first, as `Q` and Delete mean something else in it.
- `changes.ts` has what the panel below does to the sketch. `addPoint.ts` waits for the click on the line that says where a new point goes.
- `move.ts` works out where things go in a drag. `startDrag` takes hold in the engine, and `follow` sends the newest place of the mouse once the last answer is there. The file only changes when you let go. If someone else changes the sketch meanwhile, theirs stays, the drag goes back, and a message says so. A change elsewhere in the file doesn't stop the drag.
- `reshape.ts` changes a sketch without the mouse: point types, handles, adding a point, deleting, and closing the gap. Lines that a constraint or dimension holds stay straight. Polygon is the exception: splitting, bending or deleting a side takes the constraint away, because what is left isn't a polygon. Deleting its center only drops the center.
- `penPath.ts` is what one click of the pen adds. `Sketch.path` in Python makes the same lines and curves, and `edits.python.test.ts` checks that they agree. It can only go on from corners that are there already.
- `piece.ts` is the second click: a piece of a line between the nearest crossings. It only counts on a line that is already the one thing selected. The engine (`trim.py`) finds the piece and sends the sketch without it, so the page works nothing out. Delete saves that. If the file changes meanwhile, the page asks again, and Delete waits for the answer. That piece then goes whatever is selected by that time. Until the answer nobody knows what the piece is, and it must never take the whole line instead. So if a piece can't be found any more, nothing stays selected. Moving its line lets go of it. `PieceView.tsx` draws the piece, and has the hint.

**The panel of what is selected** is `SelectionPanel.tsx` in `sketch/selected/`. All that can be done with a selection in a sketch belongs there, and nowhere else in the view.

- It shows while something is selected and no tool is in use. `Contents` picks what fits. Something new is a `PanelAction` in there, with its shortcut, and with `whyNot` if it can't be done now.
- `placeBy` puts it under the sketch's panel, or beside that if there isn't enough room. It never goes by what is in it, so it doesn't jump from one selection to the next. What doesn't fit scrolls.
- It never takes the keyboard by itself, so shortcuts still work. It can open right under the mouse, so clicks in it do nothing until the mouse has moved away from where it last pressed something else, and Delete only lights up what would go once the mouse moves.
- `MoveRows.tsx` has the fields for moving, turning and the rho of a conic. While something is dragged they show how far it went.

**Moving, turning and copying** are in `sketch/moving/`. There is no tool for it, so `tools/select.tsx` calls it:

- `closed.ts` finds the closed shapes and their middles. Where lines branch it goes by the engine's areas, and then everything that hangs together moves. It does that too for a loop that crosses itself. Those areas don't follow a drag, so `cutApart` fills such a loop until it is let go of. A hole is a shape of its own, so dragging the shape around it leaves it behind, unless a constraint ties them.
- Lines, points and icons always win over a middle. A tool that needs presses inside a shape gets them, as middles only work while no tool is in use.
- `TurnControls.tsx` is the round handle beside what is selected. The fields to type in are in the panel, under **Move by**, as in the box of Move part. Both end with an `ApplyButton`, which does what Enter does, and is grey until something is typed. `state.ts` asks the engine and saves.
- Exact amounts are `shift` and turning is `hold_turn` and `turn` in `messages.schema.json`. Both keep the selection rigid (`body.py`), unlike a drag, which follows one freedom.
- `clipboard.ts` is Copy and Paste. What was copied stays in the page, as its formulas only mean something in the same file. It is forgotten once another file opens.
- `clear.ts` keeps the round handle and the size field off both panels, and the handle off labels too.
- `hold_turn` also says what would let something turn that can't (`turning.py`). `withFix` in `pieces.ts` makes that change. `turnAlong` turns what the engine doesn't know about: the handles of curves, and labels that someone placed.
- `withCopy`, `withFix` and `turnAlong` do the same as Python, and `edits.python.test.ts` checks it. **A new kind of constraint, dimension or shape has to be handled in both.**

**Constraints and what is loose:**

- `solving.ts` asks the engine about the open sketch after every change: what is loose, what clashes and what holds a thing. Nothing in it is saved.
- `adding.ts` is the only way to add a constraint. `tryAdding(edit)` lets the engine try it first. If it clashes, what it clashes with lights up and nothing changes. Dimensions go in the same way. `tryRules` does the same, but gives the reason back instead of saying it in the footer. `inLine` is for anything else that has to ask the engine before it can change the sketch, such as deleting a piece or a move that was typed. `waitFor` is for what doesn't have to wait for others itself, such as a drag that was just let go of. `afterAdding` waits until nothing of all that is under way any more, as Undo and leaving the sketch do.
- `tools/constraints.tsx` has the tools. Pick things first and then the tool, or the tool first. `tools/constraints/pairing.ts` decides what the picks mean, such as midpoint or concentric for Coincident. Two ends become one point there, and `tools/editing/joining.ts` asks the engine (`joining.py`) for that, and for taking a point apart. `followPoint` in `state/edits.ts` lets the names in later steps follow. For Tangent on two curves with a shared end that can be a smooth point instead of a constraint.
- `rules.ts` has the name and icon of every constraint, and how messages put them in words.
- `ConstraintIcons.tsx` draws the icons, and `iconPlaces.ts` finds a free place for each. Where there is none it becomes a small dot, which grows when you hover over it or select it. Labels of dimensions can be handed to `placeIcons` as things to stay clear of.
- `holds.ts` has the look of these icons and of the labels of dimensions. Both hold a sketch, so they look the same: dark, lighter under the mouse, orange when selected and red when something is wrong. Anything else that holds a sketch gets it from there too. What a point catches while you draw is no constraint yet, so that tag is green.
- `rattle.ts` plays the freedoms. It only changes what is shown, so stopping has nothing to put back in the file. What only seems to move isn't played, and the message at the bottom says so.
- `SolvingRows.tsx` is the part of the sketch's panel with the ways to move, Rattle and the solver indicator. The indicator is a gray dot, and turns orange with a time beside it when solving is slow.
- `conic.ts` has the sums of conic curves, like `Bow` in `flat.py`. How far one goes towards its corner is a number or a formula. `rhoOf(shape, solved)` gives the number, and `solvedIn` in `built.ts` has it for formulas.
- **Dragging a handle or that dot** stays in the page, unless something is tied to the curve. Then `bringAlong` in `move.ts` sends `reshape`: the sketch with the new shape, and the one from the last answer. What is tied comes along from there, and the engine refuses if something would have to jump. Typing a rho goes the same way.
- `asDrawn` in `mirroring.ts` gives the curves their handles as they are drawn, also those that are worked out. The engine does the same in `tracks.py`, for its sums.
- `mirroring.ts` makes a mirror image, for the tool in `tools/mirror.tsx`. Constraints hold it, but nothing solves the handles of curves. So `keepMirrored` gives a mirrored curve the handles of the other one. Call it after changing handles or point types, with the curves that were changed. `mirroring.py` does the same.
- `projecting.ts` makes shapes from edges of parts and lines of other sketches, for the tool in `tools/project.tsx`. A `projected` constraint holds their points, and `keepProjected` gives curves the handles of their edge, and conics its rho. `keepMirrored` calls it, so nothing else has to. `edgeCalled(sketch, edge + WHOLE)` is all of an edge, ends included, and without `WHOLE` only the line or circle that it lies on. `projecting.py` does the same.
- `quarters.ts` has circles and ellipses that a sketch sees at a slant. They come in as four conics, but to whoever uses the app that is one thing: `namesToProject(sketch, edge)` gives the four names for one click, and picking one of them again replaces all four (`withQuartersOf` in `pickRule.ts`). Messages speak of the tilted circle, and never of quarters. `quarters.py` does the same, and `quarters.python.test.ts` compares them. The engine sends such edges exactly, as `ring`.
- `tools/projecting/wholeFace.tsx` is the other half of that tool, for all edges around a face in one click. A sketch takes a face as it was where the sketch is made, but the view has the parts with all of their steps. So `partBefore.ts` asks the engine for the parts as they were, once later steps have shaped any.
- `pictures.ts` has the picture behind a sketch, for the tool in `tools/trace.tsx`. The file only has its name. The picture comes from the server at `/pictures/<name>`, and a new one goes there too, and gets its name there (`pictures.py`). `PictureView.tsx` draws it, and says so when it is missing.
- `outside.ts` finds the edges, faces and corners of earlier steps that a constraint or dimension can use, `markers.ts` the planes, axes, points and coordinate systems, and `others.ts` the points and shapes of earlier sketches. It works out how the sketch sees them by the same rules as `places.py`, and `outside.python.test.ts` checks that the two agree.
- `sides.ts` finds the lines on both sides of a cylinder or cone, where it curves out of sight, and `sides.python.test.ts` checks it against `sides.py`. They are no edges and aren't sent. The page works them out from the `cone` of the face, for the open sketch. In a section view, only what is left of them can be picked.
- Planes, axes, points and coordinate systems only show in an open sketch while a tool from `canTie` in `state.ts` is on, or if the sketch is tied to them. One that is hidden with its eye doesn't. `whyNotUnder` in `tools/constraints/picking.tsx` says why a click on one can't be used, such as a plane that leans.
- `whichSide.ts` lets each distance to a line outside say which side of that it is on, each horizontal or vertical one to a point there, and each tangent to something there, as `whichside.py` does. For two round things it also says how they touch. A drag never takes something to the other side of a dimension that holds it. Delete that dimension first. Around something round it can roll, and then its side is written again, with the exact way in `toward`. `withSides` is for places that the engine just worked out. In an older file, `withOldSides` adds what is missing at the first change of the sketch.
- `axes.ts` has the sketch's two axes, which are lines without ends. The same rules for what can't go with one are in `format.py`. `pickUnder` in `tools/constraints/picking.tsx` says what wins under the mouse: points of the sketch, the origin, its lines, points and lines of other sketches together with own points and axes, corners and edges of parts, the sides of round faces, own planes, the axes, and then faces. At a corner where an edge goes through the sketch, it takes that edge. It is the same place, and fewer faces are in its name. Other sketches can be picked if they are in the view. While one is open, that goes for all that nothing was made from by then, also if something was later. A click on any other one in the Outline shows it as well.
- `lost.ts` says which constraints and dimensions lost what they were tied to. `pickRule.ts` and `tools/pickAgain.tsx` tie one to something else.
- Tests that need the solver use `engineForTest.ts`, which runs the real one. Their names end in `.python.test.ts`.

**Dimensions** are in `web/src/sketch/dimensions/`, and the tool is `tools/dimension.tsx`:

- `geometry.ts` has no state. `draftAt` says which dimension fits what was picked and where the label is, `spanOf` what it measures, and `drawingOf` how to draw it. Labels are kept in millimeters from the middle of what they measure, so they go along when it moves.
- Before the label is placed, the hint of the tool says which dimension it would be, from the same draft as the preview. It also says so when two lines look parallel but aren't quite, as they get an angle.
- An axis that a click could take gives way to the label when it runs square through the line that is picked, or when there is nothing to measure to it. In a drawing centered on the origin, the axes are right where labels go.
- `sizing.ts` holds what is being measured, the size box and a label that is being dragged. Only `keepBox` puts a size in the file, after the engine tried it. If it is refused, the box stays open and says why.
- `DimensionLabels.tsx` draws them all, in gray. The line with the arrows has a thin dark rim, so that it can be seen on a part. The thin lines beside it have none, as they can run along the sketch and would hide it. `SizeBox.tsx` is the field. Esc keeps what was typed, like in every field, and puts the box away if it can't be used.
- `state/workOut.ts` asks the engine what formulas come to, for the size box and the variables grid. The page never works one out itself.

## Tool panels

1. First what the tool works on, then the main choice, then sizes, then anything optional. The rest goes under More.
2. There is no OK. The title bar has a grey X, which only closes the panel. An action that happens once, such as Export, has its own button at the bottom (`action` of `ToolPanel`).
3. A problem is shown under its own field, once something has been typed there. The file then keeps the last value that worked. If something is missing, pressing Enter says what, and leaves the panel open. If no problem is in sight in the panel by then, `ToolPanel` shows it at the top, until it changes.
4. The first click into a size selects all of it, to type over, and the next one places the cursor. `NumberField` and `NumberInput` do that.
5. The title is the name of the tool or step.
6. Another tool, another document or another file closes the panel without a question, as all of it is saved. Undo and Redo save what was just typed first, and then take that back.

**Saving as you go** is in `web/src/saving/`, for every tool alike:

- `panels.ts` knows which panel is open. A tool registers with `addPanel`, and starts with `if (mustWait(startIt)) return;`, which closes whatever else is open. So no tool knows about the others, and none is held back by them.
- `saver.ts` has `makeSaver`, which follows the draft of a tool and saves it. The engine looks at a change first. What it refuses isn't saved. On closing, the rest is saved without waiting. If something can't be used, it is left out, and the footer says "The last change wasn't kept", with the reason.
- `typing.ts` says when a change is finished: half a second after the last key, on Enter or when the field is left, and when the mouse lets go. Fields call `noteTyping` and `finishTyping`, which `NumberField` and `NumberInput` do already.
- `made.ts` is for a panel whose step is new. As the panel can still turn a cut into a new part, each change makes the step again from the file as it is without it (`baseFile`), and puts it in the place of the old one (`withMade`). It keeps its id, name, material and place, and anything else that changed meanwhile. So a tool works from `baseFile` and `baseDocument`, and not from `openFile`.
- `solidsBefore.ts` has the parts as they were before the new step, to pick from.
- An undo first takes back what is in the panel and can't be in the file, such as text that is no size, and nothing else. Ctrl+Z does the same with the cursor in a field of a panel that saves.
- After undo, `goBack` gives the panel what it had when the file was like that. If the step isn't in the file any more, the panel closes.
- If someone else changes a new step while its panel is open, `settle` goes on with it as one that was there already. A tool without `settle` closes.

A step that waits for something other than a click, as Shell does when only one part is there, has `waitsForChoice`. Opening a panel never makes anything by itself, unless all it needs is clear already: from what was selected, or as only one sketch is left that nothing uses.

**The step that is changed is built first.** A preview can name a step (`first`), and the engine then ends at it and answers with `ends_at`. `model/early.ts` puts that beside the rest as it was, and `Parts.tsx` fades what later steps had made of the part. The whole file is built once nothing has changed for a moment, and that build stops when something changes again. The times are in the [engine findings](engine-findings.md#rebuilding-only-what-changed).

**Leaving** is in `web/src/leaving/`. Only a draft that was never saved on the disk needs a question. `moves.ts` has every way to another document or file. Call those, and never `openDocument` or `openAnother` by themselves.

**The Export panel** is in `web/src/export/`. It makes the same files as `model.export` in Python, by sending the open file to the engine, which answers with the new file or with everything that is in the way. Nothing goes in the user's folder: the browser keeps it with its downloads, under a new name if there is one like it already. The next export starts with the same format. To add a format, put it in `KINDS` in `exporting.py`, in the schema, and in `FORMATS` in `ExportTool.tsx`.

SVG and DXF are of one sketch or one flat face instead of parts (`FLAT_KINDS`, and `outlines.py` for the files). The panel then goes by what is selected, and the engine makes the file right away, as only that says how big it comes out. The button hands out that same file. It is made again when the selection or the open file changes.

**What works on a mesh** is in one table, `engine/src/everydaycad/works.json`, for the page and the engine alike. Each "no" has its reason there. `model/works.ts` shows it on a command that is greyed out, on a click in an open tool, and in the Export panel. A new command, step or method has to go in the table, or tests fail.

**The Import panel** is in `web/src/importing/`. The command asks for a file first, and the panel then says what is in it. Nothing changes before the button, Import or Update, and that is one step to undo.

- The server reads the file (`POST /imports?name=`), keeps it in the folder `imports`, and answers with the solids, or with why it can't be used. `GET /imports/<name>` says the same of a file that is there. Both go through the worker, which steps aside when something else has to be built.
- An STL or OBJ file doesn't say its unit. "Made in" starts empty, the button waits for it, and the size under it follows.
- A file with the same name as one in use is taken for a newer version of that. "This is" changes it. The button waits until the server has read the older file too, and has compared the two (`POST /imports/compare`, `elsewhere.py`): names that would come to mean another face are changed so that they are lost. `matchSolids` in `state/edits.ts` decides which solid each part gets, the same way as `update_import` in Python, and `edits.python.test.ts` compares them.
- A double-click on the step opens it too, to pick another solid or a newer version. So does Pick again, when the file or the solid is missing.
- To add another kind of file that has solids, put its ending in `KINDS` in `imports.py` and in `TAKES` in `mode.ts`. What can't be a solid needs a step or a field of its own in the schema, and a part of the panel for it.

**The Insert part panel** is in `web/src/inserting/`. It shows the parts of this document first, and then those of the others. A new copy can be of any part. For a copy that is there already, those that need it are gray, with the reason. A click on a part puts copies of it in the file, and the panel goes on to change which part and how many until it closes.

- `placesFor` in `choices.ts` puts new copies beside what is there, with their long sides next to each other.
- `state/copies.ts` knows which part is a copy of which, and what follows from that: `dressed` gives a copy the look of its original, and `onOriginal` finds what a face is called there.
- `state/order.ts` finds the copies that their original needs, by the same rules as `order.py`, and `order.python.test.ts` compares the two. A tool that would make such a circle, as Combine can, says so in its panel. `change` in `state/file.ts` refuses any other change that would.
- While a tool or a sketch shows all parts where they were drawn, a copy is right inside its original. So `model/twins.ts` leaves all but one of them out of the view: the one that is worked on, or else the one that is selected, such as in the list, or else the original. Copies with steps of their own stay, as they look different.
- A double-click on the step opens it as "Copy of", to pick another original. So does Pick again, when the original is gone.
- Deleting a part names its copies, here and in other documents. They go along, or stay with a mark.

**The Duplicate with joints panel** is in `web/src/duplicating/`. It copies the selected parts with the joints between them, as one step to undo, once Duplicate is pressed. A click on a part adds it or leaves it out, and so does the list.

- It says which parts get steps of their own, and which are one more copy of the part that they follow.
- `state/duplicating.ts` makes the copies, the same way as `duplicating.py`, and `duplicating.python.test.ts` compares the two. It needs to know where the engine found the joints, so its button waits while the parts are being built.
- A joint to a part that isn't copied has a box to tick. It is on if it leads to what is grounded. One that can't be made at the new place is off, with the reason. Those with `sides` have the same boxes, but they come along unchanged. So one is off if it would pull the copy back, and that changes while the distance is typed.
- A rigid group with parts that aren't copied has such a box too, above the joints. It puts the copies in that group. It is on if the group leads to what is grounded, and then the joints of those copies start out off, as the group holds them already. If it is off, two or more copies get a group of their own.
- `freeSpot` in `choices.ts` finds the first distance: along the hinge if all those joints turn around the same axis, as keys on a rail do, and otherwise beside the parts, or above them if more of those still hold there. A joint to a single place halfway between two faces can't be copied away from there, and says so. It goes past everything in the way. A distance can be typed as a formula, but the copies keep only the number.

**A DXF or SVG file** goes through the same command, but into a sketch. `web/src/sketch/bringing/` has that part.

- The server only reads it (`POST /drawings?name=`, `linework.py`) and keeps nothing. The page then holds it as a draft, and without an open sketch it asks for a plane first. Cancelling takes a sketch away that was only started for this.
- `withLines` in `state/linework.ts` puts it in the sketch like `Sketch.import_file` does, and `edits.python.test.ts` compares the two.
- **It is one piece**, as each shape has the same `drawing`. Anything that copies, turns, bends or splits shapes has to pass that on, or leave it out on purpose. `withDrawings` in `reshape.ts` gives all shapes of a drawing for one of them.
- Its points only show when the mouse is on them, and its lines are drawn all in one go. A drawing can have thousands, and each dot or line by itself costs time in every frame.
- **Curves are as smooth as the view needs** (`sketch/fine.ts`). `linesOf` gives the same few points at any zoom, and `finely` adds more where the view is close. In what draws on a plane, use `useFinely` for lines, `RoundLine` for a single one and `useOutlines` for areas. What looks for something under the mouse takes the eye from `openEye()`.
- `solvedIn`, `linesOf` and `closedShapes` remember their last answer for each sketch, so never change what they give back.

## Words

- Plain and short. Sentence case. Name what you see, not how it works.
- Buttons and menu lines start with a verb or are the tool's name. End one with "…" if it asks for a file.
- Reasons and problems are full sentences that say what to do: "Draw a sketch first."
- News about the open file, such as an agent changing it, goes in the top bar (`NoticeBar`) and stays until it is closed. Say who did it first, then what changed, with an Undo. It is one line, and More unfolds the rest until Esc or Less. Not being able to save comes first, then anything both sides changed, then news. It never moves the view, and only covers some of it when someone unfolds it, as they may be drawing. `whoMade` in `state/who.ts` has the words for who.
- While a script has the open file open, there is a soft border around the view, and a label at the bottom left says who it is (`ScriptAtWork.tsx`). Both stay for a minute after it ends, and the border is fainter then. Nothing is blocked, and there is no button to stop the script. [How it works](shared-file.md#scripts-at-work).
- After deleting, say how to get it back: "Deleted wall. Ctrl+Z brings it back."
- Write shortcuts as Ctrl+Z.

## Units and settings

- **Every length on the screen goes through `units/`.** The engine, the file and the stores only know mm. `lengthsNow()` (`units/now.ts`) writes a size in the unit of the open file, and `useLengths()` does that in a component, which is then drawn again when the unit changes.
- `NumberField` with `mm` as its unit, which is the usual one, takes a length. It shows what the file has in the unit of the file, and gives back text for the file: 2 typed in an inch file is `2 in`. So a tool's own state always has what goes in the file. Other fields for a length use `useLengthText`, `inField` and `forFile` (`units/typing.ts`).
- In an inch file, a plain number that stands for a length gets ` in`. `units/formula.ts` works out which those are, as in `width + 2` but not in `width * 2`. A variable without a unit is one too, so `count` becomes `count * 1 in`. If it can't tell, as in `count * 2`, the field asks for a unit. A formula from before that has plain millimeters is shown with `mm`. A new variable is a length, unless "No unit" is picked. One that is only a number, from a file that was in mm, is a length if the sizes that use it show that (`units/variables.ts`).
- A fraction is only shown for a size that is one, to within 0.001 mm. Any other is a decimal.
- What a drag, the grid and snapping step by comes from `units/lengths.ts` too: 1/16 in, or 0.05 in with decimals.
- **The grid size** is chosen in "View options", under Grid. Auto follows the zoom, and says its size at the moment. Any other size stays the same at every zoom. The settings keep it in mm, for files in mm and in inches each on its own (`grids` in `units/settings.ts`). It isn't in the file.
  - `gridNow()` in `units/now.ts` is the one place to ask. Snapping goes by its `size`, and what is drawn by its `square` and `strong`. Without snapping or the grid, points go by `usual`, which follows the zoom, so that a large size doesn't make them jump.
  - Far away, the squares of a small size would run together. `gridOf` in `units/lengths.ts` then draws larger ones. The lines may get closer together than with Auto, as someone wants to see the size that they chose, and `view/Grid.tsx` then draws more of them, so that they reach as far. The larger ones are the next round size where every line is on the chosen grid. If there is none soon enough, they are 10, 100 or more times as large as the chosen ones.
  - Strong lines are at the largest round size with at most 16 squares in it: 10 mm for squares of 2 mm, and 1 in for 1/16 in. If none fits, every tenth line is strong.
- Messages from the engine have mm in them. `Said` puts those in the unit of the file, so show every message with it.
- Units in the File menu is a smaller menu. Commands with the same `under` share one.
- The Settings window (`window/SettingsDialog.tsx`) has a section for each kind of setting. `units/settings.ts` keeps them in `localStorage`. A new kind of setting gets a section of its own.
- An empty draft that nobody touched gets the unit from the settings, which is nothing to undo.

## Keyboard and focus

- Nothing uses `disabled`. Things that can't be used go grey but can still be focused, and say why.
- A tool panel puts the cursor in its first field. Enter in a field saves what was typed, and gives the keyboard to the view. Enter there closes the panel.
- Esc never discards work. It closes a tool panel, and what was typed stays.
- Fields in a list keep their text when you leave them. Text that can't be used stays there, with the problem under it.
- After a mouse click on any button, the view gets the keyboard back. One handler in `commands/shortcuts.ts` does this.
- What a menu line starts keeps the focus. The menu's own button only gets it back after Esc.
- A message at the bottom left lasts until the next click or key press.
- Single-key shortcuts don't work while typing, in menus or in dialogs.
