import type { EcadDocument, Joint, Step } from "@/format";

import { usesOfStep } from "./removing";

/*
 * Which part a step belongs to. A sketch on one of the document's own planes is in no part in the file, so
 * that any part can use it. While only one does, it belongs there, and goes along with that part. This is
 * worked out from what uses it, and never written down, so it can't be wrong after a change.
 * `belonging.py` does the same for the Python API, and `belonging.python.test.ts` compares the two.
 */

/** Where a sketch belongs that is in no part in the file. */
export interface Belonging {
  part: string;
  /** The first step that uses it. */
  before: string;
}

interface Users {
  /** The parts of what uses it, and nothing for what is in none. */
  homes: Set<string | undefined>;
  /** The first step that uses it. Without one, only joints do. */
  first?: string;
}

interface Known {
  belonging: ReadonlyMap<string, Belonging>;
  users: ReadonlyMap<string, Users>;
}

const known = new WeakMap<EcadDocument, Known>();

/** Which part each place of a joint is on. A joint with only one has that on both. */
const placesOf = (joint: Joint) => {
  const places = "sides" in joint ? joint.sides : (joint.places ?? []);
  return places.map((place, index) => ({
    place,
    on: places.length === 1 ? joint.parts : joint.parts.slice(index, index + 1),
  }));
};

function workOut(document: EcadDocument): Known {
  const there = known.get(document);
  if (there) return there;
  const parts = new Set(document.parts.map(({ id }) => id));
  const found = new Map<string, Belonging>();
  const users = new Map<string, Users>();
  for (const { place, on } of document.joints.flatMap(placesOf))
    for (const id of usesOfStep(place))
      users.set(id, { homes: new Set([...(users.get(id)?.homes ?? []), ...on]) });
  // From the end, so that what uses a sketch is known before the sketch itself.
  for (const step of document.steps.toReversed()) {
    const use = users.get(step.id);
    const [home, ...others] = use?.homes ?? [];
    if (step.kind === "sketch" && step.part === undefined && use?.first !== undefined)
      if (home !== undefined && !others.length && parts.has(home))
        found.set(step.id, { part: home, before: use.first });
    const own = step.part ?? found.get(step.id)?.part;
    for (const id of usesOfStep(step)) {
      const homes = users.get(id)?.homes ?? new Set();
      users.set(id, { homes: homes.add(own), first: step.id });
    }
  }
  const all = { belonging: found, users };
  known.set(document, all);
  return all;
}

/** The sketches in no part that only one part uses, in its steps or on its side of a joint. Another sketch
 * that uses one counts for the part that it belongs to itself. What is in no part, such as an array of
 * whole parts, keeps it out of all of them. */
export const belongingIn = (document: EcadDocument) => workOut(document).belonging;

/** Whether any part uses a step already. */
export const isUsedByPart = (id: string, document: EcadDocument) =>
  [...(workOut(document).users.get(id)?.homes ?? [])].some((home) => home !== undefined);

/** The part that a step is in, or belongs to. */
export const homeOf = (
  { id, part }: Pick<Step, "id" | "part">,
  document: EcadDocument | undefined,
) => part ?? (document && belongingIn(document).get(id)?.part);
