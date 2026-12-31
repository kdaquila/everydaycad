/*
 * What the mouse does in the view, with and without a middle button, as in Blender. This is the only
 * place that says which button and which keys do what.
 */

type Press = Pick<PointerEvent, "button" | "altKey" | "shiftKey"> & { pointerType?: string };

/**
 * What a drag does that starts with this press: "select" draws a box, unless it is on something that
 * can be dragged or a tool wants it.
 */
export function dragOf({ button, altKey, shiftKey, pointerType }: Press) {
  if (button === 2) return "slide";
  if (button === 1 || (button === 0 && altKey)) return shiftKey ? "slide" : "turn";
  if (button !== 0) return undefined;
  // A finger has no other buttons or keys.
  return pointerType === "touch" ? "turn" : "select";
}

/** Whether a press is for tools and for what can be dragged. With Alt it moves the view. */
export const isForTools = ({ button, altKey }: Press) => button === 0 && !altKey;

/** Whether a drag that starts with this press moves the view, unless something else takes it. */
export const isForView = (press: Press) => ["turn", "slide"].includes(dragOf(press) ?? "");
