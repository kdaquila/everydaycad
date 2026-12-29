import type { Relationship, RelationshipSide } from "@/format";
import { cylinderAt, ORIGIN_AXES } from "@/plane/bases";
import type { Base, Taken } from "@/plane/state";
import type { WaysLeft } from "@/server/messages";
import { toSize } from "@/state/edits";

import { FREE, type Free } from "./freeing";
import type { Choice, Draft, Kind, RelatedKind, Side } from "./state";

/*
 * The kinds that say only one thing about how two parts are to each other: relationships, in the file
 * and in Python. A side is a whole face or line, or a point, and not a place with directions. New ones
 * are an angle, a tangent, or an edge on a face. An align or a center that is in a file stays one until
 * something else is held or free in the panel, which makes it a joint with places.
 */

export const RELATIONSHIPS: Record<RelatedKind, { name: string; says: string }> = {
  align: {
    name: "Align",
    says: "Puts two things on one another: faces in one plane, lines on one line, points in one spot.",
  },
  angle: { name: "Angle", says: "Keeps an angle between two directions." },
  center: {
    name: "Center",
    says: "Puts something halfway between two faces, or two round things on one line.",
  },
  tangent: { name: "Tangent", says: "Lets a round face touch a flat one, or another round one." },
};

export const ON_FACE = {
  name: "Edge on a face",
  says: "Lays an edge, a line or something round on a flat face, or halfway between two.",
};

export const isRelated = (kind: Kind): kind is RelatedKind => kind in RELATIONSHIPS;
/** Whether something in the list of joints is a relationship. */
export const isRelationship = (joint: { kind: Kind }): joint is Relationship =>
  isRelated(joint.kind);

// What was picked

const isSpot = ({ as }: Base) => as === "spot";
/** A round face looks like a flat one in the file, so the view has to say which it is. */
export const isRound = ({ as, on }: Base) =>
  as === "round" || (as === "flat" && cylinderAt(on) !== undefined);
const isFlat = (pick: Base) => pick.as === "flat" && !isRound(pick);
const isStraight = (pick: Base) => !isSpot(pick) && !isFlat(pick);

/** What was picked on both sides, as far as that is there. */
const picked = ({ sides }: Pick<Choice, "sides">) => sides.flatMap((side) => side?.at ?? []);

/** Only something flat, or something that touches, can be some way off. */
export const hasOffset = (choice: Pick<Choice, "kind" | "sides">) =>
  choice.kind === "tangent" ||
  (choice.kind === "align" &&
    picked(choice).some(isFlat) &&
    !choice.sides.some((side) => side?.other));

/** Whether these are something flat, and something straight that goes on it. */
const isOnFace = (picks: Base[]) => picks.some(isFlat) && picks.some(isStraight);

/**
 * What an align or a center leaves free, in the directions of what is flat or straight. Nothing if no
 * joint does the same, as for an edge on a face, or while something has to be picked.
 */
export function heldBy(choice: Pick<Choice, "kind" | "sides" | "onFace">): Free | undefined {
  const { kind, onFace } = choice;
  const picks = picked(choice);
  if (onFace || (kind !== "align" && kind !== "center") || picks.length < 2) return undefined;
  if (isOnFace(picks)) return undefined;
  const isPoint = picks.some(isSpot);
  if (picks.some(isFlat)) return { slides: ["x", "y"], turns: isPoint ? "free" : "z" };
  if (picks.every(isSpot)) return FREE.ball;
  return { slides: ["z"], turns: isPoint ? "free" : "z" };
}

/** Whether turning one of the two over makes a difference. */
export function canFlip(choice: Pick<Choice, "kind" | "sides">) {
  if (choice.kind === "tangent" || choice.kind === "angle") return true;
  const picks = picked(choice);
  return !picks.some(isSpot) && (picks.every(isFlat) || !picks.some(isFlat));
}

// From the file and to it

function sideFrom(
  part: string,
  { on, at, between }: RelationshipSide,
  isLine: (on: string) => boolean,
  lost: string[],
): Side {
  const taken = (field: string, base: Base): Taken => ({
    ...base,
    part,
    ...(lost.includes(field) && { isGone: true }),
  });
  if (between) {
    const [one, two] = between;
    return {
      part,
      at: taken("at", { as: "flat", on: one }),
      other: taken("other", { as: "flat", on: two }),
    };
  }
  if (at) return { part, at: taken("at", { as: "spot", at: at.kind, on: at.on }) };
  if (on === undefined) return { part };
  const as = on in ORIGIN_AXES || on.endsWith("/axis") ? "straight" : isLine(on) ? "line" : "flat";
  return { part, at: taken("at", { as, on }) };
}

/** What a relationship in the file says. `lost` has which picks of each side are gone. */
export function relatedChoice(
  { kind, parts, sides, reverse, offset, angle }: Relationship,
  isLine: (on: string) => boolean,
  lost: [string[], string[]],
): Pick<Choice, "kind" | "onFace" | "sides" | "flip" | "isNearest" | "offset" | "angle"> {
  const found: Choice["sides"] = [
    sideFrom(parts[0], sides[0], isLine, lost[0]),
    sideFrom(parts[1], sides[1], isLine, lost[1]),
  ];
  const onFace = (kind === "align" || kind === "center") && isOnFace(picked({ sides: found }));
  return {
    // Whether it goes in the file as a center depends on the faces that are picked.
    kind: onFace ? "align" : kind,
    onFace,
    sides: found,
    flip: reverse ?? false,
    isNearest: false,
    offset: String(offset ?? 0),
    angle: String(angle ?? 0),
  };
}

function inFile({ at, other }: Side): RelationshipSide | undefined {
  if (!at) return undefined;
  if (other) return { between: [at.on, other.on] };
  return isSpot(at) ? { at: { kind: at.at ?? "point", on: at.on } } : { on: at.on };
}

/**
 * The relationship, or nothing while something has to be picked. Which way round it is can still be up
 * to the engine.
 */
export function relationshipOf(
  draft: Pick<
    Draft,
    "kind" | "onFace" | "sides" | "flip" | "isNearest" | "offset" | "angle" | "before"
  >,
  id: string,
  name: string,
): Relationship | undefined {
  const { sides, before, flip, isNearest, onFace } = draft;
  const kind = onFace && sides.some((side) => side?.other) ? "center" : draft.kind;
  const [one, two] = sides;
  const [first, second] = [one && inFile(one), two && inFile(two)];
  if (!isRelated(kind) || !one || !two || !first || !second) return undefined;
  const offset = hasOffset(draft) ? toSize(draft.offset) : 0;
  return {
    id,
    name: before?.name ?? name,
    kind,
    ...(before?.description !== undefined && { description: before.description }),
    parts: [one.part, two.part],
    sides: [first, second],
    ...(flip && !isNearest && canFlip(draft) && { reverse: true }),
    ...(offset !== 0 && { offset }),
    ...(kind === "angle" && { angle: toSize(draft.angle) }),
  };
}

// Picking

/** Why this can't be a side of this kind of relationship, if it can't. */
function whyNotOn(kind: RelatedKind, onFace: boolean, pick: Taken) {
  if (pick.part === undefined) return "That isn't in a part. Pick something on one of the parts.";
  if (onFace && isSpot(pick)) return "That is a point. Pick a flat face, or an edge to lay on it.";
  if (kind === "angle" && isSpot(pick))
    return "A point has no direction. Pick a face, an edge or something round.";
  if (kind === "tangent" && !isRound(pick) && !isFlat(pick))
    return "Only faces can touch. Pick a round face, or a flat one.";
  return undefined;
}

/** Which slot has the other face of a side. */
const otherSlot = (index: 0 | 1) => (index === 0 ? 2 : 3);

/** The next thing to click after one side was filled in. */
function slotAfter(kind: RelatedKind, sides: Choice["sides"], index: 0 | 1): Draft["slot"] {
  const [side, rest] = [sides[index], sides[index === 0 ? 1 : 0]];
  if (kind === "center" && side?.at && isFlat(side.at) && !side.other) return otherSlot(index);
  return rest?.at ? index : index === 0 ? 1 : 0;
}

/** What is chosen after a click. What is on a part that is in it already goes to that side. */
export function withRelatedPick(draft: Draft, pick: Taken): Partial<Draft> | string {
  const { kind, onFace, sides, slot } = draft;
  if (!isRelated(kind)) return "";
  const { or: _, ...thing } = pick;
  const { part } = thing;
  const problem = whyNotOn(kind, onFace, thing);
  if (problem !== undefined || part === undefined) return problem ?? "";
  const own = slot === 1 || slot === 3 ? 1 : 0;
  const there = sides.findIndex((side) => side?.part === part);
  // The other face of a side that isn't on its part is for the other side.
  const index =
    there >= 0 ? (there === 0 ? 0 : 1) : slot === 2 || slot === 3 ? (own === 0 ? 1 : 0) : own;
  const side = sides[index];
  const canBeHalfway = kind === "center" || onFace;
  const isOther = canBeHalfway && slot === otherSlot(index) && side?.at && there === index;
  if (isOther && isFlat(thing) && side.at?.on === thing.on)
    return "That is the same face. Pick the one on the other side.";
  const next: Side =
    isOther && isFlat(thing) ? { ...side, other: thing } : { part, at: { ...thing, part } };
  const chosen: Choice["sides"] = index === 0 ? [next, sides[1]] : [sides[0], next];
  return {
    sides: chosen,
    slot: slotAfter(kind, chosen, index),
    // Which way round is nearer can be another one now.
    flip: false,
    isNearest: true,
  };
}

/** Without what was picked for this slot. The next click is for that. */
export function withoutPick(sides: Choice["sides"], slot: Draft["slot"]): Choice["sides"] {
  const [one, two] = sides;
  const left = (side: Side | undefined): Side | undefined => {
    if (!side) return undefined;
    const { other, ...rest } = side;
    if (slot === 2 || slot === 3) return rest;
    return other && { ...rest, at: other };
  };
  return slot === 0 || slot === 2 ? [left(one), two] : [one, left(two)];
}

/** Another kind keeps what was picked, as far as that fits it. */
export function withRelatedKind(
  { sides, slot }: Draft,
  kind: RelatedKind,
  onFace: boolean,
): Pick<Draft, "kind" | "onFace" | "sides" | "slot" | "flip" | "isNearest"> {
  const fitting = (side: Side | undefined): Side | undefined => {
    if (!side?.at) return undefined;
    // The place of a joint goes by what gives it its z.
    const at = side.other
      ? { ...side.at, as: "flat" as const, at: undefined }
      : (side.z ?? side.at);
    if (whyNotOn(kind, onFace, at) !== undefined) return undefined;
    const { part, other } = side;
    return { part, at, ...(other && onFace && { other }) };
  };
  const next: Choice["sides"] = [fitting(sides[0]), fitting(sides[1])];
  const empty = next.findIndex((side) => !side);
  const own = slot === 1 || slot === 3 ? 1 : 0;
  return {
    kind,
    onFace,
    sides: next,
    slot: empty >= 0 ? (empty === 0 ? 0 : 1) : slotAfter(kind, next, own),
    flip: false,
    isNearest: true,
  };
}

const FIRST: Record<RelatedKind, string> = {
  align: "a face, an edge, a hole or a corner",
  angle: "a face, an edge or a hole",
  center: "a flat face, or something round",
  tangent: "a round face, or a flat one",
};

/** What is still to be picked, in a few words. */
export function askForRelated({ kind, onFace, sides }: Draft) {
  if (!isRelated(kind)) return undefined;
  const [one, two] = sides;
  if (onFace) {
    const picks = picked({ sides });
    if (!one?.at) return "Pick a flat face, or an edge to lay on one.";
    if (!two?.at)
      return `Pick ${isFlat(one.at) ? "an edge or something round" : "a flat face"} on the second part.`;
    if (isOnFace(picks)) return undefined;
    return "One of the two has to be a flat face, and the other an edge or something round.";
  }
  if (!one?.at) return `Pick something on the first part: ${FIRST[kind]}.`;
  const isMiddle = kind === "center" && isFlat(one.at) && !one.other;
  if (!two?.at)
    return isMiddle
      ? "Pick the other face on this part too, or go on to the second part."
      : `Pick something on the second part: ${FIRST[kind]}.`;
  if (kind === "center" && !one.other && !two.other && picked({ sides }).some(isFlat))
    return "Pick the face on the other side too, as it goes halfway between two.";
  if (kind === "tangent" && !picked({ sides }).some(isRound))
    return "One of the two has to be a round face.";
  return undefined;
}

// What is left

const TIMES = ["", "one way", "two ways", "every way"];

/** How two parts can still move against each other. */
export function leftInWords({ slides, turns }: WaysLeft) {
  const ways = [slides && `slide ${TIMES[slides]}`, turns && `turn ${TIMES[turns]}`].filter(
    Boolean,
  );
  return ways.length
    ? `The two can still ${ways.join(" and ")}.`
    : "The two can't move against each other any more.";
}
