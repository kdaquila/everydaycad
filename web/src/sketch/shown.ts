import { EVERY, PATHS } from "@/extrude/state";
import type { EcadDocument, Sketch, Step } from "@/format";
import type { Picked } from "@/model/selection";
import {
  areasFrom,
  isMarker,
  makesSolid,
  mentionedBy,
  namesIn,
  outlinesOf,
  sketchesOf,
} from "@/state/edits";

/** Whether another step was made from a sketch. */
const isOutline = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some((step) => sketchesOf(step).includes(id)) ?? false;

/**
 * Whether a sweep or an array goes along lines of a sketch, or a loft starts or ends in a point of it,
 * or an array has copies at its points.
 */
const isPath = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some(
    (step) =>
      (step.kind === "sweep" &&
        step.path.kind === "along" &&
        step.path.items.some(({ on }) => on.startsWith(`${id}/`))) ||
      (step.kind === "array" &&
        (step.shape.kind === "points"
          ? step.shape.sketch === id
          : step.shape.kind === "curve" &&
            step.shape.path.some(({ on }) => on.startsWith(`${id}/`)))) ||
      (step.kind === "loft" &&
        step.sections.some((each) => each.kind === "point" && each.at.on.startsWith(`${id}/`))),
  ) ?? false;

/** Whether another step was made from a sketch, or along it. */
export const isUsed = (id: string, document: EcadDocument | undefined) =>
  isOutline(id, document) || isPath(id, document);

/**
 * Whether a plane, axis, point or UCS is measured from its lines, a revolve, a helix or an array goes by
 * one, or another sketch is tied to them.
 */
export const holdsOthers = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some(
    (step) =>
      (step.kind === "sketch" &&
        step.id !== id &&
        namesIn(step).some((name) => name.startsWith(`${id}/`))) ||
      (isMarker(step) && namesIn(step.place).some((name) => name.startsWith(`${id}/`))) ||
      (step.kind === "revolve" && step.axis.startsWith(`${id}/`)) ||
      (step.kind === "array" && "axis" in step.shape && step.shape.axis?.startsWith(`${id}/`)) ||
      (step.kind === "sweep" && step.path.kind === "helix" && step.path.axis.startsWith(`${id}/`)),
  ) ?? false;

const listed = (steps: Step[]) => steps.map(({ name }) => name).join(" and ");
const need = (steps: Step[]) => (steps.length > 1 ? "need" : "needs");

interface Lost {
  placed: Step[];
  emptied: Step[];
  others: Step[];
}
const NONE: Lost = { placed: [], emptied: [], others: [] };

/** The steps that can't work any more without the shapes that a sketch had. */
function withoutShapes(was: Sketch, document: EcadDocument | undefined): Lost {
  const steps = document?.steps ?? [];
  const now = steps.find(({ id }) => id === was.id);
  const left = now?.kind === "sketch" ? now.shapes : [];
  const points = now?.kind === "sketch" ? now.points : [];
  const kept = new Set([...left, ...points].map(({ id }) => id));
  // An edge between two sides is named after a point.
  const gone = [...was.shapes, ...was.points].map(({ id }) => id).filter((id) => !kept.has(id));
  if (!gone.length) return NONE;
  const pushes = steps.flatMap((step) =>
    makesSolid(step) && sketchesOf(step).includes(was.id) ? [step] : [],
  );
  const isEmpty = !left.some((shape) => !shape.construction);
  const emptied = pushes.filter((step) => isEmpty && !areasFrom(step, was.id));
  // Lines are named after the sketch, and the faces and edges they make after the step.
  const homes = [was.id, ...pushes.flatMap(({ id, kind }) => (kind === "loft" ? [] : [id]))];
  const lost = [
    `(${homes.join("|")})/(${gone.join("|")})(?![\\w-])`,
    // On a loft they say which outline as well, as in vase/l1(s2).
    ...pushes.flatMap((step) =>
      step.kind === "loft"
        ? outlinesOf(step)
            .filter(({ sketch }) => sketch === was.id)
            .map(({ id }) => `${step.id}/(${gone.join("|")})\\(${id}[-)]`)
        : [],
    ),
    // Nothing that these made is there any more.
    ...emptied.map(({ id }) => `${id}/`),
  ];
  const names = new RegExp(`["& (+](${lost.join("|")})`);
  const around = new Set(gone.flatMap((id) => [id, `-${id}`]));
  const users = steps.filter((step) => {
    if (step.id === was.id || emptied.some(({ id }) => id === step.id)) return false;
    if (areasFrom(step, was.id)?.some((area) => area.around.some((id) => around.has(id))))
      return true;
    if (step.kind === "loft" && mentionedBy(step, was.id).some((id) => around.has(id))) return true;
    return names.test(JSON.stringify({ ...step, name: "", description: "" }));
  });
  const placed = users.filter((step) => isMarker(step));
  return { placed, emptied, others: users.filter((step) => !isMarker(step)) };
}

/** Their ids. */
export const whoLost = (was: Sketch, document: EcadDocument | undefined) => {
  const { placed, emptied, others } = withoutShapes(was, document);
  return [...placed, ...emptied, ...others].map(({ id }) => id);
};

/** What can't work any more without the shapes that a sketch had, and hasn't in this document. */
export function sayWhatLost(was: Sketch, document: EcadDocument | undefined): string {
  const { placed, emptied, others } = withoutShapes(was, document);
  const use = emptied.some(({ kind }) => kind !== "extrude") ? "use" : "push";
  return [
    placed.length && `${listed(placed)} ${need(placed)} something else to be measured from now.`,
    emptied.length &&
      `${listed(emptied)} ${emptied.length > 1 ? "have" : "has"} nothing left to ${use} in ${was.name}.`,
    others.length &&
      `${listed(others)} ${need(others)} something that this took away. Pick it again.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The document as it would be with this in place of the sketch. */
export const whatIf = (after: Sketch, document: EcadDocument | undefined) =>
  document && {
    ...document,
    steps: document.steps.map((step) => (step.id === after.id ? after : step)),
  };

/** The same, about a change that isn't made yet. */
export const whatLostBy = (after: Sketch, was: Sketch, document: EcadDocument | undefined) =>
  document ? sayWhatLost(was, whatIf(after, document)) : "";

/**
 * Whether a sketch that isn't open is in the view: nothing was made from it yet, it is selected, or
 * the tool that is open needs its lines. `kept` is from `keptSketches`. Those of a hidden part only
 * show if they are asked for by name. While a later sketch is open, that can be tied to this one, so it
 * goes by what was made before that one.
 */
export const isShown = (
  { id, part = "" }: Sketch,
  document: EcadDocument,
  selected: Picked[],
  kept: string | undefined,
  hidden: ReadonlySet<string>,
  open?: string,
) =>
  kept?.split(" ").includes(id) ||
  selected.some(({ kind, name }) => kind === "step" && name === id) ||
  (!hidden.has(part) &&
    (kept === EVERY ||
      (kept?.endsWith(PATHS) && !isOutline(id, document)) ||
      !isUsed(id, open === undefined ? document : asOf(open, id, document))));

/** The document as it was when the turn of the open sketch came, for one that is before it. */
function asOf(open: string, id: string, document: EcadDocument): EcadDocument {
  const at = document.steps.findIndex((step) => step.id === open);
  const steps = document.steps.slice(0, at);
  return steps.some((step) => step.id === id) ? { ...document, steps } : document;
}
