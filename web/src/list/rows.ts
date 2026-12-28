import type { EcadDocument, Joint, MotionLink, Part, RigidGroup, Step } from "@/format";
import { isRelationship } from "@/joint/relating";
import type { Picked } from "@/model/selection";
import { builds, usesOfStep } from "@/state/removing";

/* What the list of parts and steps has in it, and in which order. */

/** Steps of one part that go by one name. They are together, where the first of them is. */
export interface Group {
  kind: "group";
  key: string;
  name: string;
  /** Empty when they aren't in a part. */
  part: string;
  steps: Step[];
}

export interface Section {
  /** Nothing for what isn't in a part. */
  part?: Part;
  items: (Step | Group)[];
}

export const partKey = (id: string) => `part ${id}`;
export const stepKey = (id: string) => `step ${id}`;
export const jointKey = (id: string) => `joint ${id}`;
export const rigidGroupKey = (id: string) => `rigid_group ${id}`;
export const linkKey = (id: string) => `link ${id}`;
export const groupKey = (part: string, name: string) => `group ${part} ${name}`;

function itemsOf(steps: Step[], part: string) {
  const groups = new Map<string, Group>();
  const items: (Step | Group)[] = [];
  for (const step of steps) {
    const { group: name } = step;
    const there = name === undefined ? undefined : groups.get(name);
    if (name === undefined) items.push(step);
    else if (there) there.steps.push(step);
    else {
      const group: Group = { kind: "group", key: groupKey(part, name), name, part, steps: [step] };
      groups.set(name, group);
      items.push(group);
    }
  }
  return items;
}

/** The parts with their steps, and then the steps that aren't in one. */
export function sectionsOf({ parts, steps }: EcadDocument): Section[] {
  const homes = new Map<string, Step[]>(parts.map(({ id }) => [id, []]));
  const loose: Step[] = [];
  for (const step of steps) (homes.get(step.part ?? "") ?? loose).push(step);
  return [
    ...parts.map((part) => ({ part, items: itemsOf(homes.get(part.id) ?? [], part.id) })),
    ...(loose.length ? [{ items: itemsOf(loose, "") }] : []),
  ];
}

/** One line of the list, with what clicking it selects. */
export interface Row {
  key: string;
  things: Picked[];
  /** The row that it is folded under. */
  parent?: string;
  canFold: boolean;
}

export const partThing = (id: string): Picked => ({ kind: "part", part: id, name: "" });
export const stepThing = ({ id, part = "" }: Step): Picked => ({ kind: "step", part, name: id });

export const jointThing = ({ id }: Joint): Picked => ({ kind: "joint", part: "", name: id });
export const rigidGroupThing = ({ id }: RigidGroup): Picked => ({
  kind: "rigid_group",
  part: "",
  name: id,
});
export const linkThing = ({ id }: MotionLink): Picked => ({ kind: "link", part: "", name: id });

const rowOf = (step: Step, parent?: string): Row => ({
  key: stepKey(step.id),
  things: [stepThing(step)],
  parent,
  canFold: false,
});

/** All rows, also those that are folded away. */
export function rowsOf(document: EcadDocument): Row[] {
  const rows = sectionsOf(document).flatMap(({ part, items }) => {
    const home = part && partKey(part.id);
    const inside = items.flatMap((item): Row[] =>
      item.kind === "group"
        ? [
            { key: item.key, things: item.steps.map(stepThing), parent: home, canFold: true },
            ...item.steps.map((step) => rowOf(step, item.key)),
          ]
        : [rowOf(item, home)],
    );
    return part
      ? [
          { key: partKey(part.id), things: [partThing(part.id)], canFold: inside.length > 0 },
          ...inside,
        ]
      : inside;
  });
  // As the list has them: joints first, and then relationships.
  const [apart, related] = [false, true].map((is) =>
    document.joints.filter((joint) => isRelationship(joint) === is),
  );
  const joints = [...apart!, ...related!].map((joint) => ({
    key: jointKey(joint.id),
    things: [jointThing(joint)],
    canFold: false,
  }));
  const links = (document.links ?? []).map((link) => ({
    key: linkKey(link.id),
    things: [linkThing(link)],
    canFold: false,
  }));
  const groups = (document.rigid_groups ?? []).map((group) => ({
    key: rigidGroupKey(group.id),
    things: [rigidGroupThing(group)],
    canFold: false,
  }));
  return [...rows, ...joints, ...links, ...groups];
}

/** The rows that a row is folded under, from the nearest one. */
export function parentsOf(rows: Row[], key: string): string[] {
  const parent = rows.find((row) => row.key === key)?.parent;
  return parent === undefined ? [] : [parent, ...parentsOf(rows, parent)];
}

/** The rows that can be seen while these are folded. */
export function shownRows(rows: Row[], folded: ReadonlySet<string>) {
  const hidden = new Set(folded);
  return rows.filter(({ key, parent }) => {
    const isShown = parent === undefined || !hidden.has(parent);
    if (!isShown) hidden.add(key);
    return isShown;
  });
}

/** For each step that others use straight away, which ones those are. */
export function usersIn({ steps }: EcadDocument) {
  const users = new Map<string, Step[]>();
  for (const step of steps)
    for (const id of usesOfStep(step)) users.set(id, [...(users.get(id) ?? []), step]);
  return users;
}

/**
 * The other parts that use a sketch, plane, axis, point or UCS. It is in the list once, in the part it
 * was made in, however many use it.
 */
export function alsoUsedBy(step: Step, users: Step[] = [], parts: ReadonlyMap<string, string>) {
  if (builds(step)) return [];
  const homes = new Set(users.flatMap(({ part }) => (part && part !== step.part ? [part] : [])));
  return [...homes].flatMap((id) => parts.get(id) ?? []);
}
