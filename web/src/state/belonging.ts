import type { EcadDocument, Step } from "@/format";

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

const known = new WeakMap<EcadDocument, ReadonlyMap<string, Belonging>>();

/** The sketches in no part that only one part uses. Another sketch that uses one counts for the part that
 * it belongs to itself. What is in no part, such as an array of whole parts, keeps it out of all of them. */
export function belongingIn(document: EcadDocument): ReadonlyMap<string, Belonging> {
  const there = known.get(document);
  if (there) return there;
  const parts = new Set(document.parts.map(({ id }) => id));
  const found = new Map<string, Belonging>();
  /** By the sketch: the parts of what uses it, and the first of those steps. */
  const users = new Map<string, { homes: Set<string | undefined>; first: string }>();
  // From the end, so that what uses a sketch is known before the sketch itself.
  for (const step of document.steps.toReversed()) {
    const use = users.get(step.id);
    const [home, ...others] = use?.homes ?? [];
    if (step.kind === "sketch" && step.part === undefined && use && home !== undefined)
      if (!others.length && parts.has(home)) found.set(step.id, { part: home, before: use.first });
    const own = step.part ?? found.get(step.id)?.part;
    for (const id of usesOfStep(step)) {
      const homes = users.get(id)?.homes ?? new Set();
      users.set(id, { homes: homes.add(own), first: step.id });
    }
  }
  known.set(document, found);
  return found;
}

/** The part that a step is in, or belongs to. */
export const homeOf = (
  { id, part }: Pick<Step, "id" | "part">,
  document: EcadDocument | undefined,
) => part ?? (document && belongingIn(document).get(id)?.part);
