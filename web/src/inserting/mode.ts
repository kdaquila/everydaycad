import { isBlending, useBlend, whyNotBesideBlend } from "@/blend/state";
import { isLofting, useLoft, whyNotBesideLoft } from "@/loft/state";
import { isArraying, useArray, whyNotBesideArray } from "@/array/state";
import { isMirroring, useMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, useShell, whyNotBesideShell } from "@/shell/state";
import { isThreading, useThread, whyNotBesideThread } from "@/thread/state";
import { isCombining, useCombine, whyNotBesideCombine } from "@/combining/state";
import { isDeleting, useDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { listed } from "@/deleting/words";
import { isDuplicating, useDuplicate } from "@/duplicating/state";
import { useExport } from "@/export/state";
import { holdPreview } from "@/extrude/look";
import { isExtruding, useExtrude, whyNotBesideExtrude } from "@/extrude/state";
import { isGrouping, useGrouping } from "@/grouping/state";
import { isDrilling, useHole, whyNotBesideHole } from "@/hole/state";
import { isQuick, useQuick, whyNotBesideQuick } from "@/quick/state";
import { isJointing, useJoint, whyNotBesideJoint } from "@/joint/state";
import { isImporting, useImport } from "@/importing/state";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { useSelection } from "@/model/selection";
import { isMoving, useMove } from "@/move/state";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { isSectioning, useSection, whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { insertsOf } from "@/state/copies";
import { type NewId, newIdOf } from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { isBuiltOn, manyProblem, sourcesFor } from "./choices";
import { problemNow, want } from "./look";
import { type Draft, isInserting, useInsert } from "./state";

/*
 * Copies of a part of this document or another one. They follow the original, and each has a place
 * and a name of its own. Nothing is in the file until OK.
 */

const { getState: get, setState: set } = useInsert;

// Starting

/** Why no copies can be made now, here or with their joints. */
export function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (isExtruding()) return whyNotBesideExtrude();
  if (isBlending()) return whyNotBesideBlend();
  if (isLofting()) return whyNotBesideLoft();
  if (isShelling()) return whyNotBesideShell();
  if (isThreading()) return whyNotBesideThread();
  if (isArraying()) return whyNotBesideArray();
  if (isMirroring()) return whyNotBesideMirror();
  if (whyNotBesideCombine()) return whyNotBesideCombine();
  if (isDrilling()) return whyNotBesideHole();
  if (isQuick()) return whyNotBesideQuick();
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  if (isDeleting()) return whyNotBesideDeleting();
  if (isSectioning()) return whyNotBesideSection();
  if (hasDraft()) return "Finish the new variable first.";
  if (usePickAgain.getState().chosen) return "Finish picking the face first.";
  return undefined;
}

/** The parts that the open document can have copies of, or this copy in it can be one of. */
function parts(step?: string) {
  const [file, document] = [files.openFile(), files.currentDocument()];
  return file && document ? sourcesFor(file, document, step).flatMap((it) => it.parts) : [];
}

export function whyNotInsert() {
  if (whyNotNow()) return whyNotNow();
  return parts().length ? undefined : "There's no part to copy yet. Make one first.";
}

function open(draft: Partial<Draft>) {
  cancelPickAgain();
  stopPicking();
  useWindow.setState({ draft: undefined });
  const documentId = files.currentDocument()?.id ?? "";
  set({ draft: { documentId, many: "1", isTouched: false, ...draft } });
}

export function startInserting() {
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
  const problem = whyNotNow();
  const document = files.currentDocument();
  const step = document && insertsOf(document).find((each) => each.id === id);
  if (problem || !step) {
    if (problem) say(problem);
    return;
  }
  open({ step: id, original: step.original });
}

// Choosing

export function choose(chosen: Partial<Pick<Draft, "original" | "many">>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...chosen, isTouched: true } });
}

/** Whether changing the original can leave what was built on the copy without its face. */
export function isLosing({ step, original }: Draft) {
  const document = files.currentDocument();
  const before = document && insertsOf(document).find(({ id }) => id === step);
  return Boolean(before && before.original !== original && isBuiltOn(document, before.part));
}

// Leaving

export function whyNotReady(draft: Draft) {
  const there = parts(draft.step).find(({ part }) => part.id === draft.original);
  if (!there) return "Pick a part first.";
  return there.whyNot ?? manyProblem(draft) ?? problemNow();
}

export function cancelInsert() {
  if (!isInserting()) return;
  set({ draft: undefined });
}

export function finishInsert() {
  const { draft } = get();
  const document = files.currentDocument();
  if (!draft || !document) return;
  const problem = whyNotReady(draft);
  const done = problem ? undefined : want();
  if (!done) {
    say(problem ?? "");
    return;
  }
  const { step } = draft;
  const before = insertsOf(document).find(({ id }) => id === step);
  if (before && before.original === draft.original) {
    cancelInsert();
    return;
  }
  const next = holdPreview(done.file);
  cancelInsert(); // First, or it would follow its own change.
  files.saveExtrude(() => next);
  useSelection.setState({
    selected: done.parts.map((part) => ({ kind: "part", part, name: "" })),
  });
  const now = files.currentDocument()?.parts ?? [];
  const names = now.filter(({ id }) => done.parts.includes(id)).map(({ name }) => name);
  if (step !== undefined) say(`${listed(names)} is a copy of another part now.`);
  else if (names.length === 1) say(`Inserted ${listed(names)}. Press M to move it.`);
  else say(`Inserted ${listed(names)}. Select one and press M to move it.`);
}

// Keeping up

/** The file can change meanwhile, by an undo or by someone else. */
function keepUp() {
  const { draft } = get();
  if (!draft) return;
  const document = files.currentDocument();
  const isLost = draft.step !== undefined && !document?.steps.some(({ id }) => id === draft.step);
  if (document?.id !== draft.documentId || isLost) cancelInsert();
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(ids: NewId[]) {
  const { draft } = get();
  if (!draft) return;
  const { documentId, step, original } = draft;
  const part = ids.find(({ where }) => where[2] === "parts" && where[3] === original);
  set({
    draft: {
      ...draft,
      documentId: newIdOf(ids, "documents", documentId),
      step: step && newIdOf(ids, "documents", documentId, "steps", step),
      original: part?.id ?? original,
    },
  });
}

let followed = useServer.getState().newIds;

useServer.subscribe((now, was) => {
  if (now.newIds && now.newIds !== followed) followIds(now.newIds);
  followed = now.newIds;
  if (now.name !== was.name && now.file !== was.file) cancelInsert();
  else if (now.file !== was.file) keepUp();
});
files.useFile.subscribe((now, was) => {
  // With new ids, it gets those first.
  if (now.currentId !== was.currentId && useServer.getState().newIds === followed) keepUp();
});

// One tool at a time.
const stopFor = (isBusy: () => boolean) => () => {
  if (isBusy()) cancelInsert();
};
useWindow.subscribe(stopFor(() => Boolean(useWindow.getState().draft)));
useSketch.subscribe((now, before) => {
  if (now.isPicking || now.open?.id !== before.open?.id) cancelInsert();
});
usePlane.subscribe(stopFor(isPlacing));
useExtrude.subscribe(stopFor(isExtruding));
useBlend.subscribe(stopFor(isBlending));
useLoft.subscribe(stopFor(isLofting));
useShell.subscribe(stopFor(isShelling));
useThread.subscribe(stopFor(isThreading));
useArray.subscribe(stopFor(isArraying));
useMirroring.subscribe(stopFor(isMirroring));
useCombine.subscribe(stopFor(isCombining));
useHole.subscribe(stopFor(isDrilling));
useQuick.subscribe(stopFor(isQuick));
useJoint.subscribe(stopFor(isJointing));
useGrouping.subscribe(stopFor(isGrouping));
useDeleting.subscribe(stopFor(isDeleting));
useSection.subscribe(stopFor(isSectioning));
useExport.subscribe(stopFor(() => useExport.getState().draft !== undefined));
useImport.subscribe(stopFor(isImporting));
useDuplicate.subscribe(stopFor(isDuplicating));
useMove.subscribe(stopFor(isMoving));
usePickAgain.subscribe(stopFor(() => Boolean(usePickAgain.getState().where)));
