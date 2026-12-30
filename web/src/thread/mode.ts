import { isArraying, useArray, whyNotBesideArray } from "@/array/state";
import { useAreas } from "@/area/state";
import { isBlending, useBlend, whyNotBesideBlend } from "@/blend/state";
import { whyNotBesideCombine } from "@/combining/state";
import { whyNotBesideDeleting } from "@/deleting/state";
import { holdPreview } from "@/extrude/look";
import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadFile, Thread, ThreadSize } from "@/format";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isSame } from "@/isSame";
import { whyNotBesideJoint } from "@/joint/state";
import { isLofting, useLoft, whyNotBesideLoft } from "@/loft/state";
import { isMirroring, useMirroring, whyNotBesideMirror } from "@/mirror/state";
import { shownParts } from "@/model/open";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, isOnlyCounted, type Picked, select, useSelection } from "@/model/selection";
import { whyNotWith } from "@/model/works";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { isShelling, useShell, whyNotBesideShell } from "@/shell/state";
import { isSketching, useSketch } from "@/sketch/state";
import { awake } from "@/state/combining";
import { type NewId, newIdOf, renamedVariables, renameInFormulas, withNewIds } from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { choicesOf, fileWith, PICK_ROUND, whyNotReady } from "./choices";
import { endsOf, isRound } from "./ends";
import { faceCalled, problemNow, solidOf } from "./look";
import { pitchOf, sizesFor } from "./sizes";
import { type Draft, isThreading, useThread, whyNotBesideThread } from "./state";

/* Marking a round face as threaded, and changing that. Nothing is in the file until OK. */

const { getState: get, setState: set } = useThread;

// Starting

function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (hasDraft()) return "Finish the new variable first.";
  if (isExtruding()) return whyNotBesideExtrude();
  if (isDrilling()) return whyNotBesideHole();
  if (isQuick()) return whyNotBesideQuick();
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  if (whyNotBesideCombine()) return whyNotBesideCombine();
  return (
    whyNotBesideBlend() ??
    whyNotBesideShell() ??
    whyNotBesideThread() ??
    whyNotBesideLoft() ??
    whyNotBesideArray() ??
    whyNotBesideMirror() ??
    whyNotBesideDeleting() ??
    whyNotBesideSection()
  );
}

export const whyNotThread = () =>
  whyNotNow() ?? (shownParts().length ? undefined : "There's no part with a round face yet.");

/** Starts with the round face that is selected, if there is one. */
export function startThread() {
  const { selected } = useSelection.getState();
  begin({
    documentId: files.currentDocument()?.id ?? "",
    pitch: "1",
    isWhole: true,
    distance: "",
    isLeft: false,
    isReplacing: false,
    isTouched: false,
  });
  const round = selected.find((thing) => canTake(thing));
  if (round) chooseRound(round);
}

function begin(draft: Draft) {
  // Only one thing at a time can be picked for.
  cancelPickAgain();
  select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ draft });
}

export const whyNotEditThread = (id: string | undefined) =>
  whyNotNow() ??
  (files.threadIn(files.currentDocument(), id) ? undefined : "Select a thread in the list first.");

/** Opens a thread. If its face is lost, it asks for another one. */
export function editThread(id: string | undefined) {
  const problem = whyNotEditThread(id);
  const document = files.currentDocument();
  const step = files.threadIn(document, id);
  if (problem || !step || !document) {
    say(problem ?? "");
    return;
  }
  const at = `documents/${document.id}/steps/${step.id}/face`;
  const isLost = useServer
    .getState()
    .solids?.problems.some(({ where, choices }) => where === at && choices?.length);
  begin({ ...draftOf(step, document.id), isReplacing: isLost === true });
}

/** What the panel shows for a step that is in the file. */
const draftOf = (step: Thread, documentId: string): Draft => ({
  ...choicesOf(step),
  id: step.id,
  before: step,
  documentId,
  part: step.part,
  isReplacing: false,
  isTouched: false,
});

// Choosing

/** Changes something in the panel. */
function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: true, ...chosen } });
}

/** A common size, or a pitch of its own, which starts as that of the size there was. */
export function chooseSize(size: ThreadSize | undefined) {
  const { draft } = get();
  if (!draft || size === draft.size) return;
  choose({ size, ...(!size && draft.size && { pitch: String(pitchOf(draft.size)) }) });
}

export const choosePitch = (pitch: string) => choose({ pitch });
export const chooseHand = (isLeft: boolean) => choose({ isLeft });
export const chooseDistance = (distance: string) => choose({ distance });
export const chooseStart = (start: string) => choose({ start });

/** All of the face, or part of it from the end where a screw goes in. */
export function chooseWhole(isWhole: boolean) {
  const { draft } = get();
  if (!draft || draft.isWhole === isWhole) return;
  const [end] = endsNow(draft);
  const start = draft.start ?? end?.name;
  choose({ isWhole, start, distance: draft.distance || "10" });
}

/** The ends of the round face, those where a screw can go in first. */
export const endsNow = ({ part, face }: Draft) =>
  face ? endsOf(solidOf(part), faceCalled(face, part)) : [];

/** Whether a face is at an end of the round one, for a thread that starts at one. */
const isEnd = (draft: Draft, { part, name }: Picked) =>
  !draft.isWhole &&
  !draft.isReplacing &&
  part === draft.part &&
  endsNow(draft).some((end) => end.name === name);

/** Whether a click on this would do something. */
export function canTake(thing: Picked) {
  const { draft } = get();
  const { kind, name, part } = thing;
  if (!draft || kind !== "face") return false;
  return isRound(faceCalled(name, part)) || isEnd(draft, thing);
}

const TWINS =
  "Something else looks just like this, so the file couldn't tell them apart. Pick another.";

/** The face that was clicked, or why it can't be that one. */
export function chooseRound(thing: Picked | null) {
  const { draft } = get();
  if (!thing || !draft) return;
  const { kind, name, part } = thing;
  const whyNot = whyNotWith(part, "thread");
  if (whyNot) {
    say(whyNot);
    return;
  }
  const face = kind === "face" ? faceCalled(name, part) : undefined;
  if (kind !== "face") say(PICK_ROUND);
  else if (isOnlyCounted(name)) say(TWINS);
  else if (isEnd(draft, thing)) chooseStart(name);
  else if (!isRound(face) && !draft.isWhole && !draft.isReplacing && draft.face)
    say("That face isn't at an end of the round one. Click one that touches it there.");
  else if (!isRound(face)) say(`That isn't a round face. ${PICK_ROUND}`);
  else if (draft.id && part !== draft.part) {
    const own = files.currentDocument()?.parts.find(({ id }) => id === draft.part)?.name;
    say(`That is a face of another part. This thread is on ${own ?? "one part"}.`);
  } else {
    say("");
    hover(null);
    const sizes = sizesFor(face);
    const isNew = name !== draft.face || part !== draft.part;
    const [end] = endsOf(solidOf(part), face);
    choose({
      part,
      face: name,
      isReplacing: false,
      // What was chosen stays if it can.
      ...(isNew && !(draft.size && sizes.includes(draft.size)) && sizeFor(draft, sizes)),
      ...(isNew && { start: end?.name }),
      ...(isNew && !end && { isWhole: true }),
    });
  }
}

/** The size that fits best. A pitch that was typed stays. */
const sizeFor = ({ face, size }: Draft, [best]: ThreadSize[]) =>
  face && !size ? {} : { size: best };

export function removeRound() {
  choose({ face: undefined, start: undefined, isReplacing: false });
  hover(null);
}

/** Asks for another face instead of the one that is lost, or no longer. */
export function pickRoundAgain() {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isReplacing: !draft.isReplacing } });
}

// Leaving

export function cancelThread() {
  if (!isThreading()) return;
  set({ draft: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
}

/** Why it can't be done yet. What the engine hasn't looked at yet doesn't hold it up. */
export const whyNotDone = (draft: Draft) => whyNotReady(draft) ?? problemNow();

export function finishThread() {
  const { draft } = get();
  const [file, document] = [files.openFile(), files.currentDocument()];
  if (!draft || !file || !document) return;
  const problem = whyNotDone(draft);
  const done = problem ? undefined : fileWith(draft, file, document);
  if (!done) {
    say(problem ?? "");
    return;
  }
  const next = holdPreview(done.file);
  cancelThread(); // First, or it would follow its own change.
  files.saveExtrude(() => next);
  const step = files.threadIn(files.currentDocument(), done.step);
  if (step) select({ kind: "step", part: step.part, name: step.id });
}

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapeThread() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.isTouched && draft.face) finishThread();
  else cancelThread();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** What there is to save of it, to see whether it was changed here. */
const chosen = ({ face, size, pitch, isWhole, start, distance, isLeft }: Draft) => ({
  face,
  isLeft,
  isWhole,
  ...(size ? { size } : { pitch }),
  ...(!isWhole && { start, distance }),
});

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = files.threadIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id && !step)) {
    cancelThread();
    return;
  }
  if (step && !isSame(step, draft.before)) {
    // What was changed here as well stays.
    const { before, documentId } = draft;
    const isKept = before && !isSame(chosen(draft), chosen(draftOf(before, documentId)));
    const next = isKept ? {} : { ...choicesOf(step), isReplacing: false };
    set({ draft: { ...draft, before: step, part: step.part, ...next } });
  } else if (!step && draft.part && !awake(document).parts.some(({ id }) => id === draft.part))
    set({ draft: { ...draft, part: undefined, face: undefined, start: undefined } });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { id, part, before } = draft;
  const documentId = newIdOf(ids, "documents", home.id);
  const stepId = id && newIdOf(ids, "documents", home.id, "steps", id);
  const now = useServer.getState().file?.documents.find((each) => each.id === documentId);
  // By the names that these fields have in the file.
  const faceWith = (face: string | undefined) => face && withNewIds({ face }, home, ids).face;
  set({
    draft: {
      ...draft,
      face: faceWith(draft.face),
      start: faceWith(draft.start),
      documentId,
      id: stepId,
      part: part && newIdOf(ids, "documents", home.id, "parts", part),
      // Only ids are different.
      before: before && (files.threadIn(now, stepId) ?? before),
    },
  });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now) return;
  for (const [old, name] of renamedVariables(was, now, files.isMadeHere())) {
    const { draft } = get();
    if (!draft) return;
    const { pitch, distance, before } = draft;
    set({ draft: { ...draft, ...renameInFormulas({ pitch, distance, before }, old, name) } });
  }
}

useServer.subscribe((now, before) => {
  // Another file can have a step with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelThread();
  else {
    if (now.newIds && now.newIds !== before.newIds) followIds(before.file, now.newIds);
    followed = now.newIds;
    if (now.file !== before.file) {
      followNames(before.file, now.file);
      follow();
    }
  }
});
files.useFile.subscribe(follow);

// One tool at a time. They ask first, but nothing may be left half open.
useWindow.subscribe(({ draft }) => {
  if (draft) cancelThread();
});
useSketch.subscribe(() => {
  if (isSketching()) cancelThread();
});
usePlane.subscribe(() => {
  if (isPlacing()) cancelThread();
});
useAreas.subscribe(({ picking }) => {
  if (picking) cancelThread();
});
usePickAgain.subscribe(({ where }) => {
  if (where) cancelThread();
});
useLoft.subscribe(() => {
  if (isLofting()) cancelThread();
});
useArray.subscribe(() => {
  if (isArraying()) cancelThread();
});
useMirroring.subscribe(() => {
  if (isMirroring()) cancelThread();
});
useBlend.subscribe(() => {
  if (isBlending()) cancelThread();
});
useShell.subscribe(() => {
  if (isShelling()) cancelThread();
});
