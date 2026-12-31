/*
 * When a change is finished. What is typed is, after a short pause, or when the field is left. What is
 * dragged is once the mouse lets go. Everything else is right away.
 */

/** How long after the last key something counts as typed, in milliseconds. */
export const PAUSE = 500;

let typedAt = -Infinity;
let isPressed = false;
const waiting = new Set<() => void>();

/** Calls this whenever something was finished that could have been waited for. */
export const whenFinished = (action: () => void) => waiting.add(action);

const tell = () => {
  for (const action of waiting) action();
};

/** For every key that changes a field in a panel, before the panel hears of it. */
export const noteTyping = () => {
  typedAt = Date.now();
};

/** After Enter, or when a field is left. */
export function finishTyping() {
  typedAt = -Infinity;
  tell();
}

/** What was typed in another panel says nothing about this one. */
export const forgetTyping = () => {
  typedAt = -Infinity;
};

/** How long what is typed still has to wait. */
export const typingLeft = () => Math.max(0, typedAt + PAUSE - Date.now());

/** Whether the mouse is down, so that something could be dragged. */
export const isHeld = () => isPressed;

function letGo() {
  if (!isPressed) return;
  // Whatever is dragged hears of it first.
  setTimeout(() => {
    isPressed = false;
    tell();
  });
}
window.addEventListener("pointerdown", () => (isPressed = true), { capture: true });
for (const kind of ["pointerup", "pointercancel"])
  window.addEventListener(kind, letGo, { capture: true });
window.addEventListener("blur", letGo); // Of the window. That of a field doesn't bubble up to here.
