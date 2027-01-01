import type { EcadDocument, EcadFile, Step } from "@/format";
import { partKey, type Row, stepKey, stepThing } from "@/list/rows";
import { isMarker } from "@/state/edits";
import { neededBy } from "@/state/order";
import { usesOfStep } from "@/state/removing";

/* What the Steps panel has in it: every step of the document, in the order of the file. */

/**
 * Steps that come right after each other and have the same name for their group. Others with that name that
 * are somewhere else in the order are a group of their own there.
 */
export interface Group {
  kind: "group";
  key: string;
  name: string;
  steps: Step[];
}
export type Item = Step | Group;

/** A group goes by its first step, as more than one can have the same name. */
export const groupKey = (firstStep: string) => `group ${firstStep}`;

/** Documents are never changed in place, so this is only worked out once for each. */
const known = new WeakMap<EcadDocument, Item[]>();

export function itemsOf(document: EcadDocument): Item[] {
  const before = known.get(document);
  if (before) return before;
  const items: Item[] = [];
  for (const step of document.steps) {
    const last = items.at(-1);
    if (step.group === undefined) items.push(step);
    else if (last?.kind === "group" && last.name === step.group) last.steps.push(step);
    else items.push({ kind: "group", key: groupKey(step.id), name: step.group, steps: [step] });
  }
  known.set(document, items);
  return items;
}

/** The group that a step is in, as it is in the list. */
export const groupAround = (document: EcadDocument, step: string) =>
  itemsOf(document).find(
    (item): item is Group => item.kind === "group" && item.steps.some(({ id }) => id === step),
  );

// The filter

/** What the panel shows: all steps, those of a kind, or those of a part, by the key of that. */
export type Filter = "all" | "sketches" | "construction" | `part ${string}`;
export const partFilter = (part: string): Filter => `part ${part}`;

/** The part that it is about. */
export const filteredPart = (document: EcadDocument, filter: Filter) =>
  document.parts.find(({ id }) => partKey(id) === filter);

/** All steps show if the part is gone, or is in another document. */
export const filterIn = (document: EcadDocument, filter: Filter): Filter =>
  filter.startsWith("part ") && !filteredPart(document, filter) ? "all" : filter;

/** The items that are left. A group keeps its place, with fewer steps in it. */
export function filtered(file: EcadFile, document: EcadDocument, asked: Filter): Item[] {
  const items = itemsOf(document);
  const filter = filterIn(document, asked);
  if (filter === "all") return items;
  const part = filteredPart(document, filter);
  const needed = part && neededBy(file, document, part.id);
  const isIn = (step: Step) =>
    needed ? needed.has(step.id) : filter === "sketches" ? step.kind === "sketch" : isMarker(step);
  return items.flatMap((item): Item[] => {
    if (item.kind !== "group") return isIn(item) ? [item] : [];
    const steps = item.steps.filter(isIn);
    return steps.length ? [{ ...item, steps }] : [];
  });
}

/** All rows, also those that are folded away. */
export const rowsIn = (items: Item[]): Row[] => items.flatMap((item) => rowsOfItem(item));

const rowOf = (step: Step, parent?: string): Row => ({
  key: stepKey(step.id),
  things: [stepThing(step)],
  parent,
  canFold: false,
});

function rowsOfItem(item: Item): Row[] {
  if (item.kind !== "group") return [rowOf(item)];
  const { key, steps } = item;
  return [
    { key, things: steps.map(stepThing), canFold: true },
    ...steps.map((step) => rowOf(step, key)),
  ];
}

/** For each step that others use straight away, which ones those are. */
export function usersIn({ steps }: EcadDocument) {
  const users = new Map<string, string[]>();
  for (const step of steps)
    for (const id of usesOfStep(step)) {
      const there = users.get(id);
      if (there) there.push(step.id);
      else users.set(id, [step.id]);
    }
  return users;
}
