import { Vector3 } from "three";

import type {
  CustomJoint,
  EcadDocument,
  EcadFile,
  Joint,
  JointPlace,
  OtherJoint,
  Part,
  PartPlace,
  Relationship,
  RelationshipSide,
  Revolute,
  RigidGroup,
  Size,
  Step,
  UcsPlace,
} from "@/format";
import { andThen, placingOf, pointIn, undone, wayIn, writtenOf } from "@/move/placing";
import type { ArrayCopies, JointSeat } from "@/server/messages";

import { bodiesIn, groundedIn, stayingIn } from "./bodies";
import { awake, usedUp } from "./combining";
import { allSteps, homesOf, splitName } from "./copies";
import {
  GEOMETRY,
  inOrder,
  isMarker,
  mapText,
  PARTS,
  pickId,
  STEP_IN_NAME,
  STEPS,
  stepsNamedIn,
  takenIds,
  textsIn,
  tidyPlace,
} from "./edits";
import { isArrayCopy } from "./repeating";

/*
 * Copies of some parts of a document, together with the joints and groups between them. A part that is itself a
 * copy of another one becomes one more copy of that one. Any other part gets steps of its own, and
 * doesn't follow the part that it was made from. `duplicating.py` does the same for the Python API, and a test compares the two.
 */

type Triple = [number, number, number];

const LEANS =
  "It turns around a slanted line in plain numbers, which can't be moved along with the copy. " +
  "Give it a place on each part first.";
const HALFWAY =
  "Both parts share one place halfway between two faces, and those stay behind. " +
  "Give it a place on each part first.";
const LOST = "It has a problem. Fix that first.";
const OFF_FLAT =
  "It would pull the copy back. It only lets the parts slide along something flat, and this distance " +
  "doesn't go along that.";
const OFF_LINE =
  "It would pull the copy back. It only lets the parts slide along a line, and this distance doesn't " +
  "go along that.";
const APART = "It would pull the copy back, as the two don't touch at this distance.";
const ONE_POINT = "It would pull the copy back, as it holds two points together.";

type PlacedJoint = Revolute | OtherJoint | CustomJoint;
const isRelated = (joint: Joint): joint is Relationship => "sides" in joint;
/** What a joint is on: one for each of its parts, or one for both. */
const sitsOn = (joint: Joint): (JointPlace | RelationshipSide)[] =>
  isRelated(joint) ? joint.sides : (joint.places ?? []);

const countIn = ({ parts }: Joint, chosen: Set<string>) =>
  parts.filter((part) => chosen.has(part)).length;

/** The joints that hold one of these parts to another one. */
export const outsideJoints = (document: EcadDocument, parts: Set<string>) =>
  awake(document).joints.filter((joint) => countIn(joint, parts) === 1);

/** The rigid groups that hold some of these parts, and other ones too. */
export const outsideGroups = (document: EcadDocument, parts: Set<string>) =>
  (awake(document).rigid_groups ?? []).filter(
    (group) => group.parts.some((it) => parts.has(it)) && group.parts.some((it) => !parts.has(it)),
  );

/** These parts, and those that combines have used up for them. Those are copied as well, without
 * anything that rests, as the copies are made of steps of their own. */
function withUsed(document: EcadDocument, parts: Set<string>) {
  const found = new Set(parts);
  for (const [id, step] of [...usedUp(document)].toReversed())
    if (found.has(step.part)) found.add(id);
  return found;
}

/** What stays, and all that hangs on that without these parts. */
function reachedFrom(all: EcadDocument, parts: Set<string>) {
  const document = awake(all);
  const reached = new Set([...stayingIn(document)].filter((id) => !parts.has(id)));
  // It gets longer on the way.
  for (const id of reached) {
    for (const joint of document.joints)
      if (joint.parts.includes(id) && !countIn(joint, parts))
        for (const part of joint.parts) reached.add(part);
    for (const group of document.rigid_groups ?? [])
      if (group.parts.includes(id))
        for (const part of group.parts) if (!parts.has(part)) reached.add(part);
  }
  return reached;
}

/**
 * For each of these parts, what is the same for all that rigid groups make one with it, and what is the
 * same for all that hang together by joints as well.
 */
function hangingTogether(document: EcadDocument, parts: Set<string>) {
  const body = new Map([...bodiesIn(document)].filter(([id]) => parts.has(id)));
  const linked = new Map(body);
  for (const joint of document.joints) {
    if (countIn(joint, parts) !== 2) continue;
    const [one, two] = joint.parts.map((id) => linked.get(id)!);
    for (const [id, on] of linked) if (on === two) linked.set(id, one!);
  }
  return { body, linked };
}

/**
 * Those of them by which these parts hang on what is grounded, in the end. Copies that hang together go
 * with only one thing that moves, and with none if they go with something that stays. They would keep it
 * from moving otherwise.
 */
export function groupedWithGround(document: EcadDocument, parts: Set<string>) {
  const reached = reachedFrom(document, parts);
  const staying = stayingIn(document);
  const { body, linked } = hangingTogether(document, parts);
  const groups = outsideGroups(document, parts)
    .filter((group) => group.parts.some((it) => reached.has(it)))
    .map((group) => ({ group, id: group.parts.find((it) => parts.has(it))! }));
  const goesWith = new Map<string, string>();
  const first = groups.toSorted((a, b) => Number(staying.has(b.id)) - Number(staying.has(a.id)));
  for (const { id } of first) {
    const all = linked.get(id)!;
    if (!goesWith.has(all)) goesWith.set(all, body.get(id)!);
  }
  return groups.flatMap(({ group, id }) =>
    staying.has(id) || goesWith.get(linked.get(id)!) === body.get(id) ? [group] : [],
  );
}

/**
 * The outside joints by which these parts hang on what is grounded, in the end. What only hangs on these
 * parts would hang on two of them, if the copies had it too. Copies that are put in `groups` are held by
 * those. The same joint somewhere else would only keep the group from moving, and so would one on what
 * hangs on them.
 */
export function heldByGround(document: EcadDocument, parts: Set<string>, groups: string[] = []) {
  const reached = reachedFrom(document, parts);
  const staying = stayingIn(document);
  const { body, linked } = hangingTogether(document, parts);
  const into = outsideGroups(document, parts).flatMap((group) =>
    groups.includes(group.id) ? group.parts.filter((id) => parts.has(id)) : [],
  );
  const held = new Set(into.map((id) => body.get(id)));
  const moving = new Set(into.flatMap((id) => (staying.has(id) ? [] : [linked.get(id)])));
  return outsideJoints(document, parts).filter(
    (joint) =>
      joint.parts.some((it) => reached.has(it)) &&
      !joint.parts.some(
        (it) => parts.has(it) && (held.has(body.get(it)) || moving.has(linked.get(it))),
      ),
  );
}

/**
 * The rigid groups that the copies get for themselves, with which of these parts each is for. What was
 * one stays one, also if only something that isn't copied made it so.
 */
export function ownGroups(document: EcadDocument, parts: Set<string>, into: string[]) {
  const { body } = hangingTogether(document, parts);
  const chosenOf = (group: RigidGroup) => group.parts.filter((id) => parts.has(id));
  const joined = outsideGroups(document, parts).filter(({ id }) => into.includes(id));
  const others = (awake(document).rigid_groups ?? []).filter(
    ({ id }) => !joined.some((group) => group.id === id),
  );
  const found = new Map(
    others.flatMap((group) => {
      const chosen = chosenOf(group);
      return chosen.length > 1 ? [[group, chosen] as const] : [];
    }),
  );
  for (const one of new Set(body.values())) {
    const isOwn = (id: string | undefined) => id !== undefined && body.get(id) === one;
    const hosts = others.filter((group) => isOwn(chosenOf(group)[0]));
    const host = hosts.find((group) => found.has(group)) ?? hosts[0];
    if (!host) continue;
    // What goes in groups with parts that stay is one there.
    const sets = [joined.flatMap(chosenOf).filter(isOwn), ...hosts.map(chosenOf)];
    const withHost = new Set(chosenOf(host));
    const isMore = (set: string[]) =>
      set.some((id) => withHost.has(id)) && !set.every((id) => withHost.has(id));
    for (let more = sets.find(isMore); more; more = sets.find(isMore))
      for (const id of more) withHost.add(id);
    const apart = [...body.keys()].filter((id) => isOwn(id) && !withHost.has(id));
    if (apart.length) found.set(host, [...chosenOf(host), ...apart]);
  }
  return others.flatMap((group) => {
    const own = found.get(group);
    return own ? [{ group, parts: own }] : [];
  });
}

const stepsIn = (thing: object) =>
  textsIn(thing).flatMap(({ text, field }) => {
    if (STEPS.has(field)) return [text];
    return GEOMETRY.has(field) ? stepsNamedIn(text) : [];
  });

/** Whether a step makes nothing solid. */
const isToBuildOn = (step: Step) => step.kind === "sketch" || isMarker(step);

/** The steps of these parts, and the sketches, planes and so on of other parts that go by one of them. */
function leaningOn({ steps }: EcadDocument, parts: Set<string>) {
  const found = new Set<string>();
  for (const step of steps)
    if (
      parts.has(step.part ?? "") ||
      (isToBuildOn(step) && stepsIn(step).some((id) => found.has(id)))
    )
      found.add(step.id);
  return found;
}

/**
 * The steps of these parts, and the sketches, planes and so on that they or their joints use,
 * whatever part those are in. Each with the part that it is for.
 */
function stepsToCopy(document: EcadDocument, parts: Set<string>, joints: Joint[]) {
  const steps = new Map(document.steps.map((step) => [step.id, step]));
  const waiting = document.steps.flatMap(({ id, part }) =>
    part !== undefined && parts.has(part) ? [{ id, part }] : [],
  );
  const leaning = leaningOn(document, parts);
  for (const joint of joints) {
    const [places, both] = [sitsOn(joint), joint.parts];
    places.forEach((place, number) => {
      const isOwn = places.length === 1 || parts.has(both[number]!);
      const part = places.length === 2 && isOwn ? both[number]! : both.find((it) => parts.has(it))!;
      // The part that stays can have its place on something of a copied one.
      const used = stepsIn(place).filter((id) => isOwn || leaning.has(id));
      waiting.push(...used.map((id) => ({ id, part })));
    });
  }
  const found = new Map<string, string>();
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const { id, part } = next;
    const step = steps.get(id);
    if (!step || found.has(id)) continue;
    // A face of a part that stays is still that face.
    if (!parts.has(step.part ?? "") && !isToBuildOn(step)) continue;
    found.set(id, part);
    waiting.push(...stepsIn(step).map((it) => ({ id: it, part })));
  }
  return found;
}

// Names and ids

interface Copied {
  part: Part[];
  joint: Joint[];
  /** Those that the copies get for themselves. */
  rigid_group: RigidGroup[];
}
type Kind = keyof Copied;
const KINDS: Kind[] = ["part", "joint", "rigid_group"];
type Names = Record<Kind, Map<string, string>>;

const namesOf = (things: { name: string }[]) => new Set(things.map(({ name }) => name));

/**
 * What the copies are called. All get the same number, so that Hammer 2 is on Shank 2, also if there
 * was a Hammer 2 already. Those whose names only differ in their number, such as Pin 1 and Pin 2, each
 * get the next free one.
 */
function newNames(document: EcadDocument, copied: Copied): Names {
  const { parts, joints, rigid_groups: groups = [] } = document;
  const taken = {
    part: namesOf(parts),
    joint: namesOf(joints),
    rigid_group: namesOf(groups),
  };
  const split = KINDS.flatMap((kind) =>
    copied[kind].map(({ id, name }) => {
      const [base, own] = splitName(name);
      return { kind, id, base, own };
    }),
  );
  const alone = split.filter(
    ({ kind, base }) => split.filter((it) => it.kind === kind && it.base === base).length === 1,
  );
  const names: Names = {
    part: new Map(),
    joint: new Map(),
    rigid_group: new Map(),
  };
  const give = ({ kind, id, base }: (typeof split)[number], number: number) => {
    names[kind].set(id, `${base} ${number}`);
    taken[kind].add(`${base} ${number}`);
  };
  let number = Math.max(1, ...alone.map(({ own }) => own)) + 1;
  const isTaken = () => alone.some(({ kind, base }) => taken[kind].has(`${base} ${number}`));
  while (isTaken()) number++;
  for (const each of alone) give(each, number);
  for (const each of split) {
    if (names[each.kind].has(each.id)) continue;
    let free = each.own + 1;
    while (taken[each.kind].has(`${each.base} ${free}`)) free++;
    give(each, free);
  }
  return names;
}

/** `spot` has the coordinate systems that are added, by the joint whose copy needs them. */
type Ids = Record<Kind | "step" | "spot", Map<string, string>>;

const spotName = (names: Names, joint: Joint) => `${names.joint.get(joint.id)} spot`;

function newIds(file: EcadFile, names: Names, copied: Copied, steps: Step[], spots: Joint[]): Ids {
  const taken = {
    part: takenIds(file, "part"),
    step: takenIds(file, "step"),
    joint: takenIds(file, "joint"),
    rigid_group: takenIds(file, "rigid_group"),
  };
  const both = new Set([...taken.part, ...taken.step]);
  const inserted = new Set(steps.flatMap((it) => (it.kind === "insert" ? [it.part] : [])));
  // Its faces are named after it, so the part and its step have the same one.
  const shared = new Map<string, string>();
  for (const { id } of copied.part) {
    if (!inserted.has(id)) continue;
    const made = pickId(both, names.part.get(id)!);
    both.add(made);
    shared.set(id, made);
  }
  // What has an id of its own can't have one of those.
  for (const made of shared.values()) {
    taken.part.add(made);
    taken.step.add(made);
  }
  const give = (kind: Kind | "step", name: string) => {
    const made = pickId(taken[kind], name);
    taken[kind].add(made);
    return made;
  };
  const named = (kind: Kind) =>
    new Map(
      copied[kind].map(({ id }) => {
        const made = kind === "part" ? shared.get(id) : undefined;
        return [id, made ?? give(kind, names[kind].get(id)!)];
      }),
    );
  return {
    part: named("part"),
    step: new Map(
      steps.map((step) => {
        const made = step.kind === "insert" ? shared.get(step.part) : undefined;
        return [step.id, made ?? give("step", step.name)];
      }),
    ),
    spot: new Map(spots.map((joint) => [joint.id, give("step", spotName(names, joint))])),
    joint: named("joint"),
    rigid_group: named("rigid_group"),
  };
}

// Places

const rounded = (value: number, places = 10) => Number(value.toFixed(places)) + 0;

function movedPlace(place: PartPlace | undefined, by: Triple): PartPlace | undefined {
  const [x, y, z] = place?.moved ?? [0, 0, 0];
  const moved: Triple = [rounded(x + by[0]), rounded(y + by[1]), rounded(z + by[2])];
  const isMoved = moved.some(Boolean);
  if (!isMoved && !place?.turned) return undefined;
  return { ...(isMoved && { moved }), ...(place?.turned && { turned: place.turned }) };
}

/** The sum. A formula goes on being one. */
function plus(size: Size, more: number): Size {
  if (typeof size === "number") return rounded(size + more);
  const number = Math.abs(more)
    .toFixed(10)
    .replace(/\.?0+$/, "");
  return number === "0" ? size : `${size} ${more < 0 ? "-" : "+"} ${number}`;
}

const AXES = ["X", "Y", "Z"] as const;
const opposite = (size: Size) => (typeof size === "number" ? -size + 0 : `-(${size})`);

/**
 * The line of a hinge in plain numbers, so much farther, as a place. Nothing if it is slanted, as only
 * X, Y and Z are there to go by.
 */
function inNumbers(joint: PlacedJoint, way: Triple): JointPlace | undefined {
  if (joint.kind !== "revolute" || !joint.at || !joint.direction) return undefined;
  const { at, direction } = joint;
  for (const number of [0, 1, 2] as const) {
    const [one, two] = [(number + 1) % 3, (number + 2) % 3];
    const aside = Math.hypot(direction[one]!, direction[two]!);
    if (aside > 1e-6 * Math.hypot(...direction)) continue;
    const isOver = direction[number] < 0;
    const far = (it: number) => plus(at[it]!, way[it]!);
    // Turned over, x stays, and y and z point the opposite way.
    const turned = (it: number) => (isOver ? opposite(far(it)) : far(it));
    return tidyPlace<JointPlace>({
      at: { kind: "point", on: "origin" },
      z: AXES[number],
      x: AXES[one],
      reverse: isOver,
      offset: [far(one), turned(two), turned(number)],
    });
  }
  return undefined;
}

/**
 * Whether the one place of a joint is on something solid. That is on only one of its parts, so a copy
 * that is elsewhere can't have the same place on both.
 */
function needsSpot({ steps }: EcadDocument, { places }: PlacedJoint) {
  if (places?.length !== 1) return false;
  const named = new Set(stepsIn(places[0]));
  return steps.some((step) => named.has(step.id) && !isToBuildOn(step));
}

/**
 * The places of a joint between a copy that is so far away and a part that stays, or why there are
 * none. On the copy, it sits where it did on the original. On the other part, it is as much farther as
 * the copy is, so the joint is where it was seen from the copy. Its limits and its angle then mean the
 * same. `spot` is the coordinate system for a place that only one of the two can name.
 */
function placesThere(
  document: EcadDocument,
  joint: PlacedJoint,
  parts: Set<string>,
  { by, seats }: Pick<Wanted, "by" | "seats">,
  spot?: string,
): [JointPlace, JointPlace] | string {
  const seat = seats.find(({ id }) => id === joint.id);
  if (!seat) return LOST;
  const stays = parts.has(joint.parts[1]) ? 0 : 1;
  const place = document.parts.find(({ id }) => id === joint.parts[stays])?.place;
  const way = wayIn(undone(placingOf(place)), new Vector3(...by));
  if (!joint.places) {
    const far = (number: 0 | 1) => inNumbers(joint, number === stays ? way.toArray() : [0, 0, 0]);
    const [first, second] = [far(0), far(1)];
    return first && second ? [first, second] : LEANS;
  }
  if (joint.places[0].between && needsSpot(document, joint)) return HALFWAY;
  const own: JointPlace[] = spot
    ? [{ at: { kind: "point", on: `${spot}/ucs` }, z: `${spot}/ucs` }]
    : joint.places;
  const { x, y } = seat.on[stays];
  const [one, two] = [new Vector3(...x), new Vector3(...y)];
  const there = (each: JointPlace, number: 0 | 1): JointPlace => {
    if (number !== stays) return each;
    const [a, b, c] = each.offset ?? [0, 0, 0];
    const offset: [Size, Size, Size] = [
      plus(a, way.dot(one)),
      plus(b, way.dot(two)),
      plus(c, way.dot(one.clone().cross(two))),
    ];
    return tidyPlace({ ...each, offset });
  };
  return [there(own[0]!, 0), there(own.at(-1)!, 1)];
}

/** How many mm a distance may go aside and still count as along something. */
const ALONG = 1e-4;

/**
 * Why a copy that is so far away can't have this relationship to a part that stays. It is the same one,
 * so it has to leave the parts free to go there. Nothing if it does.
 */
function pullsBack(
  { parts: all }: EcadDocument,
  joint: Relationship,
  parts: Set<string>,
  { by, seats }: Pick<Wanted, "by" | "seats">,
): string | undefined {
  if (!by.some(Boolean)) return undefined;
  const { on, tie } = seats.find(({ id }) => id === joint.id) ?? {};
  if (!on || !tie) return LOST;
  if (tie.holds === "parallel" || tie.holds === "leaning") return undefined;
  if (tie.holds === "point") return ONE_POINT;
  const base = tie.swaps ? 1 : 0; // What is flat or straight.
  const placingAt = (number: 0 | 1) =>
    placingOf(all.find(({ id }) => id === joint.parts[number])?.place);
  const z = new Vector3(...on[base].x).cross(new Vector3(...on[base].y));
  const way = wayIn(placingAt(base), z);
  const far = new Vector3(...by);
  const along = far.dot(way);
  if (["flush", "point-on-flat", "line-on-flat"].includes(tie.holds))
    return Math.abs(along) > ALONG ? OFF_FLAT : undefined;
  if (tie.away !== undefined) {
    // The second line can go around the first one.
    const spot = (number: 0 | 1) => pointIn(placingAt(number), new Vector3(...on[number].at));
    const apart = spot(1)
      .sub(spot(0))
      .addScaledVector(far, parts.has(joint.parts[1]) ? 1 : -1);
    const between = apart.addScaledVector(way, -apart.dot(way)).length();
    return Math.abs(between - tie.away) > ALONG ? APART : undefined;
  }
  return far.addScaledVector(way, -along).length() > ALONG ? OFF_LINE : undefined;
}

/** Why a copy that is so far away can't have this joint or relationship to a part that stays. */
export function whyNotThere(
  document: EcadDocument,
  joint: Joint,
  parts: Set<string>,
  wanted: Pick<Wanted, "by" | "seats">,
): string | undefined {
  if (isRelated(joint)) return pullsBack(document, joint, parts, wanted);
  const there = placesThere(document, joint, parts, wanted);
  return typeof there === "string" ? there : undefined;
}

// All of it

export interface Wanted {
  parts: Set<string>;
  /** How far the copies are from the originals, in mm. */
  by: Triple;
  /** The joints to parts that aren't copied, which the copies get as well. */
  outside: string[];
  /** The rigid groups with parts that aren't copied, which the copies are put in as well. */
  into: string[];
  /** Where the engine found the joints. One that has a problem isn't among them. */
  seats: JointSeat[];
  /** Where the copies of each array are, as one that is copied has a place of its own from there on. */
  arrays?: ArrayCopies[];
}

/**
 * Adds copies of these parts, with all joints and rigid groups between them. The places in the file have to be where
 * the parts are. A joint that can't be made there stays out. `ids` has the new id of all that was
 * copied, by the old one.
 */
export function duplicateParts(file: EcadFile, documentId: string, wanted: Wanted) {
  const document = file.documents.find(({ id }) => id === documentId);
  if (!document) return undefined;
  const { parts, by } = wanted;
  const isMoving = by.some(Boolean);
  const joints = document.joints.filter((joint) => {
    const count = countIn(joint, parts);
    if (count !== 1) return count === 2;
    if (!wanted.outside.includes(joint.id)) return false;
    return !isMoving || !whyNotThere(document, joint, parts, wanted);
  });
  const away = joints.flatMap((joint) =>
    isMoving && countIn(joint, parts) === 1 && !isRelated(joint) ? [joint] : [],
  );
  const spots = away.filter((joint) => needsSpot(document, joint));
  const joined = outsideGroups(document, parts).filter(({ id }) => wanted.into.includes(id));
  const groups = ownGroups(document, parts, wanted.into);
  const every = withUsed(document, parts);
  const copied: Copied = {
    part: document.parts.filter(({ id }) => every.has(id)),
    joint: joints,
    rigid_group: groups.map(({ group }) => group),
  };
  const owners = stepsToCopy(document, every, joints);
  const steps = document.steps.filter(({ id }) => owners.has(id));
  const names = newNames(document, copied);
  const ids = newIds(file, names, copied, steps, spots);
  const places = new Map<string, JointPlace[]>();
  for (const joint of away) {
    const there = placesThere(document, joint, parts, wanted, ids.spot.get(joint.id));
    if (typeof there !== "string") places.set(joint.id, there);
  }
  const get = (kind: keyof Ids, id: string) => ids[kind].get(id) ?? id;
  const leaning = leaningOn(document, every);
  /** For the part that stays: only what is on a copied part is another one there. */
  const followLeaning = <Data>(place: Data) =>
    mapText(place, (text, field) =>
      GEOMETRY.has(field)
        ? text.replace(STEP_IN_NAME, (id) => (leaning.has(id) ? get("step", id) : id))
        : text,
    );
  const follow = <Data>(data: Data) =>
    mapText(data, (text, field) => {
      if (PARTS.has(field)) return get("part", text);
      if (STEPS.has(field)) return get("step", text);
      return GEOMETRY.has(field) ? text.replace(STEP_IN_NAME, (id) => get("step", id)) : text;
    });

  const held = new Set([
    ...joints.flatMap((it) => (countIn(it, parts) === 2 ? it.parts : [])),
    ...groups.flatMap((group) => group.parts),
  ]);
  // A relationship fits where the copy is, so that can stay there all the same.
  const tied = new Set(
    joints.flatMap((it) => (countIn(it, parts) === 1 && !isRelated(it) ? it.parts : [])),
  );
  const said = new Set(copied.part.filter((part) => part.grounded).map(({ id }) => id));
  // What holds one part of a group holds all of it.
  const { body } = hangingTogether(document, parts);
  for (const group of joined) for (const id of group.parts) tied.add(id);
  const hanging = new Set([...tied].flatMap((id) => body.get(id) ?? []));
  const still = new Set(
    groundedIn(document).filter(
      (id) => parts.has(id) && (held.has(id) || said.has(id)) && !hanging.has(body.get(id)!),
    ),
  );
  const newParts = copied.part.map((part): Part => {
    const { grounded: _grounded, place, ...rest } = part;
    const inArray = document.steps.filter(isArrayCopy).find((step) => step.part === part.id);
    const at =
      inArray &&
      wanted.arrays
        ?.find(({ id }) => id === inArray.array)
        ?.copies.find(({ id }) => id === String(inArray.number))?.place;
    // The array goes by where the original is, and a copy has that same place on top.
    const lead = placingOf(document.parts.find(({ id }) => id === inArray?.original)?.place);
    const drawn = at && andThen(andThen(lead, placingOf(at)), undone(lead));
    const own = drawn ? writtenOf(andThen(drawn, placingOf(place))) : place;
    const there = movedPlace(own, by);
    return {
      ...rest,
      id: get("part", part.id),
      name: names.part.get(part.id)!,
      ...(there && { place: there }),
      ...(still.has(part.id) && { grounded: true }),
    };
  });
  const newSteps = steps.map((step): Step => {
    const next = { ...follow(step), id: get("step", step.id) };
    const { part } = step;
    if (next.kind === "insert") {
      delete next.array;
      delete next.number;
    }
    if (part !== undefined && !every.has(part)) next.part = get("part", owners.get(step.id)!);
    // It goes by the name of its part.
    const was = document.parts.find(({ id }) => id === part)?.name;
    const isWhole = step.kind === "insert" || step.kind === "import" || step.kind === "mesh";
    if (isWhole && step.name === was) next.name = names.part.get(step.part) ?? step.name;
    return next;
  });
  for (const joint of spots)
    newSteps.push({
      id: ids.spot.get(joint.id)!,
      name: spotName(names, joint),
      kind: "ucs",
      part: get(
        "part",
        joint.parts.find((id) => parts.has(id))!,
      ),
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- None of these has between.
      place: follow(joint.places![0]) as UcsPlace,
    });
  const newJoints = joints.map((joint): Joint => {
    const followed = <Side>(side: Side, number: number, all: Side[]) =>
      all.length === 1 || parts.has(joint.parts[number]!) ? follow(side) : followLeaning(side);
    const renamed = {
      id: get("joint", joint.id),
      name: names.joint.get(joint.id)!,
      parts: [get("part", joint.parts[0]), get("part", joint.parts[1])] as [string, string],
    };
    if (isRelated(joint)) {
      const [first, second] = joint.sides;
      const sides: Relationship["sides"] = [
        followed(first, 0, joint.sides),
        followed(second, 1, joint.sides),
      ];
      return { ...joint, ...renamed, sides };
    }
    const { at, direction, ...rest } = { at: undefined, direction: undefined, ...joint };
    const there = places.get(joint.id);
    const line = there ? {} : { ...(at && { at }), ...(direction && { direction }) };
    const now = (there ?? joint.places)?.map(followed);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- It is still of the same kind.
    return {
      ...rest,
      ...line,
      ...(now && { places: now }),
      ...renamed,
    } as Joint;
  });
  const copiesOf = (originals: string[]) =>
    originals.flatMap((id) => (parts.has(id) ? [get("part", id)] : []));
  const allGroups = [
    ...(document.rigid_groups ?? []).map((group) =>
      joined.some(({ id }) => id === group.id)
        ? { ...group, parts: [...group.parts, ...copiesOf(group.parts)] }
        : group,
    ),
    ...groups.map(({ group, parts: originals }) => ({
      ...group,
      id: get("rigid_group", group.id),
      name: names.rigid_group.get(group.id)!,
      parts: copiesOf(originals),
    })),
  ];

  // The first part only is without saying so while no other part is.
  const isSaid = document.parts.some((part) => part.grounded);
  const before = document.parts.map((part, index) =>
    still.size && !isSaid && index === 0 ? { ...part, grounded: true } : part,
  );
  const added: EcadDocument = {
    ...document,
    parts: [...before, ...newParts],
    steps: [...document.steps, ...newSteps],
    joints: [...document.joints, ...newJoints],
    ...(allGroups.length && { rigid_groups: allGroups }),
  };
  const putIn = (next: EcadDocument): EcadFile => ({
    ...file,
    documents: file.documents.map((each) => (each === document ? next : each)),
  });
  // Names such as side(a+b) go from old to new, and the copies are the newest.
  const all = putIn(added);
  const order = allSteps(all, added, homesOf(all));
  const sorted = <Data>(data: Data) =>
    mapText(data, (text, field) => (GEOMETRY.has(field) ? inOrder(text, order) : text));
  return {
    file: putIn({
      ...added,
      steps: [...document.steps, ...newSteps.map(sorted)],
      joints: [...document.joints, ...newJoints.map(sorted)],
    }),
    ids,
  };
}
