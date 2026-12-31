import { listed } from "@/deleting/words";
import { useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { insertsOf } from "@/state/copies";
import { type NewId, newIdOf } from "@/state/edits";
import { mustWait } from "@/saving/panels";
import { makeSaver } from "@/saving/saver";
import * as files from "@/state/file";
import { say } from "@/state/window";

import { isBuiltOn, manyProblem, sourcesFor } from "./choices";
import { copiesMade, problemNow, saving } from "./look";
import { type Draft, isInserting, useInsert } from "./state";

/*
 * Copies of a part of this document or another one. They follow the original, and each has a place
 * and a name of its own. Another original for one that is there is saved right away.
 */

const { getState: get, setState: set } = useInsert;

// Starting

/** The parts that the open document can have copies of, or this copy in it can be one of. */
function parts(step?: string) {
  const [file, document] = [files.openFile(), files.currentDocument()];
  return file && document ? sourcesFor(file, document, step).flatMap((it) => it.parts) : [];
}

export function whyNotInsert() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  return parts().length ? undefined : "There's no part to copy yet. Make one first.";
}

function open(draft: Partial<Draft>) {
  stopPicking();
  const documentId = files.currentDocument()?.id ?? "";
  set({ draft: { documentId, many: "1", isTouched: false, ...draft } });
}

export function startInserting() {
  if (mustWait(startInserting)) return;
  const problem = whyNotInsert();
  if (problem) {
    say(problem);
    return;
  }
  const [only, ...others] = parts();
  // With one to pick from, there is nothing to pick.
  open({ original: others.length ? undefined : only?.part.id });
}

/** Opens the panel for a copy, to make it one of another part. */
export function editInsert(id: string) {
  if (mustWait(() => editInsert(id))) return;
  const problem = files.whyNoDocument();
  const document = files.currentDocument();
  const step = document && insertsOf(document).find((each) => each.id === id);
  if (problem || !step) {
    if (problem) say(problem);
    return;
  }
  open({ id, original: step.original, was: step.original });
}

// Choosing

export function choose(chosen: Partial<Pick<Draft, "original" | "many">>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...chosen, isTouched: true } });
}

/** Whether another original can leave what was built on the copy without its face. */
export function isLosing({ id, original, was }: Draft) {
  const document = files.currentDocument();
  const copy = document && insertsOf(document).find((each) => each.id === id);
  return Boolean(copy && was !== original && isBuiltOn(document, copy.part));
}

// Leaving

export function whyNotReady(draft: Draft) {
  const there = parts(draft.id).find(({ part }) => part.id === draft.original);
  if (!there) return "Pick a part first.";
  return there.whyNot ?? manyProblem(draft) ?? problemNow();
}

function clear() {
  if (isInserting()) set({ draft: undefined });
}

const { close, finish, useOk } = makeSaver({
  useDraft: useInsert,
  ...saving,
  whyNotReady,
  clear,
  pick(id, wasNew) {
    const document = files.currentDocument();
    const made = new Set(copiesMade());
    const there = document?.parts.filter((part) => made.has(part.id)) ?? [];
    if (!there.length || !document?.steps.some((step) => step.id === id)) return;
    useSelection.setState({
      selected: there.map((part) => ({ kind: "part", part: part.id, name: "" })),
    });
    if (!wasNew) return;
    const names = listed(there.map(({ name }) => name));
    if (there.length === 1) say(`Inserted ${names}. Press M to move it.`);
    else say(`Inserted ${names}. Select one and press M to move it.`);
  },
});

/** Closes the panel. Changes to something that was there stay, and something new is given up. */
export const closeInsert = () => close();
/** Makes what is new. */
export const finishInsert = () => finish();
export { useOk };

// Keeping up

/** The file can change meanwhile, by an undo or by someone else. */
function keepUp() {
  const { draft } = get();
  if (!draft) return;
  const document = files.currentDocument();
  const isLost = draft.id !== undefined && !document?.steps.some(({ id }) => id === draft.id);
  if (document?.id !== draft.documentId || isLost) clear();
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(ids: NewId[]) {
  const { draft } = get();
  if (!draft) return;
  const { documentId, id: step, original, was } = draft;
  const nowOf = (part: string | undefined) =>
    ids.find(({ where }) => where[2] === "parts" && where[3] === part)?.id ?? part;
  set({
    draft: {
      ...draft,
      documentId: newIdOf(ids, "documents", documentId),
      id: step && newIdOf(ids, "documents", documentId, "steps", step),
      original: nowOf(original),
      was: nowOf(was),
    },
  });
}

let followed = useServer.getState().newIds;

useServer.subscribe((now, was) => {
  if (now.newIds && now.newIds !== followed) followIds(now.newIds);
  followed = now.newIds;
  if (now.name !== was.name && now.file !== was.file) clear();
  else if (now.file !== was.file) keepUp();
});
files.useFile.subscribe((now, was) => {
  // With new ids, it gets those first.
  if (now.currentId !== was.currentId && useServer.getState().newIds === followed) keepUp();
});
