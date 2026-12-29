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
import { isAfter, pickOf } from "@/plane/bases";
import { isPlacing, usePlane } from "@/plane/state";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { isSketching, useSketch } from "@/sketch/state";
import {
  type NewId,
  newIdOf,
  newItemIdOf,
  renamedVariables,
  renameInFormulas,
  withNewIds,
} from "@/state/edits";
import * as files from "@/state/file";
import {
  closure,
  type CopyNumber,
  inCopyOrder,
  isArray,
  isArrayCopy,
  isOfParts,
  isRepeating,
  whyNotRepeated,
} from "@/state/repeating";
import { say, useWindow } from "@/state/window";

import { ASK_WHAT, draftOf, isEmpty, START, whyNotReady } from "./choices";
import { problemNow, want } from "./look";
import { type Draft, isArraying, type Picking, type ShapeKind, useArray } from "./state";

/*
 * Repeating steps of a part, or whole parts. Nothing is in the file until OK. What a click in the view
 * is for changes along the way, and `picking` says so.
 */

const { getState: get, setState: set } = useArray;

const stepIn = (id: string | undefined) =>
  files.currentDocument()?.steps.find((step) => step.id === id);

// Starting

export const whyNotArray = () =>
  whyNotNow() ?? (shownParts().length ? undefined : "There's nothing to repeat yet.");

function begin(draft: Draft) {
  cancelPickAgain();
  stopPicking();
  hover(null);
  useWindow.setState({ draft: undefined });
  select(null);
  set({ draft });
}

/** Starts with what is selected: whole parts, or the steps that made the faces. */
export function startArray() {
  const problem = whyNotArray();
  if (problem) {
    say(problem);
    return;
  }
  const { selected } = useSelection.getState();
  const isOfWhole = selected.some(({ kind }) => kind === "part");
  begin({
    ...START,
    documentId: files.currentDocument()?.id ?? "",
    of: isOfWhole ? "parts" : "steps",
    repeats: [],
    parts: [],
    picking: "what",
    isTouched: false,
  });
  const fits = (kind: Picked["kind"]) =>
    isOfWhole ? kind === "part" : kind === "face" || kind === "step";
  for (const thing of selected) if (fits(thing.kind)) chooseWhat(thing);
}

export const whyNotEditArray = (id: string | undefined) =>
  whyNotNow() ??
  (files.arrayIn(files.currentDocument(), id) ? undefined : "Select an array in the list first.");

export function editArray(id: string | undefined) {
  const document = files.currentDocument();
  const problem = whyNotEditArray(id);
  const step = files.arrayIn(document, id);
  if (problem || !step || !document) say(problem ?? "");
  else begin(draftOf(step, document.id));
}

// Choosing

/** Changes something in the panel. */
export function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: true, ...chosen } });
}

/** What the next click is for. That alone changes nothing. */
export function pickFor(picking: Picking | undefined) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, picking: draft.picking === picking ? undefined : picking } });
}

/** The first thing that is still missing, which the next click is then for. */
function missing(draft: Draft): Picking | undefined {
  const { kind, way, axis, path, first } = draft;
  if (isEmpty(draft)) return "what";
  if (kind === "curve") return path.length ? undefined : "path";
  if (kind === "points") return first === undefined ? "point" : undefined;
  return axis === undefined && (kind === "circle" || (kind === "line" && way === "axis"))
    ? "axis"
    : undefined;
}

export function chooseOf(of: Draft["of"]) {
  const { draft } = get();
  if (!draft || draft.id !== undefined || draft.of === of) return;
  set({ draft: { ...draft, of, part: undefined, repeats: [], parts: [], picking: "what" } });
}

/** An axis that nobody picked is only a start, and another one is likelier for each shape. */
const LIKELY: Partial<Record<ShapeKind, string>> = { line: "X", circle: "Z" };

export function chooseKind(kind: ShapeKind) {
  const { draft } = get();
  if (!draft || draft.kind === kind) return;
  const isPicked = draft.axis?.includes("/");
  const next: Draft = {
    ...draft,
    kind,
    axis: isPicked ? draft.axis : LIKELY[kind],
    // Copies at points have other numbers.
    skip: kind === "points" || draft.kind === "points" ? [] : draft.skip,
    isTouched: draft.isTouched || draft.id !== undefined,
  };
  // A round face is what most circles go around, so the next click can be for that.
  const picking = missing(next) ?? (kind === "circle" && !isPicked ? "axis" : undefined);
  set({ draft: { ...next, picking } });
}

const LATE_PART = "That is made after this array, so it can't be in it.";

const nameOf = (id: string) => stepIn(id)?.name ?? id;

/** A step that is clicked, in the view or in the list. A click on one that is in it takes it out. */
export function toggleStep(id: string | undefined) {
  const { draft } = get();
  const document = files.currentDocument();
  const step = stepIn(id);
  if (!draft || !document || !step) return;
  const { repeats, part } = draft;
  const isTheirs = draft.of === "parts";
  if (repeats.includes(step.id)) {
    leaveOut(step.id);
    return;
  }
  const holder = repeats.find((it) => {
    const other = stepIn(it);
    return isRepeating(other) && closure(document.steps, other).has(step.id);
  });
  const why = isTheirs
    ? isOfParts(step)
      ? undefined
      : "This repeats whole parts. Switch to Features to repeat steps."
    : isOfParts(step)
      ? "That repeats whole parts. Switch to Parts to repeat it."
      : whyNotRepeated(step);
  if (step.id === draft.id) say("That is this array itself.");
  else if (why) say(why);
  else if (!isTheirs && step.part !== part && (draft.id || repeats.length)) {
    const own = document.parts.find((it) => it.id === part)?.name;
    say(`That is on another part. This array is for ${own ?? "one part"}.`);
  } else if (isAfter({ on: `${step.id}/` }, draft.id)) say(LATE_PART);
  else if (holder) say(`${nameOf(holder)} brings that along already.`);
  else {
    const brought = isRepeating(step) ? closure(document.steps, step) : new Set<string>();
    const kept = repeats.filter((it) => !brought.has(it));
    choose({
      ...(!isTheirs && { part: step.part }),
      repeats: [...kept, step.id],
      parts: draft.parts.filter((it) => !(isArray(step) && step.parts?.includes(it))),
    });
  }
}

/** The same for a whole part. A copy that another array made stands for that array. */
export function togglePart(id: string | undefined) {
  const { draft } = get();
  const document = files.currentDocument();
  if (!draft || !document || id === undefined) return;
  if (!document.parts.some((it) => it.id === id)) return;
  const copy = document.steps.filter(isArrayCopy).find(({ part }) => part === id);
  const maker = document.steps.find(({ part }) => part === id);
  if (draft.parts.includes(id)) leaveOut(id);
  else if (copy) toggleStep(copy.array);
  else if (maker && isAfter({ on: `${maker.id}/` }, draft.id)) say(LATE_PART);
  else {
    const holder = draft.repeats.find((it) => {
      const other = stepIn(it);
      return isArray(other) && other.parts?.includes(id);
    });
    if (holder) say(`${nameOf(holder)} brings that along already.`);
    else choose({ parts: [...draft.parts, id] });
  }
}

export function leaveOut(id: string) {
  const { draft } = get();
  if (!draft) return;
  const repeats = draft.repeats.filter((it) => it !== id);
  const parts = draft.parts.filter((it) => it !== id);
  const isNothing = !repeats.length && !parts.length;
  choose({
    repeats,
    parts,
    ...(isNothing && !draft.id && { part: undefined }),
    ...(isNothing && { picking: "what" }),
  });
  hover(null);
}

/** What was clicked to be repeated: a face stands for the step that made it. */
export function chooseWhat(thing: Picked | null) {
  const { draft } = get();
  if (!draft) return;
  if (draft.of === "parts") {
    if (thing?.kind === "step") toggleStep(thing.name);
    else togglePart(thing?.part);
  } else if (thing?.kind === "step") toggleStep(thing.name);
  else if (thing?.kind === "face") toggleStep(stepsIn(thing.name)[0]);
  else if (thing) say(ASK_WHAT.steps);
}

/** What it goes along or around, by its name. */
export function chooseAxis(axis: string | undefined) {
  const { draft } = get();
  if (!draft) return;
  if (axis !== undefined && isAfter({ on: axis }, draft.id)) say(TOO_LATE);
  else if (axis !== undefined && isOnlyCounted(axis)) say(TWINS);
  else choose({ axis, picking: missing({ ...draft, axis: axis ?? "" }) });
}

/** The point of a sketch where the original is. The copies go to its other ones. */
export function choosePoint(sketch: string, first: string) {
  const { draft } = get();
  if (!draft) return;
  if (isAfter({ on: `${sketch}/` }, draft.id)) {
    say(TOO_LATE);
    return;
  }
  const skip = draft.sketch === sketch ? draft.skip.filter((it) => it !== first) : [];
  choose({ sketch, first, skip, picking: missing({ ...draft, sketch, first }) });
}

/** Leaves a copy out, or brings it back. */
export function toggleCopy(copy: CopyNumber) {
  const { draft } = get();
  if (!draft) return;
  const { skip } = draft;
  const isSkipped = skip.includes(copy);
  choose({ skip: isSkipped ? skip.filter((it) => it !== copy) : inCopyOrder([...skip, copy]) });
  hover(null);
}

// Leaving

export function cancelArray() {
  if (!isArraying()) return;
  hover(null);
  useWindow.setState({ hovered: "" });
  set({ draft: undefined });
}

/** Why it can't be done yet. What the engine hasn't looked at yet doesn't hold it up. */
export const whyNotDone = (draft: Draft) => whyNotReady(draft) ?? problemNow();

export function finishArray() {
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
  cancelArray(); // First, or it would follow its own change.
  if (next) files.saveExtrude(() => next);
  const step = files.arrayIn(files.currentDocument(), done?.step ?? draft.id);
  if (step) select({ kind: "step", part: step.part ?? "", name: step.id });
}

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapeArray() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.isTouched && !isEmpty(draft)) finishArray();
  else cancelArray();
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
    const taken = draft.picking === "axis" ? pickOf("axis", thing) : undefined;
    if (typeof taken === "object") chooseAxis(taken.on);
    else if (draft.picking === "what") chooseWhat(thing);
  }
});

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = files.arrayIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id !== undefined && !step)) {
    cancelArray();
    return;
  }
  if (step && !isSame(step, draft.before)) {
    // What was changed here as well stays.
    set({ draft: draft.isTouched ? { ...draft, before: step } : draftOf(step, document.id) });
    return;
  }
  const there = new Set([...document.steps, ...document.parts].map(({ id }) => id));
  const repeats = draft.repeats.filter((it) => there.has(it));
  const parts = draft.parts.filter((it) => there.has(it));
  if (repeats.length === draft.repeats.length && parts.length === draft.parts.length) return;
  const next = { ...draft, repeats, parts };
  if (isEmpty(next) && !draft.id) next.part = undefined;
  set({ draft: { ...next, picking: isEmpty(next) ? "what" : draft.picking } });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { id, part, repeats, parts, axis, path, sketch } = draft;
  const documentId = newIdOf(ids, "documents", home.id);
  const stepId = id && newIdOf(ids, "documents", home.id, "steps", id);
  const now = useServer.getState().file?.documents.find((each) => each.id === documentId);
  const itemNow = (item: string) =>
    sketch === undefined ? item : newItemIdOf(ids, home.id, sketch, item);
  set({
    draft: {
      ...draft,
      ...withNewIds({ part, repeats, parts, axis, path, sketch }, home, ids),
      documentId,
      id: stepId,
      first: draft.first && itemNow(draft.first),
      skip: draft.skip.map((it) => (typeof it === "string" ? itemNow(it) : it)),
      // Only ids are different.
      before: files.arrayIn(now, stepId) ?? draft.before,
    },
  });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now) return;
  for (const [old, name] of renamedVariables(was, now, files.isMadeHere())) {
    const { draft } = get();
    if (!draft) return;
    const { count, distance, angle, turn, by } = draft;
    const renamed = (typed: string) => renameInFormulas({ distance: typed }, old, name).distance;
    const [x, y, z] = by;
    set({
      draft: {
        ...draft,
        count: renamed(count),
        distance: renamed(distance),
        angle: renamed(angle),
        turn: renamed(turn),
        by: [renamed(x), renamed(y), renamed(z)],
        before: draft.before && renameInFormulas(draft.before, old, name),
      },
    });
  }
}

const isOther = (now: { name: string | null; file: EcadFile | null }, was: typeof now) =>
  now.name !== was.name && now.file !== was.file;

useServer.subscribe((now, was) => {
  // Another file can have a step with the same id.
  if (isOther(now, was)) cancelArray();
  else {
    if (now.newIds && now.newIds !== was.newIds) followIds(was.file, now.newIds);
    followed = now.newIds;
    if (now.file !== was.file) {
      followNames(was.file, now.file);
      follow();
    }
  }
});
files.useFile.subscribe((now, was) => {
  if (now.currentId !== was.currentId) follow();
});

// One tool at a time. They ask first, but nothing may be left half open.
const stopFor = (isBusy: () => boolean) => () => {
  if (isBusy()) cancelArray();
};
useWindow.subscribe(stopFor(() => useWindow.getState().draft !== undefined));
useSketch.subscribe(stopFor(isSketching));
usePlane.subscribe(stopFor(isPlacing));
useAreas.subscribe(stopFor(() => useAreas.getState().picking !== undefined));
usePickAgain.subscribe(stopFor(() => usePickAgain.getState().where !== undefined));
