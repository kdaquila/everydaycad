import type { EcadDocument, EcadFile, Extrude, Size, Width } from "@/format";
import { addHoles, newWidthId, toSize, valueProblem } from "@/state/edits";
import { nextName } from "@/state/file";

import type { Draft, Sizes } from "./state";
import { valueOf } from "./worth";

/* What the choices in the panel come to, and what the file would be with them. */

export const PICK_SPOT = "Click a spot on a flat face.";

/** The steepest that a side can lean, on both sides. `format.py` has the same for one. */
const WIDEST = 178;

const isLess = (a: string, b: string) => {
  const [one, other] = [valueOf(a), valueOf(b)];
  return one !== undefined && other !== undefined && one < other;
};

const lengthProblem = (typed: string) =>
  valueProblem(typed) ?? ((valueOf(typed) ?? 1) <= 0 ? "It has to be more than 0." : undefined);

const widthProblem = ({ headWidth, diameter }: Draft) =>
  lengthProblem(headWidth) ??
  (valueOf(diameter) === undefined ||
  valueOf(headWidth) === undefined ||
  isLess(diameter, headWidth)
    ? undefined
    : "It has to be wider than the hole.");

const depthProblem = ({ headDepth, goes, distance }: Draft) =>
  lengthProblem(headDepth) ??
  (goes === "distance" && isLess(distance, headDepth)
    ? "It can't be deeper than the hole."
    : undefined);

const angleProblem = (typed: string) =>
  lengthProblem(typed) ??
  ((valueOf(typed) ?? 0) > WIDEST ? `It can be ${WIDEST} at most.` : undefined);

/** Circles that touch would make areas to choose from, which only the Extrude panel can do. */
function spotsProblem({ spots, diameter }: Draft) {
  const across = valueOf(diameter);
  const isTouching = spots.some(([x, y], place) =>
    spots
      .slice(place + 1)
      .some(([a, b]) => across !== undefined && Math.hypot(a - x, b - y) <= across + 1e-6),
  );
  return isTouching ? "Two holes touch. Take one out, or make them smaller." : undefined;
}

/** What is wrong with each field, or nothing. A formula that makes no sense is for the engine. */
export function problemsIn(
  draft: Draft,
): Partial<Record<keyof Sizes | "distance" | "spots", string>> {
  const { kind, goes } = draft;
  return {
    diameter: lengthProblem(draft.diameter),
    spots: spotsProblem(draft),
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

/** Half the diameter, unless nobody knows that yet. */
export const radiusOf = ({ diameter }: Draft) => {
  const size = valueOf(diameter);
  return size !== undefined && size > 0 ? size / 2 : undefined;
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
    // The engine works out the real one. This is what the file starts with.
    radius: typeof toSize(diameter) === "number" ? (radiusOf(draft) ?? 2.5) : 2.5,
    sketchName: nextName(document, "Sketch"),
    cutName: nextName(document, "Extrude"),
    extent: goes === "all" ? { kind: "all" } : { kind: "distance", distance: toSize(distance) },
    widths: widthsFor(draft, newWidthId(file, document, [])),
  });
  const steps = next.documents.find(({ id }) => id === document.id)?.steps ?? [];
  const [sketch, step] = steps.slice(-2).map(({ id }) => id);
  return sketch && step ? { file: next, sketch, step } : undefined;
}
