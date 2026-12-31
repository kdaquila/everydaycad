import type { EcadDocument, Joint, Part, RigidGroup, Step } from "@/format";
import { hidesAlone } from "@/hiding/eyes";
import { ORIGIN_NAMES, originThing } from "@/model/origin";
import type { Picked } from "@/model/selection";
import { belongingIn, homeOf } from "@/state/belonging";
import { isMarker } from "@/state/edits";
import { usesOfStep } from "@/state/removing";
import { builds } from "@/state/repeating";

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
  /** Nothing for steps whose part is gone. */
  part?: Part;
  items: (Step | Group)[];
}

export interface Sections {
  /** Planes, axes, points and coordinate systems that are in no part, below those of the origin. */
  reference: (Step | Group)[];
  /** The sketches that no part uses yet, or more than one. */
  sketches: (Step | Group)[];
  rest: Section[];
}

export const partKey = (id: string) => `part ${id}`;
export const stepKey = (id: string) => `step ${id}`;
export const jointKey = (id: string) => `joint ${id}`;
export const rigidGroupKey = (id: string) => `rigid_group ${id}`;
/** The rows that hold what is in no part, and one thing of the origin. */
export const REFERENCE = "reference";
export const ORIGIN = "origin";
export const SKETCHES = "sketches";
export const originKey = (name: string) => `built-in ${name}`;
export const groupKey = (part: string, name: string) => `group ${part} ${name}`;

/** `leads` has the step that a sketch comes right before, for those that are only listed in the part. */
function itemsOf(steps: Step[], part: string, leads?: ReadonlyMap<string, Step>) {
  const groups = new Map<string, Group>();
  const items: (Step | Group)[] = [];
  for (const step of steps) {
    const { group: name } = step;
    const there = name === undefined ? undefined : groups.get(name);
    // The group of that step can have started before.
    const ahead = groups.get(leads?.get(step.id)?.group ?? "");
    if (name === undefined && ahead) items.splice(items.indexOf(ahead), 0, step);
    else if (name === undefined) items.push(step);
    else if (there) there.steps.push(step);
    else {
      const group: Group = { kind: "group", key: groupKey(part, name), name, part, steps: [step] };
      groups.set(name, group);
      items.push(group);
    }
  }
  return items;
}

/** The steps of a part, each with the sketches in front of it that are only listed there because of it. */
function withSketches(own: Step[], sketches: ReadonlyMap<string, Step[]>) {
  const leads = new Map<string, Step>();
  const before = (step: Step, lead: Step): Step[] =>
    (sketches.get(step.id) ?? []).flatMap((sketch) => {
      leads.set(sketch.id, lead);
      return [...before(sketch, lead), sketch];
    });
  return { steps: own.flatMap((step) => [...before(step, step), step]), leads };
}

const firstOf = (item: Step | Group) => (item.kind === "group" ? item.steps[0] : item);

/**
 * What is in no part, and then the parts with their steps. A sketch that only one part uses is right before
 * the first step that uses it. A group that is in no part goes where its first step goes, so that it stays
 * together.
 */
export function sectionsOf(document: EcadDocument): Sections {
  const { parts, steps } = document;
  const belonging = belongingIn(document);
  const homes = new Map<string, Step[]>(parts.map(({ id }) => [id, []]));
  const loose: Step[] = [];
  const sketches = new Map<string, Step[]>();
  for (const step of steps) {
    const { before } = belonging.get(step.id) ?? {};
    if (before === undefined) (homes.get(step.part ?? "") ?? loose).push(step);
    else sketches.set(before, [...(sketches.get(before) ?? []), step]);
  }
  const items = itemsOf(loose, "");
  const others = items.filter((item) => !hidesAlone(firstOf(item)));
  return {
    reference: items.filter((item) => isMarker(firstOf(item))),
    sketches: items.filter((item) => firstOf(item)?.kind === "sketch"),
    rest: [
      ...parts.map((part) => {
        const own = withSketches(homes.get(part.id) ?? [], sketches);
        return { part, items: itemsOf(own.steps, part.id, own.leads) };
      }),
      ...(others.length ? [{ items: others }] : []),
    ],
  };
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

const rowOf = (step: Step, parent?: string): Row => ({
  key: stepKey(step.id),
  things: [stepThing(step)],
  parent,
  canFold: false,
});

const stepsOf = (items: (Step | Group)[]) =>
  items.flatMap((item) => (item.kind === "group" ? item.steps : [item]));

export const sketchThings = ({ sketches }: Sections) => stepsOf(sketches).map(stepThing);
/** What the row of the reference geometry stands for: that of the origin, and all that is in no part. */
export const referenceThings = (sections: Sections) => [
  ...ORIGIN_NAMES.map(originThing),
  ...sketchThings(sections),
  ...stepsOf(sections.reference).map(stepThing),
];

/** All rows, also those that are folded away. */
export function rowsOf(document: EcadDocument): Row[] {
  const sections = sectionsOf(document);
  const inside = (items: (Step | Group)[], home?: string) =>
    items.flatMap((item): Row[] =>
      item.kind === "group"
        ? [
            { key: item.key, things: item.steps.map(stepThing), parent: home, canFold: true },
            ...item.steps.map((step) => rowOf(step, item.key)),
          ]
        : [rowOf(item, home)],
    );
  const { reference, sketches, rest } = sections;
  const loose: Row[] = [
    { key: REFERENCE, things: referenceThings(sections), canFold: true },
    { key: ORIGIN, things: ORIGIN_NAMES.map(originThing), parent: REFERENCE, canFold: true },
    ...ORIGIN_NAMES.map((name) => ({
      key: originKey(name),
      things: [originThing(name)],
      parent: ORIGIN,
      canFold: false,
    })),
    ...(sketches.length
      ? [
          { key: SKETCHES, things: sketchThings(sections), parent: REFERENCE, canFold: true },
          ...inside(sketches, SKETCHES),
        ]
      : []),
    ...inside(reference, REFERENCE),
  ];
  const rows = rest.flatMap(({ part, items }) => {
    const own = inside(items, part && partKey(part.id));
    return part
      ? [{ key: partKey(part.id), things: [partThing(part.id)], canFold: own.length > 0 }, ...own]
      : own;
  });
  const joints = document.joints.map((joint) => ({
    key: jointKey(joint.id),
    things: [jointThing(joint)],
    canFold: false,
  }));
  const groups = (document.rigid_groups ?? []).map((group) => ({
    key: rigidGroupKey(group.id),
    things: [rigidGroupThing(group)],
    canFold: false,
  }));
  return [...loose, ...rows, ...joints, ...groups];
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
 * was made in or belongs to, however many use it.
 */
export function alsoUsedBy(
  step: Step,
  users: Step[] = [],
  parts: ReadonlyMap<string, string>,
  document: EcadDocument,
) {
  if (builds(step)) return [];
  const own = homeOf(step, document);
  const homes = new Set(
    users.flatMap((user) => {
      const home = homeOf(user, document);
      return home && home !== own ? [home] : [];
    }),
  );
  return [...homes].flatMap((id) => parts.get(id) ?? []);
}
