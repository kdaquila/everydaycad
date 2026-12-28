import type { EcadDocument, EcadFile, Part, RigidGroup, Step } from "@/format";
import { isSame } from "@/isSame";
import type { PlacedPart } from "@/server/messages";

import { withCopies } from "./copies";
import { GEOMETRY, isMarker, makesPart, STEPS, stepsNamedIn, textsIn } from "./edits";

/*
 * What goes when steps or parts are taken out, and what needs them. `removing.py` works it out in
 * the same way for the Python API, and `edits.python.test.ts` compares the two.
 */

/** Ids, in the order of the document. */
export interface Removal {
  parts: string[];
  /** What was asked to go: steps, and all that is in the parts. */
  steps: string[];
  /** The other steps that need any of those, straight away or by way of another. */
  dependents: string[];
  /** Sketches, planes and so on in those parts that other parts use. They stay, in no part. */
  freed: string[];
  /** Those that were asked to go, and those of the parts. */
  joints: string[];
  /** Rigid groups that were asked to go, and those with fewer than two parts left. Others only lose
   * the parts that go. */
  groups: string[];
  /** Motion Links that were asked to go, and those of the joints. */
  links: string[];
  notes: string[];
}

/** Whether a step changes a solid. */
export const builds = (step: Step) => step.kind !== "sketch" && !isMarker(step);

/** Steps are never changed in place, so this is only worked out once for each. */
const known = new WeakMap<Step, ReadonlySet<string>>();

/** The ids of the steps that this one mentions: its sketch, and those in names. */
export function usesOfStep(step: Step): ReadonlySet<string> {
  const found = known.get(step);
  if (found) return found;
  const uses = new Set(
    textsIn(step).flatMap(({ text, field }) =>
      STEPS.has(field) ? [text] : GEOMETRY.has(field) ? stepsNamedIn(text) : [],
    ),
  );
  known.set(step, uses);
  return uses;
}

/** These steps, and every step that can't be there without them. */
export function needing({ steps }: EcadDocument, gone: Iterable<string>): Set<string> {
  const found = new Set(gone);
  const makes = new Map(
    steps.toReversed().flatMap((step) => (makesPart(step) ? [[step.part, step.id]] : [])),
  );
  // Once is enough if they are in a working order.
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const step of steps) {
      const madeBy = builds(step) ? makes.get(step.part ?? "") : undefined;
      if ((madeBy && found.has(madeBy)) || [...usesOfStep(step)].some((id) => found.has(id)))
        found.add(step.id);
    }
  }
  return found;
}

/** What goes when these steps and parts are taken out. */
export function planRemoval(
  document: EcadDocument,
  asked: {
    steps?: string[];
    parts?: string[];
    joints?: string[];
    groups?: string[];
    links?: string[];
  },
): Removal {
  const parts = new Set(asked.parts);
  const inside = document.steps.filter(({ part }) => part !== undefined && parts.has(part));
  const going = needing(document, [
    ...(asked.steps ?? []),
    ...inside.filter(builds).map(({ id }) => id),
  ]);
  // What is left in those parts goes too, unless something that stays needs it.
  const idle = new Set(inside.map(({ id }) => id).filter((id) => !going.has(id)));
  const freed = new Set<string>();
  for (const step of document.steps.toReversed()) {
    if (going.has(step.id) || (idle.has(step.id) && !freed.has(step.id))) continue;
    for (const id of usesOfStep(step)) if (idle.has(id)) freed.add(id);
  }
  const wanted = new Set(
    [...(asked.steps ?? []), ...inside.map(({ id }) => id)].filter((id) => !freed.has(id)),
  );
  const those = (isIt: (id: string) => boolean) => document.steps.map(({ id }) => id).filter(isIt);
  const joints = document.joints
    .filter((it) => asked.joints?.includes(it.id) || it.parts.some((id) => parts.has(id)))
    .map(idOf);
  return {
    parts: document.parts.map(({ id }) => id).filter((id) => parts.has(id)),
    steps: those((id) => wanted.has(id)),
    dependents: those((id) => going.has(id) && !wanted.has(id)),
    freed: those((id) => freed.has(id)),
    joints,
    groups: (document.rigid_groups ?? [])
      .filter((it) => {
        const left = new Set(it.parts.filter((id) => !parts.has(id)));
        const isHurt = it.parts.some((id) => parts.has(id));
        return asked.groups?.includes(it.id) || (isHurt && left.size < 2);
      })
      .map(idOf),
    links: (document.links ?? [])
      .filter((it) => asked.links?.includes(it.id) || it.joints.some((id) => joints.includes(id)))
      .map(idOf),
    notes: (document.notes ?? []).filter(({ spot }) => parts.has(spot.part)).map(idOf),
  };
}

/** What goes from another document. */
export interface ElsewhereRemoval {
  documentId: string;
  removal: Removal;
}

/**
 * What goes from other documents when these parts do: the copies of them, and copies of those, with
 * all that is in them or needs them.
 */
export function planCopies(file: EcadFile, parts: string[]): ElsewhereRemoval[] {
  const gone = withCopies(file, parts);
  for (const id of parts) gone.delete(id);
  return file.documents.flatMap((document) => {
    const there = document.parts.map(({ id }) => id).filter((id) => gone.has(id));
    if (!there.length) return [];
    return [{ documentId: document.id, removal: planRemoval(document, { parts: there }) }];
  });
}

const idOf = ({ id }: { id: string }) => id;

const without = <Thing extends { id: string }>(things: Thing[], ids: string[]) =>
  ids.length ? things.filter(({ id }) => !ids.includes(id)) : things;

/**
 * With the places that joints put parts in, where the file doesn't have those yet. Once a joint is
 * gone nothing else says where its parts were.
 */
export function settled(file: EcadFile, documentId: string, placed: PlacedPart[]): EcadFile {
  const solved = new Map(placed.map((it) => [it.id, it]));
  const settle = (part: Part): Part => {
    const now = solved.get(part.id);
    if (!now || !isSame(now.was, part.place)) return part;
    const { place: _, ...rest } = part;
    return now.place ? { ...rest, place: now.place } : rest;
  };
  if (!placed.length) return file;
  return {
    ...file,
    documents: file.documents.map((document) =>
      document.id === documentId ? { ...document, parts: document.parts.map(settle) } : document,
    ),
  };
}

/** Takes the copies out as well, with all that is in them or needs them. */
export const carryOutCopies = (file: EcadFile, copies: ElsewhereRemoval[]): EcadFile =>
  copies.reduce(
    (before, { documentId, removal }) => carryOut(before, documentId, removal, true),
    file,
  );

/** Takes it all out. Without the dependents, those stay, with a problem to fix. */
export function carryOut(
  file: EcadFile,
  documentId: string,
  removal: Removal,
  withDependents: boolean,
): EcadFile {
  const gone = new Set([...removal.steps, ...(withDependents ? removal.dependents : [])]);
  const lose = (group: RigidGroup) =>
    group.parts.some((id) => removal.parts.includes(id))
      ? { ...group, parts: group.parts.filter((id) => !removal.parts.includes(id)) }
      : group;
  return {
    ...file,
    documents: file.documents.map((document) => {
      if (document.id !== documentId) return document;
      const { rigid_groups: held, links: tied, notes: before, ...rest } = document;
      const groups = held && without(held, removal.groups).map(lose);
      const links = tied && without(tied, removal.links);
      const notes = before && without(before, removal.notes);
      return {
        ...rest,
        parts: without(document.parts, removal.parts),
        steps: document.steps
          .filter(({ id }) => !gone.has(id))
          .map((step) => (removal.freed.includes(step.id) ? withoutPart(step) : step)),
        joints: without(document.joints, removal.joints),
        ...(groups?.length && { rigid_groups: groups }),
        ...(links?.length && { links }),
        ...(notes?.length && { notes }),
      };
    }),
  };
}

function withoutPart(step: Step): Step {
  if (step.kind !== "sketch" && !isMarker(step)) return step;
  const { part: _, ...rest } = step;
  return rest;
}
