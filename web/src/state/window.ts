import { create } from "zustand";

import type { Variable } from "@/format";
import { useServer } from "@/server/store";

import { deleteDocument, deleteVariable, openFile, whenRefused } from "./file";
import { planCopies } from "./removing";

/** The panel at each side. "under" is in the same column as "right", below it. */
export const SIDES = { left: "tools", right: "outline", under: "material" } as const;
export type Side = keyof typeof SIDES;

/** The panels at the bottom, in the order of their tabs. */
export const TABS = ["steps", "variables", "history", "cameras"] as const;
export type TabName = (typeof TABS)[number];

/** Each panel has one place, and is always there. */
export type PanelName = (typeof SIDES)[Side] | TabName;

export const PLACES = ["left", "right", "under", "bottom"] as const;
export type Place = (typeof PLACES)[number];

/** In pixels: how large each place is when it opens for the first time, and at least. */
export const PLACE_SIZES: Record<Place, { usual: number; least: number }> = {
  left: { usual: 176, least: 150 },
  right: { usual: 250, least: 180 },
  under: { usual: 410, least: 120 },
  bottom: { usual: 190, least: 120 },
};

/** How the panels are arranged. Only places that someone resized have a size. */
export interface Arrangement {
  /** The tab that is in front. */
  front: TabName;
  /** The ones that someone wants open. In a small window, some of those can still be folded. */
  open: Record<Place, boolean>;
  sizes: Partial<Record<Place, number>>;
}

interface WindowState extends Arrangement {
  /** The place that was opened last. If there isn't room for all of them, others fold first. */
  opened: Place | undefined;
  /** The ones that are folded for lack of room, though someone wants them open. */
  squeezed: Partial<Record<Place, boolean>>;
  searching: boolean;
  choosingDocument: boolean;
  showsSettings: boolean;
  /** Which of the windows about files is showing. */
  fileDialog: "open" | "rename" | "elsewhere" | "save" | "saveAs" | undefined;
  renamingId: string | undefined;
  /** The combined version whose two sides are showing. */
  comparing: string | undefined;
  /** Says what just happened, or why nothing did. */
  notice: string;
  /** A notice to show letter for letter, with the engine's names as they are. */
  exactNotice?: string;
  /** Names what the mouse is over in the view. */
  hovered: string;
  showGrid: boolean;
}

const start: WindowState = {
  front: "steps",
  open: { left: true, right: true, under: false, bottom: true },
  sizes: {},
  opened: undefined,
  squeezed: {},
  searching: false,
  choosingDocument: false,
  showsSettings: false,
  fileDialog: undefined,
  renamingId: undefined,
  comparing: undefined,
  notice: "",
  hovered: "",
  showGrid: true,
};

/** Small windows start with the side panels folded, so there is room for the view. */
export const startingWindow = (width: number): WindowState => ({
  ...start,
  open: { ...start.open, left: width >= 620, right: width >= 860, bottom: width >= 620 },
});

export const useWindow = create<WindowState>(() => startingWindow(window.innerWidth));
const { getState: get, setState: set } = useWindow;

/** What was being typed belongs to the file that was open. */
useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) {
    set({ renamingId: undefined, comparing: undefined });
  }
});

export const say = (notice: string) => set({ notice });
/** For what has the engine's names in it on purpose, such as one that was copied. */
export const sayExactly = (notice: string) => set({ notice, exactNotice: notice });
whenRefused(say);

export const setPlace = (place: Place, open: boolean) =>
  set({ open: { ...get().open, [place]: open }, ...(open && { opened: place }) });

const placeOf = (name: PanelName): Place =>
  PLACES.find((place) => place !== "bottom" && SIDES[place] === name) ?? "bottom";

/** Brings a tab to the front. That doesn't unfold anything. */
export const bringToFront = (front: TabName) => set({ front });

/** Opens a panel, and brings it to the front if it is behind another tab. */
export function showPanel(name: PanelName) {
  const place = placeOf(name);
  const tab = TABS.find((each) => each === name);
  if (tab) bringToFront(tab);
  if (place === "under") setPlace("right", true); // They are in the same column.
  setPlace(place, true);
}

/** Folds the place that a panel is in. */
export const hidePanel = (name: PanelName) => setPlace(placeOf(name), false);

/** Whether a panel can be seen: its place is open, there is room for it, and it is in front. */
export function isShown(name: PanelName, state: WindowState = get()) {
  const place = placeOf(name);
  const isOpen = (each: Place) => state.open[each] && !state.squeezed[each];
  if (place === "under" && !isOpen("right")) return false;
  return isOpen(place) && (place !== "bottom" || state.front === name);
}

/** Keeps whether there was room for a place. */
export function noteSqueezed(place: Place, isSqueezed: boolean) {
  const { squeezed } = get();
  if (Boolean(squeezed[place]) !== isSqueezed)
    set({ squeezed: { ...squeezed, [place]: isSqueezed } });
}

/** Opens the list of documents, with the name of this one ready to change. */
export function startRename(id: string) {
  showPanel("outline");
  set({ choosingDocument: true, renamingId: id });
}

export function removeDocument(id: string) {
  const file = openFile();
  const document = file?.documents.find((each) => each.id === id);
  if (!file || !document) return;
  const copies = planCopies(
    file,
    document.parts.map((part) => part.id),
  ).filter(({ documentId }) => documentId !== id);
  const homes = copies.map(
    ({ documentId }) => file.documents.find((each) => each.id === documentId)?.name,
  );
  deleteDocument(id);
  const lost = homes.length ? ` Parts in ${homes.join(" and ")} were copies of its parts.` : "";
  say(`Deleted ${document.name}.${lost} Ctrl+Z brings it back.`);
}

export function removeVariable(variable: Variable) {
  const count = deleteVariable(variable);
  const uses = count === 1 ? "1 size still uses it" : `${count} sizes still use it`;
  say(`Deleted ${variable.name}${count ? `, but ${uses}` : ""}. Ctrl+Z brings it back.`);
}
