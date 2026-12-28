import { Vector3 } from "three";

import type {
  EcadDocument,
  EcadFile,
  Joint,
  MotionLink,
  Part,
  PartPlace,
  Size,
  Step,
  UcsPlace,
} from "@/format";
import { placingOf, undone, wayIn } from "@/move/placing";
import type { JointSeat, SketchPlane } from "@/server/messages";

import { allSteps, homesOf } from "./copies";
import {
  GEOMETRY,
  inOrder,
  isMarker,
  JOINTS,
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

/*
 * Copies of some parts of a document, together with the joints between them. A part that is itself a
 * copy of one in another document becomes one more copy of that one. Any other part gets steps of its
 * own. `duplicating.py` does the same for the Python API, and a test compares the two.
 */

type Triple = [number, number, number];

const LEANS =
  "It sits on a slanted line that only one of its two parts has, so nothing says where it would be " +
  "on the other one. Give it a place on each part first.";
const LOST = "It has a problem. Fix that first.";

const countIn = ({ parts }: Joint, chosen: Set<string>) =>
  parts.filter((part) => chosen.has(part)).length;

/** The joints that hold one of these parts to another one. */
export const outsideJoints = ({ joints }: EcadDocument, parts: Set<string>) =>
  joints.filter((joint) => countIn(joint, parts) === 1);

/** The parts that stay where they are when joints move the others. */
function grounded({ parts }: EcadDocument) {
  const said = parts.filter((part) => part.grounded).map(({ id }) => id);
  const [first] = parts;
  return said.length || !first || first.grounded === false ? said : [first.id];
}

/**
 * Those of them by which these parts hang on what is grounded, in the end. What only hangs on these
 * parts would hang on two of them, if the copies had it too.
 */
export function heldByGround(document: EcadDocument, parts: Set<string>) {
  const reached = new Set(grounded(document).filter((id) => !parts.has(id)));
  // It gets longer on the way.
  for (const id of reached)
    for (const joint of document.joints)
      if (joint.parts.includes(id) && !countIn(joint, parts))
        for (const part of joint.parts) reached.add(part);
  return outsideJoints(document, parts).filter((joint) => joint.parts.some((it) => reached.has(it)));
}

const stepsIn = (thing: object) =>
  textsIn(thing).flatMap(({ text, field }) => {
    if (STEPS.has(field)) return [text];
    return GEOMETRY.has(field) ? stepsNamedIn(text) : [];
  });

/** Whether a step makes nothing solid. */
const isToBuildOn = (step: Step) => step.kind === "sketch" || isMarker(step);

/**
 * The steps of these parts, and the sketches, planes and so on that they or their joints use,
 * whatever part those are in. Each with the part that it is for.
 */
function stepsToCopy(document: EcadDocument, parts: Set<string>, joints: Joint[]) {
  const steps = new Map(document.steps.map((step) => [step.id, step]));
  const waiting = document.steps.flatMap(({ id, part }) =>
    part !== undefined && parts.has(part) ? [{ id, part }] : [],
  );
  for (const { places = [], parts: both } of joints)
    places.forEach((place, number) => {
      for (const part of places.length === 2 ? [both[number]!] : both)
        if (parts.has(part)) waiting.push(...stepsIn(place).map((id) => ({ id, part })));
    });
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
  link: MotionLink[];
}
type Kind = keyof Copied;
const KINDS: Kind[] = ["part", "joint", "link"];
type Names = Record<Kind, Map<string, string>>;

function splitName(name: string): [base: string, number: number] {
  const [, base, number] = /^(.*[^ ]) +([0-9]{1,6})$/s.exec(name) ?? [];
  return base === undefined ? [name, 1] : [base, Number(number)];
}

/**
 * What the copies are called. All get the same number, so that Hammer 2 is on Shank 2, also if there
 * was a Hammer 2 already. Those whose names only differ in their number, such as Pin 1 and Pin 2, each
 * get the next free one.
 */
function newNames({ parts, joints, links = [] }: EcadDocument, copied: Copied): Names {
  const namesOf = (things: { name: string }[]) => new Set(things.map(({ name }) => name));
  const taken = { part: namesOf(parts), joint: namesOf(joints), link: namesOf(links) };
  const split = KINDS.flatMap((kind) =>
    copied[kind].map(({ id, name }) => {
      const [base, own] = splitName(name);
      return { kind, id, base, own };
    }),
  );
  const alone = split.filter(
    ({ kind, base }) => split.filter((it) => it.kind === kind && it.base === base).length === 1,
  );
  const names: Names = { part: new Map(), joint: new Map(), link: new Map() };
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

type Ids = Record<Kind | "step", Map<string, string>>;

function newIds(file: EcadFile, names: Names, copied: Copied, steps: Step[]): Ids {
  const taken = {
    part: takenIds(file, "part"),
    step: takenIds(file, "step"),
    joint: takenIds(file, "joint"),
    link: takenIds(file, "link"),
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
  const give = (kind: keyof Ids, name: string) => {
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
    joint: named("joint"),
    link: named("link"),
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

/** Where a joint sits on a part, as that was drawn. */
interface Seat {
  at: Vector3;
  ways: [Vector3, Vector3, Vector3];
}

function seatOf({ at, x, y }: SketchPlane): Seat {
  const [one, two] = [new Vector3(...x), new Vector3(...y)];
  return { at: new Vector3(...at), ways: [one, two, one.clone().cross(two)] };
}

const AXES = ["X", "Y", "Z"] as const;
const WAYS = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];

/**
 * This spot without anything on a part, like `measured_from_origin` in Python. Nothing if its z leans,
 * as only X, Y and Z are there to go by.
 */
function fromOrigin({ at, ways }: Seat, kind: Joint["kind"]): UcsPlace | undefined {
  // Only the point of a ball matters.
  const [x, y, z] = kind === "ball" ? (WAYS as Seat["ways"]) : ways;
  for (const [number, own] of WAYS.entries()) {
    if (own.clone().cross(z).length() > 1e-6) continue;
    const [one, two] = [WAYS[(number + 1) % 3]!, WAYS[(number + 2) % 3]!];
    const isOver = own.dot(z) < 0;
    const turn = Math.atan2(x.dot(two) * (isOver ? -1 : 1), x.dot(one));
    return tidyPlace<UcsPlace>({
      at: { kind: "point", on: "origin" },
      z: AXES[number],
      x: AXES[(number + 1) % 3],
      reverse: isOver,
      turn: rounded((turn * 180) / Math.PI, 9),
      offset: [rounded(at.dot(x)), rounded(at.dot(y)), rounded(at.dot(z))],
    });
  }
  return undefined;
}

/** What a joint says about where it sits on one of its parts. Nothing if that goes by something on
 * the other one, or if it is a line in plain numbers. */
function ownPlace(document: EcadDocument, joint: Joint, parts: Set<string>, number: 0 | 1) {
  const { places } = joint;
  if (!places || places.length === 2) return places?.[number];
  const isCopied = parts.has(joint.parts[number]);
  const on = stepsIn(places[0]).flatMap((id) => {
    const step = document.steps.find((it) => it.id === id);
    return step && !isToBuildOn(step) ? [step.part ?? ""] : [];
  });
  return on.every((part) => parts.has(part) === isCopied) ? places[0] : undefined;
}

/**
 * The places of a joint between a copy that is so far away and a part that stays, or why there are
 * none. On the copy, it sits where it did on the original. On the other part, it is as much farther as
 * the copy is, so the joint is where it was seen from the copy. Its limits and its angle then mean the
 * same.
 */
export function placesThere(
  document: EcadDocument,
  joint: Joint,
  parts: Set<string>,
  { by, seats }: Pick<Wanted, "by" | "seats">,
): [UcsPlace, UcsPlace] | string {
  const seat = seats.find(({ id }) => id === joint.id);
  if (!seat) return LOST;
  const stays = parts.has(joint.parts[1]) ? 0 : 1;
  const place = document.parts.find(({ id }) => id === joint.parts[stays])?.place;
  const way = wayIn(undone(placingOf(place)), new Vector3(...by));
  const there = (number: 0 | 1) => {
    const own = ownPlace(document, joint, parts, number);
    const { at, ways } = seatOf(seat.on[number]);
    if (!own)
      return fromOrigin({ at: number === stays ? at.clone().add(way) : at, ways }, joint.kind);
    if (number !== stays) return own;
    const [x, y, z] = own.offset ?? [0, 0, 0];
    const offset: [Size, Size, Size] = [
      plus(x, way.dot(ways[0])),
      plus(y, way.dot(ways[1])),
      plus(z, way.dot(ways[2])),
    ];
    return tidyPlace({ ...own, offset });
  };
  const [first, second] = [there(0), there(1)];
  return first && second ? [first, second] : LEANS;
}

// All of it

export interface Wanted {
  parts: Set<string>;
  /** How far the copies are from the originals, in mm. */
  by: Triple;
  /** The joints to parts that aren't copied, which the copies get as well. */
  outside: string[];
  /** Where the engine found the joints. */
  seats: JointSeat[];
}

/**
 * Adds copies of these parts, with all joints between them. The places in the file have to be where
 * the parts are. A joint that can't be made there stays out.
 */
export function duplicateParts(file: EcadFile, documentId: string, wanted: Wanted) {
  const document = file.documents.find(({ id }) => id === documentId);
  if (!document) return undefined;
  const { parts, by } = wanted;
  const isMoving = by.some(Boolean);
  const places = new Map<string, [UcsPlace, UcsPlace]>();
  const joints = document.joints.filter((joint) => {
    const count = countIn(joint, parts);
    if (count !== 1) return count === 2;
    if (!wanted.outside.includes(joint.id)) return false;
    if (!isMoving) return true;
    const there = placesThere(document, joint, parts, wanted);
    if (typeof there !== "string") places.set(joint.id, there);
    return typeof there !== "string";
  });
  const own = new Set(joints.map(({ id }) => id));
  const copied: Copied = {
    part: document.parts.filter(({ id }) => parts.has(id)),
    joint: joints,
    link: document.links?.filter((link) => link.joints.every((id) => own.has(id))) ?? [],
  };
  const owners = stepsToCopy(document, parts, joints);
  const steps = document.steps.filter(({ id }) => owners.has(id));
  const names = newNames(document, copied);
  const ids = newIds(file, names, copied, steps);
  const get = (kind: keyof Ids, id: string) => ids[kind].get(id) ?? id;
  const follow = <Data>(data: Data) =>
    mapText(data, (text, field) => {
      if (PARTS.has(field)) return get("part", text);
      if (STEPS.has(field)) return get("step", text);
      if (JOINTS.has(field)) return get("joint", text);
      return GEOMETRY.has(field) ? text.replace(STEP_IN_NAME, (id) => get("step", id)) : text;
    });

  const held = new Set(joints.flatMap((it) => (countIn(it, parts) === 2 ? it.parts : [])));
  const tied = new Set(joints.flatMap((it) => (countIn(it, parts) === 1 ? it.parts : [])));
  const still = new Set(grounded(document).filter((id) => held.has(id) && !tied.has(id)));
  const newParts = copied.part.map(({ place, grounded: _, ...part }): Part => {
    const there = movedPlace(place, by);
    return {
      ...part,
      id: get("part", part.id),
      name: names.part.get(part.id)!,
      ...(there && { place: there }),
      ...(still.has(part.id) && { grounded: true }),
    };
  });
  const newSteps = steps.map((step): Step => {
    const next = { ...follow(step), id: get("step", step.id) };
    const { part } = step;
    if (part !== undefined && !parts.has(part)) next.part = get("part", owners.get(step.id)!);
    // It goes by the name of its part.
    const was = document.parts.find(({ id }) => id === part)?.name;
    if ((step.kind === "insert" || step.kind === "import") && step.name === was)
      next.name = names.part.get(step.part) ?? step.name;
    return next;
  });
  const newJoints = joints.map((joint): Joint => {
    const { at, direction, ...rest } = { at: undefined, direction: undefined, ...joint };
    const there = places.get(joint.id);
    const line = there ? {} : { ...(at && { at }), ...(direction && { direction }) };
    const now = (there ?? joint.places)?.map((place, number, all) =>
      all.length === 1 || parts.has(joint.parts[number]!) ? follow(place) : place,
    );
    const [first, second] = joint.parts;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- It is still of the same kind.
    return {
      ...rest,
      ...line,
      ...(now && { places: now }),
      id: get("joint", joint.id),
      name: names.joint.get(joint.id)!,
      parts: [get("part", first), get("part", second)],
    } as Joint;
  });
  const newLinks = copied.link.map((link) => ({
    ...follow(link),
    id: get("link", link.id),
    name: names.link.get(link.id)!,
  }));

  // The first part only is without saying so while no other part is.
  const isSaid = document.parts.some((part) => part.grounded);
  const before = document.parts.map((part, index) =>
    still.size && !isSaid && index === 0 ? { ...part, grounded: true } : part,
  );
  const links = [...(document.links ?? []), ...newLinks];
  const added: EcadDocument = {
    ...document,
    parts: [...before, ...newParts],
    steps: [...document.steps, ...newSteps],
    joints: [...document.joints, ...newJoints],
    ...(links.length && { links }),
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
    parts: newParts.map(({ id }) => id),
    steps: newSteps.map(({ id }) => id),
    joints: newJoints.map(({ id }) => id),
    links: newLinks.map(({ id }) => id),
  };
}
