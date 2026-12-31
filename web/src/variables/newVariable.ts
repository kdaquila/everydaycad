import { create } from "zustand";

import { addPanel, mustWait } from "@/saving/panels";
import { useServer } from "@/server/store";
import { toSize, valueProblem } from "@/state/edits";
import * as files from "@/state/file";
import { say, showPanel } from "@/state/window";
import { quantityOf } from "@/state/workOut";

/*
 * Making a variable. It can be open beside a sketch, as that is where most sizes get a name. Like
 * everything new, it is only there after OK.
 */

interface Draft {
  name: string;
  value: string;
  description: string;
  /** What the engine found wrong with a value. */
  found?: { value: string; problem?: string };
}

export const useNewVariable = create<{ draft?: Draft }>(() => ({}));
const { getState: get, setState: set } = useNewVariable;

const isOpen = () => get().draft !== undefined;

export function startVariable() {
  if (isOpen() || mustWait(startVariable, true)) return;
  set({ draft: { name: "", value: "", description: "" } });
}

/** Such as a name that means nothing. Only the engine knows that. */
async function askAbout(value: string) {
  if (valueProblem(value) || typeof toSize(value) === "number") return;
  const answer = await quantityOf(value);
  const { draft } = get();
  if (draft?.value !== value || !answer || typeof answer === "string") return;
  set({ draft: { ...draft, found: { value, problem: answer.problem } } });
}

export function type(typed: Partial<Pick<Draft, "name" | "value" | "description">>) {
  const { draft } = get();
  if (!draft) return;
  set({ draft: { ...draft, ...typed } });
  if (typed.value !== undefined) void askAbout(typed.value);
}

export const valueProblemIn = ({ value, found }: Draft) =>
  valueProblem(value) ?? (found?.value === value ? found.problem : undefined);
export const whyNotMade = (draft: Draft) => files.nameProblem(draft.name) ?? valueProblemIn(draft);

export const closeVariable = () => set({ draft: undefined });

export function finishVariable() {
  const { draft } = get();
  if (!draft) return;
  const problem = whyNotMade(draft);
  if (problem) {
    say(problem);
    return;
  }
  closeVariable();
  files.addVariable({
    name: draft.name.trim(),
    value: toSize(draft.value),
    description: draft.description.trim(),
  });
  say("");
  showPanel("variables");
}

addPanel({
  isOpen,
  close: closeVariable,
  enter: finishVariable,
  isUnsaved() {
    const { draft } = get();
    return Boolean(draft && (draft.name || draft.value || draft.description));
  },
});

useServer.subscribe((now, was) => {
  const { draft } = get();
  if (!draft || now.file === was.file) return;
  if (now.name !== was.name) closeVariable();
  else void askAbout(draft.value); // Another variable can have come or gone.
});
