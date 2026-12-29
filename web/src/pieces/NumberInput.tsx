import { type ComponentProps, useRef } from "react";

import { Input } from "@/components/ui/input";

type Props = ComponentProps<typeof Input>;

/**
 * What makes the first click into a field select all of it, to type over. The next click places the
 * cursor. A field counts as in use once it is clicked or typed in, until the keyboard leaves it.
 */
export function useClickSelects({
  onMouseDown,
  onClick,
  onKeyDown,
  onBlur,
}: Pick<ComponentProps<"input">, "onMouseDown" | "onClick" | "onKeyDown" | "onBlur">) {
  const isInUse = useRef(false);
  return {
    onMouseDown(event) {
      onMouseDown?.(event);
      if (isInUse.current || event.button !== 0) return;
      // Chrome drops a selection that is pressed on, such as that of a new panel, but only after the
      // click. Without one here, a click and a drag go the same way as in any other field.
      // It also brings the old one back when a field gets the keyboard, so that has to come first.
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setSelectionRange(0, 0);
    },
    onClick(event) {
      onClick?.(event);
      const field = event.currentTarget;
      // Dragging has selected a part already.
      if (!isInUse.current && field.selectionStart === field.selectionEnd) field.select();
      isInUse.current = true;
    },
    onKeyDown(event) {
      isInUse.current = true;
      onKeyDown?.(event);
    },
    onBlur(event) {
      // Another window in front isn't leaving it.
      if (document.activeElement !== event.currentTarget) isInUse.current = false;
      onBlur?.(event);
    },
  } satisfies ComponentProps<"input">;
}

/** The bare input for a size, for where `NumberField` with its label doesn't fit. */
export function NumberInput(props: Props) {
  return <Input {...props} {...useClickSelects(props)} />;
}
