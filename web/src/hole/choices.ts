import type { EcadDocument, EcadFile, Extrude, Size, Width } from "@/format";
import { addHoles, newWidthId, toSize, valueProblem } from "@/state/edits";
import { nextName } from "@/state/file";

import type { Draft, Sizes } from "./state";

/* What the choices in the panel come to, and what the file would be with them. */

export const PICK_SPOT = "Click a spot on a flat face.";

/** The steepest that a side can lean, on both sides. `format.py` has the same for one. */
const WIDEST = 178;

function lengthProblem(typed: string) {
  const size = toSize(typed);
  return (
    valueProblem(typed) ??
    (typeof size === "number" && size <= 0 ? "It has to be more than 0." : undefined)
  );
}

const widthProblem = ({ headWidth, diameter }: Draft) =>
  lengthProblem(headWidth) ??
  (Number(headWidth) <= Number(diameter) ? "It has to be wider than the hole." : undefined);

const depthProblem = ({ headDepth, goes, distance }: Draft) =>
  lengthProblem(headDepth) ??
  (goes === "distance" && Number(headDepth) > Number(distance)
    ? "It can't be deeper than the hole."
    : undefined);

const angleProblem = (typed: string) =>
  lengthProblem(typed) ?? (Number(typed) > WIDEST ? `It can be ${WIDEST} at most.` : undefined);

/** What is wrong with each field, or nothing. Formulas are for the engine to check. */
export function problemsIn(draft: Draft): Partial<Record<keyof Sizes | "distance", string>> {
  const { kind, goes } = draft;
  return {
    diameter: lengthProblem(draft.diameter),
    ...(kind !== "plain" && { headWidth: widthProblem(draft) }),
    ...(kind === "counterbore" && { headDepth: depthProblem(draft) }),
    ...(kind === "countersink" && { angle: angleProblem(draft.angle) }),
    ...(goes === "distance" && { distance: lengthProblem(draft.distance) }),
  };
}

/** What still has to be chosen, or nothing when that is all of it. */
export const whyNotReady = (draft: Draft) =>
  draft.spots.length && draft.on && draft.part
    ? Object.values(problemsIn(draft)).find(Boolean)
    : PICK_SPOT;

/** A side leans half of the angle between the two. */
function half(typed: string): Size {
  const angle = toSize(typed);
  return typeof angle === "number" ? angle / 2 : `(${angle}) / 2`;
}

function widthsFor(draft: Draft, id: string): Extrude["widths"] {
  if (draft.kind === "plain") return undefined;
  const width: Width = { id, diameter: toSize(draft.headWidth) };
  return draft.kind === "counterbore"
    ? [{ ...width, depth: toSize(draft.headDepth) }]
    : [{ ...width, taper: half(draft.angle) }];
}

/** Half the diameter, or something to start with when that is a formula. */
export const radiusOf = ({ diameter }: Draft) => {
  const size = toSize(diameter);
  return typeof size === "number" && size > 0 ? size / 2 : undefined;
};

/** What the file would be with this, and its new steps. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  const { on, part, spots, diameter, goes, distance } = draft;
  if (!on || !part || whyNotReady(draft)) return undefined;
  const next = addHoles(file, document.id, {
    on,
    part,
    spots,
    diameter: toSize(diameter),
    radius: radiusOf(draft) ?? 2.5,
    sketchName: nextName(document, "Sketch"),
    cutName: nextName(document, "Cut"),
    extent: goes === "all" ? { kind: "all" } : { kind: "distance", distance: toSize(distance) },
    widths: widthsFor(draft, newWidthId(document, [])),
  });
  const steps = next.documents.find(({ id }) => id === document.id)?.steps ?? [];
  const [sketch, step] = steps.slice(-2).map(({ id }) => id);
  return sketch && step ? { file: next, sketch, step } : undefined;
}
