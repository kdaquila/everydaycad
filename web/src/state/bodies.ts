import type { EcadDocument, Joint, RigidGroup } from "@/format";

import { usedUp, wholeOf } from "./combining";

/* What stays still, and what rigid groups make one. `format.py` has the same rules. */

/** The parts that are said to stay when joints move the others, or else the first one. */
export function groundedIn(document: EcadDocument): string[] {
  const { parts } = document;
  const chosen = parts.flatMap(({ id, grounded }) => (grounded ? [id] : []));
  const [first] = parts;
  if (!chosen.length && first && first.grounded !== false) chosen.push(first.id);
  if (!usedUp(document).size) return chosen;
  // What a combine used up holds the part that it is in now, unless that says no.
  const no = new Set(parts.flatMap(({ id, grounded }) => (grounded === false ? [id] : [])));
  const wholes = chosen.flatMap((id) => {
    const whole = wholeOf(document, id);
    return whole === id || !no.has(whole) ? [whole] : [];
  });
  return parts.flatMap(({ id }) => (wholes.includes(id) ? [id] : []));
}

/** For every part, the first one of all that rigid groups hold together with it. */
export function bodiesIn(document: EcadDocument) {
  const { parts, rigid_groups: groups = [] } = document;
  const used = usedUp(document);
  const first = new Map(parts.map(({ id }) => [id, id]));
  const order = [...first.keys()];
  for (const group of groups) {
    const held = new Set(group.parts.flatMap((id) => (used.has(id) ? [] : (first.get(id) ?? []))));
    const least = order.find((id) => held.has(id));
    if (held.size > 1 && least !== undefined)
      for (const [id, on] of first) if (held.has(on)) first.set(id, least);
  }
  return first;
}

/** The parts that stay when joints move the others: the grounded ones, and all that rigid groups
 * hold together with one of those. */
export function stayingIn(document: EcadDocument): ReadonlySet<string> {
  const first = bodiesIn(document);
  const held = new Set(groundedIn(document).map((id) => first.get(id)));
  return new Set([...first].flatMap(([id, on]) => (held.has(on) ? [id] : [])));
}

/** Whether rigid groups hold these two together, so that nothing between them can move. */
export function areOne(document: EcadDocument, [one, two]: Joint["parts"]) {
  const first = bodiesIn(document);
  return one !== two && first.has(one) && first.get(one) === first.get(two);
}

/** The rigid groups that hold these two together: the one that has both, or all those that do it by
 * sharing parts. */
export function groupsWith(document: EcadDocument, parts: Joint["parts"]): RigidGroup[] {
  if (!areOne(document, parts)) return [];
  const groups = document.rigid_groups ?? [];
  const both = groups.find((group) => parts.every((id) => group.parts.includes(id)));
  if (both) return [both];
  const first = bodiesIn(document);
  const body = first.get(parts[0]);
  return groups.filter((group) => group.parts.some((id) => first.get(id) === body));
}

/** Whether something can move here at all, so that it matters which parts stay. */
export const canMove = ({ parts, joints, rigid_groups: groups }: EcadDocument) =>
  joints.length > 0 || Boolean(groups?.length) || parts.some(({ grounded }) => grounded);

/** Whether a joint holds this part, or anything that is one with it, to something else. */
export function hangsOnJoints(document: EcadDocument, part: string) {
  const first = bodiesIn(document);
  const body = first.get(part);
  return document.joints.some((joint) => {
    const [one, two] = joint.parts.map((id) => first.get(id));
    return one !== two && (one === body || two === body);
  });
}
