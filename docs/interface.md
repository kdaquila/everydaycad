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
| A thing in a list | `ListRow` |
| A list with nothing in it | `EmptyState` |

- Every tool is a command in `commands/commands.ts`. Menus, toolbars, search and shortcuts read from there, so add it once.
- Colors, sizes, corners and type come from `theme.css`. Never write a color value or a one-off size. Tailwind's own colors are switched off.
- `h-control` (32 px) is for controls and rows, `h-tool` (36 px) for tools and title bars. Text is `text-base`, or `text-small` for hints, headings and problems.
- Sketch lines are `held`, `loose` or `moving`. Things you picked are `selected`.
- Controls from shadcn/ui are in `components/ui/`. After adding one, swap its colors and sizes for ours and drop the parts you don't use.

## Tool panels

1. First what the tool works on, then the main choice, then sizes, then anything optional. The rest goes under More.
2. OK (✓) and Cancel (✗) are always in the title bar, in that order. Never add them at the bottom.
3. A problem is shown under its own field, once something has been typed there. Until the panel is complete, OK is grey and says what is missing.
4. The title is the name of the tool or step.

## Words

- Plain and short. Sentence case. Name what you see, not how it works.
- Buttons and menu lines start with a verb or are the tool's name. End one with "…" if it asks for a file.
- Reasons and problems are full sentences that say what to do: "Draw a sketch first."
- After deleting, say how to get it back: "Deleted wall. Ctrl+Z brings it back."
- Write shortcuts as Ctrl+Z.

## Keyboard and focus

- Nothing uses `disabled`. Things that can't be used go grey but can still be focused, and say why.
- A tool panel puts the cursor in its first field. Enter is OK.
- Esc never discards work. It keeps what is typed, and closes only what is finished or empty. Cancel is the only way to throw a tool away.
- Fields in a list keep their text when you leave them. Text that can't be used stays there, with the problem under it.
- After a mouse click on a toolbar or menu, the view gets the keyboard back.
- Single-key shortcuts don't work while typing, in menus or in dialogs.
