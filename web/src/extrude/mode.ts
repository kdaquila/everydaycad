import { whyNotBesideDeleting } from "@/deleting/state";
import { whyNotBesideCombine } from "@/combining/state";
import { Vector3 } from "three";

import { hideAreas, isChosen, showAreas } from "@/area/mode";
import { areasOf } from "@/area/areas";
import { useAreas } from "@/area/state";
import { isBlending, whyNotBesideBlend } from "@/blend/state";
import { isLofting, whyNotBesideLoft } from "@/loft/state";
import { isArraying, whyNotBesideArray } from "@/array/state";
import { isMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, whyNotBesideShell } from "@/shell/state";
import { isThreading, whyNotBesideThread } from "@/thread/state";
import type { EcadFile, Extrude, Sketch } from "@/format";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideJoint } from "@/joint/state";
import { isSame } from "@/isSame";
import { fits } from "@/model/fits";
import { shownParts } from "@/model/open";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, isOnlyCounted, type Picked, select } from "@/model/selection";
import { isAfter, isInFile, straightAt } from "@/plane/bases";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { whyNotBesideSection } from "@/section/state";
import type { AreaShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { liesIn } from "@/revolve/plane";
import { placeOf } from "@/sketch/built";
import { selectedStep } from "@/sketch/mode";
import { planeOf, toSpace } from "@/sketch/plane";
import { isUsed } from "@/sketch/shown";
import { isSketching, useSketch } from "@/sketch/state";
import {
  type FromSketch,
  type NewId,
  newIdOf,
  renamedVariables,
  renameInFormulas,
  withNewIds,
} from "@/state/edits";
import { wholeOf } from "@/state/combining";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import {
  fileWith,
  hasTarget,
  pieceAt,
  madeBefore,
  targetField,
  targetIn,
  usualReverse,
  whyNotOperation,
  whyNotReady,
} from "./choices";
import { holdPreview, problemNow } from "./look";
import {
  type Draft,
  type Goes,
  goesRound,
  isExtruding,
  useExtrude,
  whyNotBesideExtrude,
} from "./state";
import { typedWidths } from "./tapering";

/* Making an extrude, a revolve, a sweep or a cut, and changing one. Nothing is in the file until OK. */

const { getState: get, setState: set } = useExtrude;

const DISTANCE = "10";
const ANGLE = "90";
const HELIX = { pitch: "5", coils: "5", height: "25" };

// Starting

function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (hasDraft()) return "Finish the new variable first.";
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
  return whyNotBesideExtrude() ?? whyNotBesideDeleting() ?? whyNotBesideSection();
}

const sketches = () =>
  files.currentDocument()?.steps.filter((step) => step.kind === "sketch") ?? [];

export const whyNotExtrude = () =>
  whyNotNow() ?? (sketches().length ? undefined : "Draw a closed shape in a sketch first.");

/** Starts with the sketch that is selected, or else with the only one that nothing uses yet. */
const start = (kind: Draft["kind"]) => () => {
  const document = files.currentDocument();
  const selected = files.sketchIn(document, selectedStep());
  const canBe = ({ id }: Sketch) => kind !== "sweep" || areasOf(id).length > 0;
  const [unused, ...others] = sketches().filter(
    (sketch) => !isUsed(sketch.id, document) && canBe(sketch),
  );
  begin({
    kind,
    documentId: document?.id ?? "",
    operation: "new",
    goes: "distance",
    distance: DISTANCE,
    back: "",
    turns: "full",
    angle: ANGLE,
    ...narrowingOf(),
    widths: [],
    ...pathOf(),
    reverse: false,
    keepsLines: false,
    isPickingPath: false,
    isPickingTarget: false,
    isPickingAbout: false,
    isTouched: false,
  });
  const chosen = selected && canBe(selected) ? selected : undefined;
  const sketch = chosen ?? (others.length ? undefined : unused);
  if (sketch) chooseSketch(sketch.id);
};
export const startExtrude = start("extrude");
export const startRevolve = start("revolve");
export const startSweep = start("sweep");

function begin(draft: Draft) {
  // Only one thing at a time can be picked for.
  cancelPickAgain();
  select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ draft });
}

/** Without a kind, either will do. */
export function whyNotEditExtrude(id: string | undefined, kind?: Draft["kind"]) {
  const step = files.extrudeIn(files.currentDocument(), id);
  const isRight = step && (!kind || step.kind === kind);
  const what = kind === "revolve" || kind === "sweep" ? `a ${kind}` : "an extrude";
  return whyNotNow() ?? (isRight ? undefined : `Select ${what} in the list first.`);
}

/** Opens an extrude, a revolve, a sweep or a cut. If what it needs is lost, it asks for another one. */
export function editExtrude(id: string | undefined) {
  const problem = whyNotEditExtrude(id);
  const document = files.currentDocument();
  const step = files.extrudeIn(document, id);
  if (problem || !step || !document) {
    say(problem ?? "");
    return;
  }
  const at = `documents/${document.id}/steps/${step.id}/`;
  const problems = useServer.getState().solids?.problems ?? [];
  const trouble = problems.find(({ where }) => where === at + targetField(step.kind));
  const piece = problems.find(
    ({ where, choices }) => where.startsWith(at) && pieceAt(where) && choices?.length,
  );
  const target = targetIn(step) ?? "";
  // It can also be there and not work, like when it is behind the sketch.
  const isThere =
    trouble?.choices?.some(({ name }) => name === target) ||
    (step.kind !== "extrude"
      ? straightAt(target) !== undefined
      : shownParts().some(({ solid }) =>
          solid.faces.some((each) => fits(target, each, solid.faces)),
        ));
  const isLost = trouble && !isThere;
  const draft = draftOf(step, document.id);
  if (isLost) begin({ ...draft, target: undefined, lost: target, isPickingTarget: true });
  else if (piece) begin({ ...draft, isPickingPath: true, replacing: pieceAt(piece.where) });
  else begin(draft);
  showAreas(step.sketch, listed(step));
}

const listed = ({ areas }: FromSketch) => areas?.map(({ around }) => around);

/** What the panel shows for a step that is in the file. */
function draftOf(step: FromSketch, documentId: string): Draft {
  const push = step.kind === "extrude" ? step.extent : undefined;
  const turn = step.kind === "revolve" ? step.extent : undefined;
  const isDistance = push?.kind === "distance";
  return {
    kind: step.kind,
    id: step.id,
    before: step,
    documentId,
    sketch: step.sketch,
    operation: step.operation,
    part: step.part,
    goes: push?.kind ?? "distance",
    turns: turn?.kind !== "angle" ? "full" : turn.both_ways ? "both" : "angle",
    target: targetIn(step),
    distance: isDistance ? String(push.distance) : DISTANCE,
    back: isDistance ? String(push.back ?? "") : "",
    angle: turn?.kind === "angle" ? String(turn.angle) : ANGLE,
    ...narrowingOf(step),
    widths: step.kind === "extrude" ? typedWidths(step.widths) : [],
    ...pathOf(step),
    reverse: ("path" in step ? "reverse" in step.path && step.path.reverse : step.reverse) ?? false,
    keepsLines: step.keep_lines ?? false,
    isPickingPath: false,
    isPickingTarget: false,
    isPickingAbout: false,
    isTouched: false,
  };
}

/** How it gets narrower or wider. */
function narrowingOf(step?: FromSketch): Pick<Draft, "narrowsBy" | "taper" | "endSize" | "about"> {
  if (step?.kind !== "extrude") return { narrowsBy: "taper", taper: "", endSize: "" };
  const { taper = "", end_size: size, about } = step;
  return {
    narrowsBy: size === undefined ? "taper" : "size",
    taper: String(taper),
    endSize: String(size ?? ""),
    about,
  };
}

/** What a sweep goes along. */
function pathOf(
  step?: FromSketch,
): Pick<
  Draft,
  "follows" | "path" | "corners" | "measures" | "leftHanded" | "pitch" | "coils" | "height"
> {
  const path = step?.kind === "sweep" ? step.path : undefined;
  const helix = path?.kind === "helix" ? path : undefined;
  return {
    follows: path?.kind ?? "along",
    path: path?.kind === "along" ? path.items : [],
    corners: (path?.kind === "along" && path.corners) || "sharp",
    measures: helix?.height === undefined ? "turns" : "height",
    leftHanded: helix?.left_handed ?? false,
    pitch: String(helix?.pitch ?? HELIX.pitch),
    coils: String(helix?.turns ?? HELIX.coils),
    height: String(helix?.height ?? HELIX.height),
  };
}

// Choosing

/** Changes something in the panel. */
export function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (!draft) return;
  // A click can only pick one thing.
  const isPicking = chosen.isPickingTarget || chosen.isPickingAbout || chosen.isPickingPath;
  const none = { isPickingTarget: false, isPickingAbout: false, isPickingPath: false };
  set({ draft: { ...draft, isTouched: true, ...(isPicking && none), ...chosen } });
}

/** What an end size starts with, so that it shows at once. */
const END_SIZE = "90";

/** By the angle of its sides, or by how big it ends. */
export function chooseNarrowing(narrowsBy: Draft["narrowsBy"]) {
  const { draft } = get();
  if (!draft || draft.narrowsBy === narrowsBy) return;
  const endSize = draft.endSize.trim() || (narrowsBy === "size" ? END_SIZE : "");
  choose({ narrowsBy, endSize, isPickingAbout: false });
}

/** What a revolve or a helix goes around for a start: the center line of its sketch, if it has only one. */
function axisFor({ target, sketch: before }: Draft, sketch: Sketch) {
  const { id, shapes } = sketch;
  if (target && !target.startsWith(`${before}/`) && liesIn(sketch, target)) return target;
  const [line, ...others] = shapes.filter(
    ({ kind, construction }) => kind === "line" && construction,
  );
  return line && !others.length ? `${id}/${line.id}` : undefined;
}

/** Takes another sketch, whole or only one area of it. */
export function chooseSketch(id: string, area?: AreaShape, isTouched = area !== undefined) {
  const { draft } = get();
  const document = files.currentDocument();
  const sketch = files.sketchIn(document, id);
  if (!draft || !sketch) return;
  const made = madeBefore(document);
  const home = sketch.part && document ? wholeOf(document, sketch.part) : undefined;
  const own = made.find((part) => part.id === home);
  // A sketch that isn't on a part is most likely for the next one.
  const operation = own ? "add" : "new";
  const axis = goesRound(draft) ? axisFor(draft, sketch) : undefined;
  const next = {
    ...draft,
    isTouched: draft.isTouched || isTouched,
    sketch: id,
    operation,
    part: (own ?? made.at(-1))?.id,
    reverse: false,
    goes: draft.goes === "all" ? "distance" : draft.goes,
    isPickingAbout: false,
    about: draft.sketch === id ? draft.about : undefined,
    // They were for another outline.
    widths: draft.sketch === undefined || draft.sketch === id ? draft.widths : [],
    ...(goesRound(draft) && { target: axis, lost: undefined, isPickingTarget: !axis }),
    // A path is square to its outline, so it is never in the same sketch.
    ...(draft.kind === "sweep" && {
      path: draft.path.filter(({ on }) => !on.startsWith(`${id}/`)),
      isPickingPath: draft.follows === "along",
    }),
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
  const isUsual = draft.reverse === usualReverse(draft, sketch);
  choose({
    operation,
    ...(isUsual && { reverse: usualReverse({ ...draft, operation }, sketch) }),
    ...(draft.goes === "all" && operation !== "cut" && { goes: "distance" }),
  });
  turnToFace();
}

export function chooseGoes(goes: Goes) {
  const { draft } = get();
  if (draft) choose({ goes, isPickingTarget: goes === "face" && !draft.target });
  turnToFace();
}

/** Along what is picked, or round an axis. */
export function chooseFollows(follows: Draft["follows"]) {
  const { draft } = get();
  if (!draft || draft.follows === follows) return;
  const sketch = files.sketchIn(files.currentDocument(), draft.sketch);
  const isHelix = follows === "helix";
  const target = isHelix && sketch ? (draft.target ?? axisFor(draft, sketch)) : draft.target;
  choose({
    follows,
    target,
    isPickingTarget: isHelix && sketch !== undefined && !target,
    isPickingPath: !isHelix && sketch !== undefined && !draft.path.length,
    replacing: undefined,
  });
}

/** A face is on one side only, so that says which way to go. */
function turnToFace() {
  const { draft } = get();
  const side = draft?.goes === "face" && draft.target ? sideOf(draft.target) : 0;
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

/** Goes up to this face, whichever side it is on, or turns around this. */
export function chooseTarget(name: string) {
  const { draft } = get();
  if (!draft) return;
  const side = draft.kind === "extrude" ? sideOf(name) : 0;
  choose({
    target: name,
    lost: undefined,
    isPickingTarget: false,
    ...(side !== 0 && { reverse: side < 0 }),
  });
  hover(null);
}

export const TWINS =
  "Something else looks just like this, so the file couldn't tell them apart. Pick another.";

export const TOO_LATE = "That was made by this step or a later one. Pick something from before.";

/** The face that was clicked in the view, or why it can't be that one. */
export function chooseShown(thing: Picked | null) {
  const { draft } = get();
  if (!thing || !draft) return;
  if (isOnlyCounted(thing.name)) say(TWINS);
  else if (isAfter({ on: thing.name }, draft.id)) say(TOO_LATE);
  else chooseTarget(thing.name);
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
  const { target, lost, part } = next;
  if (target && !isInFile({ on: target }))
    next = { ...next, target: undefined, lost: target, isPickingTarget: hasTarget(next) };
  else if (lost && !target && isInFile({ on: lost }) && !step)
    next = { ...next, target: lost, lost: undefined, isPickingTarget: false };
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

/** What the engine built can have the lost face or axis again. */
function findAgain() {
  const { draft } = get();
  const { solids, isBuilding } = useServer.getState();
  const step = files.extrudeIn(files.currentDocument(), draft?.id);
  if (!draft?.lost || draft.target || !solids || isBuilding || !step) return;
  const at = `documents/${draft.documentId}/steps/${step.id}`;
  const isWrong = solids.problems.some(({ where }) => `${where}/`.startsWith(`${at}/`));
  if (targetIn(step) === draft.lost && !isWrong)
    set({ draft: { ...draft, target: draft.lost, lost: undefined, isPickingTarget: false } });
}

/** Takes over what something else changed, except for what was changed here as well. */
function takeOver(draft: Draft, step: FromSketch): Draft {
  const was = draftOf(draft.before ?? step, draft.documentId);
  const now = draftOf(step, draft.documentId);
  const { picking } = useAreas.getState();
  const before = draft.before && listed(draft.before);
  if (step.sketch !== draft.sketch || (!picking?.isChanged && !isSame(before, listed(step))))
    showAreas(step.sketch, listed(step));
  const pick = <Name extends keyof Draft>(name: Name) =>
    isSame(draft[name], was[name]) ? now[name] : draft[name];
  const isTargetKept = isSame(draft.target, was.target) || draft.lost === was.target;
  return {
    ...draft,
    before: step,
    sketch: step.sketch,
    operation: pick("operation"),
    part: pick("part"),
    goes: pick("goes"),
    distance: pick("distance"),
    back: pick("back"),
    turns: pick("turns"),
    angle: pick("angle"),
    follows: pick("follows"),
    path: pick("path"),
    corners: pick("corners"),
    measures: pick("measures"),
    leftHanded: pick("leftHanded"),
    pitch: pick("pitch"),
    coils: pick("coils"),
    height: pick("height"),
    narrowsBy: pick("narrowsBy"),
    taper: pick("taper"),
    endSize: pick("endSize"),
    about: pick("about"),
    widths: pick("widths"),
    reverse: pick("reverse"),
    keepsLines: pick("keepsLines"),
    ...(isTargetKept &&
      now.target !== was.target && { target: now.target, lost: undefined, isPickingTarget: false }),
  };
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { id, sketch, part, target, lost, about, path, before } = draft;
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
      target: nameOf(target),
      lost: nameOf(lost),
      about: nameOf(about),
      path: withNewIds(path, home, ids),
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
    const { distance, back, angle, taper, endSize, widths, pitch, coils, height } = draft;
    // As the file calls them, or it wouldn't know that they are sizes.
    const sizes = { distance, back, angle, taper, end_size: endSize, widths };
    const typed = { ...sizes, pitch, turns: coils, height };
    const before = draft.before && renameInFormulas(draft.before, old, name);
    const { end_size: size, turns, ...others } = renameInFormulas(typed, old, name);
    set({ draft: { ...draft, before, ...others, endSize: size, coils: turns } });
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
usePickAgain.subscribe(({ where }) => {
  if (where) cancelExtrude();
});
