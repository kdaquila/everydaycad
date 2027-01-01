import { flushSync } from "react-dom";

import { leave } from "@/cameras/mode";
import { isDeleting } from "@/deleting/state";
import { enterPanel, escapePanel, isPanelOpen } from "@/saving/panels";
import { editSelected, onListKey, takeAtCursor } from "@/list/actions";
import { select, useSelection } from "@/model/selection";
import { isMoving } from "@/move/state";
import { closeSettings, startFromSettings, stopRender } from "@/render/mode";
import { afterEnter } from "@/pieces/refusal";
import { useSketch } from "@/sketch/state";
import { say } from "@/state/window";

import { commands, runCommand } from "./commands";

const named: Record<string, string> = {
  " ": "Space",
  NumpadDecimal: ".",
  NumpadAdd: "+",
  NumpadSubtract: "-",
  Backspace: "Delete",
};

/** A key press in the words `Command.keys` uses, such as "Ctrl+Z", "7" or "Home". */
export function keyOf(event: KeyboardEvent) {
  // By position, so the number pad works with Num Lock off, and digits don't depend on the layout.
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(event.code)?.[1];
  const key = digit ?? named[event.code] ?? named[event.key] ?? event.key;
  const isWord = key.length > 1 || /[a-z\d]/i.test(key);
  return [
    (event.ctrlKey || event.metaKey) && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && isWord && "Shift",
    key.length === 1 ? key.toUpperCase() : key,
  ]
    .filter(Boolean)
    .join("+");
}

const byKey = new Map(
  commands.flatMap((command) => (command.keys ?? []).map((key) => [key, command] as const)),
);

/** Something can be typed in these. */
const TYPED = "input:not([type=checkbox], [type=radio], [type=range]), textarea";
/** A list that is open. Browsers that don't know `:open` skip what is in `:is`. */
const OPEN_LIST = ":is(select:open)";
/** These need the keyboard for themselves. */
const FIELDS = "input, textarea, select";
/** A slider needs the arrows and the like, but has no undo of its own. */
const SLIDER = "input[type=range]";
/** What is typed in these is saved as it goes, so undo is that of the file. */
const SAVING = "form[data-saves]";
const HISTORY = new Set(["undo", "redo"]);
/** The menus over the 3D view stay open beside it, so its keys with Alt work there too. */
const BESIDE_VIEW = "[data-beside-view]";
const POPUPS = "[role=menu], [role=dialog]";

/** After a mouse click on a button the view gets the keyboard back, so Space won't press it again. */
export function onClick(event: MouseEvent) {
  const button = document.activeElement?.closest<HTMLElement>("button:not([aria-haspopup])");
  // A dialog keeps it, or keys would work behind that.
  if (event.detail > 0 && !button?.closest("[role=dialog]")) button?.blur();
}

/** Keeps what is typed in the current field, as leaving it would, and goes on typing there. */
export function finishField() {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement)) return;
  flushSync(() => field.blur());
  field.focus();
}

/** Whether a field holds text that can't be used, and so isn't in the file. */
export const hasUnusableText = () => Boolean(document.querySelector("input[aria-invalid=true]"));

/** A message lasts until the next thing you do. */
export const onAction = () => say("");

export function onKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented) return;
  const key = keyOf(event);
  const target = event.target instanceof Element ? event.target : null;
  const isInPopup = Boolean(target?.closest(POPUPS));
  const isBusy = isInPopup || Boolean(target?.closest(FIELDS));

  // Enter opens a row of the list, and Space is for searching there too.
  const isOnRow = Boolean(target?.closest("[data-row]"));
  const list = isOnRow
    ? target?.closest("[data-list=steps]")
      ? ("steps" as const)
      : ("outline" as const)
    : undefined;
  const isOnButton = !isOnRow && Boolean(target?.closest("button"));

  if (key === "Escape" && !isInPopup) {
    // In a field where something is typed, and in an open list, Esc is about that.
    const isForField = Boolean(target?.closest(`${TYPED}, ${OPEN_LIST}`));
    // One thing at a time: a tool panel first, then the selection, and then the camera.
    if (!stopRender() && !(!isForField && closeSettings()) && !escapePanel()) {
      if (useSelection.getState().selected.length) select(null);
      else if (!isForField) leave();
    }
  }
  // The fields beside Start: what was just chosen there is what it starts with.
  const isBesideStart = target?.closest("[data-starts]") && !target.closest(OPEN_LIST);
  if (key === "Enter" && isBesideStart && !isOnButton && startFromSettings()) {
    event.preventDefault();
    return;
  }
  // Moving parts leaves the list free to be used.
  const isBesideTool = isPanelOpen() && !isMoving();
  // Inside a tool panel, Enter reaches its button by itself.
  if (key === "Enter" && !isBusy && !isOnButton) {
    // Or the row that has the focus would be clicked too.
    if (isBesideTool) event.preventDefault();
    if (isOnRow && takeAtCursor()) event.preventDefault();
    else if (!isOnRow && startFromSettings()) event.preventDefault();
    else if (!enterPanel() && editSelected()) event.preventDefault();
    afterEnter();
  }
  // A click on nothing in a tab gives the focus to the whole panel.
  const isInView = !target || target === document.body || target.matches("[role=tabpanel]");
  const canMoveInList = isOnRow ? !isDeleting() : isInView && !isBesideTool;
  if (canMoveInList && !isBusy && !useSketch.getState().open && onListKey(key, list)) {
    event.preventDefault();
    return;
  }
  const command = byKey.get(key);
  const isLeftToUs =
    (!isInPopup &&
      key.startsWith("Ctrl+") &&
      (target?.matches(SLIDER) ||
        (command && HISTORY.has(command.id) && target?.closest(SAVING)))) ||
    (key.startsWith("Alt+") && command?.menu === "View" && target?.closest(BESIDE_VIEW));
  // Ctrl+S is ours even while typing, or the browser would offer to save the page. Save as goes with it.
  const isSaving = command?.id === "save" || command?.id === "saveAs";
  if (!command || (isBusy && !isLeftToUs && !isSaving)) return;
  // Words that are selected on the page are for the browser to copy.
  if (command.id === "copy" && getSelection()?.toString()) return;
  // Space presses the button that has the focus.
  if (key === "Space" && isOnButton) return;
  event.preventDefault();
  if (isSaving) finishField();
  runCommand(command);
}
