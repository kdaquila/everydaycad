import { useEffect } from "react";
import { flushSync } from "react-dom";

import { isShown } from "@/state/window";

import { focusTool } from "./drag";
import { closeCustomizing, putBack, useCustomizing } from "./state";

/** Another menu or window that is open has Esc for itself. */
const isElsewhere = (target: EventTarget | null) => {
  const popup = target instanceof Element && target.closest("[role=menu], [role=dialog]");
  return Boolean(popup && !popup.querySelector("[data-customizing]"));
};

/**
 * Esc first puts back the tool that is held, and then closes the box, wherever the focus is. Not while the
 * panel is folded, as nobody would see what that does.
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
      const { held } = useCustomizing.getState();
      if (!held) {
        closeCustomizing(true);
        return;
      }
      flushSync(putBack);
      if (held.by === "keys") focusTool(held.tool); // It can be another button by now.
    }
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [isCustomizing]);
}
