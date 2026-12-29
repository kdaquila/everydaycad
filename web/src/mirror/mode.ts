import { useAreas } from "@/area/state";
import { TOO_LATE, TWINS } from "@/extrude/mode";
import { holdPreview } from "@/extrude/look";
import type { EcadFile } from "@/format";
import { whyNotNow } from "@/inserting/mode";
import { isSame } from "@/isSame";
import { stepsIn } from "@/model/names";
import { shownParts } from "@/model/open";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, isOnlyCounted, type Picked, select, useSelection } from "@/model/selection";
import { isAfter } from "@/plane/bases";
import { isPlacing, usePlane } from "@/plane/state";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { isSketching, useSketch } from "@/sketch/state";
import { isMarker, type NewId, newIdOf, withNewIds } from "@/state/edits";
import * as files from "@/state/file";
import {
  closure,
  isMirror,
  isMirrorImage,
  isOfParts,
  isRepeating,
  whyNotRepeated,
} from "@/state/repeating";
import { say, useWindow } from "@/state/window";

import { draftOf, isEmpty, whyNotReady } from "./choices";
import { problemNow, want } from "./look";
import { flatOf } from "./pick";
import { type Draft, isMirroring, type Picking, useMirroring } from "./state";

/*
 * Mirroring a part, or steps of one, across something flat. Nothing is in the file until OK. The other
 * half joins the part, or becomes a part of its own.
 */

const { getState: get, setState: set } = useMirroring;

const stepIn = (id: string | undefined) =>
  files.currentDocument()?.steps.find((step) => step.id === id);

/** The step, if it is a mirror or makes a mirror image. */
function mirrorIn(id: string | undefined, document = files.currentDocument()) {
  const step = document?.steps.find((each) => each.id === id);
  return isMirror(step) || isMirrorImage(step) ? step : undefined;
}

// Starting

export const whyNotMirror = () =>
  whyNotNow() ?? (shownParts().length ? undefined : "There's nothing to mirror yet.");

function begin(draft: Draft) {
  cancelPickAgain();
  stopPicking();
  hover(null);
  useWindow.setState({ draft: undefined });
  select(null);
  set({ draft });
}

/** The first thing that is still missing, which the next click is then for. */
const missing = (draft: Draft): Picking | undefined =>
  isEmpty(draft) ? "what" : draft.across === undefined ? "across" : undefined;

/** Starts with what is selected: a part, steps of one, or the flat face or plane to go across. */
export function startMirror() {
  const problem = whyNotMirror();
  if (problem) {
    say(problem);
    return;
  }
  const { selected } = useSelection.getState();
  const steps = selected.filter(({ kind, name }) => kind === "step" && !isMarker(stepIn(name)));
  const isOfSteps = steps.some(({ name }) => !whyNotRepeated(stepIn(name), "mirror"));
  const flat = selected.flatMap((thing) => {
    const isPlane = thing.kind === "step" && isMarker(stepIn(thing.name));
    const taken = thing.kind === "face" || isPlane ? flatOf(thing) : "";
    return typeof taken === "object" && !isOnlyCounted(taken.on) ? [taken] : [];
  });
  const shown = shownParts().map(({ solid }) => solid.id);
  const only = shown.length === 1 ? shown[0] : undefined;
  const picked = selected.find(({ kind }) => kind === "part")?.part;
  const draft: Draft = {
    documentId: files.currentDocument()?.id ?? "",
    of: isOfSteps ? "steps" : "parts",
    part: isOfSteps ? undefined : (picked ?? flat[0]?.part ?? only),
    isNew: false,
    repeats: [],
    across: flat.length === 1 ? flat[0]!.on : undefined,
    isTouched: false,
  };
  begin({ ...draft, picking: missing(draft) });
  if (isOfSteps) for (const { name } of steps) toggleStep(name);
}

export const whyNotEditMirror = (id: string | undefined) =>
  whyNotNow() ?? (mirrorIn(id) ? undefined : "Select a mirror in the list first.");

export function editMirror(id: string | undefined) {
  const document = files.currentDocument();
  const problem = whyNotEditMirror(id);
  const step = mirrorIn(id);
  if (problem || !step || !document) say(problem ?? "");
  else begin(draftOf(step, document.id));
}

// Choosing

function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: true, ...chosen } });
}

/** What the next click is for. That alone changes nothing. */
export function pickFor(picking: Picking) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, picking: draft.picking === picking ? undefined : picking } });
}

export function chooseOf(of: Draft["of"]) {
  const { draft } = get();
  if (!draft || draft.id !== undefined || draft.of === of) return;
  // The part of the features is likely the one that is meant.
  const part = of === "parts" ? draft.part : undefined;
  const next: Draft = { ...draft, of, part, repeats: [], isNew: false };
  set({ draft: { ...next, picking: missing(next) } });
}

/** Whether the other half joins the part, or is a part of its own. */
export function chooseNew(isNew: boolean) {
  const { draft } = get();
  if (draft && draft.id === undefined && draft.of === "parts") choose({ isNew });
}

const LATE_PART = "That is made after this, so it can't be mirrored by it.";

/** A step that is clicked, in the view or in the list. A click on one that is in it takes it out. */
export function toggleStep(id: string | undefined) {
  const { draft } = get();
  const document = files.currentDocument();
  const step = stepIn(id);
  if (!draft || !document || !step) return;
  const { repeats, part } = draft;
  if (repeats.includes(step.id)) {
    leaveOut(step.id);
    return;
  }
  const holder = repeats.find((it) => {
    const other = stepIn(it);
    return isRepeating(other) && closure(document.steps, other).has(step.id);
  });
  const why = isOfParts(step)
    ? "That repeats whole parts. Switch to Part to mirror one of them."
    : whyNotRepeated(step, "mirror");
  if (step.id === draft.id) say("That is this mirror itself.");
  else if (why) say(why);
  else if (step.part !== part && (draft.id || repeats.length)) {
    const own = document.parts.find((it) => it.id === part)?.name;
    say(`That is on another part. This mirror is for ${own ?? "one part"}.`);
  } else if (isAfter({ on: `${step.id}/` }, draft.id)) say(LATE_PART);
  else if (holder) say(`${stepIn(holder)?.name ?? holder} brings that along already.`);
  else {
    const brought = isRepeating(step) ? closure(document.steps, step) : new Set<string>();
    choose({ part: step.part, repeats: [...repeats.filter((it) => !brought.has(it)), step.id] });
  }
}

/** The part to mirror. A mirror that joins stays on its part. */
export function choosePart(id: string | undefined) {
  const { draft } = get();
  const document = files.currentDocument();
  if (!draft || !document?.parts.some((it) => it.id === id)) return;
  if (draft.id && !draft.isNew) {
    say("This mirror belongs to its part. For another part, make a new one.");
    return;
  }
  choose({ part: id, picking: missing({ ...draft, part: id }) });
}

export function leaveOut(id: string) {
  const { draft } = get();
  if (!draft) return;
  const repeats = draft.repeats.filter((it) => it !== id);
  choose({
    repeats,
    ...(!repeats.length && { picking: "what", ...(!draft.id && { part: undefined }) }),
  });
  hover(null);
}

/** What was clicked to be mirrored: a face stands for its part, or for the step that made it. */
export function chooseWhat(thing: Picked | null) {
  const { draft } = get();
  if (!draft || !thing) return;
  if (draft.of === "parts") {
    if (thing.kind === "step") choosePart(stepIn(thing.name)?.part);
    else choosePart(thing.part);
  } else if (thing.kind === "step") toggleStep(thing.name);
  else if (thing.kind === "face") toggleStep(stepsIn(thing.name)[0]);
  else say("Click the feature itself, in the view or in the list.");
}

/** The flat face, plane or UCS to mirror across, by its name. */
export function chooseAcross(across: string) {
  const { draft } = get();
  if (!draft) return;
  if (isAfter({ on: across }, draft.id)) say(TOO_LATE);
  else if (isOnlyCounted(across)) say(TWINS);
  else choose({ across, picking: missing({ ...draft, across }) });
}

// Leaving

export function cancelMirror() {
  if (!isMirroring()) return;
  hover(null);
  useWindow.setState({ hovered: "" });
  set({ draft: undefined });
}

/** Why it can't be done yet. What the engine hasn't looked at yet doesn't hold it up. */
export const whyNotDone = (draft: Draft) => whyNotReady(draft) ?? problemNow();

export function finishMirror() {
  const { draft } = get();
  if (!draft) return;
  const isIdle = draft.before !== undefined && !draft.isTouched;
  const problem = isIdle ? undefined : whyNotDone(draft);
  const done = isIdle || problem ? undefined : want();
  if (problem || (!isIdle && !done?.step)) {
    say(problem ?? "");
    return;
  }
  const next = done && holdPreview(done.file);
  cancelMirror(); // First, or it would follow its own change.
  if (next) files.saveExtrude(() => next);
  const step = mirrorIn(done?.step ?? draft.id);
  if (step) select({ kind: "step", part: step.part, name: step.id });
}

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapeMirror() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.isTouched && !whyNotReady(draft)) finishMirror();
  else cancelMirror();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** What is clicked in the list counts like what is clicked in the view. */
useSelection.subscribe(({ selected }, was) => {
  const { draft } = get();
  if (!draft || selected === was.selected || !selected.length) return;
  if (useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const listed = selected.filter(({ kind }) => kind === "step" || kind === "part");
  select(null);
  for (const thing of listed) {
    const isPlane = thing.kind === "step" && isMarker(stepIn(thing.name));
    if (draft.picking === "across") {
      const flat = isPlane ? flatOf(thing) : "Click a flat face or a plane to mirror across.";
      if (typeof flat === "string") say(flat);
      else chooseAcross(flat.on);
    } else if (draft.picking === "what") chooseWhat(thing);
  }
});

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = mirrorIn(draft.id);
  if (document?.id !== draft.documentId || (draft.id !== undefined && !step)) {
    cancelMirror();
    return;
  }
  if (step && !isSame(step, draft.before)) {
    // What was changed here as well stays.
    set({ draft: draft.isTouched ? { ...draft, before: step } : draftOf(step, document.id) });
    return;
  }
  const repeats = draft.repeats.filter((it) => document.steps.some(({ id }) => id === it));
  const isThere = document.parts.some(({ id }) => id === draft.part);
  if (repeats.length === draft.repeats.length && (isThere || draft.part === undefined)) return;
  const isGone = !isThere || (draft.of === "steps" && !repeats.length && !draft.id);
  const next = { ...draft, repeats, part: isGone ? undefined : draft.part };
  set({ draft: { ...next, picking: isEmpty(next) ? "what" : draft.picking } });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { id, part, repeats, across } = draft;
  const documentId = newIdOf(ids, "documents", home.id);
  const stepId = id && newIdOf(ids, "documents", home.id, "steps", id);
  const now = useServer.getState().file?.documents.find((each) => each.id === documentId);
  set({
    draft: {
      ...draft,
      ...withNewIds({ part, repeats, across }, home, ids),
      documentId,
      id: stepId,
      // Only ids are different.
      before: mirrorIn(stepId, now) ?? draft.before,
    },
  });
}

const isOther = (now: { name: string | null; file: EcadFile | null }, was: typeof now) =>
  now.name !== was.name && now.file !== was.file;

useServer.subscribe((now, was) => {
  // Another file can have a step with the same id.
  if (isOther(now, was)) cancelMirror();
  else {
    if (now.newIds && now.newIds !== was.newIds) followIds(was.file, now.newIds);
    followed = now.newIds;
    if (now.file !== was.file) follow();
  }
});
files.useFile.subscribe((now, was) => {
  if (now.currentId !== was.currentId) follow();
});

// One tool at a time. They ask first, but nothing may be left half open.
const stopFor = (isBusy: () => boolean) => () => {
  if (isBusy()) cancelMirror();
};
useWindow.subscribe(stopFor(() => useWindow.getState().draft !== undefined));
useSketch.subscribe(stopFor(isSketching));
usePlane.subscribe(stopFor(isPlacing));
useAreas.subscribe(stopFor(() => useAreas.getState().picking !== undefined));
usePickAgain.subscribe(stopFor(() => usePickAgain.getState().where !== undefined));
