import { whyNotBesideDeleting } from "@/deleting/state";
import { create } from "zustand";

import { whyNotBesideExtrude } from "@/extrude/state";

import type { Variable } from "@/format";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";

import { toSize, valueProblem } from "./edits";
import { addVariable, deleteDocument, deleteVariable, nameProblem, openFile } from "./file";

export const PANELS = ["tools", "model", "material", "notes", "history", "variables"] as const;
export type PanelName = (typeof PANELS)[number];

/** What has been typed into the New variable panel so far. */
export interface VariableDraft {
  name: string;
  value: string;
  note: string;
}

/** In pixels: how large each panel is when it opens for the first time, and at least. */
export const PANEL_SIZES: Record<PanelName, { usual: number; least: number }> = {
  tools: { usual: 176, least: 150 },
  model: { usual: 250, least: 180 },
  material: { usual: 410, least: 120 },
  notes: { usual: 220, least: 100 },
  history: { usual: 300, least: 120 },
  variables: { usual: 230, least: 120 },
};

/** What a layout is made of. Only panels that someone resized have a size. */
export interface Arrangement {
  /** The ones that someone wants open. In a small window, some of those can still be folded. */
  open: Record<PanelName, boolean>;
  sizes: Partial<Record<PanelName, number>>;
}

interface WindowState extends Arrangement {
  /** The panel that was opened last. If there isn't room for all of them, others fold first. */
  opened: PanelName | undefined;
  /** The ones that are folded for lack of room, though someone wants them open. */
  squeezed: Partial<Record<PanelName, boolean>>;
  searching: boolean;
  choosingDocument: boolean;
  /** Which of the windows about files is showing. */
  fileDialog: "open" | "new" | undefined;
  renamingId: string | undefined;
  /** The combined version whose two sides are showing. */
  comparing: string | undefined;
  draft: VariableDraft | undefined;
  /** Says what just happened, or why nothing did. */
  notice: string;
  /** Names what the mouse is over in the view. */
  hovered: string;
  showGrid: boolean;
  showOrigin: boolean;
}

const start: WindowState = {
  open: {
    tools: true,
    model: true,
    material: false,
    notes: false,
    history: false,
    variables: false,
  },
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
  showOrigin: true,
};

/** Small windows start with the side panels folded, so there is room for the view. */
export const startingWindow = (width: number): WindowState => ({
  ...start,
  open: { ...start.open, tools: width >= 620, model: width >= 860 },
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

export const setPanel = (name: PanelName, open: boolean) =>
  set({ open: { ...get().open, [name]: open }, ...(open && { opened: name }) });

/** They are under the model, in the same column. */
export const showMaterial = () =>
  set({ open: { ...get().open, model: true, material: true }, opened: "material" });

export const showHistory = () =>
  set({ open: { ...get().open, model: true, history: true }, opened: "history" });

export const showNotes = () =>
  set({ open: { ...get().open, model: true, notes: true }, opened: "notes" });

const isShown = (name: PanelName) => get().open[name] && !get().squeezed[name];
export const isMaterialShown = () => isShown("model") && isShown("material");
export const isHistoryShown = () => isShown("model") && isShown("history");

/** Keeps whether there was room for a panel. */
export function noteSqueezed(name: PanelName, isSqueezed: boolean) {
  const { squeezed } = get();
  if (Boolean(squeezed[name]) !== isSqueezed)
    set({ squeezed: { ...squeezed, [name]: isSqueezed } });
}

/** Opens the list of documents, with the name of this one ready to change. */
export function startRename(id: string) {
  setPanel("model", true);
  set({ choosingDocument: true, renamingId: id });
}

export function removeDocument(id: string) {
  const name = openFile()?.documents.find((document) => document.id === id)?.name;
  deleteDocument(id);
  say(`Deleted ${name}. Ctrl+Z brings it back.`);
}

export function startVariable() {
  const problem = whyNotBesideExtrude() ?? whyNotBesideDeleting() ?? whyNotBesideSection();
  if (problem) {
    say(problem);
    return;
  }
  set({ draft: get().draft ?? { name: "", value: "", note: "" } });
}

export const whyNotFinish = ({ name, value }: VariableDraft) =>
  nameProblem(name) ?? valueProblem(value);

/** Whether a tool panel holds something that would be lost. */
export function hasDraft() {
  const { draft } = get();
  return Boolean(draft && (draft.name || draft.value || draft.note));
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
  addVariable({ name: draft.name.trim(), value: toSize(draft.value), note: draft.note.trim() });
  set({ draft: undefined, notice: "" });
  setPanel("variables", true);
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
