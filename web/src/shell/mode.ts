import { isArraying, useArray, whyNotBesideArray } from "@/array/state";
import { isMirroring, useMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isBlending, useBlend, whyNotBesideBlend } from "@/blend/state";
import { useAreas } from "@/area/state";
import { whyNotBesideCombine } from "@/combining/state";
import { isLofting, useLoft, whyNotBesideLoft } from "@/loft/state";
import { whyNotBesideDeleting } from "@/deleting/state";
import { holdPreview } from "@/extrude/look";
import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadFile, Shell } from "@/format";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideJoint } from "@/joint/state";
import { isSame } from "@/isSame";
import { shownParts } from "@/model/open";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, isOnlyCounted, type Picked, select, useSelection } from "@/model/selection";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { isSketching, useSketch } from "@/sketch/state";
import { type NewId, newIdOf, renamedVariables, renameInFormulas, withNewIds } from "@/state/edits";
import { awake } from "@/state/combining";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";
import { isThreading, useThread, whyNotBesideThread } from "@/thread/state";

import { askForFace, choicesOf, facesIn, fileWith, hasFaces, whyNotReady } from "./choices";
import { faceCalled, problemNow } from "./look";
import { type Draft, isShelling, type List, useShell, type Wall, whyNotBesideShell } from "./state";

/* Hollowing out a part, and changing that. Nothing is in the file until OK. */

const { getState: get, setState: set } = useShell;

const THICKNESS = "2";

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

export const whyNotShell = () =>
  whyNotNow() ?? (shownParts().length ? undefined : "There's no part to hollow out yet.");

/** Starts with the faces that are selected, or else with the part of whatever is. */
export function startShell() {
  const { selected } = useSelection.getState();
  const document = files.currentDocument();
  const parts = shownParts().map(({ solid }) => solid.id);
  const [one, ...others] = new Set(selected.map(({ part }) => part).filter(Boolean));
  const picked = others.length ? undefined : one;
  const part = parts.length === 1 ? parts[0] : parts.find((id) => id === picked);
  begin({
    documentId: document?.id ?? "",
    part,
    thickness: THICKNESS,
    open: [],
    walls: [],
    isOutward: false,
    active: "open",
    isTouched: false,
  });
  for (const thing of selected) if (thing.kind === "face") chooseFace(thing);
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

export const whyNotEditShell = (id: string | undefined) =>
  whyNotNow() ??
  (files.shellIn(files.currentDocument(), id) ? undefined : "Select a shell in the list first.");

/** Opens a shell. If a face of it is lost, it asks for another one. */
export function editShell(id: string | undefined) {
  const problem = whyNotEditShell(id);
  const document = files.currentDocument();
  const step = files.shellIn(document, id);
  if (problem || !step || !document) {
    say(problem ?? "");
    return;
  }
  const at = `documents/${document.id}/steps/${step.id}/`;
  const lost = useServer
    .getState()
    .solids?.problems.find(({ where, choices }) => where.startsWith(at) && choices?.length);
  const [, wall, face] =
    /^(?:open|walls\/item (\d+)\/faces)\/item (\d+)$/.exec(lost?.where.slice(at.length) ?? "") ??
    [];
  const list = wall ? Number(wall) - 1 : "open";
  begin({
    ...draftOf(step, document.id),
    ...(face && { replacing: { list, place: Number(face) - 1 } }),
  });
}

/** What the panel shows for a step that is in the file. */
const draftOf = (step: Shell, documentId: string): Draft => ({
  ...choicesOf(step),
  id: step.id,
  before: step,
  documentId,
  part: step.part,
  active: "open",
  isTouched: false,
});

// Choosing

/** Changes something in the panel. */
function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: true, ...chosen } });
}

const withWall = ({ walls }: Draft, place: number, change: Partial<Wall>) =>
  walls.map((wall, at) => (at === place ? { ...wall, ...change } : wall));

/** The usual thickness, or that of one of the other walls. */
export function chooseThickness(wall: number | undefined, thickness: string) {
  const { draft } = get();
  if (draft)
    choose(wall === undefined ? { thickness } : { walls: withWall(draft, wall, { thickness }) });
}

export const chooseWay = (isOutward: boolean) => choose({ isOutward });

/** Hollows out another part. The faces that were picked aren't on that one. */
export function choosePart(part: string) {
  const { draft } = get();
  if (!draft || draft.id || !part || part === draft.part) return;
  const walls = draft.walls.map((wall) => ({ ...wall, faces: [] }));
  say(""); // It can be about the other part.
  choose({ part, open: [], walls, replacing: undefined });
}

/** Lets the next clicks go to this list. That alone changes nothing. */
export function pickFor(active: List) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, active, replacing: undefined } });
}

export function addWall() {
  const { draft } = get();
  if (!draft) return;
  // One that is still empty will do.
  const empty = draft.walls.findIndex(({ faces }) => !faces.length);
  if (empty >= 0) {
    pickFor(empty);
    return;
  }
  const walls = [...draft.walls, { faces: [], thickness: draft.thickness }];
  set({ draft: { ...draft, walls, active: walls.length - 1, replacing: undefined } });
}

export function removeWall(place: number) {
  const { draft } = get();
  if (!draft) return;
  const walls = draft.walls.filter((_, at) => at !== place);
  choose({ walls, active: "open", replacing: undefined });
  hover(null);
}

export function removeFace(list: List, place: number) {
  const { draft } = get();
  if (!draft) return;
  const faces = facesIn(draft, list).filter((_, at) => at !== place);
  const change = list === "open" ? { open: faces } : { walls: withWall(draft, list, { faces }) };
  choose({ ...change, active: list, replacing: undefined });
  hover(null);
}

/** Asks for another face instead of one that is lost, or no longer. */
export function pickAgain(list: List, place: number) {
  const { draft } = get();
  if (!draft) return;
  const isSameOne = draft.replacing?.list === list && draft.replacing.place === place;
  set({ draft: { ...draft, replacing: isSameOne ? undefined : { list, place } } });
}

const TWINS =
  "Something else looks just like this, so the file couldn't tell them apart. Pick another.";

/** The face that was clicked, or why it can't be that one. Clicking it again leaves it out. */
export function chooseFace(thing: Picked | null) {
  const { draft } = get();
  if (!thing || !draft) return;
  const { kind, name, part } = thing;
  if (kind !== "face") say(askForFace(draft));
  else if (isOnlyCounted(name)) say(TWINS);
  else if (part !== draft.part && (draft.id || hasFaces(draft))) {
    const own = files.currentDocument()?.parts.find(({ id }) => id === draft.part)?.name;
    say(`That is a face of another part. This shell is for ${own ?? "one part"}.`);
  } else takeFace({ ...draft, part }, name);
}

function takeFace(draft: Draft, name: string) {
  const { active, replacing, part } = draft;
  const face = faceCalled(name, part);
  // The file may call it something else.
  const isIt = (other: string) => other === name || (face && faceCalled(other, part) === face);
  const wasHere = !replacing && facesIn(draft, active).some(isIt);
  /** Every face is in one list only. */
  const next = (list: List) => {
    const faces = facesIn(draft, list);
    if (replacing)
      return faces.flatMap((each, place) => {
        if (replacing.list === list && replacing.place === place) return [name];
        return isIt(each) ? [] : [each];
      });
    const others = faces.filter((each) => !isIt(each));
    return list === active && !wasHere ? [...others, name] : others;
  };
  hover(null);
  choose({
    part,
    open: next("open"),
    walls: draft.walls.map((wall, at) => ({ ...wall, faces: next(at) })),
    replacing: undefined,
  });
}

// Leaving

export function cancelShell() {
  if (!isShelling()) return;
  set({ draft: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
}

/** Why it can't be done yet. What the engine hasn't looked at yet doesn't hold it up. */
export const whyNotDone = (draft: Draft) => whyNotReady(draft) ?? problemNow();

export function finishShell() {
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
  cancelShell(); // First, or it would follow its own change.
  files.saveExtrude(() => next);
  const step = files.shellIn(files.currentDocument(), done.step);
  if (step) select({ kind: "step", part: step.part, name: step.id });
}

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapeShell() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.isTouched && draft.part) finishShell();
  else cancelShell();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** What there is to save of it, to see whether it was changed here. */
const chosen = (draft: Draft) => ({
  thickness: draft.thickness,
  open: draft.open,
  walls: draft.walls.filter(({ faces }) => faces.length),
  isOutward: draft.isOutward,
});

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = files.shellIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id && !step)) {
    cancelShell();
    return;
  }
  if (step && !isSame(step, draft.before)) {
    // What was changed here as well stays.
    const isKept = draft.before && !isSame(chosen(draft), choicesOf(draft.before));
    const next = isKept
      ? {}
      : { ...choicesOf(step), active: "open" as const, replacing: undefined };
    set({ draft: { ...draft, before: step, part: step.part, ...next } });
  } else if (!step && draft.part && !awake(document).parts.some(({ id }) => id === draft.part)) {
    const walls = draft.walls.map((wall) => ({ ...wall, faces: [] }));
    set({ draft: { ...draft, part: undefined, open: [], walls, replacing: undefined } });
  }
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
  set({
    draft: {
      ...draft,
      ...withNewIds({ open: draft.open, walls: draft.walls }, home, ids),
      documentId,
      id: stepId,
      part: part && newIdOf(ids, "documents", home.id, "parts", part),
      // Only ids are different.
      before: before && (files.shellIn(now, stepId) ?? before),
    },
  });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now) return;
  for (const [old, name] of renamedVariables(was, now, files.isMadeHere())) {
    const { draft } = get();
    if (!draft) return;
    const { thickness, walls, before } = draft;
    set({ draft: { ...draft, ...renameInFormulas({ thickness, walls, before }, old, name) } });
  }
}

useServer.subscribe((now, before) => {
  // Another file can have a step with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelShell();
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
  if (draft) cancelShell();
});
useSketch.subscribe(() => {
  if (isSketching()) cancelShell();
});
usePlane.subscribe(() => {
  if (isPlacing()) cancelShell();
});
useAreas.subscribe(({ picking }) => {
  if (picking) cancelShell();
});
usePickAgain.subscribe(({ where }) => {
  if (where) cancelShell();
});
useThread.subscribe(() => {
  if (isThreading()) cancelShell();
});
useLoft.subscribe(() => {
  if (isLofting()) cancelShell();
});
useArray.subscribe(() => {
  if (isArraying()) cancelShell();
});
useMirroring.subscribe(() => {
  if (isMirroring()) cancelShell();
});
useBlend.subscribe(() => {
  if (isBlending()) cancelShell();
});
