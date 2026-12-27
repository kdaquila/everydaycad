import { whyNotBesideDeleting } from "@/deleting/state";
import { create } from "zustand";

import { whyNotBesideExtrude } from "@/extrude/state";

import type { Variable } from "@/format";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";

import { toSize, valueProblem } from "./edits";
import { addVariable, deleteDocument, deleteVariable, nameProblem, openFile } from "./file";

export type PanelName = "tools" | "model" | "material" | "notes" | "history" | "variables";

/** What has been typed into the New variable panel so far. */
export interface VariableDraft {
  name: string;
  value: string;
  note: string;
}

interface WindowState {
  open: Record<PanelName, boolean>;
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
  set({ open: { ...get().open, [name]: open } });

export const resetPanels = () => set({ open: startingWindow(window.innerWidth).open });

/** They are under the model, in the same column. */
export const showMaterial = () => set({ open: { ...get().open, model: true, material: true } });

export const showHistory = () => set({ open: { ...get().open, model: true, history: true } });

export const showNotes = () => set({ open: { ...get().open, model: true, notes: true } });

export const isMaterialShown = () => get().open.model && get().open.material;
export const isHistoryShown = () => get().open.model && get().open.history;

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
