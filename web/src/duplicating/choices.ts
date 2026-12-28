import { Vector3 } from "three";

import type { EcadDocument, EcadFile, Joint, MotionLink, Part, RigidGroup } from "@/format";
import type { ShownPart } from "@/model/open";
import { placingOf, wayIn } from "@/move/placing";
import { cornersOf } from "@/move/shift";
import type { JointSeat, PlacedPart } from "@/server/messages";
import { homesOf, insertOf } from "@/state/copies";
import {
  duplicateParts,
  groupedWithGround,
  heldByGround,
  outsideGroups,
  outsideJoints,
  ownGroups,
  whyNotThere,
} from "@/state/duplicating";
import { settled } from "@/state/removing";

import { isRelationship } from "@/joint/relating";

import { AXES, type Draft } from "./state";

type Triple = [number, number, number];

/** How far copies are from the originals and from what is beside them, in mm. */
const GAP = 10;

/** What the engine made of the open file. */
export interface Built {
  seats: JointSeat[];
  placed: PlacedPart[];
  /** The parts as the view has them. */
  shown: ShownPart[];
}

// The spot

interface Box {
  least: Triple;
  most: Triple;
}

function boxAround(parts: ShownPart[]): Box | undefined {
  const corners = parts.flatMap(({ drawn, place }) => cornersOf(drawn, place));
  const reach = (pick: (...values: number[]) => number): Triple => [
    pick(...corners.map(({ x }) => x)),
    pick(...corners.map(({ y }) => y)),
    pick(...corners.map(({ z }) => z)),
  ];
  return corners.length ? { least: reach(Math.min), most: reach(Math.max) } : undefined;
}

/** The axis that all of these joints turn around, if it is X, Y or Z for all of them. */
function hingeAxis(document: EcadDocument, joints: Joint[], seats: JointSeat[]) {
  const found = new Set(
    joints.map(({ id, kind, parts }) => {
      const seat = seats.find((each) => each.id === id)?.on[0];
      if (!seat || (kind !== "revolute" && kind !== "cylindrical")) return -1;
      const place = document.parts.find((part) => part.id === parts[0])?.place;
      const z = new Vector3(...seat.x).cross(new Vector3(...seat.y));
      const way = wayIn(placingOf(place), z).toArray();
      return way.findIndex((each) => Math.abs(each) > 1 - 1e-6);
    }),
  );
  const [axis = -1] = found;
  return found.size === 1 && axis >= 0 ? axis : undefined;
}

/** Whole numbers are easier to go on from. */
const whole = (far: number) => Math.ceil(far - 1e-6);

/**
 * How far to go to a free spot beside the parts. On a shared hinge, such as the keys of a piano,
 * that is along the hinge, and what the copies hang on is no obstacle. Otherwise it is the way in
 * which most relationships still hold, and the shortest one if that is all the same.
 */
export function freeSpot(
  document: EcadDocument,
  parts: Set<string>,
  joints: Joint[],
  { seats, shown }: Pick<Built, "seats" | "shown">,
): Triple {
  const own = boxAround(shown.filter(({ solid }) => parts.has(solid.id)));
  if (!own) return [0, 0, 0];
  const size = (axis: number) => own.most[axis]! - own.least[axis]!;
  const [related, hinged] = [true, false].map((is) =>
    joints.filter((joint) => isRelationship(joint) === is),
  );
  const hinge = hingeAxis(document, hinged!, seats);
  const holding = (axis: number) => {
    const by: Triple = [0, 0, 0];
    by[axis] = 1;
    return related!.filter((joint) => !whyNotThere(document, joint, parts, { by, seats })).length;
  };
  const [short, long] = size(1) < size(0) ? [1, 0] : [0, 1];
  const [best] = [short, long, 2].toSorted((a, b) => holding(b) - holding(a));
  const axis = hinge ?? best!;
  const held = new Set(hinge === undefined ? [] : joints.flatMap((joint) => joint.parts));
  const others = shown.flatMap((part) => {
    const box = parts.has(part.solid.id) || held.has(part.solid.id) ? undefined : boxAround([part]);
    return box ? [box] : [];
  });
  const by: Triple = [0, 0, 0];
  by[axis] = whole(size(axis) + GAP);
  // What only touches isn't in the way.
  const isInTheWay = ({ least, most }: Box) =>
    [0, 1, 2].every(
      (each) =>
        own.least[each]! + by[each]! < most[each]! - 1e-6 &&
        own.most[each]! + by[each]! > least[each]! + 1e-6,
    );
  for (let next = others.find(isInTheWay); next; next = others.find(isInTheWay))
    by[axis] = whole(next.most[axis]! + GAP - own.least[axis]!);
  return by;
}

// What comes along

/** A joint or a relationship to a part that isn't copied. */
export interface Outside {
  joint: Joint;
  /** The part that it holds the copies to. */
  to: string;
  isOn: boolean;
  /** Why the copies can't have it. */
  whyNot?: string;
}

/** A rigid group with parts that aren't copied. */
export interface OutsideGroup {
  group: RigidGroup;
  /** Those parts. */
  to: string[];
  /** Whether the copies are put in it. */
  isOn: boolean;
}

/** All that the panel shows and that OK does, for what is chosen now. */
export interface Plan {
  /** The parts that get steps of their own. */
  drawn: Part[];
  /** Those that are copies, each with what it is a copy of. */
  followers: { part: Part; original: string }[];
  /** How far they go. Nothing if what was typed can't be used, or isn't worked out yet. */
  by?: Triple;
  inside: Joint[];
  outside: Outside[];
  outsideGroups: OutsideGroup[];
  /** The rigid groups that the copies get for themselves. */
  groups: RigidGroup[];
  links: MotionLink[];
  /** The Motion Links of joints that are copied, which stay as another joint in them isn't. */
  leftBehind: MotionLink[];
}

function distanceOf({ far }: Draft): Triple | undefined {
  const [x, y, z] = AXES.map((axis) => far?.[axis].value);
  return x === undefined || y === undefined || z === undefined ? undefined : [x, y, z];
}

/** `home` is the document with every part where it is in the view. */
export function planFor(draft: Draft, file: EcadFile, home: EcadDocument, built: Built): Plan {
  const parts = new Set(draft.parts);
  const leading = new Set(groupedWithGround(home, parts).map(({ id }) => id));
  const asIn = outsideGroups(home, parts).map((group): OutsideGroup => ({
    group,
    to: home.parts.flatMap(({ id, name }) =>
      group.parts.includes(id) && !parts.has(id) ? [name] : [],
    ),
    isOn: draft.groups[group.id] ?? leading.has(group.id),
  }));
  const into = asIn.flatMap(({ group, isOn }) => (isOn ? [group.id] : []));
  const defaults = new Set(heldByGround(home, parts, into).map(({ id }) => id));
  const asked = outsideJoints(home, parts);
  const wants = ({ id }: Joint) => draft.outside[id] ?? defaults.has(id);
  const by = draft.far
    ? distanceOf(draft)
    : freeSpot(home, parts, asked.filter(wants), { seats: built.seats, shown: built.shown });
  const outside = asked.map((joint): Outside => {
    const whyNot = by?.some(Boolean)
      ? whyNotThere(home, joint, parts, { by, seats: built.seats })
      : undefined;
    const other = joint.parts.find((id) => !parts.has(id));
    const to = home.parts.find(({ id }) => id === other)?.name ?? "";
    return { joint, to, isOn: !whyNot && wants(joint), whyNot };
  });
  const inside = home.joints.filter((joint) => joint.parts.every((id) => parts.has(id)));
  const copied = new Set(
    [...inside, ...outside.flatMap(({ joint, isOn }) => (isOn ? [joint] : []))].map(({ id }) => id),
  );
  const links = home.links?.filter((link) => link.joints.every((id) => copied.has(id))) ?? [];
  const homes = homesOf(file);
  const drawn: Part[] = [];
  const followers: Plan["followers"] = [];
  for (const part of home.parts) {
    if (!parts.has(part.id)) continue;
    const insert = insertOf(home, part.id);
    const from = insert && homes.get(insert.original);
    const original = from?.parts.find(({ id }) => id === insert?.original)?.name;
    if (!insert) drawn.push(part);
    else
      followers.push({ part, original: original ? `${original} in ${from?.name}` : "a lost part" });
  }
  return {
    drawn,
    followers,
    by,
    inside,
    outside,
    outsideGroups: asIn,
    groups: ownGroups(home, parts, into).map(({ group }) => group),
    links,
    leftBehind:
      home.links?.filter((it) => !links.includes(it) && it.joints.some((id) => copied.has(id))) ??
      [],
  };
}

/** The file with every part of a document where it is in the view, and that document. */
export function settledHome(file: EcadFile, documentId: string, placed: PlacedPart[]) {
  const there = settled(file, documentId, placed);
  const home = there.documents.find(({ id }) => id === documentId);
  return home && { file: there, home };
}

/** What the file would be with the copies. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, built: Built) {
  const there = settledHome(file, draft.documentId, built.placed);
  if (!there || !draft.parts.length) return undefined;
  const { by, outside, outsideGroups: asIn } = planFor(draft, there.file, there.home, built);
  if (!by) return undefined;
  return duplicateParts(there.file, draft.documentId, {
    parts: new Set(draft.parts),
    by,
    outside: outside.flatMap(({ joint, isOn }) => (isOn ? [joint.id] : [])),
    into: asIn.flatMap(({ group, isOn }) => (isOn ? [group.id] : [])),
    seats: built.seats,
  });
}
