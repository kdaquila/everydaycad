import { isBlending, whyNotBesideBlend } from "@/blend/state";
import { isLofting, whyNotBesideLoft } from "@/loft/state";
import { isShelling, whyNotBesideShell } from "@/shell/state";
import { whyResting } from "@/state/resting";
import { whyNotBesideCombine } from "@/combining/state";
import { isDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadFile } from "@/format";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isSame } from "@/isSame";
import { whyNotBesideJoint } from "@/joint/state";
import { cancelPickAgain } from "@/model/pickAgain";
import { hover, select, useSelection } from "@/model/selection";
import { isNoting } from "@/notes/state";
import { isPlacing, whyNotBesidePlacing } from "@/plane/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import {
  type NewId,
  newIdOf,
  renamedVariables,
  renameInFormulas,
  valueProblem,
  withNewIds,
} from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { choiceOf, endsIn, FRESH, isChanged, withEnd, withJoint } from "./choice";
import { askWhen, isLooked, linkNow } from "./look";
import { type Choice, type Draft, type End, isLinking, useLinking } from "./state";

/*
 * Making a Motion Link between two joints, and changing one. They are picked in the list, or by a
 * click on a part that moves. Nothing is in the file until OK.
 */

const { getState: get, setState: set } = useLinking;

// Starting

function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  if (isPlacing()) return whyNotBesidePlacing();
  if (isNoting()) return "Finish the note first.";
  if (hasDraft()) return "Finish the new variable first.";
  if (isExtruding()) return whyNotBesideExtrude();
  if (isBlending()) return whyNotBesideBlend();
  if (isLofting()) return whyNotBesideLoft();
  if (isShelling()) return whyNotBesideShell();
  if (whyNotBesideCombine()) return whyNotBesideCombine();
  if (isDrilling()) return whyNotBesideHole();
  if (isQuick()) return whyNotBesideQuick();
  if (isDeleting()) return whyNotBesideDeleting();
  return useSketch.getState().open ? "Finish the sketch first." : whyNotBesideSection();
}

export function whyNotLink() {
  const document = files.currentDocument();
  return (
    whyNotNow() ??
    (document && endsIn(document).length > 1
      ? undefined
      : "A motion link ties two joints that turn or slide, so make those first.")
  );
}

const CLOSED = { draft: undefined, look: undefined, play: undefined, isFinishing: false };

function begin(choice: Choice, more: Partial<Draft> = {}) {
  cancelPickAgain();
  select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  useSketch.setState({ isPicking: false, aimed: undefined });
  const documentId = files.currentDocument()?.id ?? "";
  set({ ...CLOSED, draft: { ...choice, slot: 0, documentId, ...more, start: choice } });
}

/** Starts a new one, on the joints that are selected. */
export function startLink() {
  const chosen = useSelection.getState().selected.filter(({ kind }) => kind === "joint");
  begin(FRESH);
  for (const { name } of chosen.slice(0, 2)) chooseJoint(name);
}

/** Whether the joint isn't there any more. */
const isGone = (joint: string) => !files.jointIn(files.currentDocument(), joint);

export function editLink(id: string | undefined) {
  const link = files.linkIn(files.currentDocument(), id);
  const problem =
    whyNotNow() ?? (link ? whyResting(link) : "Select a motion link in the list first.");
  if (problem || !link) {
    say(problem ?? "");
    return;
  }
  // The next click is for a joint that is gone.
  const slot = !isGone(link.joints[0]) && isGone(link.joints[1]) ? 1 : 0;
  begin(choiceOf(link), { id: link.id, before: link, slot });
}

// Choosing

export function change(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...chosen }, play: undefined, isFinishing: false });
}

/** Takes a joint for the next click. */
export function chooseJoint(id: string) {
  const { draft } = get();
  const joint = files.jointIn(files.currentDocument(), id);
  if (!draft || !joint) return;
  const next = withJoint(draft, joint);
  say(typeof next === "string" ? next : "");
  if (typeof next === "object") change(next);
}

/** Takes what was picked from the list of all of them. */
export function chooseEnd(slot: 0 | 1, end: End) {
  const { draft } = get();
  if (draft) change(withEnd(draft, end, slot));
}

/** Takes the joint that a part moves by, if there is only one that it can be. */
export function choosePart(part: string) {
  const { draft } = get();
  const document = files.currentDocument();
  if (!draft || !document) return;
  const other = draft.ends[draft.slot === 0 ? 1 : 0]?.joint;
  const can = new Set(endsIn(document).map(({ joint }) => joint));
  const on = document.joints.filter(({ id, parts }) => can.has(id) && parts.includes(part));
  // It hangs on the first part of its joint, as a rule.
  const own = on.filter(({ parts }) => parts[1] === part);
  const [found, ...more] = (own.length ? own : on).filter(
    ({ id }, _, all) => all.length === 1 || id !== other,
  );
  if (found && !more.length) chooseJoint(found.id);
  else
    say(
      found
        ? "This part has several joints. Pick one in the list."
        : "This part has no joint that turns or slides.",
    );
}

/** While this is open, a joint that is clicked in the list is for the link. */
useSelection.subscribe(({ selected }) => {
  if (!isLinking()) return;
  const joint = selected.findLast(({ kind }) => kind === "joint");
  if (!joint) return;
  select(null);
  chooseJoint(joint.name);
});

// What is wrong

export function askFor({ ends }: Draft) {
  if (ends.some((end) => end && isGone(end.joint)))
    return "Pick another joint for the one that is gone.";
  if (!ends[0]) return "Pick the first joint in the list, or click a part that it moves.";
  return ends[1] ? undefined : "Pick the second joint in the list, or click a part that it moves.";
}

export function ratioProblem({ ratio }: Draft) {
  if (ratio.trim() && Number(ratio) === 0) return "It can't be 0, as nothing would move.";
  return valueProblem(ratio);
}

askWhen((draft) => !askFor(draft) && !ratioProblem(draft));

function whyNotAsked() {
  const { connection, engine } = useServer.getState();
  if (connection !== "connected") return "There's no connection to EverydayCAD right now.";
  return engine === "failed" ? "The engine isn't running, so it can't try the link." : undefined;
}

/** What the engine hasn't looked at yet doesn't hold it up. */
export function whyNotDone(draft: Draft) {
  const { look } = get();
  return (
    askFor(draft) ??
    ratioProblem(draft) ??
    whyNotAsked() ??
    (isLooked(look) ? look?.problem : undefined)
  );
}

/** Why going somewhere else can't finish it right now. By itself, OK waits for the engine. */
export const whyNotYet = (draft: Draft) =>
  whyNotDone(draft) ??
  (isLooked(get().look) || (draft.id && !isChanged(draft))
    ? undefined
    : "The engine is still trying the link. Try again in a moment.");

// Leaving

export function cancelLink() {
  if (!isLinking()) return;
  set(CLOSED);
  hover(null);
  useWindow.setState({ hovered: "" });
}

/** Leaves the panel, with the link selected. */
function leaveOn(id: string) {
  cancelLink();
  if (files.linkIn(files.currentDocument(), id)) select({ kind: "link", part: "", name: id });
}

/** If the engine is still at it, it is done as soon as that has an answer. */
export function finishLink() {
  // What plays was only to look at.
  if (get().play) set({ play: undefined });
  const { draft, look } = get();
  const file = files.openFile();
  if (!draft || !file) return;
  // What was wrong with it before is still in the file, and leaving changes nothing about that.
  if (draft.id && !isChanged(draft)) {
    leaveOn(draft.id);
    return;
  }
  const problem = whyNotDone(draft);
  if (problem) {
    set({ isFinishing: false });
    say(problem);
    return;
  }
  const link = linkNow(draft, file);
  if (!link || !isLooked(look)) {
    set({ isFinishing: true });
    return;
  }
  cancelLink(); // First, or it would follow its own change.
  files.putLink(link);
  leaveOn(link.id);
}

/** Esc keeps what was done, and closes what has nothing filled in. Gives back whether it was for this. */
export function escapeLink() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (askFor(draft) && !isChanged(draft)) cancelLink();
  else finishLink();
  return true;
}

useLinking.subscribe(({ look, isFinishing }, before) => {
  if (isFinishing && look !== before.look && isLooked(look)) finishLink();
});

// Keeping up with the file

let followed = useServer.getState().newIds;

const kept = (end: End | undefined) => (end && !isGone(end.joint) ? end : undefined);

/** Undo, another program or another document can take it away, or one of its joints. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const link = files.linkIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id && !link)) {
    cancelLink();
    return;
  }
  if (link && !isSame(link, draft.before)) {
    const start = choiceOf(link);
    // What was changed here stays, and the rest is as it is in the file now.
    change({ ...(!isChanged(draft) && start), before: link, start });
    return;
  }
  const [one, two] = draft.ends;
  if (!draft.id && draft.ends.some((end) => end && isGone(end.joint)))
    change({ ends: [kept(one), kept(two)] });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { id, before } = draft;
  const ownId = id && newIdOf(ids, "documents", home.id, "links", id);
  const next = (end: End | undefined) =>
    end && { ...end, joint: newIdOf(ids, "documents", home.id, "joints", end.joint) };
  const moved = ({ ends: [one, two], ...rest }: Choice): Choice => ({
    ...rest,
    ends: [next(one), next(two)],
  });
  set({
    draft: {
      ...draft,
      ends: moved(draft).ends,
      start: moved(draft.start),
      id: ownId,
      before: before && ownId ? { ...withNewIds(before, home, ids), id: ownId } : undefined,
      documentId: newIdOf(ids, "documents", home.id),
    },
  });
}

/** The ratio has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now || !isLinking()) return;
  for (const [old, name] of renamedVariables(was, now, files.isMadeHere())) {
    const { draft } = get();
    if (!draft) return;
    const renamed = (ratio: string) => renameInFormulas({ ratio }, old, name).ratio;
    set({
      draft: {
        ...draft,
        ratio: renamed(draft.ratio),
        start: { ...draft.start, ratio: renamed(draft.start.ratio) },
        before: draft.before && renameInFormulas(draft.before, old, name),
      },
    });
  }
}

useServer.subscribe((now, before) => {
  // Another file can have a link with the same id.
  if (now.name !== before.name && now.file !== before.file) {
    cancelLink();
    return;
  }
  if (now.newIds && now.newIds !== before.newIds) followIds(before.file, now.newIds);
  followed = now.newIds;
  if (now.file !== before.file) {
    followNames(before.file, now.file);
    follow();
  }
});
files.useFile.subscribe((now, before) => {
  // A document that only gets another id is still the same one.
  if (now.currentId !== before.currentId && useServer.getState().newIds === followed) cancelLink();
});
