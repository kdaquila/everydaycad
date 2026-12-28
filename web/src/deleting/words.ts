import type { EcadDocument } from "@/format";
import { stepOf } from "@/model/effects";

import type { Deletion } from "./state";

const MOST_NAMED = 4;

/** Such as "Lid, Arm and 3 more". */
export function listed(names: string[]) {
  const [last, ...others] =
    names.length > MOST_NAMED
      ? [`${names.length - MOST_NAMED + 1} more`, ...names.slice(0, MOST_NAMED - 1)]
      : [names.at(-1) ?? "", ...names.slice(0, -1)];
  return others.length ? `${others.join(", ")} and ${last}` : (last ?? "");
}

export const count = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;

/** The names of these steps or parts, in the order they were given. */
export function namesOf(ids: string[], things: { id: string; name: string }[]) {
  const names = new Map(things.map(({ id, name }) => [id, name]));
  return ids.map((id) => names.get(id) ?? id);
}

/** What was asked to go, such as "Lid", "Arm" or "3 steps". */
export function whatGoes({ asked: { steps, parts } }: Deletion, document: EcadDocument) {
  if (steps.length + parts.length === 1)
    return listed([...namesOf(steps, document.steps), ...namesOf(parts, document.parts)]);
  return [parts.length && count(parts.length, "part"), steps.length && count(steps.length, "step")]
    .filter(Boolean)
    .join(" and ");
}

/** What the message at the bottom says once it is done. `document` is the one from before. */
export function inWords(
  deletion: Deletion,
  document: EcadDocument,
  documents: EcadDocument[] = [document],
) {
  const { asked, removal, copies, withDependents, effects } = deletion;
  const { dependents, freed, joints, notes } = removal;
  const inside = asked.parts.length ? removal.steps.length - asked.steps.length : 0;
  const isOne = asked.steps.length + asked.parts.length === 1;
  const along = withDependents ? dependents.length : 0;
  const also = [
    inside > 0 && count(inside, "step"),
    joints.length && count(joints.length, "joint"),
    notes.length && count(notes.length, "note"),
  ].filter((each): each is string => Boolean(each));
  const others = withDependents ? copies.flatMap((each) => each.removal.parts).length : 0;
  const goes =
    whatGoes(deletion, document) +
    (also.length ? `, with ${listed(also)}` : "") +
    (along
      ? `${also.length ? "," : ""} and ${count(along, "step")} built on ${isOne ? "it" : "them"}`
      : "") +
    (others ? `, and ${others === 1 ? "1 copy" : `${others} copies`} in other documents` : "");
  const isAlone = isOne && !others && !also.length && !along;
  const broken = new Set(effects?.broken.flatMap((problem) => stepOf(problem) ?? []));
  const left = withDependents ? [...broken] : [...new Set([...dependents, ...broken])];
  const everywhere = documents.flatMap(({ steps }) => steps);
  const names = (ids: string[]) =>
    listed(namesOf(ids, [...everywhere, ...document.parts, ...document.steps]));
  return [
    `Deleted ${goes}. Ctrl+Z brings ${isAlone ? "it" : "them"} back.`,
    left.length && `${names(left)} ${left.length === 1 ? "needs" : "need"} a look.`,
    freed.length &&
      `${names(freed)} stayed, as other parts use ${freed.length === 1 ? "it" : "them"}.`,
    effects?.moved.length && `${names(effects.moved)} moved.`,
    effects?.reshaped.length && `${names(effects.reshaped)} changed shape.`,
  ]
    .filter(Boolean)
    .join(" ");
}
