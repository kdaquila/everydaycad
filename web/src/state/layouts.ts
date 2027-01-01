import { create } from "zustand";

import { isObject, read, write } from "./kept";
import {
  type Arrangement,
  PANELS,
  type PanelName,
  type Place,
  PLACE_SIZES,
  PLACES,
  type Placing,
  say,
  SIDES,
  startingWindow,
  useWindow,
  withTab,
} from "./window";

/**
 * Layouts are ways to arrange the panels. They belong to the person and the computer, so the
 * browser keeps them. Nothing about them is ever in a file.
 */
export interface Layout extends Arrangement {
  name: string;
}

/** The layout that is always there, and always the same. */
export const MODEL = "Model";

/** Two keys, so that a window that only folds a panel never touches the saved layouts. */
export const SAVED = "everydaycad.layouts";
export const LAST = "everydaycad.arrangement";

interface LayoutsState {
  saved: Layout[];
  /** The name of the layout that was picked last. */
  picked: string;
  /** Goes up when a layout is picked, as the panels then have to take its sizes. */
  timesPicked: number;
  /** The one that was deleted last, to bring back. */
  deleted: Layout | undefined;
  /** What the window that asks for a name is for. */
  naming: "save" | "rename" | undefined;
}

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

/** The Material panel was at the right, where it was mostly in the way. A tab at the bottom took its place. */
const renamed = (name: unknown) => (name === "material" ? "materials" : name);

/** Puts every panel in exactly one place, whatever was kept. */
function placingFrom(kept: Record<string, unknown>): Placing {
  const usual = startingWindow(Infinity);
  const keptShows = isObject(kept.shows) ? { ...kept.shows } : {};
  if (keptShows.under === "material") delete keptShows.under;
  const keptTabs: unknown[] = Array.isArray(kept.tabs) ? kept.tabs.map(renamed) : [];
  let left: PanelName[] = [...PANELS];
  const take = (wanted: unknown) => {
    const found = left.find((name) => name === wanted);
    left = left.filter((name) => name !== found);
    return found;
  };
  const [keptLeft, keptRight, under] = SIDES.map((side) => take(renamed(keptShows[side])));
  const shows = {
    left: keptLeft ?? take(usual.shows.left) ?? left.shift()!,
    right: keptRight ?? take(usual.shows.right) ?? left.shift()!,
    ...(under && { under }),
  };
  let tabs = keptTabs.flatMap((name) => take(name) ?? []);
  // One that is newer than what was kept comes before those that it is usually before.
  for (const name of [...usual.tabs, ...PANELS]) {
    if (take(name)) tabs = withTab(tabs, name);
  }
  return { shows, tabs, front: tabs.find((name) => name === renamed(kept.front)) ?? tabs[0]! };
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

const isSameName = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();
const isCalled = (name: string) => (layout: Layout) => isSameName(layout.name, name);

function layoutsFrom(kept: unknown): Layout[] {
  const layouts: Layout[] = [];
  for (const each of Array.isArray(kept) ? kept : []) {
    if (!isObject(each) || typeof each.name !== "string") continue;
    const name = each.name.trim();
    if (!name || isSameName(name, MODEL) || layouts.some(isCalled(name))) continue;
    layouts.push({ name, ...arrangementFrom(each) });
  }
  return layouts;
}

export const useLayouts = create<LayoutsState>(() => ({
  saved: [],
  picked: MODEL,
  timesPicked: 0,
  deleted: undefined,
  naming: undefined,
}));
const { getState: get, setState: set } = useLayouts;

const only = ({ shows, tabs, front, open, sizes }: Arrangement): Arrangement => ({
  shows,
  tabs,
  front,
  open,
  sizes,
});
const arrangement = () => only(useWindow.getState());
const modelLayout = (): Layout => ({ name: MODEL, ...only(startingWindow(window.innerWidth)) });

/** The layout that was picked last. Another window of the app may have deleted it since. */
export const pickedLayout = ({ saved, picked } = get()) =>
  saved.find(isCalled(picked)) ?? modelLayout();

const sizeOf = (place: Place, { sizes }: Arrangement) => sizes[place] ?? PLACE_SIZES[place].usual;

/** Whether the panels are no longer the way the layout has them. What is folded can't be seen. */
export function isChanged(now: Arrangement, layout: Arrangement) {
  return (
    SIDES.some((side) => now.shows[side] !== layout.shows[side]) ||
    now.tabs.join() !== layout.tabs.join() ||
    (now.open.bottom && now.front !== layout.front) ||
    PLACES.some(
      (place) =>
        now.open[place] !== layout.open[place] ||
        (now.open[place] && Math.abs(sizeOf(place, now) - sizeOf(place, layout)) > 1),
    )
  );
}

/** Keeps how the panels are now for the next start. An untouched Model depends on the window then. */
function keepArrangement() {
  const now = arrangement();
  const { name } = pickedLayout();
  const model = modelLayout();
  // Folded tabs can still be read, so the one in front counts here.
  const isUntouched = name === MODEL && now.front === model.front && !isChanged(now, model);
  write(LAST, isUntouched ? null : { picked: name, ...now });
}

/** Whether the browser took the layouts the last time. If not, only this page has them all. */
let isKept = true;

/** Puts the panels the way they were left. */
export function restoreLayouts() {
  isKept = true;
  const last = read(LAST);
  const isLeft = isObject(last);
  useWindow.setState(isLeft ? arrangementFrom(last) : only(modelLayout()));
  set({
    saved: layoutsFrom(read(SAVED)),
    picked: isLeft && typeof last.picked === "string" ? last.picked : MODEL,
    timesPicked: get().timesPicked + 1,
    deleted: undefined,
    naming: undefined,
  });
}
restoreLayouts();

useWindow.subscribe((now, before) => {
  const parts = ["shows", "tabs", "front", "open", "sizes"] as const;
  if (parts.some((part) => now[part] !== before[part])) keepArrangement();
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

// Layouts that were saved in another window of the app show up here too.
window.addEventListener("storage", ({ key }) => {
  if (key === SAVED && isKept) set({ saved: layoutsFrom(read(SAVED)) });
});

/** Starts from what is kept, as another window may have changed that. */
function changeSaved(change: (saved: Layout[]) => Layout[], otherwise: string) {
  const saved = change(isKept ? layoutsFrom(read(SAVED)) : get().saved);
  set({ saved });
  isKept = write(SAVED, saved);
  if (!isKept) say(`The browser didn't keep that. ${otherwise} when you close the page.`);
  return isKept;
}

function pick(name: string) {
  set({ picked: name });
  keepArrangement();
}

export function showLayout(name: string) {
  const layout = get().saved.find(isCalled(name)) ?? modelLayout();
  set({ picked: layout.name, timesPicked: get().timesPicked + 1 });
  useWindow.setState(only(layout));
}

export const startNaming = (naming: "save" | "rename") => set({ naming });
export const stopNaming = () => set({ naming: undefined });

/** The old name is for a layout that gets another one. */
export function layoutNameProblem(typed: string, old?: string) {
  const name = typed.trim();
  const { saved } = get();
  if (!name) return "Type a name.";
  if (isSameName(name, MODEL)) return "Model is always there. Use another name.";
  if (old && isSameName(name, old)) return undefined;
  return saved.some(isCalled(name)) ? `There's already a layout called ${name}.` : undefined;
}

export function saveLayout(typed: string) {
  const name = typed.trim();
  const wasKept = changeSaved(
    (saved) => [...saved.filter((each) => !isCalled(name)(each)), { name, ...arrangement() }],
    "This layout is gone",
  );
  pick(name);
  if (wasKept) say(`Saved ${name}. Pick it from the layouts at the top right.`);
}

export function renameLayout(old: string, typed: string) {
  const name = typed.trim();
  changeSaved(
    (saved) => saved.map((each) => (isCalled(old)(each) ? { ...each, name } : each)),
    "It gets its old name back",
  );
  if (!get().saved.some(isCalled(name))) {
    say(`${old} was deleted in another window.`);
    return;
  }
  pick(name);
}

export function updateLayout() {
  const { name } = pickedLayout();
  const wasKept = changeSaved(
    (saved) => saved.map((each) => (isCalled(name)(each) ? { name, ...arrangement() } : each)),
    "It goes back to how it was",
  );
  if (wasKept) say(`${name} is now the way the panels are.`);
}

/** The panels stay as they are. */
export function deleteLayout() {
  const deleted = pickedLayout();
  const wasKept = changeSaved(
    (saved) => saved.filter((each) => !isCalled(deleted.name)(each)),
    "It comes back",
  );
  set({ deleted });
  pick(MODEL);
  if (wasKept) say(`Deleted ${deleted.name}. The list of layouts can bring it back.`);
}

export function bringBackLayout() {
  const { deleted } = get();
  if (!deleted) return;
  changeSaved(
    (saved) => (saved.some(isCalled(deleted.name)) ? saved : [...saved, deleted]),
    "It is gone again",
  );
  set({ deleted: undefined });
  showLayout(deleted.name);
}

/** Unless its name was used again since. */
export const canBringBack = ({ saved, deleted }: LayoutsState) =>
  Boolean(deleted && !saved.some(isCalled(deleted.name)));

export const whyNotChangeLayout = () =>
  pickedLayout().name === MODEL
    ? "Model always stays the same. Save a layout of your own first."
    : undefined;
