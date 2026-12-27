# Interface

How to build a panel that fits in. Run `npm run dev` and open `/gallery.html` to see every piece in every state.

## Pieces

They are in `web/src/pieces/`. Use these before writing anything new.

| For | Use |
|---|---|
| The panel of the current tool | `ToolPanel` |
| A size, which may be a formula | `NumberField` |
| Other text | `TextField` |
| Any other control with a label | `LabelledRow` |
| A button for a command | `CommandButton` (in `window/`), joined up with `ToolGroup` |
| A button for something else on a toolbar | `ToolButton` |
| A line in a menu | `MenuAction` |
| A thing in a list, in a group or not, with its problem | `ListRow` |
| A list with nothing in it | `EmptyState` |

- Every tool is a command in `commands/commands.ts`. Menus, toolbars, search and shortcuts read from there, so add it once.
- Colors, sizes, corners and type come from `theme.css`. Never write a color value. Tailwind's own colors are switched off. A size that only one piece needs, such as how wide it is, can stay in that piece. As soon as a second one needs it, name it in `theme.css`.
- `h-control` (32 px) is for controls and rows, `h-tool` (36 px) for tools and title bars. Text is `text-base`, or `text-small` for hints, headings and problems.
- Every change to the file is a function in `state/edits.ts`, from one file to the next. Call it through `state/file.ts`, which saves the result and makes it something to undo. Do that when an action is finished, never during a drag or while typing. If the Python API can make the same change, add it to `edits.python.test.ts`.
- Sketch lines are `held`, `loose` or `moving`. Things you picked are `selected`.
- Controls from shadcn/ui are in `components/ui/`. After adding one, swap its colors and sizes for ours and drop the parts you don't use.

## Parts and picking

- `model/open.ts` says what is shown: the open document, its solids and its problems. Read them from there, so nothing else depends on where they come from.
- `model/selection.ts` holds what is selected and what the mouse is over, by the engine's names. Call `select` and `hover`; never keep a face's number, as the next rebuild changes it. The selection stays through a rebuild while its name is still true, by the rule in `model/fits.ts`, which is the same as in `shapes.py`.
- `model/pickAgain.ts` asks for another face when a step's own is lost. The engine's problem lists the `choices`, as the faces at that step can differ from those in the view. A click only counts if it can be just one of them. For now only sketches use it. When fillets, chamfers and "up to a face" are built, they can too.
- `view/pick.ts` finds what is at a pixel. Corners win over edges, and edges over faces.
- Every measurement comes from the engine. Never measure the triangles, as those are only close.

## Tool panels

1. First what the tool works on, then the main choice, then sizes, then anything optional. The rest goes under More.
2. OK (✓) and Cancel (✗) are always in the title bar, in that order. Never add them at the bottom.
3. A problem is shown under its own field, once something has been typed there. Until the panel is complete, OK is grey, and hovering over it or pressing Enter says what is missing.
4. The title is the name of the tool or step.

## Words

- Plain and short. Sentence case. Name what you see, not how it works.
- Buttons and menu lines start with a verb or are the tool's name. End one with "…" if it asks for a file.
- Reasons and problems are full sentences that say what to do: "Draw a sketch first."
- News about the open file, such as another program changing it, goes in the bar under the menus (`NoticeBar`) and stays until it is closed.
- After deleting, say how to get it back: "Deleted wall. Ctrl+Z brings it back."
- Write shortcuts as Ctrl+Z.

## Keyboard and focus

- Nothing uses `disabled`. Things that can't be used go grey but can still be focused, and say why.
- A tool panel puts the cursor in its first field. Enter is OK.
- Esc never discards work. It keeps what is typed, and closes only what is finished or empty. Cancel is the only way to throw a tool away.
- Fields in a list keep their text when you leave them. Text that can't be used stays there, with the problem under it.
- After a mouse click on any button, the view gets the keyboard back. One handler in `commands/shortcuts.ts` does this.
- What a menu line starts keeps the focus. The menu's own button only gets it back after Esc.
- A message at the bottom left lasts until the next click or key press.
- Single-key shortcuts don't work while typing, in menus or in dialogs.
