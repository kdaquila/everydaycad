import { whyNotBesideDeleting } from "@/deleting/state";
import { create } from "zustand";

import { whyNotBesideBlend } from "@/blend/state";
import { whyNotBesideLoft } from "@/loft/state";
import { whyNotBesideArray } from "@/array/state";
import { whyNotBesideMirror } from "@/mirror/state";
import { whyNotBesideShell } from "@/shell/state";
import { whyNotBesideThread } from "@/thread/state";
import { whyNotBesideCombine } from "@/combining/state";
import { whyNotBesideExtrude } from "@/extrude/state";
import { whyNotBesideHole } from "@/hole/state";
import { whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideJoint } from "@/joint/state";

import type { Variable } from "@/format";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";

import { toSize, valueProblem } from "./edits";
import {
  addVariable,
  deleteDocument,
  deleteVariable,
  nameProblem,
  openFile,
  whenRefused,
} from "./file";
import { planCopies } from "./removing";

/** What a panel can show. Each of these is in exactly one place. */
export const PANELS = ["tools", "outline", "material", "variables", "history", "cameras"] as const;
export type PanelName = (typeof PANELS)[number];

/** Places that show one panel. "under" is in the same column as "right", below it. */
export const SIDES = ["left", "right", "under"] as const;
export type Side = (typeof SIDES)[number];

/** Every place for panels. The one at the bottom has a tab for each of its panels. */
export const PLACES = [...SIDES, "bottom"] as const;
export type Place = (typeof PLACES)[number];

/** What has been typed into the New variable panel so far. */
export interface VariableDraft {
  name: string;
  value: string;
  description: string;
}

/** In pixels: how large each place is when it opens for the first time, and at least. */
export const PLACE_SIZES: Record<Place, { usual: number; least: number }> = {
  left: { usual: 176, least: 150 },
  right: { usual: 250, least: 180 },
  under: { usual: 410, least: 120 },
  bottom: { usual: 230, least: 120 },
};

/** Which panel is where. */
export interface Placing {
  shows: Record<Side, PanelName>;
  /** The panels at the bottom, in order. */
  tabs: PanelName[];
  /** The tab that is in front. */
  front: PanelName;
}

/** What a layout is made of. Only places that someone resized have a size. */
export interface Arrangement extends Placing {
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
  /** Which of the windows about files is showing. */
  fileDialog: "open" | "rename" | "elsewhere" | "save" | "saveAs" | undefined;
  renamingId: string | undefined;
  /** The combined version whose two sides are showing. */
  comparing: string | undefined;
  draft: VariableDraft | undefined;
  /** Says what just happened, or why nothing did. */
  notice: string;
  /** A notice to show letter for letter, with the engine's names as they are. */
  exactNotice?: string;
  /** Names what the mouse is over in the view. */
  hovered: string;
  showGrid: boolean;
  showAxes: boolean;
}

const start: WindowState = {
  shows: { left: "tools", right: "outline", under: "material" },
  tabs: ["variables", "history", "cameras"],
  front: "variables",
  open: { left: true, right: true, under: false, bottom: false },
  sizes: {},
  opened: undefined,
  squeezed: {},
  searching: false,
  choosingDocument: false,
  fileDialog: undefined,
  renamingId: undefined,
  comparing: undefined,
  draft: undefined,
  notice: "",
  hovered: "",
  showGrid: true,
  showAxes: true,
};

/** Small windows start with the side panels folded, so there is room for the view. */
export const startingWindow = (width: number): WindowState => ({
  ...start,
  open: { ...start.open, left: width >= 620, right: width >= 860 },
});

export const useWindow = create<WindowState>(() => startingWindow(window.innerWidth));
const { getState: get, setState: set } = useWindow;

/** What was being typed belongs to the file that was open. */
useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) {
    set({ draft: undefined, renamingId: undefined, comparing: undefined });
  }
});

export const say = (notice: string) => set({ notice });
/** For what has the engine's names in it on purpose, such as one that was copied. */
export const sayExactly = (notice: string) => set({ notice, exactNotice: notice });
whenRefused(say);

export const setPlace = (place: Place, open: boolean) =>
  set({ open: { ...get().open, [place]: open }, ...(open && { opened: place }) });

/** Where a panel is right now. */
export const placeOf = (name: PanelName, { shows } = get()): Place =>
  SIDES.find((side) => shows[side] === name) ?? "bottom";

/** Brings a panel to the front if it is behind another tab. That doesn't unfold anything. */
export function bringToFront(name: PanelName) {
  if (get().tabs.includes(name)) set({ front: name });
}

/** Opens a panel wherever it is. */
export function showPanel(name: PanelName) {
  const place = placeOf(name);
  bringToFront(name);
  if (place === "under") setPlace("right", true); // They are in the same column.
  setPlace(place, true);
}

/** Folds the place that a panel is in. */
export const hidePanel = (name: PanelName) => setPlace(placeOf(name), false);

/** Whether a panel can be seen: its place is open, there is room for it, and it is in front. */
export function isShown(name: PanelName, state: WindowState = get()) {
  const place = placeOf(name, state);
  const isOpen = (each: Place) => state.open[each] && !state.squeezed[each];
  if (place === "under" && !isOpen("right")) return false;
  return isOpen(place) && (place !== "bottom" || state.front === name);
}

/** Shows a panel at a side. What was there goes to where that panel came from, so nothing is lost. */
export function choosePanel(side: Side, name: PanelName) {
  const { shows, tabs, front } = get();
  const old = shows[side];
  const swap = (each: PanelName) => (each === name ? old : each === old ? name : each);
  set({
    shows: { left: swap(shows.left), right: swap(shows.right), under: swap(shows.under) },
    tabs: tabs.map(swap),
    front: swap(front),
  });
  showPanel(name);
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

export function startVariable() {
  const problem =
    whyNotBesideExtrude() ??
    whyNotBesideBlend() ??
    whyNotBesideShell() ??
    whyNotBesideThread() ??
    whyNotBesideArray() ??
    whyNotBesideMirror() ??
    whyNotBesideLoft() ??
    whyNotBesideCombine() ??
    whyNotBesideHole() ??
    whyNotBesideQuick() ??
    whyNotBesideJoint() ??
    whyNotBesideDeleting() ??
    whyNotBesideSection();
  if (problem) {
    say(problem);
    return;
  }
  set({ draft: get().draft ?? { name: "", value: "", description: "" } });
}

export const whyNotFinish = ({ name, value }: VariableDraft) =>
  nameProblem(name) ?? valueProblem(value);

/** Whether a tool panel holds something that would be lost. */
export function hasDraft() {
  const { draft } = get();
  return Boolean(draft && (draft.name || draft.value || draft.description));
}

export const cancelTool = () => set({ draft: undefined });

export function finishTool() {
  const { draft } = get();
  if (!draft) return;
  const problem = whyNotFinish(draft);
  if (problem) {
    say(problem);
    return;
  }
  addVariable({
    name: draft.name.trim(),
    value: toSize(draft.value),
    description: draft.description.trim(),
  });
  set({ draft: undefined, notice: "" });
  showPanel("variables");
}

/** Esc keeps what has been done. It only closes a tool panel that is finished or still empty. */
export function escape() {
  say("");
  if (hasDraft()) finishTool();
  else cancelTool();
}

export function removeVariable(variable: Variable) {
  const count = deleteVariable(variable);
  const uses = count === 1 ? "1 size still uses it" : `${count} sizes still use it`;
  say(`Deleted ${variable.name}${count ? `, but ${uses}` : ""}. Ctrl+Z brings it back.`);
}
