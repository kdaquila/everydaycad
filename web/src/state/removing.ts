import type {
  Combine,
  EcadDocument,
  EcadFile,
  JointPlace,
  Part,
  RelationshipSide,
  RigidGroup,
  Step,
} from "@/format";
import { isSame } from "@/isSame";
import type { PlacedPart } from "@/server/messages";

import { withCopies } from "./copies";
import { homeOf } from "./belonging";
import { makersOf, wrapped } from "./brought";
import { bringBack, combinedIn, usedUp } from "./combining";
import {
  GEOMETRY,
  isMarker,
  letNamesFollow,
  makesPart,
  STEPS,
  stepsNamedIn,
  textsIn,
} from "./edits";
import {
  type ArrayStep,
  builds,
  isArray,
  isArrayCopy,
  isMirror,
  isOfWhole,
  isRepeating,
  placedIn,
  withSkip,
} from "./repeating";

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
  /** The parts that a combine had used up, and that are parts of their own again if all of this
   * goes. */
  back: string[];
}

/** Steps are never changed in place, so this is only worked out once for each. */
const known = new WeakMap<object, ReadonlySet<string>>();

/** The ids of the steps that a step or a place of a joint mentions: its sketch, and those in names. */
export function usesOfStep(step: Step | JointPlace | RelationshipSide): ReadonlySet<string> {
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

/** Whether nothing is left that it repeats. */
const isEmpty = (
  { repeats, parts }: { repeats?: string[]; parts?: string[] },
  gone: ReadonlySet<string>,
  goneParts: ReadonlySet<string>,
) => (repeats ?? []).every((id) => gone.has(id)) && (parts ?? []).every((id) => goneParts.has(id));

/** What it can't do without. An array or a mirror can do without some of what it repeats. */
function usesFully(step: Step): ReadonlySet<string> {
  if (!isRepeating(step)) return usesOfStep(step);
  const { repeats: _repeats, ...rest } = step;
  const uses = new Set(usesOfStep(step));
  for (const id of step.repeats ?? []) if (!usesOfStep(rest).has(id)) uses.delete(id);
  return uses;
}

/** These steps, and every step that can't be there without them. An array goes once all that it repeats
 * goes. `parts` are those that go. */
export function needing(
  document: EcadDocument,
  gone: Iterable<string>,
  parts: ReadonlySet<string> = new Set(),
): Set<string> {
  const { steps } = document;
  const found = new Set(gone);
  const makes = new Map(
    steps.toReversed().flatMap((step) => (makesPart(step) ? [[step.part, step.id]] : [])),
  );
  const isMade = (part = "") => !found.has(makes.get(part) ?? "");
  const uses = new Map(steps.map((step) => [step.id, usesFully(step)]));
  // Once is enough if they are in a working order.
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const step of steps) {
      const isLost = builds(step) && ![step.part, ...combinedIn(step)].every(isMade);
      // A mirror of a whole part has all of it, and goes along with that.
      const isBare = isRepeating(step) && !isOfWhole(step) && isEmpty(step, found, parts);
      if (isLost || isBare || [...uses.get(step.id)!].some((id) => found.has(id)))
        found.add(step.id);
    }
    for (const step of steps)
      if (found.has(step.id) && step.kind === "combine")
        for (const id of leaningOn(document, step)) found.add(id);
  }
  return found;
}

/** The later steps that use a face or edge which a combine brought. */
function leaningOn(document: EcadDocument, { id, keep, others }: Combine) {
  if (keep) return []; // Then its id is in their names.
  const makers = makersOf(
    document,
    id,
    others.map(({ part }) => part),
  );
  const place = document.steps.findIndex((step) => step.id === id);
  return document.steps
    .slice(place + 1)
    .filter((step) =>
      textsIn(step).some(
        ({ text, field }) => GEOMETRY.has(field) && wrapped(text, id, makers) !== text,
      ),
    )
    .map(idOf);
}

/** What was asked to go, by id. */
interface Asked {
  steps?: string[];
  parts?: string[];
  joints?: string[];
  groups?: string[];
}

/** These parts, and the copies of whole parts that go because an array does, or because another part of
 * the same copy does. */
function withArrayCopies(document: EcadDocument, { steps = [], parts = [] }: Asked) {
  const found = new Set(parts);
  const copies = document.steps.filter(isArrayCopy);
  for (let before = -1; copies.length && before !== found.size;) {
    before = found.size;
    const inside = document.steps.filter(({ part }) => part !== undefined && found.has(part));
    const going = needing(document, [...steps, ...inside.map(({ id }) => id)], found);
    const numberOf = ({ array, number }: (typeof copies)[number]) => `${array}/${number}`;
    const skipping = new Set(
      copies.filter((it) => found.has(it.part) && !found.has(it.original)).map(numberOf),
    );
    for (const copy of copies)
      if (going.has(copy.array) || skipping.has(numberOf(copy))) found.add(copy.part);
  }
  return found;
}

/** What goes when these steps and parts are taken out. To take out a copy that an array makes is to skip
 * it, so all parts of that copy go. */
export function planRemoval(document: EcadDocument, asked: Asked): Removal {
  const parts = withArrayCopies(document, asked);
  const inside = document.steps.filter((step) => parts.has(homeOf(step, document) ?? ""));
  const first = inside.filter(builds).map(({ id }) => id);
  const going = needing(document, [...(asked.steps ?? []), ...first], parts);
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
    back: comingBack(document, going).filter((id) => !parts.has(id)),
  };
}

/** The parts that aren't used up any more without these steps. */
export function comingBack(document: EcadDocument, gone: ReadonlySet<string>) {
  const left = usedUp(document, gone);
  return [...usedUp(document).keys()].filter((id) => !left.has(id));
}

/** What goes along because it is a copy, or needs one, from one document. */
export interface CopiesRemoval {
  documentId: string;
  removal: Removal;
}

/**
 * What goes along when these parts do: the copies of them, and copies of those, with all that is in
 * them or needs them. For their own document `home`, that is what goes on top of what `planRemoval`
 * says for what was asked.
 */
export function planCopies(
  file: EcadFile,
  parts: string[],
  home?: string,
  asked: Asked = { parts },
): CopiesRemoval[] {
  const gone = withCopies(file, parts);
  for (const id of parts) gone.delete(id);
  return file.documents.flatMap((document) => {
    const there = document.parts.map(({ id }) => id).filter((id) => gone.has(id));
    if (!there.length) return [];
    const removal =
      document.id === home
        ? planMore(document, asked, there)
        : planRemoval(document, { parts: there });
    return [{ documentId: document.id, removal }];
  });
}

const more = (all: string[], before: string[]) => all.filter((id) => !before.includes(id));

/** What else goes when these copies in the same document go too. A sketch that only they still needed
 * isn't freed then, and goes as well. */
function planMore(document: EcadDocument, asked: Asked, copies: string[]): Removal {
  const first = planRemoval(document, asked);
  const both = planRemoval(document, { ...asked, parts: [...(asked.parts ?? []), ...copies] });
  const gone = [...first.steps, ...first.dependents];
  return {
    parts: more(both.parts, first.parts),
    steps: more(both.steps, gone),
    dependents: more(both.dependents, gone),
    freed: more(both.freed, first.freed),
    joints: more(both.joints, first.joints),
    groups: more(both.groups, first.groups),
    back: more(both.back, first.back),
  };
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
  const settle = (document: EcadDocument) =>
    placedIn(
      document,
      Object.fromEntries(
        document.parts.flatMap(({ id, place }) => {
          const now = solved.get(id);
          return now && isSame(now.was, place) ? [[id, now.place ?? undefined]] : [];
        }),
      ),
    );
  if (!placed.length) return file;
  return {
    ...file,
    documents: file.documents.map((document) =>
      document.id === documentId ? settle(document) : document,
    ),
  };
}

/** Takes the copies out as well, with all that is in them or needs them. */
export const carryOutCopies = (file: EcadFile, copies: CopiesRemoval[]): EcadFile =>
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
      const { rigid_groups: held, ...rest } = document;
      const groups = held && without(held, removal.groups).map(lose);
      return bringBack(document, {
        ...rest,
        parts: without(document.parts, removal.parts),
        steps: leftOut(withoutBrought(document, gone), gone, document.parts, removal.parts)
          .filter(({ id }) => !gone.has(id))
          .map((step) => (removal.freed.includes(step.id) ? withoutPart(step) : step)),
        joints: without(document.joints, removal.joints),
        ...(groups?.length && { rigid_groups: groups }),
      });
    }),
  };
}

/** The steps, with the arrays that stay without what goes. A copy that goes is skipped, unless it goes
 * because its original does, which can be gone already. */
function leftOut(steps: Step[], gone: ReadonlySet<string>, all: Part[], going: string[]) {
  const parts = new Set(going);
  const stay = new Set(without(all, going).map(idOf));
  const copies = steps.filter(isArrayCopy).filter(({ id }) => gone.has(id));
  return steps.map((step) => {
    if (gone.has(step.id)) return step;
    if (isMirror(step)) {
      const repeats = some((step.repeats ?? []).filter((id) => !gone.has(id)));
      return repeats && repeats.length !== step.repeats?.length ? { ...step, repeats } : step;
    }
    if (!isArray(step)) return step;
    const skipped = copies.flatMap(({ array, number, original }) =>
      array === step.id && number !== undefined && stay.has(original) ? [number] : [],
    );
    const left = {
      ...(step.repeats && { repeats: step.repeats.filter((id) => !gone.has(id)) }),
      ...(step.parts && { parts: step.parts.filter((id) => !parts.has(id)) }),
    };
    const isLess =
      left.repeats?.length !== step.repeats?.length || left.parts?.length !== step.parts?.length;
    const next = isLess && !isEmpty(step, gone, parts) ? withLeft(step, left) : step;
    return skipped.length ? withSkip(next, [...(step.skip ?? []), ...skipped]) : next;
  });
}

const some = <Id extends string>([first, ...others]: Id[]): [Id, ...Id[]] | undefined =>
  first === undefined ? undefined : [first, ...others];

function withLeft(step: ArrayStep, left: { repeats?: string[]; parts?: string[] }): ArrayStep {
  const { repeats: _repeats, parts: _parts, ...rest } = step;
  const [repeats, parts] = [some(left.repeats ?? []), some(left.parts ?? [])];
  return { ...rest, ...(repeats && { repeats }), ...(parts && { parts }) };
}

/** The steps, in which the names of what these combines brought are lost. They would come to mean the
 * other part's own faces. */
const withoutBrought = (document: EcadDocument, gone: ReadonlySet<string>) =>
  document.steps
    .filter((step): step is Combine => step.kind === "combine" && gone.has(step.id))
    .reduce((now, step) => letNamesFollow(now, step, undefined), document).steps;

function withoutPart(step: Step): Step {
  if (step.kind !== "sketch" && !isMarker(step)) return step;
  const { part: _, ...rest } = step;
  return rest;
}
