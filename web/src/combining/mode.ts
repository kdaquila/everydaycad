import { useAreas } from "@/area/state";
import { isWaiting } from "@/duplicating/look";
import { holdPreview } from "@/extrude/look";
import type { Combine, EcadFile } from "@/format";
import { whyNotNow } from "@/inserting/mode";
import { isSame } from "@/isSame";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, select, useSelection } from "@/model/selection";
import { meshesNow, whyNotWith } from "@/model/works";
import { partsWith } from "@/move/mode";
import { isPlacing, usePlane } from "@/plane/state";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { isSketching, useSketch } from "@/sketch/state";
import { usedUp } from "@/state/combining";
import { type NewId, newIdOf } from "@/state/edits";
import * as files from "@/state/file";
import { say, useWindow } from "@/state/window";

import { draftOf, partsFor } from "./choices";
import { lookNow, want } from "./look";
import { type Draft, isCombining, type Operation, useCombine } from "./state";

/*
 * Joining whole parts, cutting one with another, or keeping only what they share. The first part that
 * is picked stays, and the others are used on it. Nothing is in the file until OK.
 */

const { getState: get, setState: set } = useCombine;

// Starting

const combineIn = (id: string | undefined): Combine | undefined => {
  const step = files.currentDocument()?.steps.find((it) => it.id === id);
  return step?.kind === "combine" ? step : undefined;
};

export function whyNotCombine() {
  if (whyNotNow()) return whyNotNow();
  const document = files.currentDocument();
  if (!document || partsFor(document).length > 1) return undefined;
  const meshes = meshesNow();
  return document.parts.some(({ id }) => meshes.has(id))
    ? "This works on two exact parts or more, and a mesh isn't one. Make another part first."
    : "This works on two parts or more. Make another part first.";
}

function begin(draft: Draft) {
  cancelPickAgain();
  stopPicking();
  hover(null);
  useWindow.setState({ draft: undefined });
  select(null);
  set({ draft });
}

/** Starts with the parts that are selected. The first of them stays. */
export function startCombine() {
  const problem = whyNotCombine();
  if (problem) {
    say(problem);
    return;
  }
  const { selected } = useSelection.getState();
  begin({
    documentId: files.currentDocument()?.id ?? "",
    others: [],
    operation: "join",
    keep: false,
    keepLines: false,
    isTouched: false,
  });
  for (const part of partsWith(selected)) pickPart(part);
}

export function editCombine(id: string | undefined) {
  const step = combineIn(id);
  const problem = whyNotNow() ?? (step ? undefined : "Select a combine in the list first.");
  if (problem || !step) say(problem ?? "");
  else begin(draftOf(step, files.currentDocument()?.id ?? ""));
}

// Choosing

function change(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...chosen, isTouched: true } });
}

/** A part that is clicked, in the view or in the list. A click on one that is used leaves it out. */
export function pickPart(id: string | undefined) {
  const { draft } = get();
  const document = files.currentDocument();
  if (!draft || !document || id === undefined) return;
  const { part, others } = draft;
  if (others.some((it) => it.part === id)) leaveOut(id);
  else if (id === part) say("That is the part that stays. Click another one to use on it.");
  else if (partsFor(document, draft.id).some((it) => it.id === id))
    change(part === undefined ? { part: id } : { others: [...others, { part: id }] });
  else {
    const name = document.parts.find((it) => it.id === id)?.name;
    const by = usedUp(document).get(id);
    const whyNot = whyNotWith(id, "combine");
    if (whyNot) say(whyNot);
    else if (by) say(`${name} is used by ${by.name} already.`);
    else if (name) say(`Nothing makes ${name} before this, so it can't be used here.`);
  }
}

export function leaveOut(id: string) {
  const { draft } = get();
  if (draft) change({ others: draft.others.filter(({ part }) => part !== id) });
  hover(null);
}

/** Makes another part the one that stays. If it was one of the others, the two change places. */
export function choosePart(id: string) {
  const { draft } = get();
  if (!draft || id === draft.part) return;
  const { part, others } = draft;
  // Where they are is seen from the part that stays.
  const next = others.flatMap((it) =>
    it.part === id ? (part === undefined ? [] : [{ part }]) : [{ part: it.part }],
  );
  change({ part: id, others: next });
}

export const chooseOperation = (operation: Operation) => change({ operation });

export function switchKeep() {
  const { draft } = get();
  if (draft) change({ keep: !draft.keep });
}

export function switchKeepLines() {
  const { draft } = get();
  if (draft) change({ keepLines: !draft.keepLines });
}

/** Uses parts that are kept where they are now, instead of where they were. */
export function placeAgain(ids: string[]) {
  const { draft } = get();
  if (draft)
    change({ others: draft.others.map((it) => (ids.includes(it.part) ? { part: it.part } : it)) });
}

// Leaving

export function whyNotReady({ part, others }: Draft) {
  if (part === undefined) return "Pick the part that stays first.";
  if (!others.length) return "Pick a part to use on it.";
  const { connection, engine } = useServer.getState();
  if (connection !== "connected") return "There's no connection to EverydayCAD right now.";
  if (engine === "failed") return "The engine isn't running, so nothing can be combined now.";
  // What is shown can be about an earlier choice until then.
  if (isWaiting()) return "The parts are still being built. Try again in a moment.";
  const look = lookNow();
  // It can go wrong in ways that only the engine finds, and it takes parts away.
  return look ? look.problem : "This is still being tried. Try again in a moment.";
}

export function cancelCombine() {
  if (!isCombining()) return;
  hover(null);
  set({ draft: undefined });
}

export function finishCombine() {
  const { draft } = get();
  if (!draft) return;
  const isIdle = draft.before !== undefined && !draft.isTouched;
  const problem = isIdle ? undefined : whyNotReady(draft);
  if (problem) {
    say(problem);
    return;
  }
  const done = isIdle ? undefined : want();
  const next = done && holdPreview(done.file);
  cancelCombine(); // First, or it would follow its own change.
  if (next) files.saveExtrude(() => next);
  const step = combineIn(done?.step ?? draft.id);
  if (step) select({ kind: "step", part: step.part, name: step.id });
}

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapeCombine() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.isTouched && draft.part !== undefined && draft.others.length) finishCombine();
  else cancelCombine();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** A part that is clicked in the list counts like one that is clicked in the view. */
useSelection.subscribe(({ selected }, was) => {
  if (!get().draft || selected === was.selected || !selected.length) return;
  if (useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const parts = selected.flatMap(({ kind, part }) => (kind === "part" ? [part] : []));
  if (!parts.length) return;
  select(null);
  parts.forEach(pickPart);
});

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = combineIn(draft.id);
  if (document?.id !== draft.documentId || (draft.id !== undefined && !step)) {
    cancelCombine();
    return;
  }
  if (step && !isSame(step, draft.before)) {
    // What was changed here as well stays.
    set({ draft: draft.isTouched ? { ...draft, before: step } : draftOf(step, document.id) });
    return;
  }
  const there = new Set(document.parts.map(({ id }) => id));
  const others = draft.others.filter(({ part }) => there.has(part));
  const isGone = draft.part !== undefined && !there.has(draft.part);
  if (isGone || others.length < draft.others.length)
    set({ draft: { ...draft, others, ...(isGone && { part: undefined }) } });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(ids: NewId[]) {
  const { draft } = get();
  if (!draft) return;
  const { documentId, id, part, others } = draft;
  const at = (list: string, old: string) => newIdOf(ids, "documents", documentId, list, old);
  const now = { id: id && at("steps", id), documentId: newIdOf(ids, "documents", documentId) };
  const home = useServer.getState().file?.documents.find((each) => each.id === now.documentId);
  const step = home?.steps.find((each) => each.id === now.id);
  set({
    draft: {
      ...draft,
      ...now,
      part: part && at("parts", part),
      others: others.map((it) => ({
        part: at("parts", it.part),
        ...(it.was && { was: { ...it.was, part: at("parts", it.was.part) } }),
      })),
      // Only ids are different.
      before: step?.kind === "combine" ? step : draft.before,
    },
  });
}

const isOther = (now: { name: string | null; file: EcadFile | null }, was: typeof now) =>
  now.name !== was.name && now.file !== was.file;

useServer.subscribe((now, was) => {
  if (now.newIds && now.newIds !== followed) followIds(now.newIds);
  followed = now.newIds;
  // The ids can be the same in another file, such as a copy.
  if (isOther(now, was)) cancelCombine();
  else if (now.file !== was.file) follow();
});
files.useFile.subscribe((now, was) => {
  if (now.currentId !== was.currentId) follow();
});

// One tool at a time. They ask first, but nothing may be left half open.
const stopFor = (isBusy: () => boolean) => () => {
  if (isBusy()) cancelCombine();
};
useWindow.subscribe(stopFor(() => useWindow.getState().draft !== undefined));
useSketch.subscribe(stopFor(isSketching));
usePlane.subscribe(stopFor(isPlacing));
useAreas.subscribe(stopFor(() => useAreas.getState().picking !== undefined));
usePickAgain.subscribe(stopFor(() => usePickAgain.getState().where !== undefined));
