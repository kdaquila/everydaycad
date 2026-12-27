import type { EcadDocument, Sketch } from "@/format";
import type { Picked } from "@/model/selection";

/** Whether another step was made from a sketch. */
export const isUsed = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some((step) => step.kind === "extrude" && step.sketch === id) ?? false;

/** Whether a plane is measured from one of its lines. */
export const holdsPlane = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some((step) => step.kind === "plane" && step.place.on.startsWith(`${id}/`)) ??
  false;

/** The planes that are measured from a line that this sketch had, and hasn't in this document. */
export function planesWithoutLine(was: Sketch, document: EcadDocument | undefined) {
  const now = document?.steps.find((step) => step.id === was.id);
  const left = new Set(now?.kind === "sketch" ? now.shapes.map(({ id }) => id) : []);
  const gone = new Set(
    was.shapes.filter(({ id }) => !left.has(id)).map(({ id }) => `${was.id}/${id}`),
  );
  return (document?.steps ?? []).filter((step) => step.kind === "plane" && gone.has(step.place.on));
}

/** Whether a sketch that isn't open is in the view: nothing was made from it yet, or it is selected. */
export const isShown = ({ id }: Sketch, document: EcadDocument, selected: Picked[]) =>
  selected.some(({ kind, name }) => kind === "step" && name === id) || !isUsed(id, document);
