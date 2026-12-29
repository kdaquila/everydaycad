import { useEffect } from "react";

import { cancelCustomizing, putBack, useCustomizing } from "./state";

/** Another menu or window that is open has Esc for itself. */
const isElsewhere = (target: EventTarget | null) => {
  const popup = target instanceof Element && target.closest("[role=menu], [role=dialog]");
  return Boolean(popup && !popup.querySelector("[data-customizing]"));
};

/** Esc first puts back the tool that is held, and then cancels, wherever the focus is. */
export function useEscape() {
  const isCustomizing = useCustomizing((state) => state.section !== undefined);
  useEffect(() => {
    if (!isCustomizing) return undefined;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || isElsewhere(event.target)) return;
      // Or it would end the current tool as well.
      event.preventDefault();
      event.stopPropagation();
      if (useCustomizing.getState().held) putBack();
      else cancelCustomizing(true);
    }
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [isCustomizing]);
}
