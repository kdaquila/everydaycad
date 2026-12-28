import { chosenIn, whyNotAreas } from "@/area/mode";
import { areasOf, isUpToDate, keyOf } from "@/area/areas";
import { type Picking, useAreas } from "@/area/state";
import type { EcadDocument, EcadFile, Extrude, Revolve, Size, Sketch } from "@/format";
import { isSame } from "@/isSame";
import { useBuilt } from "@/sketch/built";
import { ORIGIN_PLANES } from "@/sketch/plane";
import {
  addExtrude,
  changeExtrude,
  extrudePart,
  type FromSketch,
  isFromSketch,
  toAreas,
  toSize,
  valueProblem,
} from "@/state/edits";
import { nextName, sketchIn } from "@/state/file";

import type { Draft, Typed } from "./state";
import { shapeFor, taperProblem, whyNotWidths } from "./tapering";

/* What the choices in the panel come to: what can be chosen, and what the file would be with it. */

export const PICK_SKETCH = "Pick a sketch.";
export const PICK_FACE = "Pick the face that it goes up to.";
export const PICK_AXIS = "Pick a line, an edge or an axis to turn around.";

/** What a step goes up to or turns around. */
export function targetIn(step: FromSketch) {
  if (step.kind === "revolve") return step.axis;
  return step.extent.kind === "face" ? step.extent.face : undefined;
}

/** The field that has it. */
export const targetField = (kind: FromSketch["kind"]) =>
  kind === "revolve" ? "axis" : "extent/face";

/** Whether there has to be one. */
export const hasTarget = ({ kind, goes }: Pick<Draft, "kind" | "goes">) =>
  kind === "revolve" || goes === "face";

/** The parts that something can be added to, or cut out of, at a step or at the end. */
export function madeBefore(document: EcadDocument | undefined, id?: string) {
  const { parts = [], steps = [] } = document ?? {};
  const end = steps.findIndex((step) => step.id === id);
  const made = new Set(
    (end < 0 ? steps : steps.slice(0, end)).flatMap((step) =>
      isFromSketch(step) && step.operation === "new" ? [step.part] : [],
    ),
  );
  return parts.filter((part) => made.has(part.id));
}

/** Why it can't add, cut or make a new part, or nothing when it can. */
export function whyNotOperation(
  operation: Extrude["operation"],
  { before, id, kind }: Draft,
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

const isOnPlane = ({ on }: Sketch) => on in ORIGIN_PLANES || /\/(?:plane|ucs)$/.test(on);

/** Whether it usually goes against the way the sketch faces: a cut goes into the face it is on. */
export const usualReverse = (
  { kind, operation }: Pick<Draft, "kind" | "operation">,
  sketch: Sketch | undefined,
) => kind === "extrude" && operation === "cut" && sketch !== undefined && !isOnPlane(sketch);

/**
 * Everything both ways from a plane, or around an axis, is the same either way round. Widths are on
 * one side only.
 */
export const canTurnRound = ({ kind, goes, turns, widths }: Draft, sketch: Sketch | undefined) =>
  kind === "revolve"
    ? turns === "angle"
    : goes !== "all" || widths.length > 0 || (sketch !== undefined && !isOnPlane(sketch));

const lengthProblem = (typed: string) => {
  const size: Size = toSize(typed);
  return typeof size === "number" && size <= 0 ? "It has to be more than 0." : undefined;
};

const angleProblem = (typed: string) =>
  lengthProblem(typed) ?? (Number(typed) > 360 ? "It can be 360 at most." : undefined);

/** What is wrong with each field, or nothing. Formulas are for the engine to check. */
export function problemsIn(draft: Draft): Partial<Record<keyof Typed, string>> {
  const { kind, goes, turns, distance, back, angle } = draft;
  if (kind === "revolve")
    return turns === "full" ? {} : { angle: valueProblem(angle) ?? angleProblem(angle) };
  const lean = { taper: taperProblem(draft.taper) };
  if (goes !== "distance") return lean;
  return {
    ...lean,
    distance: valueProblem(distance) ?? lengthProblem(distance),
    back: back.trim() ? lengthProblem(back) : undefined,
  };
}

/** Why there is nothing to pick from in a sketch, or nothing when there is. */
function whyNotSketch(sketch: Sketch | undefined) {
  if (!sketch) return PICK_SKETCH;
  const areas = useBuilt.getState().sketches.get(sketch.id)?.areas;
  if (areas?.length || !isUpToDate()) return undefined;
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
    (hasTarget(draft) && !draft.target
      ? draft.kind === "revolve"
        ? PICK_AXIS
        : PICK_FACE
      : undefined) ??
    problems.distance ??
    problems.back ??
    problems.angle ??
    (draft.kind === "extrude" ? whyNotWidths(draft) : undefined)
  );
}

/** What the panel is called, and what a new step is named after. */
export const NAMES = { extrude: "Extrude", revolve: "Revolve" };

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

/** What the file would be with this, and which step it is there. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  const { picking } = useAreas.getState();
  const sketch = sketchIn(document, draft.sketch);
  if (!sketch || !picking || whyNotReady(draft, document, picking)) return undefined;
  const { before, operation } = draft;
  const areas = areasFor(picking, before);
  const push = {
    ...(draft.kind === "revolve"
      ? { axis: draft.target ?? "", extent: turnFor(draft) }
      : { extent: extentFor(draft), ...shapeFor(draft) }),
    reverse: canTurnRound(draft, sketch) ? draft.reverse : (before?.reverse ?? false),
    keep_lines: draft.keepsLines,
    areas: areas && toAreas(areas),
  };
  if (draft.id) {
    const part = draft.part ?? before?.part ?? "";
    return { file: changeExtrude(file, draft.id, { ...push, part, operation }), step: draft.id };
  }
  const made = new Set(madeBefore(document).map(({ id }) => id));
  const name = nextName(document, operation === "cut" ? "Cut" : NAMES[draft.kind]);
  const isEmpty = (id: string) => document.parts.some((part) => part.id === id) && !made.has(id);
  const part =
    operation !== "new" ? draft.part : sketch.part && isEmpty(sketch.part) ? sketch.part : "";
  if (part === undefined) return undefined;
  const more = { ...push, name, sketch: sketch.id };
  const next = part
    ? addExtrude(file, document.id, { ...more, part, operation })
    : extrudePart(file, document.id, { ...more, partName: nextName(document, "Part") });
  const step = next.documents.find(({ id }) => id === document.id)?.steps.at(-1)?.id ?? "";
  return { file: next, step };
}
