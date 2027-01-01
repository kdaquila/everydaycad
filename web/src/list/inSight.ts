import { useEffect } from "react";

import type { ListName } from "./state";

const rowsOf = (list: ListName, which: string) => [
  ...document.querySelectorAll<HTMLElement>(`[data-list=${list}] ${which}`),
];

/** Calls `run` when what scrolls a list gets another size, or goes to another place. */
export function whenItChanges(scroller: Element, run: () => void) {
  const box = scroller.closest("[data-panel-box]");
  const watcher = new ResizeObserver(run);
  watcher.observe(scroller);
  box?.addEventListener("moved", run);
  return () => {
    watcher.disconnect();
    box?.removeEventListener("moved", run);
  };
}

/** The row that is selected stays in sight when its panel gets another size, or goes to another place. */
export function useStaysInSight(list: ListName, at: string | undefined) {
  useEffect(() => {
    const box = rowsOf(list, "[data-row]")[0]?.closest(".overflow-auto");
    if (at === undefined || !box) return undefined;
    return whenItChanges(box, () => {
      // Only the row that Tab goes to has no tabindex, and that is the selected one.
      const [row] = rowsOf(list, "[data-row]:not([tabindex])");
      row?.closest("[data-whole]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }, [list, at]);
}

/** Scrolls to the first row that stands out for what is selected, unless one of them is in sight already. */
export function showRelated(list: ListName, box: HTMLElement) {
  const lit = rowsOf(list, "[data-related]");
  const around = box.getBoundingClientRect();
  const isInSight = lit.some((row) => {
    const { left, right, top, bottom } = row.getBoundingClientRect();
    return (
      left >= around.left && right <= around.right && top >= around.top && bottom <= around.bottom
    );
  });
  if (!isInSight) lit[0]?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
