import { create } from "zustand";

import { addPanel, mustWait } from "@/saving/panels";
import { typingLeft, whenFinished } from "@/saving/typing";
import { useServer } from "@/server/store";
import type { Variable } from "@/format";
import { addVariable, changeVariable, toSize, valueProblem } from "@/state/edits";
import * as files from "@/state/file";
import { say, showPanel } from "@/state/window";
import { hasNoUnit } from "@/units/formula";
import { forFile, inField } from "@/units/typing";

/*
 * Making a variable. It is there as soon as it has a name and a value, and then the panel goes on
 * changing it. It can be open beside a sketch, as that is where most sizes get a name.
 */

interface Draft {
  name: string;
  value: string;
  description: string;
  /** Whether its plain numbers are no length, such as how many there are of something. */
  isPlain: boolean;
  /** What it is called in the file, once it is there. */
  made?: string;
  /** Whether something was typed that isn't saved yet. */
  isTouched: boolean;
}
/** What the engine said about a formula. */
interface Found {
  asked: string;
  problem?: string;
}

export const useNewVariable = create<{ draft?: Draft; found?: Found }>(() => ({}));
const { getState: get, setState: set } = useNewVariable;

const isOpen = () => get().draft !== undefined;
const variableNow = (name = get().draft?.made) =>
  files.openFile()?.variables.find((variable) => variable.name === name);

export function startVariable() {
  if (isOpen() || mustWait(startVariable, true)) return;
  set({ draft: { name: "", value: "", description: "", isPlain: false, isTouched: false } });
}

export function type(typed: Partial<Pick<Draft, "name" | "value" | "description">>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...typed, isTouched: true } });
}

/** Makes the value a length, or a number without a unit. What was typed stays the same to look at. */
export function choosePlain(isPlain: boolean) {
  const { draft } = get();
  if (!draft || draft.isPlain === isPlain) return;
  const value = isPlain ? inField(draft.value) : forFile(draft.value);
  set({ draft: { ...draft, isPlain, value, isTouched: draft.value.trim() !== "" } });
}

export const nameProblemIn = ({ name }: Draft) => files.nameProblem(name, variableNow());
export const whyNotMade = (draft: Draft) => nameProblemIn(draft) ?? valueProblem(draft.value);

const variableIn = ({ name, value, description }: Draft) => ({
  name: name.trim(),
  value: toSize(value),
  description: description.trim(),
});

/** The variables as they would be with this one, if only the engine can say whether that works. */
function askedFor(draft: Draft) {
  const file = files.openFile();
  const next = variableIn(draft);
  if (!file || typeof next.value === "number" || whyNotMade(draft)) return undefined;
  const variable = variableNow();
  const made = variable ? changeVariable(file, variable, next) : addVariable(file, next);
  return JSON.stringify([next.name, made.variables]);
}

/** What the engine found wrong with the value, such as a name that means nothing. */
export function valueProblemIn(draft: Draft) {
  const { found } = get();
  return (
    valueProblem(draft.value) ??
    (draft.isTouched && found?.problem && found.asked === askedFor(draft)
      ? found.problem
      : undefined)
  );
}

/** Whether the engine still has to look at it. */
function isWaiting() {
  const { draft, found } = get();
  const asked = draft?.isTouched ? askedFor(draft) : undefined;
  return asked !== undefined && asked !== found?.asked;
}

let asking: string | undefined;
async function ask(draft: Draft) {
  const asked = askedFor(draft);
  if (asked === undefined || asked === asking || asked === get().found?.asked) return;
  asking = asked;
  const [name, variables]: [string, Variable[]] = JSON.parse(asked);
  const question = { variables: variables.map((each) => ({ ...each })), formulas: [name] };
  const reply = await useServer.getState().askSketch("work_out", question);
  if (asking !== asked) return;
  asking = undefined;
  // Without the engine nobody can tell, and then the list of variables says it later.
  const problem = typeof reply === "string" ? undefined : reply.results[0]?.problem;
  set({ found: { asked, problem } });
}

/** What was asked for while the engine was still looking, such as another tool. */
let afterwards: (() => void) | undefined;
function goOn() {
  if (!afterwards || isWaiting()) return;
  const then = afterwards;
  afterwards = undefined;
  then();
}

let isSaving = false;
function save() {
  const { draft } = get();
  if (!draft?.isTouched || isSaving || whyNotMade(draft)) return;
  if (isWaiting() || valueProblemIn(draft)) return;
  const next = variableIn(draft);
  const { name } = next;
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
  const { draft } = get();
  if (!draft) afterwards = undefined;
  else if (draft.isTouched) void ask(draft);
  goOn();
  const left = typingLeft();
  if (left) timer = setTimeout(check, left);
  else save();
}
useNewVariable.subscribe(check);
whenFinished(check);
files.finishFirst(save);

function waitsFor(then: () => void) {
  if (!isWaiting()) return false;
  afterwards = then;
  return true;
}

function close() {
  save();
  const { draft } = get();
  const lost =
    draft && draft.isTouched && (draft.made !== undefined || valueProblemIn(draft))
      ? (whyNotMade(draft) ?? valueProblemIn(draft))
      : undefined;
  set({ draft: undefined, found: undefined });
  if (lost) say(`The last change wasn't kept. ${lost}`);
}

/** Closes the panel. All that was done stays. */
export function closeVariable() {
  if (!waitsFor(closeVariable)) close();
}

/** Shows what is in the file. */
function showSaved({ name, value, description = "" }: Variable) {
  const isPlain = hasNoUnit(value, files.openFile()?.variables ?? []);
  set({
    draft: { name, value: String(value), description, isPlain, made: name, isTouched: false },
  });
}

// What can't be saved is what an undo takes back first.
files.takeBackFirst(() => {
  const { draft } = get();
  const variable = variableNow();
  if (!draft?.isTouched || !variable) return false;
  showSaved(variable);
  return true;
});

addPanel({
  isOpen,
  close,
  waitsFor,
  isWaiting,
  enter() {
    const { draft } = get();
    const problem = draft && (whyNotMade(draft) ?? valueProblemIn(draft));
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
  if (!draft.isTouched || files.isGoingBack()) {
    showSaved(variable);
    return;
  }
  // What was typed here stays, but it is about the one that can have another name by now.
  const { name: made } = variable;
  if (made !== draft.made)
    set({ draft: { ...draft, made, ...(draft.name === draft.made && { name: made }) } });
});
// Whether a formula works can change with the other variables.
useServer.subscribe((now, was) => {
  if (now.file !== was.file && !isSaving) check();
});
