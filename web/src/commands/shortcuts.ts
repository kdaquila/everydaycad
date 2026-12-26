import { select } from "@/model/selection";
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
const POPUPS = "[role=menu], [role=dialog]";

/** After a mouse click on a button the view gets the keyboard back, so Space won't press it again. */
export function onClick(event: MouseEvent) {
  const button = document.activeElement?.closest<HTMLElement>("button:not([aria-haspopup])");
  if (event.detail > 0) button?.blur();
}

/** A message lasts until the next thing you do. */
export const onAction = () => say("");

export function onKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented) return;
  const key = keyOf(event);
  const target = event.target instanceof Element ? event.target : null;
  const isInPopup = Boolean(target?.closest(POPUPS));
  const isBusy = isInPopup || Boolean(target?.closest(FIELDS));

  const isOnButton = Boolean(target?.closest("button"));

  if (key === "Escape" && !isInPopup) {
    // One thing at a time: a tool panel first, then the selection.
    if (!useWindow.getState().draft) select(null);
    escape();
  }
  // Inside a tool panel, Enter reaches its OK button by itself.
  if (key === "Enter" && !isBusy && !isOnButton) finishTool();
  const command = byKey.get(key);
  // Ctrl+S is ours even while typing, or the browser would offer to save the page.
  if (!command || (isBusy && command.id !== "save")) return;
  // Space presses the button that has the focus.
  if (key === "Space" && isOnButton) return;
  event.preventDefault();
  runCommand(command);
}
