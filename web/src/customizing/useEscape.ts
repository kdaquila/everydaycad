import { useEffect } from "react";

import { isShown } from "@/state/window";

import { cancelCustomizing, putBack, useCustomizing } from "./state";

/** Another menu or window that is open has Esc for itself. */
const isElsewhere = (target: EventTarget | null) => {
  const popup = target instanceof Element && target.closest("[role=menu], [role=dialog]");
  return Boolean(popup && !popup.querySelector("[data-customizing]"));
};

/**
 * Esc first puts back the tool that is held, and then cancels, wherever the focus is. Not while the
 * panel is folded, as nobody would see what they lose.
 */
export function useEscape() {
  const isCustomizing = useCustomizing((state) => state.section !== undefined);
  useEffect(() => {
    if (!isCustomizing) return undefined;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || isElsewhere(event.target)) return;
      if (!isShown("tools")) return;
      // One thing at a time, or it would end the current tool or fold the news as well.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (useCustomizing.getState().held) putBack();
      else cancelCustomizing(true);
    }
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [isCustomizing]);
}
