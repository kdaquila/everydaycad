import type { EcadDocument, Sketch } from "@/format";
import type { Picked } from "@/model/selection";

/** Whether another step was made from a sketch. */
export const isUsed = (id: string, document: EcadDocument | undefined) =>
  document?.steps.some((step) => step.kind === "extrude" && step.sketch === id) ?? false;

/** Whether a sketch that isn't open is in the view: nothing was made from it yet, or it is selected. */
export const isShown = ({ id }: Sketch, document: EcadDocument, selected: Picked[]) =>
  selected.some(({ kind, name }) => kind === "step" && name === id) || !isUsed(id, document);
