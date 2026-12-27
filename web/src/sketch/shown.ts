import type { EcadDocument, Sketch } from "@/format";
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

const itemsOf = ({ shapes, points }: Sketch) => [...shapes, ...points].map(({ id }) => id);

/** Those that are measured from something this sketch had, and hasn't in this document. */
export function withoutBase(was: Sketch, document: EcadDocument | undefined) {
  const now = document?.steps.find((step) => step.id === was.id);
  const left = new Set(now?.kind === "sketch" ? itemsOf(now) : []);
  const gone = new Set(
    itemsOf(was)
      .filter((id) => !left.has(id))
      .map((id) => `${was.id}/${id}`),
  );
  return (document?.steps ?? []).filter(
    (step) => isMarker(step) && namesIn(step.place).some((name) => gone.has(name)),
  );
}

/** Whether a sketch that isn't open is in the view: nothing was made from it yet, or it is selected. */
export const isShown = ({ id }: Sketch, document: EcadDocument, selected: Picked[]) =>
  selected.some(({ kind, name }) => kind === "step" && name === id) || !isUsed(id, document);
