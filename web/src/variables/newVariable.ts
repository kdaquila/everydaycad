import { create } from "zustand";

import { addPanel, mustWait } from "@/saving/panels";
import { typingLeft, whenFinished } from "@/saving/typing";
import { useServer } from "@/server/store";
import { toSize, valueProblem } from "@/state/edits";
import * as files from "@/state/file";
import { say, showPanel } from "@/state/window";

/*
 * Making a variable. It is there as soon as it has a name and a value, and then the panel goes on
 * changing it. It can be open beside a sketch, as that is where most sizes get a name.
 */

interface Draft {
  name: string;
  value: string;
  description: string;
  /** What it is called in the file, once it is there. */
  made?: string;
  /** Whether something was typed that isn't saved yet. */
  isTouched: boolean;
}

export const useNewVariable = create<{ draft?: Draft }>(() => ({}));
const { getState: get, setState: set } = useNewVariable;

const isOpen = () => get().draft !== undefined;
const variableNow = (name = get().draft?.made) =>
  files.openFile()?.variables.find((variable) => variable.name === name);

export function startVariable() {
  if (isOpen() || mustWait(startVariable, true)) return;
  set({ draft: { name: "", value: "", description: "", isTouched: false } });
}

export function type(typed: Partial<Pick<Draft, "name" | "value" | "description">>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...typed, isTouched: true } });
}

export const nameProblemIn = ({ name }: Draft) => files.nameProblem(name, variableNow());
export const whyNotMade = (draft: Draft) => nameProblemIn(draft) ?? valueProblem(draft.value);

let isSaving = false;
function save() {
  const { draft } = get();
  if (!draft?.isTouched || isSaving || whyNotMade(draft)) return;
  const [name, description] = [draft.name.trim(), draft.description.trim()];
  const next = { name, value: toSize(draft.value), description };
  const variable = variableNow();
  isSaving = true;
  if (variable) files.changeVariable(variable, next);
  else files.addVariable(next);
  isSaving = false;
  if (!variableNow(name)) return; // It was refused.
  set({ draft: { ...draft, made: name, isTouched: false } });
  if (!variable) showPanel("variables");
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** What is typed waits for a short pause, like in other panels. */
function check() {
  clearTimeout(timer);
  const left = typingLeft();
  if (left) timer = setTimeout(check, left);
  else save();
}
useNewVariable.subscribe(check);
whenFinished(check);
files.finishFirst(save);

/** Closes the panel. All that was done stays. */
export function closeVariable() {
  save();
  const { draft } = get();
  const lost = draft?.made !== undefined && draft.isTouched ? whyNotMade(draft) : undefined;
  set({ draft: undefined });
  if (lost) say(`The last change wasn't kept. ${lost}`);
}

addPanel({
  isOpen,
  close: closeVariable,
  enter() {
    const { draft } = get();
    const problem = draft && whyNotMade(draft);
    if (problem) say(problem);
    else closeVariable();
  },
});

/** Undo or someone else can change it, or take it away. */
useServer.subscribe((now, was) => {
  const { draft } = get();
  if (!draft || now.file === was.file || isSaving) return;
  if (now.name !== was.name) {
    set({ draft: undefined });
    return;
  }
  if (draft.made === undefined) return;
  // Undo can bring back the name that it had before.
  const at = was.file?.variables.findIndex(({ name }) => name === draft.made) ?? -1;
  const isRenamed = now.file?.variables.length === was.file?.variables.length;
  const variable = variableNow() ?? (isRenamed ? now.file?.variables[at] : undefined);
  if (!variable) {
    set({ draft: undefined });
    return;
  }
  if (draft.isTouched && !files.isGoingBack()) return;
  const { name, value, description = "" } = variable;
  set({ draft: { name, value: String(value), description, made: name, isTouched: false } });
});
