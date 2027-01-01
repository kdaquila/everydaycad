import { isObject, read, write } from "./kept";
import {
  type Arrangement,
  PANELS,
  type PanelName,
  type Place,
  PLACE_SIZES,
  PLACES,
  type Placing,
  SIDES,
  startingWindow,
  useWindow,
} from "./window";

/**
 * How the panels are arranged belongs to the person and the computer, so the browser keeps it.
 * Nothing about it is ever in a file.
 */
export const KEPT = "everydaycad.arrangement";

const LARGEST = 10_000;

/** The panels that each had a place of their own at first, by the place that they are in now. */
const BEFORE = { left: "tools", right: "model", under: "material", bottom: "variables" } as const;

const byPlace = (old: Record<string, unknown>) =>
  Object.fromEntries(PLACES.map((place) => [place, old[BEFORE[place]]]));

/** Reads what was kept before panels could change places, when each had its own size. */
function fromBefore(kept: Record<string, unknown>) {
  const wasOpen = isObject(kept.open) ? kept.open : {};
  const sizes = isObject(kept.sizes) ? kept.sizes : {};
  // History was in the column on the right, so that had to be open to see them.
  const isColumnOpen = wasOpen.model !== false;
  const front = (["variables", "history"] as const).find(
    (name) => wasOpen[name] === true && (name === "variables" || isColumnOpen),
  );
  // If it doesn't say, the place is as it usually is.
  const isSaid = [wasOpen.variables, wasOpen.history].some((each) => typeof each === "boolean");
  return {
    open: { ...byPlace(wasOpen), bottom: isSaid ? front !== undefined : undefined },
    sizes: byPlace(sizes),
    front,
  };
}

/** Puts every panel in exactly one place, whatever was kept. */
function placingFrom(kept: Record<string, unknown>): Placing {
  const usual = startingWindow(Infinity);
  const keptShows = isObject(kept.shows) ? kept.shows : {};
  const keptTabs: unknown[] = Array.isArray(kept.tabs) ? kept.tabs : [];
  let left: PanelName[] = [...PANELS];
  const take = (wanted: unknown) => {
    const found = left.find((name) => name === wanted);
    left = left.filter((name) => name !== found);
    return found;
  };
  const kepts = SIDES.map((side) => [side, take(keptShows[side])] as const);
  const shows = { ...usual.shows };
  for (const [side, found] of kepts)
    shows[side] = found ?? take(usual.shows[side]) ?? left.shift()!;
  const tabs = [...keptTabs].flatMap((name) => take(name) ?? []);
  // One that is newer than what was kept comes before those that it is usually before.
  for (const name of [...usual.tabs, ...PANELS]) {
    const found = take(name);
    if (!found) continue;
    const later = usual.tabs.slice(usual.tabs.indexOf(found) + 1);
    const at = usual.tabs.includes(found) ? tabs.findIndex((each) => later.includes(each)) : -1;
    tabs.splice(at < 0 ? tabs.length : at, 0, found);
  }
  return { shows, tabs, front: tabs.find((name) => name === kept.front) ?? tabs[0]! };
}

/** Uses what it can of what was kept, which may be damaged or from another version. */
function arrangementFrom(anything: Record<string, unknown>): Arrangement {
  const kept = isObject(anything.shows) ? anything : fromBefore(anything);
  const open = { ...startingWindow(Infinity).open };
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
  return { ...placingFrom(kept), open, sizes };
}

const only = ({ shows, tabs, front, open, sizes }: Arrangement): Arrangement => ({
  shows,
  tabs,
  front,
  open,
  sizes,
});
const startingArrangement = () => only(startingWindow(window.innerWidth));

const sizeOf = (place: Place, { sizes }: Arrangement) => sizes[place] ?? PLACE_SIZES[place].usual;

/** Whether the panels are the way they are at first. */
function isUntouched(now: Arrangement) {
  const first = startingArrangement();
  return (
    SIDES.every((side) => now.shows[side] === first.shows[side]) &&
    now.tabs.join() === first.tabs.join() &&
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
  const parts = ["shows", "tabs", "front", "open", "sizes"] as const;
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
