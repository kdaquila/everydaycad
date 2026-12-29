import type { Combine, EcadDocument, EcadFile, PartPlace } from "@/format";
import { madeBefore } from "@/extrude/choices";
import type { PlacedPart } from "@/server/messages";
import { awake, hasMoved, otherPart, placesInWholes, usedUp } from "@/state/combining";
import { dressed } from "@/state/copies";
import { addCombine, changeCombine } from "@/state/edits";
import { nextName } from "@/state/file";
import { settled } from "@/state/removing";

import type { Draft, Operation } from "./state";

/* What the choices in the panel mean for the file. */

export const OPERATIONS: { id: Operation; name: string; does: string }[] = [
  { id: "join", name: "Join", does: "They become one part." },
  { id: "cut", name: "Cut", does: "The others are cut out of the part that stays." },
  { id: "intersect", name: "Intersect", does: "Only what is in all of them is left." },
];

export const draftOf = (step: Combine, documentId: string): Draft => ({
  id: step.id,
  before: step,
  documentId,
  part: step.part,
  others: step.others.map((was) => ({ part: was.part, was })),
  operation: step.operation,
  keep: step.keep ?? false,
  keepLines: step.keep_lines ?? false,
  isTouched: false,
});

/** The parts that can be in it: what is made before it, and isn't used up by another combine. */
export function partsFor(document: EcadDocument, id?: string) {
  const used = usedUp(document, new Set(id === undefined ? [] : [id]));
  return madeBefore(document, id).filter((part) => !used.has(part.id));
}

/** Where the parts are, also those that are used up. The file has to have them where they are. */
function placesOf(document: EcadDocument) {
  const saved = new Map(document.parts.map(({ id, place }) => [id, place]));
  const inWholes = placesInWholes(document, (id) => saved.get(id));
  return (id: string): PartPlace | undefined =>
    inWholes.has(id) ? inWholes.get(id) : saved.get(id);
}

/** The document with every part where it is now, also where joints put it. */
function settledHome(file: EcadFile, documentId: string, placed: PlacedPart[]) {
  const there = settled(file, documentId, placed);
  const home = there.documents.find(({ id }) => id === documentId);
  return home && { there, home };
}

/** The file with what is in the panel, and which step that is. Nothing if it isn't complete yet. */
export function fileWith(
  draft: Draft,
  file: EcadFile,
  placed: PlacedPart[],
): { file: EcadFile; step: string } | undefined {
  const { id, documentId, part, others, operation, keep, keepLines } = draft;
  const now = settledHome(file, documentId, placed);
  if (!now || part === undefined) return undefined;
  const { there, home } = now;
  const placeOf = placesOf(home);
  const [first, ...more] = others.map((it) => it.was ?? otherPart(part, it.part, placeOf));
  if (!first) return undefined;
  const used: Combine["others"] = [first, ...more];
  const chosen = { part, operation, others: used, keep, keep_lines: keepLines };
  if (id !== undefined) return { file: changeCombine(there, id, chosen), step: id };
  const next = addCombine(there, documentId, { name: nextName(home, "Combine"), ...chosen });
  const step = next.documents.find((each) => each.id === documentId)?.steps.at(-1)?.id ?? "";
  return { file: next, step };
}

/** Those that are somewhere else now than where the step has them. Only one that is a part of its own
 * can be. */
export function movedSince(draft: Draft, file: EcadFile, placed: PlacedPart[]): string[] {
  const home = settledHome(file, draft.documentId, placed)?.home;
  if (!home || !draft.keep || !draft.before?.keep || draft.part === undefined) return [];
  const placeOf = placesOf(home);
  const { part } = draft;
  const used = usedUp(home); // One that a later combine used up isn't anywhere by itself.
  return draft.others.flatMap(({ part: id, was }) =>
    was && !used.has(id) && hasMoved(part, was, placeOf) ? [id] : [],
  );
}

export interface Resting {
  joints: string[];
  links: string[];
  /** The rigid groups that hold nothing any more. */
  groups: string[];
  /** Those that go on without the parts. */
  smaller: string[];
  notes: string[];
  /** The parts that look like another part from now on. */
  repainted: string[];
}

const names = (things: { name: string }[]) => things.map(({ name }) => name);

/** What is about the parts that would be used up, which rests as long as they are. By name. */
export function restingWith(
  { id: own, part, others, keep }: Draft,
  file: EcadFile,
  all: EcadDocument,
): Resting {
  const none = { joints: [], links: [], groups: [], smaller: [], notes: [], repainted: [] };
  const using = new Set(keep ? [] : others.map((it) => it.part));
  if (!using.size) return none;
  const isUsed = (id: string) => using.has(id);
  // What rests already isn't news, except that of this same step.
  const document = awake({ ...all, steps: all.steps.filter(({ id }) => id !== own) });
  const joints = document.joints.filter((joint) => joint.parts.some(isUsed));
  const resting = new Set(joints.map(({ id }) => id));
  const groups = document.rigid_groups?.filter((group) => group.parts.some(isUsed)) ?? [];
  const isOver = (parts: string[]) => parts.filter((id) => !isUsed(id)).length < 2;
  const lookOf = (id: string | undefined) => {
    const found = all.parts.find((it) => it.id === id);
    const { material, color } = found ? dressed(file, all, found) : {};
    return `${material} ${color}`;
  };
  return {
    joints: names(joints),
    links: names(document.links?.filter((link) => link.joints.some((id) => resting.has(id))) ?? []),
    groups: names(groups.filter((group) => isOver(group.parts))),
    smaller: names(groups.filter((group) => !isOver(group.parts))),
    notes: document.notes?.flatMap(({ spot, text }) => (isUsed(spot.part) ? [text] : [])) ?? [],
    repainted: names(all.parts.filter(({ id }) => isUsed(id) && lookOf(id) !== lookOf(part))),
  };
}
