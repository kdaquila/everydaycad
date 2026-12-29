import type { Combine, EcadDocument, Joint, OtherPart, PartPlace, Step } from "@/format";
import { andThen, isNear, type Placing, placingOf, undone, writtenOf } from "@/move/placing";

/*
 * Whole parts that are used on another one. Unless they are kept, they are used up by that: they have
 * no solid of their own any more, and their joints, rigid groups, notes and materials rest. All of it
 * stays in the file, so it is back without the step. `format.py` and `removing.py` have the same rules.
 */

const isCombine = (step: Step): step is Combine => step.kind === "combine";

/** The parts that a step uses on its own one. */
export const combinedIn = (step: Step) =>
  isCombine(step) ? step.others.map(({ part }) => part) : [];

type Used = ReadonlyMap<string, Combine>;

/** Documents are never changed in place, so this is only worked out once for each. */
const known = new WeakMap<EcadDocument, Used>();

/** The parts that a combine has made part of another one, with that step. `gone` are steps that don't
 * count. */
export function usedUp(document: EcadDocument, gone?: ReadonlySet<string>): Used {
  const before = gone ? undefined : known.get(document);
  if (before) return before;
  const found = new Map<string, Combine>();
  for (const step of document.steps)
    if (isCombine(step) && !step.keep && !gone?.has(step.id))
      for (const part of combinedIn(step)) if (!found.has(part)) found.set(part, step);
  if (!gone) known.set(document, found);
  return found;
}

/** For each part, those whose faces can be on it: its own, and all that combines brought into it. */
export function within({ parts, steps }: EcadDocument, gone?: ReadonlySet<string>) {
  const found = new Map(parts.map(({ id }) => [id, new Set([id])]));
  for (const step of steps) {
    const own = isCombine(step) && !gone?.has(step.id) ? found.get(step.part) : undefined;
    if (own) for (const part of combinedIn(step)) found.get(part)?.forEach((id) => own.add(id));
  }
  return found;
}

/** The part that this one is a piece of by now, which is itself if nothing used it up. */
export function wholeOf(document: EcadDocument, part: string) {
  const used = usedUp(document);
  let whole = part;
  // A file by hand could go around in a circle.
  for (const seen = new Set<string>(); used.has(whole) && !seen.has(whole);) {
    seen.add(whole);
    whole = used.get(whole)!.part;
  }
  return whole;
}

/** The document without what rests: the parts that are used up, and their joints, links and places in
 * rigid groups. */
export function awake(document: EcadDocument): EcadDocument {
  const used = usedUp(document);
  if (!used.size) return document;
  const { parts, rigid_groups: groups, links } = document;
  const isResting = (joint: Joint) => joint.parts.some((id) => used.has(id));
  const resting = new Set(document.joints.filter(isResting).map(({ id }) => id));
  return {
    ...document,
    parts: parts.filter(({ id }) => !used.has(id)),
    joints: document.joints.filter(({ id }) => !resting.has(id)),
    ...(links && { links: links.filter((link) => !link.joints.some((id) => resting.has(id))) }),
    ...(groups && {
      rigid_groups: groups.map((group) => ({
        ...group,
        parts: group.parts.filter((id) => !used.has(id)),
      })),
    }),
  };
}

// Where they are

type PlaceOf = (part: string) => PartPlace | undefined;

/** Where the parts that are used up are: on the part that each is in now. `placeOf` is where the
 * parts are. */
export function placesInWholes(
  { steps }: EcadDocument,
  placeOf: PlaceOf,
): Map<string, PartPlace | undefined> {
  const found = new Map<string, Placing>();
  for (const step of steps.toReversed()) {
    // A whole can be used up itself later.
    if (!isCombine(step) || step.keep) continue;
    const whole = found.get(step.part) ?? placingOf(placeOf(step.part));
    for (const { part, place } of step.others) found.set(part, andThen(placingOf(place), whole));
  }
  return new Map([...found].map(([part, placing]) => [part, writtenOf(placing)]));
}

/** One of them where it is, seen from the part that it is used on. */
export function otherPart(part: string, other: string, placeOf: PlaceOf): OtherPart {
  const place = writtenOf(andThen(placingOf(placeOf(other)), undone(placingOf(placeOf(part)))));
  return { part: other, ...(place && { place }) };
}

/** Whether it is somewhere else now than where it is used, which only one that is kept can be. */
export const hasMoved = (part: string, other: OtherPart, placeOf: PlaceOf) =>
  !isNear(other.place, otherPart(part, other.part, placeOf).place);

/**
 * Puts the parts that aren't used up any more where they are on the whole, which can have moved since.
 * `before` is the document as it was, with its parts where they are.
 */
export function bringBack(before: EcadDocument, after: EcadDocument): EcadDocument {
  const used = usedUp(after);
  const back = [...usedUp(before).keys()].filter((id) => !used.has(id));
  if (!back.length) return after;
  const saved = new Map(before.parts.map(({ id, place }) => [id, place]));
  const were = placesInWholes(before, (id) => saved.get(id));
  return {
    ...after,
    parts: after.parts.map((part) => {
      if (!back.includes(part.id)) return part;
      const { place: _, ...rest } = part;
      const place = were.get(part.id);
      return place ? { ...rest, place } : rest;
    }),
  };
}
