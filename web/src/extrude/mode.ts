import { whyNotBesideDeleting } from "@/deleting/state";
import { Vector3 } from "three";

import { hideAreas, isChosen, showAreas } from "@/area/mode";
import { areasOf } from "@/area/areas";
import { useAreas } from "@/area/state";
import { isBlending, whyNotBesideBlend } from "@/blend/state";
import type { EcadFile, Extrude } from "@/format";
import { isSame } from "@/isSame";
import { fits } from "@/model/fits";
import { shownParts } from "@/model/open";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, isOnlyCounted, type Picked, select } from "@/model/selection";
import { isNoting, useNotes } from "@/notes/state";
import { isAfter, isInFile } from "@/plane/bases";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { whyNotBesideSection } from "@/section/state";
import type { AreaShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { placeOf } from "@/sketch/built";
import { selectedStep } from "@/sketch/mode";
import { planeOf, toSpace } from "@/sketch/plane";
import { isUsed } from "@/sketch/shown";
import { isSketching, useSketch } from "@/sketch/state";
import { type NewId, newIdOf, renamedVariables, renameInFormulas, withNewIds } from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { fileWith, madeBefore, usualReverse, whyNotOperation, whyNotReady } from "./choices";
import { holdPreview, problemNow } from "./look";
import {
  type Draft,
  type Goes,
  isExtruding,
  type Typed,
  useExtrude,
  whyNotBesideExtrude,
} from "./state";

/* Making an extrude or a cut, and changing one. Nothing is in the file until OK. */

const { getState: get, setState: set } = useExtrude;

const DISTANCE = "10";

// Starting

function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (isNoting()) return "Finish the note first.";
  if (hasDraft()) return "Finish the new variable first.";
  if (isBlending()) return whyNotBesideBlend();
  return whyNotBesideExtrude() ?? whyNotBesideDeleting() ?? whyNotBesideSection();
}

const sketches = () =>
  files.currentDocument()?.steps.filter((step) => step.kind === "sketch") ?? [];

export const whyNotExtrude = () =>
  whyNotNow() ?? (sketches().length ? undefined : "Draw a closed shape in a sketch first.");

/** Starts with the sketch that is selected, or else with the only one that nothing uses yet. */
export function startExtrude() {
  const document = files.currentDocument();
  const selected = files.sketchIn(document, selectedStep());
  const [unused, ...others] = sketches().filter(({ id }) => !isUsed(id, document));
  begin({
    documentId: document?.id ?? "",
    operation: "new",
    goes: "distance",
    distance: DISTANCE,
    back: "",
    reverse: false,
    keepsLines: false,
    isPickingFace: false,
    isTouched: false,
  });
  const sketch = selected ?? (others.length ? undefined : unused);
  if (sketch) chooseSketch(sketch.id);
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

export const whyNotEditExtrude = (id: string | undefined) =>
  whyNotNow() ??
  (files.extrudeIn(files.currentDocument(), id)
    ? undefined
    : "Select an extrude or a cut in the list first.");

/** Opens an extrude or a cut. If the face it went up to is lost, it asks for another one. */
export function editExtrude(id: string | undefined) {
  const problem = whyNotEditExtrude(id);
  const document = files.currentDocument();
  const step = files.extrudeIn(document, id);
  if (problem || !step || !document) {
    say(problem ?? "");
    return;
  }
  const where = `documents/${document.id}/steps/${step.id}/extent/face`;
  const trouble = useServer.getState().solids?.problems.find((each) => each.where === where);
  const face = step.extent.kind === "face" ? step.extent.face : "";
  // It can also be there and not work, like when it is behind the sketch.
  const isThere =
    trouble?.choices?.some(({ name }) => name === face) ||
    shownParts().some(({ solid }) => solid.faces.some((each) => fits(face, each, solid.faces)));
  const isLost = trouble && !isThere;
  const draft = draftOf(step, document.id);
  begin(isLost ? { ...draft, face: undefined, lost: draft.face, isPickingFace: true } : draft);
  showAreas(step.sketch, listed(step));
}

const listed = ({ areas }: Extrude) => areas?.map(({ around }) => around);

/** What the panel shows for a step that is in the file. */
function draftOf(step: Extrude, documentId: string): Draft {
  const { extent } = step;
  const isDistance = extent.kind === "distance";
  return {
    id: step.id,
    before: step,
    documentId,
    sketch: step.sketch,
    operation: step.operation,
    part: step.part,
    goes: extent.kind,
    face: extent.kind === "face" ? extent.face : undefined,
    distance: isDistance ? String(extent.distance) : DISTANCE,
    back: isDistance ? String(extent.back ?? "") : "",
    reverse: step.reverse ?? false,
    keepsLines: step.keep_lines ?? false,
    isPickingFace: false,
    isTouched: false,
  };
}

// Choosing

/** Changes something in the panel. */
export function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: true, ...chosen } });
}

/** Takes another sketch, whole or only one area of it. */
export function chooseSketch(id: string, area?: AreaShape, isTouched = area !== undefined) {
  const { draft } = get();
  const document = files.currentDocument();
  const sketch = files.sketchIn(document, id);
  if (!draft || !sketch) return;
  const made = madeBefore(document);
  const own = made.find((part) => part.id === sketch.part);
  // A sketch that isn't on a part is most likely for the next one.
  const operation = own ? "add" : "new";
  const next = {
    ...draft,
    isTouched: draft.isTouched || isTouched,
    sketch: id,
    operation,
    part: (own ?? made.at(-1))?.id,
    reverse: false,
    goes: draft.goes === "all" ? "distance" : draft.goes,
  } as const;
  // The only one there is stays the whole sketch, whatever is drawn in it later.
  const isAll = area?.is_in_whole && areasOf(id).filter((each) => each.is_in_whole).length === 1;
  set({ draft: next });
  showAreas(id, area && !isAll ? [area.around] : undefined);
  turnToFace();
}

export function chooseOperation(operation: Extrude["operation"]) {
  const { draft } = get();
  const document = files.currentDocument();
  if (!draft) return;
  const problem = whyNotOperation(operation, draft, document);
  if (problem) {
    say(problem);
    return;
  }
  const sketch = files.sketchIn(document, draft.sketch);
  // Whoever turned it round meant that.
  const isUsual = draft.reverse === usualReverse(draft.operation, sketch);
  choose({
    operation,
    ...(isUsual && { reverse: usualReverse(operation, sketch) }),
    ...(draft.goes === "all" && operation !== "cut" && { goes: "distance" }),
  });
  turnToFace();
}

export function chooseGoes(goes: Goes) {
  const { draft } = get();
  if (draft) choose({ goes, isPickingFace: goes === "face" && !draft.face });
  turnToFace();
}

/** A face is on one side only, so that says which way to go. */
function turnToFace() {
  const { draft } = get();
  const side = draft?.goes === "face" && draft.face ? sideOf(draft.face) : 0;
  if (draft && side !== 0) set({ draft: { ...draft, reverse: side < 0 } });
}

/** Whether a face is on the side that the sketch faces, or on neither. */
function sideOf(name: string) {
  const { draft } = get();
  const sketch = files.sketchIn(files.currentDocument(), draft?.sketch);
  const place = sketch && placeOf(sketch);
  if (!place) return 0;
  const { plane } = place;
  const { picking } = useAreas.getState();
  const areas = areasOf(draft?.sketch);
  const taken = picking && areas.find((area) => isChosen(area, picking));
  const outline = (taken ?? areas[0])?.outlines[0] ?? [[0, 0]];
  const from = new Vector3();
  for (const at of outline) from.addScaledVector(toSpace(plane, at), 1 / outline.length);
  for (const { solid } of shownParts()) {
    const face = solid.faces.find((each) => fits(name, each, solid.faces));
    if (!face) continue;
    const spot = new Vector3();
    if (face.plane) {
      // It goes on for ever, so this is where the push would meet it.
      const { at, out } = planeOf(face.plane);
      const slope = plane.out.dot(out);
      if (Math.abs(slope) > 1e-6) return Math.sign(tidy(at.sub(from).dot(out) / slope));
    }
    const corners = solid.triangles.subarray(face.start * 3, (face.start + face.triangles) * 3);
    for (const corner of corners) spot.add(new Vector3().fromArray(solid.positions, corner * 3));
    return Math.sign(
      tidy(
        spot
          .divideScalar(corners.length || 1)
          .sub(from)
          .dot(plane.out),
      ),
    );
  }
  return 0;
}

/** Rounding errors are on neither side. */
const tidy = (distance: number) => (Math.abs(distance) < 1e-6 ? 0 : distance);

/** Goes up to this face, whichever side it is on. */
export function chooseFace(name: string) {
  const { draft } = get();
  if (!draft) return;
  const side = sideOf(name);
  choose({
    face: name,
    lost: undefined,
    isPickingFace: false,
    ...(side !== 0 && { reverse: side < 0 }),
  });
  hover(null);
}

const TWINS =
  "Something else looks just like this, so an extrude couldn't tell them apart. Pick another.";

/** The face that was clicked in the view, or why it can't be that one. */
export function chooseShown(thing: Picked | null) {
  const { draft } = get();
  if (!thing || !draft) return;
  if (isOnlyCounted(thing.name)) say(TWINS);
  else if (isAfter({ on: thing.name }, draft.id))
    say("That was made by this step or a later one. Pick something from before.");
  else chooseFace(thing.name);
}

// Leaving

export function cancelExtrude() {
  if (!isExtruding()) return;
  set({ draft: undefined });
  hideAreas();
  hover(null);
  useWindow.setState({ hovered: "" });
}

/** Why it can't be done yet. What the engine hasn't looked at yet doesn't hold it up. */
export const whyNotDone = (draft: Draft) =>
  whyNotReady(draft, files.currentDocument()) ?? problemNow();

export function finishExtrude() {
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
  cancelExtrude(); // First, or it would follow its own change.
  files.saveExtrude(() => next);
  const step = files.extrudeIn(files.currentDocument(), done.step);
  if (step) select({ kind: "step", part: step.part, name: step.id });
}

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapeExtrude() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.isTouched || useAreas.getState().picking?.isChanged) finishExtrude();
  else cancelExtrude();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = files.extrudeIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id && !step)) {
    cancelExtrude();
    return;
  }
  if (draft.sketch && !files.sketchIn(document, draft.sketch) && !step) {
    hideAreas();
    set({ draft: { ...draft, sketch: undefined } });
    return;
  }
  if (draft.sketch && files.sketchIn(document, draft.sketch) && !useAreas.getState().picking)
    showAreas(draft.sketch, step && listed(step)); // It went away for a while.
  let next = step && !isSame(step, draft.before) ? takeOver(draft, step) : draft;
  const { face, lost, part } = next;
  if (face && !isInFile({ on: face }))
    next = { ...next, face: undefined, lost: face, isPickingFace: next.goes === "face" };
  else if (lost && !face && isInFile({ on: lost }) && !step)
    next = { ...next, face: lost, lost: undefined, isPickingFace: false };
  const made = madeBefore(document, draft.id);
  if (!step && !made.some(({ id }) => id === part)) {
    const other = made.at(-1)?.id;
    const operation = other ? next.operation : "new";
    if (other !== part || operation !== next.operation) next = { ...next, part: other, operation };
  }
  if (next.goes === "all" && next.operation !== "cut")
    next = { ...next, goes: "distance", reverse: false };
  if (next !== draft) set({ draft: next });
}

/** What the engine built can have the lost face again. */
function findAgain() {
  const { draft } = get();
  const { solids, isBuilding } = useServer.getState();
  const step = files.extrudeIn(files.currentDocument(), draft?.id);
  if (!draft?.lost || draft.face || !solids || isBuilding || step?.extent.kind !== "face") return;
  const at = `documents/${draft.documentId}/steps/${step.id}`;
  const isWrong = solids.problems.some(({ where }) => `${where}/`.startsWith(`${at}/`));
  if (step.extent.face === draft.lost && !isWrong)
    set({ draft: { ...draft, face: draft.lost, lost: undefined, isPickingFace: false } });
}

/** Takes over what something else changed, except for what was changed here as well. */
function takeOver(draft: Draft, step: Extrude): Draft {
  const was = draftOf(draft.before ?? step, draft.documentId);
  const now = draftOf(step, draft.documentId);
  const { picking } = useAreas.getState();
  const before = draft.before && listed(draft.before);
  if (step.sketch !== draft.sketch || (!picking?.isChanged && !isSame(before, listed(step))))
    showAreas(step.sketch, listed(step));
  const pick = <Name extends keyof Draft>(name: Name) =>
    isSame(draft[name], was[name]) ? now[name] : draft[name];
  const isFaceKept = isSame(draft.face, was.face) || draft.lost === was.face;
  return {
    ...draft,
    before: step,
    sketch: step.sketch,
    operation: pick("operation"),
    part: pick("part"),
    goes: pick("goes"),
    distance: pick("distance"),
    back: pick("back"),
    reverse: pick("reverse"),
    keepsLines: pick("keepsLines"),
    ...(isFaceKept &&
      now.face !== was.face && { face: now.face, lost: undefined, isPickingFace: false }),
  };
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { id, sketch, part, face, lost, before } = draft;
  const stepId = (old: string | undefined) =>
    old && newIdOf(ids, "documents", home.id, "steps", old);
  const nameOf = (name: string | undefined) =>
    name === undefined ? undefined : withNewIds({ face: name }, home, ids).face;
  const now = useServer
    .getState()
    .file?.documents.find((each) => each.id === newIdOf(ids, "documents", home.id));
  set({
    draft: {
      ...draft,
      documentId: newIdOf(ids, "documents", home.id),
      id: stepId(id),
      sketch: stepId(sketch),
      part: part && newIdOf(ids, "documents", home.id, "parts", part),
      face: nameOf(face),
      lost: nameOf(lost),
      // Only ids are different.
      before: before && (files.extrudeIn(now, stepId(id)) ?? before),
    },
  });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now) return;
  for (const [old, name] of renamedVariables(was, now, files.isMadeHere())) {
    const { draft } = get();
    if (!draft) return;
    const typed: Typed = { distance: draft.distance, back: draft.back };
    const before = draft.before && renameInFormulas(draft.before, old, name);
    set({ draft: { ...draft, before, ...renameInFormulas(typed, old, name) } });
  }
}

useServer.subscribe((now, before) => {
  // Another file can have a step with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelExtrude();
  else {
    if (now.newIds && now.newIds !== before.newIds) followIds(before.file, now.newIds);
    followed = now.newIds;
    if (now.file !== before.file) {
      followNames(before.file, now.file);
      follow();
    }
    if (now.solids !== before.solids || now.isBuilding !== before.isBuilding) findAgain();
  }
});
files.useFile.subscribe(follow);

// One tool at a time. They ask first, but nothing may be left half open.
useWindow.subscribe(({ draft }) => {
  if (draft) cancelExtrude();
});
useSketch.subscribe(() => {
  if (isSketching()) cancelExtrude();
});
usePlane.subscribe(() => {
  if (isPlacing()) cancelExtrude();
});
useNotes.subscribe(() => {
  if (isNoting()) cancelExtrude();
});
usePickAgain.subscribe(({ where }) => {
  if (where) cancelExtrude();
});
