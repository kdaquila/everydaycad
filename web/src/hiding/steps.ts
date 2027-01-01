import type { EcadDocument, EcadFile, Step } from "@/format";
import { usedUp } from "@/state/combining";
import { isMarker } from "@/state/edits";
import { builds, firstPart, isArray } from "@/state/repeating";

import type { Kind, Marker } from "./state";

/*
 * What the marker in the Steps panel leaves out. There is one in each document, and everything after it is
 * gone from all parts. This works out which steps and parts that means.
 */

/** Which switch a step goes by. What makes a part goes by that of the parts. */
export const kindOf = (step: Step | undefined): Kind =>
  step?.kind === "sketch" ? "sketches" : step && isMarker(step) ? "reference" : "bodies";

/** Whether a step makes or changes the shape of a part. */
export const isShaping = (step: Step | undefined): step is Step & { part: string } =>
  step !== undefined && step.part !== undefined && builds(step);

const NONE: ReadonlySet<string> = new Set();

/** The ids of this step and all later ones, or nothing if it isn't there. */
export function leftOutFrom({ steps }: EcadDocument, step: string | undefined) {
  const at = step === undefined ? -1 : steps.findIndex(({ id }) => id === step);
  return at < 0 ? NONE : new Set(steps.slice(at).map(({ id }) => id));
}

/** The parts that these steps make or change. */
const partsOf = (steps: Step[]) =>
  new Set(steps.flatMap((step) => (isShaping(step) ? step.part : [])));

/** Documents and these sets are never changed in place, so this is only worked out once for each. */
const known = new WeakMap<EcadDocument, WeakMap<ReadonlySet<string>, EcadDocument>>();

/**
 * The document without these steps, and without the parts that only they make. Joints stay, as they are
 * about finished parts.
 */
export function without(document: EcadDocument, leftOut: ReadonlySet<string>): EcadDocument {
  if (!leftOut.size) return document;
  const all = known.get(document) ?? new WeakMap<ReadonlySet<string>, EcadDocument>();
  known.set(document, all);
  const before = all.get(leftOut);
  if (before) return before;
  const steps = document.steps.filter(({ id }) => !leftOut.has(id));
  const [made, ever] = [partsOf(steps), partsOf(document.steps)];
  // One that nothing makes yet has no place in the order.
  const parts = document.parts.filter(({ id }) => made.has(id) || !ever.has(id));
  const found = { ...document, steps, parts };
  all.set(leftOut, found);
  return found;
}

/** The parts that steps in here go on with, or that are used up in here. Copies of those go along. */
export function unfinishedIn(document: EcadDocument, leftOut: ReadonlySet<string>) {
  if (!leftOut.size) return NONE;
  const back = usedUp(document);
  const found = new Set([
    ...document.steps.flatMap((step) =>
      isShaping(step) && leftOut.has(step.id) ? [step.part] : [],
    ),
    ...[...back].flatMap(([part, by]) => (leftOut.has(by.id) ? [part] : [])),
  ]);
  // A copy is never of one that is made later.
  for (const step of document.steps)
    if (step.kind === "insert" && found.has(step.original)) found.add(step.part);
  return found;
}

/**
 * The parts that aren't as they are in the end, each with a name for what it is instead, or nothing if it
 * isn't there. With the same name, it has the same shape.
 */
export function versionsIn(document: EcadDocument, leftOut: ReadonlySet<string>) {
  const versions = new Map<string, string | undefined>();
  if (!leftOut.size) return versions;
  const now = without(document, leftOut);
  const unfinished = unfinishedIn(document, leftOut);
  const gone = usedUp(now);
  const last = new Map<string, string>();
  for (const step of now.steps) if (isShaping(step)) last.set(step.part, step.id);
  // A copy is like its original is in the end, and not like that was where the copy is made. So when one
  // is still to be changed, anything could be different that was made since.
  const early = new Set<string>();
  const look = (part: string | undefined) => {
    if (part !== undefined && unfinished.has(part)) early.add(`${part}@${last.get(part) ?? ""}`);
  };
  for (const step of now.steps) {
    if (step.kind !== "insert") continue;
    look(step.original);
    const array = now.steps.find(({ id }) => id === step.array);
    if (isArray(array)) look(firstPart(now.steps, array));
  }
  const copied = [...early].toSorted().join(" ");
  for (const { id } of document.parts) {
    const at = last.get(id);
    if (at === undefined) {
      if (unfinished.has(id)) versions.set(id, undefined);
    } else if (!gone.has(id) && (copied || unfinished.has(id)))
      versions.set(id, `${at} ${copied}`.trim());
  }
  return versions;
}

/**
 * The markers once the file has changed. A new step goes at the end, so then all of them show. When the
 * step right after the marker is gone, the next one takes its place until that is back. Without a next
 * one all steps show, but it is still noted down for when an undo brings it back.
 */
export function stillMarked(file: EcadFile, markers: ReadonlyMap<string, Marker>) {
  const left = new Map<string, Marker>();
  for (const [documentId, marker] of markers) {
    const document = file.documents.find(({ id }) => id === documentId);
    if (!document) continue;
    const steps = new Set(document.steps.map(({ id }) => id));
    const before = new Set(marker.known);
    if ([...steps].some((id) => !before.has(id))) continue;
    const chosen = marker.chosen ?? marker.step;
    const later = marker.known.slice(marker.known.indexOf(chosen));
    const step = later.find((id) => steps.has(id)) ?? chosen;
    left.set(documentId, step === marker.step ? marker : { ...marker, step, chosen });
  }
  const isSame =
    left.size === markers.size && [...left].every(([id, marker]) => markers.get(id) === marker);
  return isSame ? markers : left;
}
