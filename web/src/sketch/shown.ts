import type { EcadDocument, Sketch, Step } from "@/format";
import type { Picked } from "@/model/selection";
import { isMarker, namesIn } from "@/state/edits";

/** Whether another step was made from a sketch. */
export const isUsed = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some((step) => step.kind === "extrude" && step.sketch === id) ?? false;

/** Whether a plane, axis, point or UCS is measured from one of its lines or points. */
export const holdsOthers = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some(
    (step) => isMarker(step) && namesIn(step.place).some((name) => name.startsWith(`${id}/`)),
  ) ?? false;

const listed = (steps: Step[]) => steps.map(({ name }) => name).join(" and ");
const need = (steps: Step[]) => (steps.length > 1 ? "need" : "needs");

/** What can't work any more without the shapes that a sketch had, and hasn't in this document. */
export function sayWhatLost(was: Sketch, document: EcadDocument | undefined): string {
  const steps = document?.steps ?? [];
  const now = steps.find(({ id }) => id === was.id);
  const left = now?.kind === "sketch" ? now.shapes : [];
  const points = now?.kind === "sketch" ? now.points : [];
  const kept = new Set([...left, ...points].map(({ id }) => id));
  // An edge between two sides is named after a point.
  const gone = [...was.shapes, ...was.points].map(({ id }) => id).filter((id) => !kept.has(id));
  if (!gone.length) return "";
  const pushes = steps.flatMap((step) =>
    step.kind === "extrude" && step.sketch === was.id ? [step] : [],
  );
  const isEmpty = !left.some((shape) => !shape.construction);
  const emptied = pushes.filter(({ areas }) => isEmpty && !areas);
  // Lines are named after the sketch, and the faces and edges they make after the extrude.
  const homes = [was.id, ...pushes.map(({ id }) => id)];
  const lost = [
    `(${homes.join("|")})/(${gone.join("|")})(?![\\w-])`,
    // Nothing that these made is there any more.
    ...emptied.map(({ id }) => `${id}/`),
  ];
  const names = new RegExp(`["& ](${lost.join("|")})`);
  const around = new Set(gone.flatMap((id) => [id, `-${id}`]));
  const users = steps.filter((step) => {
    if (step.id === was.id || emptied.some(({ id }) => id === step.id)) return false;
    if (step.kind === "extrude" && step.sketch === was.id)
      if (step.areas?.some((area) => area.around.some((id) => around.has(id)))) return true;
    return names.test(JSON.stringify({ ...step, name: "", note: "" }));
  });
  const placed = users.filter((step) => isMarker(step));
  const others = users.filter((step) => !isMarker(step));
  return [
    placed.length && `${listed(placed)} ${need(placed)} something else to be measured from now.`,
    emptied.length &&
      `${listed(emptied)} ${emptied.length > 1 ? "have" : "has"} nothing left to push in ${was.name}.`,
    others.length &&
      `${listed(others)} ${need(others)} something that this took away. Pick it again.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The same, about a change that isn't made yet. */
export function whatLostBy(after: Sketch, was: Sketch, document: EcadDocument | undefined) {
  const steps = document?.steps.map((step) => (step.id === was.id ? after : step)) ?? [];
  return document ? sayWhatLost(was, { ...document, steps }) : "";
}

/** Whether a sketch that isn't open is in the view: nothing was made from it yet, or it is selected. */
export const isShown = ({ id }: Sketch, document: EcadDocument, selected: Picked[]) =>
  selected.some(({ kind, name }) => kind === "step" && name === id) || !isUsed(id, document);
