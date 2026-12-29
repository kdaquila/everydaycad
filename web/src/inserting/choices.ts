import type { EcadDocument, EcadFile, Part, PartPlace } from "@/format";
import type { Solid } from "@/server/shapes";
import { whyNotFrom } from "@/state/copies";
import { addInsert, changeInsert, isFromSketch, makesPart } from "@/state/edits";

import type { Draft } from "./state";

/** So many at once are most likely a slip, and take long to build. */
export const MOST = 50;
/** How far copies are from each other and from the rest, in mm. */
const GAP = 10;

/** What there is to copy in another document, or why this one can't have a part of it. */
export interface Source {
  document: EcadDocument;
  parts: Part[];
  whyNot?: string;
}

/** The other documents that have parts, each with those that something makes. */
export function sourcesFor(file: EcadFile, document: EcadDocument): Source[] {
  return file.documents.flatMap((home) => {
    if (home === document) return [];
    const parts = home.parts.filter(({ id }) =>
      home.steps.some((step) => makesPart(step) && step.part === id),
    );
    return parts.length
      ? [{ document: home, parts, whyNot: whyNotFrom(file, document, home) }]
      : [];
  });
}

/** How many copies were asked for, if that is a number of them. */
export function manyIn({ many }: Draft) {
  const number = Number(many);
  return many.trim() && Number.isInteger(number) && number >= 1 && number <= MOST
    ? number
    : undefined;
}

export const manyProblem = (draft: Draft) =>
  draft.step !== undefined || manyIn(draft) !== undefined
    ? undefined
    : `Type a whole number from 1 to ${MOST}.`;

/** The lowest and highest x of a part, or y with 1 for `axis`. */
function reachOf({ positions }: Solid, axis: 0 | 1): [number, number] {
  let [low, high] = [Infinity, -Infinity];
  for (let at: number = axis; at < positions.length; at += 3) {
    low = Math.min(low, positions[at]!);
    high = Math.max(high, positions[at]!);
  }
  return [low, high];
}

/**
 * Where so many copies go: beside what is there, with their long sides next to each other. In an
 * empty document the first one stays where the original was drawn. `there` are the parts as the view has them.
 */
export function placesFor(
  original: Solid | undefined,
  there: Solid[],
  many: number,
): (PartPlace | undefined)[] {
  if (!original) return Array.from({ length: many });
  const sizes = ([0, 1] as const).map((each) => {
    const [from, to] = reachOf(original, each);
    return to - from;
  });
  const axis = sizes[1]! < sizes[0]! ? 1 : 0;
  const [low, high] = reachOf(original, axis);
  let end = Math.max(...there.map((solid) => reachOf(solid, axis)[1]), -Infinity);
  return Array.from({ length: many }, () => {
    // Whole numbers are easier to go on from.
    const by = Number.isFinite(end) ? Math.ceil(end + GAP - low) : 0;
    end = high + by;
    return by ? { moved: axis ? [0, by, 0] : [by, 0, 0] } : undefined;
  });
}

/** What the file would be with this, and its new parts. Nothing while it isn't ready. */
export function fileWith(
  draft: Draft,
  file: EcadFile,
  document: EcadDocument,
  { solids, there }: { solids: Solid[]; there: Solid[] },
) {
  const { original, step } = draft;
  if (original === undefined) return undefined;
  if (step !== undefined) {
    const part = document.steps.find(({ id }) => id === step)?.part;
    return part === undefined
      ? undefined
      : { file: changeInsert(file, step, original), parts: [part], step };
  }
  const many = manyIn(draft);
  if (many === undefined) return undefined;
  const places = placesFor(
    solids.find(({ id }) => id === original),
    there,
    many,
  );
  const next = places.reduce(
    (before, place) => addInsert(before, document.id, { original, place }),
    file,
  );
  const parts = next.documents.find(({ id }) => id === document.id)?.parts.slice(-many) ?? [];
  const last = parts.at(-1)?.id;
  return last === undefined
    ? undefined
    : { file: next, parts: parts.map(({ id }) => id), step: last };
}

/** Whether the shape of a copy goes on in its own document, with steps of its own. */
export const isBuiltOn = ({ steps }: EcadDocument, part: string | undefined) =>
  steps.some(
    (step) =>
      step.part === part &&
      (isFromSketch(step) ||
        step.kind === "fillet" ||
        step.kind === "chamfer" ||
        step.kind === "shell"),
  );
