import type { EcadDocument, EcadFile, Step } from "@/format";
import { usedUp } from "@/state/combining";
import { isMarker } from "@/state/edits";
import { builds } from "@/state/repeating";

import type { Kind, LeftOut } from "./state";

/*
 * Which steps make the shape of a part, and which of them are left out of the view. Closing the eye of one
 * leaves out all later ones of its part too, so there is only one place in each part to know.
 */

/** Which switch a step goes by. What makes a part goes by that of the parts. */
export const kindOf = (step: Step | undefined): Kind =>
  step?.kind === "sketch" ? "sketches" : step && isMarker(step) ? "reference" : "bodies";

/** Whether a step makes or changes the shape of a part. */
export const isShaping = (step: Step | undefined): boolean =>
  step !== undefined && step.part !== undefined && builds(step);

/** The ids of the steps that shape a part, in order. */
export const shapingIn = ({ steps }: EcadDocument, part: string) =>
  steps.flatMap((step) => (step.part === part && isShaping(step) ? [step.id] : []));

/** The steps of a document that are left out. */
export function leftOutIn(
  document: EcadDocument | undefined,
  until: ReadonlyMap<string, LeftOut>,
): ReadonlySet<string> {
  const gone = new Set<string>();
  if (!document || !until.size) return gone;
  for (const [part, { documentId, step }] of until) {
    if (documentId !== document.id) continue;
    const steps = shapingIn(document, part);
    const at = steps.indexOf(step);
    if (at >= 0) for (const id of steps.slice(at)) gone.add(id);
  }
  return gone;
}

/** The step that a part shows up to. Nothing if the first one is left out already. */
export function lastShown(document: EcadDocument, part: string, { step }: LeftOut) {
  const steps = shapingIn(document, part);
  return steps[steps.indexOf(step) - 1];
}

/**
 * What is still left out once the file has changed. A new step goes at the end of its part, so then all of
 * that shows. When the first one that was left out is gone, the next one takes its place until that is back. A part that is
 * combined into another one is only a piece of that, with all of its steps.
 */
export function stillLeftOut(file: EcadFile, until: ReadonlyMap<string, LeftOut>) {
  const left = new Map<string, LeftOut>();
  for (const [part, out] of until) {
    const document = file.documents.find(({ id }) => id === out.documentId);
    if (!document || usedUp(document).has(part)) continue;
    const steps = shapingIn(document, part);
    if (steps.some((id) => !out.known.includes(id))) continue;
    const chosen = out.chosen ?? out.step;
    const at = out.known.indexOf(chosen);
    // One that a tool was making isn't known, and is gone if that was given up.
    const step = at < 0 ? undefined : out.known.slice(at).find((id) => steps.includes(id));
    if (step !== undefined) left.set(part, step === out.step ? out : { ...out, step, chosen });
  }
  const isSame = left.size === until.size && [...left].every(([id, out]) => until.get(id) === out);
  return isSame ? until : left;
}
