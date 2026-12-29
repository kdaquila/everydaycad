import type { EcadDocument } from "@/format";
import { comingBack } from "@/state/removing";
import { jointOf, linkOf, stepOf } from "@/model/effects";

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
/** Whether only one thing was asked to go. */
export const isAskedOne = ({
  asked: { steps, parts, joints, groups, links },
}: Pick<Deletion, "asked">) =>
  steps.length + parts.length + joints.length + groups.length + links.length === 1;

export function whatGoes(deletion: Deletion, document: EcadDocument) {
  const { steps, parts, joints, groups, links } = deletion.asked;
  if (isAskedOne(deletion))
    return listed([
      ...namesOf(steps, document.steps),
      ...namesOf(parts, document.parts),
      ...namesOf(joints, document.joints),
      ...namesOf(groups, document.rigid_groups ?? []),
      ...namesOf(links, document.links ?? []),
    ]);
  const counts = [
    parts.length && count(parts.length, "part"),
    steps.length && count(steps.length, "step"),
    joints.length && count(joints.length, "joint"),
    groups.length && count(groups.length, "rigid group"),
    links.length && count(links.length, "motion link"),
  ];
  return listed(counts.filter((each): each is string => Boolean(each)));
}

/** The parts that a combine had used up, and that are parts of their own again after this. */
export function partsBack({ removal, withDependents }: Deletion, document: EcadDocument) {
  if (withDependents || !removal.back.length) return removal.back;
  const back = comingBack(document, new Set(removal.steps));
  return back.filter((id) => !removal.parts.includes(id));
}

/** What the message at the bottom says once it is done. `document` is the one from before. */
export function inWords(
  deletion: Deletion,
  document: EcadDocument,
  documents: EcadDocument[] = [document],
) {
  const { asked, removal, copies, withDependents, effects } = deletion;
  const { dependents, freed, joints, groups, links, notes } = removal;
  const inside = asked.parts.length ? removal.steps.length - asked.steps.length : 0;
  const isOne = isAskedOne(deletion);
  const freedJoints = joints.filter((id) => !asked.joints.includes(id)).length;
  const freedLinks = links.length - asked.links.length;
  const along = withDependents ? dependents.length : 0;
  const also = [
    inside > 0 && count(inside, "step"),
    freedJoints > 0 && count(freedJoints, "joint"),
    groups.length > asked.groups.length &&
      count(groups.length - asked.groups.length, "rigid group"),
    freedLinks && count(freedLinks, "motion link"),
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
  const loose = new Set(effects?.broken.flatMap((problem) => jointOf(problem) ?? []));
  const gone = [...joints, ...copies.flatMap(({ removal: there }) => there.joints)];
  const hurt = namesOf(
    [...loose].filter((id) => !gone.includes(id)),
    documents.flatMap((each) => each.joints),
  );
  const slack = new Set(effects?.broken.flatMap((problem) => linkOf(problem) ?? []));
  const goneLinks = [...links, ...copies.flatMap(({ removal: there }) => there.links)];
  hurt.push(
    ...namesOf(
      [...slack].filter((id) => !goneLinks.includes(id)),
      documents.flatMap((each) => each.links ?? []),
    ),
  );
  const left = withDependents ? [...broken] : [...new Set([...dependents, ...broken])];
  const back = partsBack(deletion, document);
  const everywhere = documents.flatMap(({ steps }) => steps);
  const names = (ids: string[]) =>
    listed(namesOf(ids, [...everywhere, ...document.parts, ...document.steps]));
  const looks = [...namesOf(left, [...everywhere, ...document.steps]), ...hurt];
  return [
    `Deleted ${goes}. Ctrl+Z brings ${isAlone ? "it" : "them"} back.`,
    looks.length && `${listed(looks)} ${looks.length === 1 ? "needs" : "need"} a look.`,
    freed.length &&
      `${names(freed)} stayed, as other parts use ${freed.length === 1 ? "it" : "them"}.`,
    back.length > 0 &&
      `${names(back)} ${back.length === 1 ? "is a part of its" : "are parts of their"} own again.`,
    effects?.moved.length && `${names(effects.moved)} moved.`,
    effects?.reshaped.length && `${names(effects.reshaped)} changed shape.`,
  ]
    .filter(Boolean)
    .join(" ");
}
