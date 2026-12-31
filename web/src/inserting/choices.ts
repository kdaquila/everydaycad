import type { EcadDocument, EcadFile, Part, PartPlace } from "@/format";
import type { Solid } from "@/server/shapes";
import { addInsert, changeInsert, makesPart, makesSolid } from "@/state/edits";
import { whyNotCopies } from "@/state/order";

import type { Draft } from "./state";

/** So many at once are most likely a slip, and take long to build. */
export const MOST = 50;
/** How far copies are from each other and from the rest, in mm. */
const GAP = 10;

/** What there is to copy in a document. */
export interface Source {
  document: EcadDocument;
  /** Whether that is the one that the copies go into. */
  isHere: boolean;
  /** Its parts, some with why there can't be a copy of them. */
  parts: { part: Part; whyNot?: string }[];
}

/** The documents that have parts, this one first, each with those that something makes. `step` is a
 * copy that is there already, which can't be one of a part that needs it. */
export function sourcesFor(file: EcadFile, document: EcadDocument, step?: string): Source[] {
  const own = document.steps.find(({ id }) => id === step)?.part;
  const others = file.documents.filter((home) => home !== document);
  const found = [document, ...others].flatMap((home) => {
    const made = new Set(home.steps.flatMap((each) => (makesPart(each) ? [each.part] : [])));
    const parts = home.parts.filter(({ id }) => made.has(id) && id !== own);
    return parts.length ? [{ document: home, isHere: home === document, parts }] : [];
  });
  const ids = found.flatMap(({ parts }) => parts.map(({ id }) => id));
  const whyNot = step === undefined ? undefined : whyNotCopies(file, step, ids);
  return found.map((source) => ({
    ...source,
    parts: source.parts.map((part) => ({ part, whyNot: whyNot?.get(part.id) })),
  }));
}

/** How many copies were asked for, if that is a number of them. */
export function manyIn({ many }: Draft) {
  const number = Number(many);
  return many.trim() && Number.isInteger(number) && number >= 1 && number <= MOST
    ? number
    : undefined;
}

export const manyProblem = (draft: Draft) =>
  draft.id !== undefined || manyIn(draft) !== undefined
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
  const { original, id: step } = draft;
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
      (makesSolid(step) ||
        step.kind === "fillet" ||
        step.kind === "chamfer" ||
        step.kind === "shell" ||
        step.kind === "thread"),
  );
