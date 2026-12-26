import { create } from "zustand";

import { addVariable, nameProblem, valueProblem } from "./file";

export type PanelName = "tools" | "model" | "variables";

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
  renamingId: string | undefined;
  draft: VariableDraft | undefined;
  /** Says what just happened, or why nothing did. */
  notice: string;
  /** Names what the mouse is over in the view. */
  hovered: string;
  showGrid: boolean;
  showOrigin: boolean;
}

const start: WindowState = {
  open: { tools: true, model: true, variables: false },
  searching: false,
  choosingDocument: false,
  renamingId: undefined,
  draft: undefined,
  notice: "",
  hovered: "",
  showGrid: true,
  showOrigin: true,
};

/** Small windows start with the side panels folded, so there is room for the view. */
export const startingWindow = (width: number): WindowState => ({
  ...start,
  open: { tools: width >= 620, model: width >= 860, variables: false },
});

export const useWindow = create<WindowState>(() => startingWindow(window.innerWidth));
const { getState: get, setState: set } = useWindow;

export const say = (notice: string) => set({ notice });

export const setPanel = (name: PanelName, open: boolean) =>
  set({ open: { ...get().open, [name]: open } });

export const resetPanels = () => set({ open: startingWindow(window.innerWidth).open });

export function startVariable() {
  set({ draft: get().draft ?? { name: "", value: "", note: "" } });
}

export const whyNotFinish = ({ name, value }: VariableDraft) =>
  nameProblem(name) ?? valueProblem(value);

export const cancelTool = () => set({ draft: undefined });

export function finishTool() {
  const { draft } = get();
  if (!draft) return;
  const problem = whyNotFinish(draft);
  if (problem) {
    say(problem);
    return;
  }
  addVariable({ name: draft.name.trim(), value: draft.value.trim(), note: draft.note.trim() });
  set({ draft: undefined, notice: "" });
  setPanel("variables", true);
}

/** Esc keeps what has been done. It only closes a tool panel that is finished or still empty. */
export function escape() {
  const { draft } = get();
  const isEmpty = draft && !draft.name && !draft.value && !draft.note;
  say("");
  if (isEmpty) cancelTool();
  else finishTool();
}
