import { flushSync } from "react-dom";

import { escapeBlend, finishBlend } from "@/blend/mode";
import { escapeCombine, finishCombine } from "@/combining/mode";
import { isCombining } from "@/combining/state";
import { isBlending } from "@/blend/state";
import { escapeLoft, finishLoft } from "@/loft/mode";
import { isLofting } from "@/loft/state";
import { escapeArray, finishArray } from "@/array/mode";
import { escapeShell, finishShell } from "@/shell/mode";
import { escapeThread, finishThread } from "@/thread/mode";
import { isArraying } from "@/array/state";
import { escapeMirror, finishMirror } from "@/mirror/mode";
import { isMirroring } from "@/mirror/state";
import { isShelling } from "@/shell/state";
import { isThreading } from "@/thread/state";
import { cancelDeleting, finishDeleting } from "@/deleting/mode";
import { isDeleting } from "@/deleting/state";
import { cancelExport, finishExport } from "@/export/mode";
import { isExporting } from "@/export/state";
import { cancelImport, finishImport } from "@/importing/mode";
import { isImporting } from "@/importing/state";
import { cancelDuplicate, finishDuplicate } from "@/duplicating/mode";
import { isDuplicating } from "@/duplicating/state";
import { cancelInsert, finishInsert } from "@/inserting/mode";
import { isInserting } from "@/inserting/state";
import { finishBringing } from "@/sketch/bringing/bringing";
import { isBringing } from "@/sketch/bringing/state";
import { escapeExtrude, finishExtrude } from "@/extrude/mode";
import { isExtruding } from "@/extrude/state";
import { escapeHole, finishHole } from "@/hole/mode";
import { isDrilling } from "@/hole/state";
import { escapeQuick, finishQuick } from "@/quick/mode";
import { isQuick } from "@/quick/state";
import { escapeJoint, finishJoint } from "@/joint/mode";
import { isJointing } from "@/joint/state";
import { escapeRigidGroup, finishRigidGroup } from "@/grouping/mode";
import { isGrouping } from "@/grouping/state";
import { escapePickAgain, finishPickAgain, isPickingAgain } from "@/model/pickAgain";
import { editSelected, onListKey } from "@/list/actions";
import { select } from "@/model/selection";
import { escapePlacing, finishPlacing } from "@/plane/mode";
import { useLeaving } from "@/leaving/leaving";
import { escapeMove } from "@/move/mode";
import { isMoving } from "@/move/state";
import { isPlacing } from "@/plane/state";
import { stopRender } from "@/render/mode";
import { escapeSection, finishSection } from "@/section/mode";
import { isSectioning } from "@/section/state";
import { afterEnter } from "@/pieces/refusal";
import { onEnter, onEscape } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { escape, finishTool, say, useWindow } from "@/state/window";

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

/** These need the keyboard for themselves. */
const FIELDS = "input, textarea, select";
/** A slider needs the arrows and the like, but has no undo of its own. */
const SLIDER = "input[type=range]";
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
  if (event.defaultPrevented || useLeaving.getState().asking) return;
  const key = keyOf(event);
  const target = event.target instanceof Element ? event.target : null;
  const isInPopup = Boolean(target?.closest(POPUPS));
  const isBusy = isInPopup || Boolean(target?.closest(FIELDS));

  // Enter opens a row of the list, and Space is for searching there too.
  const isOnRow = Boolean(target?.closest("[data-row]"));
  const isOnButton = !isOnRow && Boolean(target?.closest("button"));

  if (key === "Escape" && !isInPopup) {
    // One thing at a time: a tool panel first, then the selection.
    if (isPickingAgain()) {
      escapePickAgain();
    } else if (cancelDeleting()) {
      say("");
    } else if (isExporting()) {
      cancelExport();
    } else if (stopRender()) {
      say("");
    } else if (isImporting()) {
      cancelImport();
    } else if (isInserting()) {
      cancelInsert();
    } else if (isDuplicating()) {
      cancelDuplicate();
    } else if (
      useWindow.getState().draft ||
      !(
        escapeExtrude() ||
        escapeBlend() ||
        escapeShell() ||
        escapeThread() ||
        escapeArray() ||
        escapeMirror() ||
        escapeLoft() ||
        escapeCombine() ||
        escapeHole() ||
        escapeQuick() ||
        escapeJoint() ||
        escapeRigidGroup() ||
        escapePlacing() ||
        escapeSection() ||
        escapeMove() ||
        onEscape()
      )
    ) {
      if (!useWindow.getState().draft) select(null);
      escape();
    }
  }
  const isBesideTool =
    isDeleting() ||
    isExtruding() ||
    isBlending() ||
    isShelling() ||
    isThreading() ||
    isArraying() ||
    isMirroring() ||
    isLofting() ||
    isCombining() ||
    isDrilling() ||
    isQuick() ||
    isJointing() ||
    isGrouping() ||
    isPlacing() ||
    isSectioning() ||
    isPickingAgain();
  // Inside a tool panel, Enter reaches its OK button by itself.
  if (key === "Enter" && !isBusy && !isOnButton) {
    // Or the row that has the focus would be clicked too.
    const isInPanel = isExporting() || isImporting() || isInserting() || isDuplicating();
    if (isBesideTool || isInPanel || useWindow.getState().draft) event.preventDefault();
    if (isDeleting()) finishDeleting();
    else if (isPickingAgain()) finishPickAgain();
    else if (isExporting()) void finishExport();
    else if (isImporting()) finishImport();
    else if (isInserting()) finishInsert();
    else if (isDuplicating()) finishDuplicate();
    else if (useWindow.getState().draft) finishTool();
    else if (isExtruding()) finishExtrude();
    else if (isBlending()) finishBlend();
    else if (isShelling()) finishShell();
    else if (isThreading()) finishThread();
    else if (isArraying()) finishArray();
    else if (isMirroring()) finishMirror();
    else if (isLofting()) finishLoft();
    else if (isCombining()) finishCombine();
    else if (isDrilling()) finishHole();
    else if (isQuick()) finishQuick();
    else if (isJointing()) finishJoint();
    else if (isGrouping()) finishRigidGroup();
    else if (isPlacing()) finishPlacing();
    else if (isSectioning()) finishSection();
    else if (isMoving()) escapeMove();
    else if (isBringing()) finishBringing();
    else if (!onEnter() && editSelected()) event.preventDefault();
    afterEnter();
  }
  // A click on nothing in a tab gives the focus to the whole panel.
  const isInView = !target || target === document.body || target.matches("[role=tabpanel]");
  const canMoveInList = isOnRow ? !isDeleting() : isInView && !isBesideTool;
  if (canMoveInList && !isBusy && !useSketch.getState().open && onListKey(key, isOnRow)) {
    event.preventDefault();
    return;
  }
  const command = byKey.get(key);
  const isLeftToUs = !isInPopup && target?.matches(SLIDER) && key.startsWith("Ctrl+");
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
