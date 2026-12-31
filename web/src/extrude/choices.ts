import { chosenIn, whyNotAreas } from "@/area/mode";
import { usedUp } from "@/state/combining";
import { areasOf, isUpToDate, keyOf } from "@/area/areas";
import { type Picking, useAreas } from "@/area/state";
import type { EcadDocument, EcadFile, Extrude, Revolve, Sketch, Sweep } from "@/format";
import { isSame } from "@/isSame";
import { meshesNow } from "@/model/works";
import { useBuilt } from "@/sketch/built";
import { ORIGIN_PLANES } from "@/sketch/plane";
import {
  addExtrude,
  changeExtrude,
  extrudePart,
  type FromSketch,
  makesPart,
  type MakesSolid,
  toAreas,
  toSize,
  valueProblem,
} from "@/state/edits";
import { nextName, sketchIn } from "@/state/file";
import { plainSize } from "@/units/formula";
import { whyUnclear } from "@/units/typing";

import { type Draft, goesRound, type Typed } from "./state";
import { shapeFor, whyNotWidths } from "./tapering";

/* What the choices in the panel come to: what can be chosen, and what the file would be with it. */

export const PICK_SKETCH = "Pick a sketch.";
export const PICK_FACE = "Pick the face that it goes up to.";
export const PICK_AXIS = "Pick a line, an edge or an axis to turn around.";
export const PICK_PATH = "Pick the lines, curves or edges that it goes along.";

/** What a step goes up to or around. */
export function targetIn(step: FromSketch) {
  if (step.kind === "revolve") return step.axis;
  if (step.kind === "sweep") return step.path.kind === "helix" ? step.path.axis : undefined;
  return step.extent.kind === "face" ? step.extent.face : undefined;
}

/** The field that has it. */
const FIELDS = { extrude: "extent/face", revolve: "axis", sweep: "path/axis" };
export const targetField = (kind: FromSketch["kind"]) => FIELDS[kind];

/** The piece of a path that a problem is about, from where that is. */
export const pieceAt = (where: string) => /(?:^|\/)path\/items\/([^/]+)/.exec(where)?.[1];

/** Whether there has to be one. */
export const hasTarget = (draft: Pick<Draft, "kind" | "goes" | "follows">) =>
  goesRound(draft) || (draft.kind === "extrude" && draft.goes === "face");

const idOf = ({ id }: { id: string }) => id;

/** The parts that something can be added to, or cut out of, at a step or at the end. */
export function madeBefore(document: EcadDocument | undefined, id?: string) {
  const { parts = [], steps = [] } = document ?? {};
  const end = steps.findIndex((step) => step.id === id);
  const made = new Set(
    (end < 0 ? steps : steps.slice(0, end)).flatMap((step) => (makesPart(step) ? [step.part] : [])),
  );
  // One that a combine used up before is only a piece of another part there.
  const used = document && usedUp(document, new Set(end < 0 ? [] : steps.slice(end).map(idOf)));
  // Nothing can be added to a mesh, cut from it, or joined to it.
  const meshes = meshesNow();
  return parts.filter((part) => made.has(part.id) && !used?.has(part.id) && !meshes.has(part.id));
}

/** Whether nothing makes this part yet, so that a new one can go in there. */
export const isEmptyPart = (document: EcadDocument, id: string) =>
  document.parts.some((part) => part.id === id) &&
  !meshesNow().has(id) &&
  !madeBefore(document).some((part) => part.id === id);

/** What there is to know of a step to choose between those. */
export interface OperationDraft extends Pick<Draft, "id" | "operation" | "part"> {
  kind: MakesSolid["kind"];
  before?: MakesSolid;
}

/** Why it can't add, cut or make a new part, or nothing when it can. */
export function whyNotOperation(
  operation: Extrude["operation"],
  { before, id, kind }: Pick<OperationDraft, "before" | "id" | "kind">,
  document: EcadDocument | undefined,
) {
  if (operation === before?.operation) return undefined;
  const name = document?.parts.find((part) => part.id === before?.part)?.name ?? "its part";
  if (before?.operation === "new")
    return `This is what makes ${name}, so it has to stay a new part.`;
  if (before && operation === "new")
    return `This is a step of ${name}. Start another ${kind} to make a new part.`;
  if (operation === "new" || madeBefore(document, id).length) return undefined;
  return operation === "cut" ? "There's no part yet to cut." : "There's no part yet to add to.";
}

const isOnPlane = ({ on }: Pick<Sketch, "on">) =>
  on in ORIGIN_PLANES || /\/(?:plane|ucs)$/.test(on);

/** Whether it usually goes against the way the sketch faces: a cut goes into the face it is on. */
export const usualReverse = (
  { kind, operation }: Pick<Draft, "kind" | "operation">,
  sketch: Pick<Sketch, "on"> | undefined,
) => kind === "extrude" && operation === "cut" && sketch !== undefined && !isOnPlane(sketch);

/**
 * Everything both ways from a plane, or around an axis, is the same either way round. Widths are on
 * one side only.
 */
export const canTurnRound = ({ kind, goes, turns, widths }: Draft, sketch: Sketch | undefined) =>
  kind === "revolve"
    ? turns === "angle"
    : kind === "extrude" &&
      (goes !== "all" || widths.length > 0 || (sketch !== undefined && !isOnPlane(sketch)));

const lengthProblem = (typed: string) => {
  const size = plainSize(typed);
  return size !== undefined && size <= 0 ? "It has to be more than 0." : undefined;
};

const angleProblem = (typed: string) =>
  lengthProblem(typed) ?? (Number(typed) > 360 ? "It can be 360 at most." : undefined);

/** What is wrong with each field, or nothing. Formulas are for the engine to check. */
export function problemsIn(draft: Draft): Partial<Record<keyof Typed, string>> {
  const { kind, goes, turns, distance, back, angle } = draft;
  if (kind === "revolve")
    return turns === "full" ? {} : { angle: valueProblem(angle) ?? angleProblem(angle) };
  if (kind === "sweep") return helixProblems(draft);
  if (goes !== "distance") return {};
  return {
    distance: valueProblem(distance) ?? lengthProblem(distance),
    back: back.trim() ? (whyUnclear(back) ?? lengthProblem(back)) : undefined,
  };
}

function helixProblems({ follows, measures, pitch, coils, height }: Draft) {
  if (follows === "along") return {};
  return {
    pitch: valueProblem(pitch) ?? lengthProblem(pitch),
    ...(measures === "turns"
      ? { coils: valueProblem(coils) ?? lengthProblem(coils) }
      : { height: valueProblem(height) ?? lengthProblem(height) }),
  };
}

/** Why there is nothing to pick from in a sketch, or nothing when there is. */
function whyNotSketch(sketch: Sketch | undefined) {
  if (!sketch) return PICK_SKETCH;
  const areas = useBuilt.getState().sketches.get(sketch.id)?.areas;
  if (areas?.length || !isUpToDate(sketch.id)) return undefined;
  return areas
    ? `${sketch.name} has no closed areas.`
    : `${sketch.name} has a problem. Fix that first.`;
}

/** What still has to be chosen, or nothing when that is all of it. */
export function whyNotReady(
  draft: Draft,
  document: EcadDocument | undefined,
  picking: Picking | undefined = useAreas.getState().picking,
) {
  const sketch = sketchIn(document, draft.sketch);
  if (!sketch && draft.id) return "Its sketch is gone. Bring that back, or delete this step.";
  if (!sketch || picking?.sketch !== sketch.id) return PICK_SKETCH;
  const problems = problemsIn(draft);
  return (
    whyNotSketch(sketch) ??
    whyNotAreas(picking, areasOf(picking.sketch)) ??
    (hasTarget(draft) && !draft.target ? (goesRound(draft) ? PICK_AXIS : PICK_FACE) : undefined) ??
    (draft.kind === "sweep" && draft.follows === "along" && !draft.path.length
      ? PICK_PATH
      : undefined) ??
    problems.pitch ??
    problems.coils ??
    problems.height ??
    problems.distance ??
    problems.back ??
    problems.angle ??
    (draft.kind === "extrude" ? whyNotWidths(draft) : undefined)
  );
}

/** What the panel is called, and what a new step is named after. */
export const NAMES = { extrude: "Extrude", revolve: "Revolve", sweep: "Sweep" };

const names = (areas: string[][]) => [...new Set(areas.map(keyOf))].toSorted();

/** The areas for the file. Left out, that is the whole sketch. */
function areasFor(picking: Picking, before: FromSketch | undefined): string[][] | undefined {
  const was = before?.areas?.map(({ around }) => around);
  // What is lost stays in the file until something else is picked.
  if (!picking.isChanged) return before ? was : picking.chosen;
  const now = chosenIn(picking);
  const from = was ?? chosenIn({ ...picking, chosen: undefined });
  return isSame(names(from), names(now)) ? was : now;
}

function extentFor({ goes, distance, back, target = "" }: Draft): Extrude["extent"] {
  if (goes === "face") return { kind: "face", face: target };
  if (goes !== "distance") return { kind: goes };
  return {
    kind: "distance",
    distance: toSize(distance),
    ...(back.trim() && { back: toSize(back) }),
  };
}

const turnFor = ({ turns, angle }: Draft): Revolve["extent"] =>
  turns === "full"
    ? { kind: "full" }
    : { kind: "angle", angle: toSize(angle), ...(turns === "both" && { both_ways: true }) };

function pathFor(draft: Draft): Sweep["path"] | undefined {
  const { follows, path, corners, target = "", pitch, coils, height } = draft;
  if (follows === "helix")
    return {
      kind: "helix",
      axis: target,
      pitch: toSize(pitch),
      ...(draft.measures === "turns" ? { turns: toSize(coils) } : { height: toSize(height) }),
      ...(draft.leftHanded && { left_handed: true }),
      ...(draft.reverse && { reverse: true }),
    };
  const [first, ...others] = path.map(({ id, on }) => ({ id, on }));
  if (!first) return undefined;
  return {
    kind: "along",
    items: [first, ...others],
    ...(corners === "round" && { corners }),
  };
}

/** What the file would be with this, and which step it is there. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  const { picking } = useAreas.getState();
  const sketch = sketchIn(document, draft.sketch);
  if (!sketch || !picking || whyNotReady(draft, document, picking)) return undefined;
  const { before, operation } = draft;
  const areas = areasFor(picking, before);
  const path = pathFor(draft);
  if (draft.kind === "sweep" && !path) return undefined;
  const was = before && "reverse" in before ? before.reverse : undefined;
  const reverse = canTurnRound(draft, sketch) ? draft.reverse : (was ?? false);
  const push = {
    ...(draft.kind === "sweep" && path
      ? { path }
      : draft.kind === "revolve"
        ? { axis: draft.target ?? "", extent: turnFor(draft), reverse }
        : { extent: extentFor(draft), ...shapeFor(draft), reverse }),
    keep_lines: draft.keepsLines,
    areas: areas && toAreas(areas),
  };
  if (draft.id) {
    const part = draft.part ?? before?.part ?? "";
    return { file: changeExtrude(file, draft.id, { ...push, part, operation }), step: draft.id };
  }
  const name = nextName(document, NAMES[draft.kind]);
  const part =
    operation !== "new"
      ? draft.part
      : sketch.part && isEmptyPart(document, sketch.part)
        ? sketch.part
        : "";
  if (part === undefined) return undefined;
  const more = { ...push, name, sketch: sketch.id };
  const next = part
    ? addExtrude(file, document.id, { ...more, part, operation })
    : extrudePart(file, document.id, { ...more, partName: nextName(document, "Part") });
  const step = next.documents.find(({ id }) => id === document.id)?.steps.at(-1)?.id ?? "";
  return { file: next, step };
}
