import { isObject, read, write } from "./kept";
import {
  type Arrangement,
  type Place,
  PLACE_SIZES,
  PLACES,
  startingWindow,
  TABS,
  useWindow,
} from "./window";

/**
 * How the panels are arranged belongs to the person and the computer, so the browser keeps it.
 * Nothing about it is ever in a file.
 */
export const KEPT = "everydaycad.arrangement";

const LARGEST = 10_000;

/** Uses what it can of what was kept, which may be damaged or from another version. */
function arrangementFrom(kept: Record<string, unknown>): Arrangement {
  const usual = startingWindow(window.innerWidth);
  const open = { ...usual.open };
  const sizes: Arrangement["sizes"] = {};
  const keptOpen = isObject(kept.open) ? kept.open : {};
  const keptSizes = isObject(kept.sizes) ? kept.sizes : {};
  for (const place of PLACES) {
    const isOpen = keptOpen[place];
    if (typeof isOpen === "boolean") open[place] = isOpen;
    const size = keptSizes[place];
    if (typeof size === "number" && size >= PLACE_SIZES[place].least && size <= LARGEST)
      sizes[place] = size;
  }
  return { front: TABS.find((name) => name === kept.front) ?? usual.front, open, sizes };
}

const only = ({ front, open, sizes }: Arrangement): Arrangement => ({ front, open, sizes });
const startingArrangement = () => only(startingWindow(window.innerWidth));

const sizeOf = (place: Place, { sizes }: Arrangement) => sizes[place] ?? PLACE_SIZES[place].usual;

/** Whether the panels are the way they are at first. */
function isUntouched(now: Arrangement) {
  const first = startingArrangement();
  return (
    now.front === first.front &&
    PLACES.every(
      (place) =>
        now.open[place] === first.open[place] &&
        Math.abs(sizeOf(place, now) - sizeOf(place, first)) <= 1,
    )
  );
}

/** Puts the panels the way they were left. */
export function restorePanels() {
  const kept = read(KEPT);
  useWindow.setState(isObject(kept) ? arrangementFrom(kept) : startingArrangement());
}
restorePanels();

/** Puts all panels back to how they are at first. */
export const resetPanels = () =>
  useWindow.setState({ ...startingArrangement(), opened: undefined });

useWindow.subscribe((now, before) => {
  const parts = ["front", "open", "sizes"] as const;
  if (parts.every((part) => now[part] === before[part])) return;
  // Untouched ones aren't kept, so that they follow the size of the window at the next start.
  write(KEPT, isUntouched(now) ? null : only(now));
});

/** For after someone dragged the edge of a panel. That can fold and open panels too. */
export const keepDragged = (dragged: {
  open: Partial<Arrangement["open"]>;
  sizes: Arrangement["sizes"];
}) =>
  useWindow.setState((now) => ({
    open: { ...now.open, ...dragged.open },
    sizes: { ...now.sizes, ...dragged.sizes },
  }));
