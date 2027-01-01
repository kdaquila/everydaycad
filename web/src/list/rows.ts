import type { EcadDocument, Joint, Part, RigidGroup, Step } from "@/format";
import { hidesAlone } from "@/hiding/eyes";
import { ORIGIN_NAMES, originThing } from "@/model/origin";
import type { Picked } from "@/model/selection";
import { belongingIn, homeOf } from "@/state/belonging";
import { usedUp } from "@/state/combining";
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
  /** The parts that a combine has used up, by the id of that step. They are listed right under it. */
  inside: ReadonlyMap<string, Section[]>;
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

/** The combine that a part is listed under, for each one that is used up. */
function holdersIn(document: EcadDocument) {
  const used = usedUp(document);
  /** In a file by hand, parts could use each other. Then none of them would be in the list. */
  const isInCircle = (id: string) => {
    const seen = new Set<string>();
    let whole = used.get(id)?.part;
    while (whole !== undefined && whole !== id && !seen.has(whole)) {
      seen.add(whole);
      whole = used.get(whole)?.part;
    }
    return whole === id;
  };
  return new Map([...used].filter(([id]) => !isInCircle(id)));
}

const firstOf = (item: Step | Group) => (item.kind === "group" ? item.steps[0] : item);

/**
 * What is in no part, and then the parts with their steps. A sketch that only one part uses is right before
 * the first step that uses it. A group that is in no part goes where its first step goes, so that it stays
 * together. A part that a combine has used up isn't among the others, but `inside` that step.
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
  const holders = holdersIn(document);
  const own = new Map(
    parts.map((part): [string, Section] => {
      const { steps: all, leads } = withSketches(homes.get(part.id) ?? [], sketches);
      return [part.id, { part, items: itemsOf(all, part.id, leads) }];
    }),
  );
  const inside = new Map<string, Section[]>();
  for (const [id, { id: step }] of holders) {
    const section = own.get(id);
    if (section) inside.set(step, [...(inside.get(step) ?? []), section]);
  }
  return {
    reference: items.filter((item) => isMarker(firstOf(item))),
    sketches: items.filter((item) => firstOf(item)?.kind === "sketch"),
    rest: [
      ...[...own].flatMap(([id, section]) => (holders.has(id) ? [] : [section])),
      ...(others.length ? [{ items: others }] : []),
    ],
    inside,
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

/** Whether something is listed inside it, so that it can fold. */
export const canFold = (item: Step | Group | Section, inside: Sections["inside"]) =>
  "items" in item ? item.items.length > 0 : item.kind === "group" || inside.has(item.id);

const stepsOf = (items: (Step | Group)[]) =>
  items.flatMap((item) => (item.kind === "group" ? item.steps : [item]));

/** The keys of all steps in these, and of the parts that are listed under a combine, with all in them. */
export const keysIn = (items: Section["items"], inside: Sections["inside"]): string[] =>
  stepsOf(items).flatMap((step) => [stepKey(step.id), ...keysUnder(step, inside)]);

/** The same for what is listed under one step. */
export const keysUnder = (step: Step, inside: Sections["inside"]): string[] =>
  (inside.get(step.id) ?? []).flatMap(({ part, items }) => [
    ...(part ? [partKey(part.id)] : []),
    ...keysIn(items, inside),
  ]);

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
  const { reference, sketches, rest, inside: used } = sections;
  /** A step, and the parts that it has used up. */
  const withUsed = (step: Step, parent?: string): Row[] => [
    { key: stepKey(step.id), things: [stepThing(step)], parent, canFold: canFold(step, used) },
    ...(used.get(step.id) ?? []).flatMap((section) => ofSection(section, stepKey(step.id))),
  ];
  const inside = (items: (Step | Group)[], home?: string) =>
    items.flatMap((item): Row[] =>
      item.kind === "group"
        ? [
            { key: item.key, things: item.steps.map(stepThing), parent: home, canFold: true },
            ...item.steps.flatMap((step) => withUsed(step, item.key)),
          ]
        : withUsed(item, home),
    );
  function ofSection(section: Section, parent?: string): Row[] {
    const { part, items } = section;
    if (!part) return inside(items);
    const key = partKey(part.id);
    const own = { key, things: [partThing(part.id)], parent, canFold: canFold(section, used) };
    return [own, ...inside(items, key)];
  }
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
  const rows = rest.flatMap((section) => ofSection(section));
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

/**
 * What has to unfold for these rows to be seen, as far as they are in a part that a combine has used up.
 * Nobody would look for them there. For any other, the folded row itself stands out.
 */
export function foldedOver(rows: Row[], keys: ReadonlySet<string>): string[] {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const found = new Set<string>();
  for (const key of keys) {
    const over: string[] = [];
    for (let at = byKey.get(key)?.parent; at !== undefined; at = byKey.get(at)?.parent)
      over.push(at);
    // Only such a part is under a step.
    if ([key, ...over].some((each) => byKey.get(each)?.parent?.startsWith("step ")))
      over.forEach((each) => found.add(each));
  }
  return [...found];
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
