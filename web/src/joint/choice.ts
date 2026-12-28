import type { Joint, JointPlaces, Limits, UcsPlace } from "@/format";
import { isSame } from "@/isSame";
import { directionOf, picksIn, spotIn, typedIn } from "@/plane/reading";
import type { Taken } from "@/plane/state";
import { tidyPlace, toSize } from "@/state/edits";

import {
  canFlip,
  hasOffset,
  isRelated,
  isRelationship,
  relatedChoice,
  RELATIONSHIPS,
  relationshipOf,
  withRelatedPick,
} from "./relating";
import type { Choice, Draft, Kind, Side, Way } from "./state";

/* What is chosen in the panel, read from a joint in the file and written to it again. */

export const FRESH: Choice = {
  kind: "rigid",
  sides: [undefined, undefined],
  stays: false,
  flip: false,
  isNearest: true,
  angle: "0",
  x: "0",
  y: "0",
  offset: "0",
  turn: "0",
  reverse: false,
  leastTurn: "",
  mostTurn: "",
  leastSlide: "",
  mostSlide: "",
};

/** The fields that can be typed in. */
export const FIELDS = [
  ...(["offset", "turn", "x", "y", "angle"] as const),
  ...(["leastTurn", "mostTurn", "leastSlide", "mostSlide"] as const),
] as const;
export type Field = (typeof FIELDS)[number];

/** What each kind is called, and what it leaves free. z is blue in the view, and x is red. */
export const KINDS: Record<Kind, { name: string; says: string }> = {
  rigid: { name: "Rigid", says: "Holds the two together as one." },
  revolute: { name: "Revolute", says: "Turns around the blue line, as a hinge does." },
  slider: { name: "Slider", says: "Slides along the blue line, as a drawer does." },
  cylindrical: {
    name: "Cylindrical",
    says: "Turns around the blue line and slides along it, as a rod in a sleeve does.",
  },
  "pin-slot": {
    name: "Pin-slot",
    says: "Turns around the blue line, and slides along the red one. The first part has the slot.",
  },
  planar: {
    name: "Planar",
    says: "Slides every way over a flat face and turns on it, as a book on a table does.",
  },
  ball: { name: "Ball", says: "Turns every way around one point." },
  ...RELATIONSHIPS,
};

/** The kinds that turn around one line, and those that slide one way. `format.py` has the same. */
const TURNS: Kind[] = ["revolute", "cylindrical", "pin-slot", "planar"];
const SLIDES: Kind[] = ["slider", "cylindrical", "pin-slot"];
/** How a kind can move with a slider, and have limits. */
export const waysOf = (kind: Kind): Way[] => [
  ...(TURNS.includes(kind) ? (["angle"] as const) : []),
  ...(SLIDES.includes(kind) ? (["distance"] as const) : []),
];
export const ENDS = {
  angle: ["leastTurn", "mostTurn"],
  distance: ["leastSlide", "mostSlide"],
} as const satisfies Record<Way, Field[]>;

/** Whether the turn says anything. A hinge goes on turning, and a ball too. */
export const hasTurn = ({ kind, turn }: Choice) =>
  kind === "rigid" || kind === "slider" || kind === "pin-slot" || turn.trim() !== "0";

// From the file

/** Whether a field of a place is one of these, or in one. */
export const isAmong = (lost: string[], field: string) =>
  lost.some((name) => !name || `${name}/`.startsWith(`${field}/`));

/** What a place is measured from, as if it had been clicked. */
function sideOf(
  part: string,
  place: UcsPlace,
  isLine: (on: string) => boolean,
  lost: string[] = [],
): Side {
  const picks = picksIn("ucs", place, isLine).map(({ field, pick }): [string, Taken] => {
    const isGone = isAmong(lost, field);
    return [field, { ...pick, part, ...(isGone && { isGone }) }];
  });
  return { part, ...Object.fromEntries(picks) };
}

/** What a joint in the file says about where it stops. */
const limitsIn = (joint: Joint): Partial<Record<Way, Limits>> =>
  isRelationship(joint)
    ? {}
    : {
        angle: joint.limits,
        distance: joint.kind === "revolute" ? undefined : joint.slide_limits,
      };

/** Where a joint sits. A relationship has sides instead. */
export const placesIn = (joint: Joint | undefined) =>
  joint && !isRelationship(joint) ? joint.places : undefined;

const typedEnds = ({ min, max }: Limits = {}) => [min, max].map((end) => String(end ?? ""));

function endsIn(joint: Joint) {
  const { angle, distance } = limitsIn(joint);
  const [leastTurn = "", mostTurn = ""] = typedEnds(angle);
  const [leastSlide = "", mostSlide = ""] = typedEnds(distance);
  return { leastTurn, mostTurn, leastSlide, mostSlide };
}

/** `lost` has the fields of each place that name something the engine couldn't find. */
export function choiceOf(
  joint: Joint,
  isLine: (on: string) => boolean,
  lost: [string[], string[]] = [[], []],
): Choice {
  if (isRelationship(joint)) return { ...FRESH, ...relatedChoice(joint, isLine, lost) };
  const { kind, parts, places } = joint;
  const [first, second] = parts;
  if (!places) {
    const { at, direction } = joint.kind === "revolute" ? joint : {};
    const sides: Choice["sides"] = [{ part: first }, { part: second }];
    return { ...FRESH, kind, sides, stays: true, plain: { at, direction }, ...endsIn(joint) };
  }
  const [own, other] = places;
  const { x, y, offset, turn, reverse } = typedIn(own);
  // Only parts that stay need more than something to be on.
  const stays = !other || other.turn !== undefined || other.offset !== undefined;
  const isPicked = other && !(stays && other.at.on === "origin");
  return {
    ...FRESH,
    kind,
    sides: [
      sideOf(first, own, isLine, lost[0]),
      isPicked ? sideOf(second, other, isLine, lost[1]) : { part: second },
    ],
    stays,
    flip: other?.reverse === true,
    x,
    y,
    offset,
    turn,
    reverse,
    ...endsIn(joint),
  };
}

// To the file

/** Where it stops, for the ways that its kind can move. */
function limitsOf(
  choice: Choice,
): Pick<Extract<Joint, { slide_limits?: Limits }>, "limits" | "slide_limits"> {
  const [angle, distance] = (["angle", "distance"] as const).map((way): Limits | undefined => {
    const [min, max] = ENDS[way].map((field) => choice[field].trim());
    if (!waysOf(choice.kind).includes(way) || (!min && !max)) return undefined;
    return { ...(min && { min: toSize(min) }), ...(max && { max: toSize(max) }) };
  });
  return { ...(angle && { limits: angle }), ...(distance && { slide_limits: distance }) };
}

/** The ways in which the joint in the file has limits that this kind can't have. */
export const losesLimits = ({ before, kind }: Pick<Draft, "before" | "kind">) =>
  before !== undefined &&
  (["angle", "distance"] as const).some(
    (way) => limitsIn(before)[way] && !waysOf(kind).includes(way),
  );

/**
 * Whether it sits just as in the file. Then its places stay as they are, so 0 stays where it was,
 * also for a joint that leaves its parts where they are.
 */
export const isSettled = (draft: Choice & Pick<Draft, "before" | "start">) =>
  draft.before !== undefined &&
  draft.kind === draft.start.kind &&
  isSame(placeIn(draft), placeIn(draft.start));

const typedOf = ({ x, y, offset, turn }: Choice): Pick<UcsPlace, "turn" | "offset"> => ({
  turn: toSize(turn),
  offset: [toSize(x), toSize(y), toSize(offset)],
});

const placeOf = ({ at, z, x }: Side, more: Partial<UcsPlace>): UcsPlace | undefined =>
  at &&
  tidyPlace<UcsPlace>({
    at: { kind: at.at ?? "point", on: at.on },
    z: z?.on,
    x: x?.on,
    ...more,
  });

/**
 * The joint, or nothing while something has to be picked. For parts that stay, the second place only
 * has what it is measured from, until the engine says the rest.
 */
export function jointOf(
  draft: Choice & Pick<Draft, "before" | "start">,
  id: string,
  name: string,
): Joint | undefined {
  if (isRelated(draft.kind)) return relationshipOf(draft, id, name);
  const { kind, sides, stays, flip, plain, before, reverse } = draft;
  const [one, two] = sides;
  if (!one || !two) return undefined;
  const more = {
    id,
    name: before?.name ?? name,
    ...(before?.note !== undefined && { note: before.note }),
    parts: [one.part, two.part] satisfies Joint["parts"],
  };
  const limits = limitsOf(draft);
  const settled = isSettled(draft) ? placesIn(before) : undefined;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The kind is what it was.
  if (settled) return { ...more, kind, places: settled, ...limits };
  if (plain && !one.at)
    return kind === "revolute" ? { ...more, kind, ...plain, ...limits } : undefined;
  const first = placeOf(one, { ...typedOf(draft), reverse });
  const second = placeOf(two, { reverse: !stays && flip });
  if (!first || (!second && !stays)) return undefined;
  const places: JointPlaces = second ? [first, second] : [first];
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Every kind has its own limits.
  return { ...more, kind, places, ...limits };
}

/**
 * Whether the second place has formulas. For parts that stay, the engine measures that place again,
 * which leaves plain numbers.
 */
export const losesFormulas = ({ before }: Pick<Draft, "before">) => {
  const { turn, offset } = placesIn(before)?.[1] ?? {};
  return [turn, ...(offset ?? [])].some((size) => typeof size === "string");
};

export const isChanged = ({ start, to, ...draft }: Draft) =>
  to !== undefined || !isSame(contentOf(draft), contentOf(start));

/** Whether it still sits on what it sat on when it was opened. */
export const isOnSame = ({ sides, start }: Draft) => isSame(sides.map(bare), start.sides.map(bare));

const bare = (side: Side | undefined) =>
  side && [
    side.part,
    ...[side.at, side.z, side.x, side.other].map((pick) => pick && [pick.at, pick.on]),
  ];

/** Whether 0 moves to where the parts are now, and limits that stay the same end up elsewhere. */
export const movesLimits = (draft: Draft) =>
  draft.before !== undefined &&
  draft.stays &&
  !isOnSame(draft) &&
  Object.keys(limitsOf(draft)).length > 0;

/** Where it sits, without what doesn't make a difference in the file. */
function placeIn({ sides, stays, flip, x, y, offset, turn, reverse, plain }: Choice) {
  const typed = [x, y, offset, turn].map((each) => each.trim());
  return [...sides.map(bare), stays, !stays && flip, ...typed, reverse, plain];
}

/** All that makes a difference in the file. */
function contentOf(choice: Choice) {
  const { kind, sides, isNearest, flip, offset, angle } = choice;
  if (!isRelated(kind)) return [kind, ...placeIn(choice), limitsOf(choice)];
  const way = canFlip(choice) && (isNearest ? "nearest" : flip);
  const typed = [hasOffset(choice) && offset.trim(), kind === "angle" && angle.trim()];
  return [kind, ...sides.map(bare), way, ...typed];
}

// Picking

/** A flat face of a part. Two of those go against each other by themselves. */
const isFlatFace = (side: Side | undefined) =>
  side?.at !== undefined &&
  side.z?.as === "flat" &&
  side.z.on === side.at.on &&
  !/\/(?:plane|ucs)$/.test(side.z.on);

export const areFacing = ({ sides }: Choice) => sides.every(isFlatFace);

/** What a click gives a joint, or why it can't sit there. */
export function sideFrom(pick: Taken): Side | string {
  const { part } = pick;
  if (part === undefined) return "That isn't in a part. Pick something on one of the parts.";
  const at = spotIn(pick);
  if (!at) return "An axis has no place of its own. Pick a face, an edge or a point on the part.";
  const z = directionOf(pick);
  return { part, at: { ...at, part }, ...(z && { z: { ...z, part } }) };
}

/**
 * What is chosen after a click. A part that is in it already gets another place, whatever the click
 * was for, as a joint is never between a part and itself.
 */
export function withPick(draft: Draft, pick: Taken): Partial<Draft> | string {
  if (isRelated(draft.kind)) return withRelatedPick(draft, pick);
  const { sides, slot, plain } = draft;
  const [one, two] = sides;
  if (slot === 2 && one && pick.part === one.part) {
    const way = directionOf(pick);
    if (!way) return "Pick something with a direction, such as an edge of the slot.";
    const next: Side = { ...one, x: { ...way, part: one.part } };
    return { sides: [next, two], slot: two?.at || draft.stays ? 2 : 1 };
  }
  const side = sideFrom(pick);
  if (typeof side === "string") return side;
  if (slot === 2 && !two?.at) return put(draft, 1, side);
  if (slot === 2) return "Pick an edge or a face on the first part for this.";
  const there = sides.findIndex((each) => each?.part === side.part);
  // The line of a hinge in numbers isn't on a part, so any click starts with a new one.
  const index = plain && !one?.at ? 0 : there < 0 ? slot : there;
  return put(draft, index === 0 ? 0 : 1, side);
}

/**
 * Whether a new joint is flipped with other places. Two flat faces turn it over by themselves, and
 * what was flipped by hand stays on top of that.
 */
export const flipFor = (draft: Draft, sides: Choice["sides"]) =>
  draft.id === undefined && areFacing(draft) !== areFacing({ ...draft, sides })
    ? !draft.flip
    : draft.flip;

function put(draft: Draft, index: 0 | 1, side: Side): Partial<Draft> {
  const { sides, kind } = draft;
  const [one, two] = sides;
  const other = index === 0 ? two : one;
  // A slot goes where it went, as long as it is on the same part.
  const x = index === 0 && one?.part === side.part ? one.x : undefined;
  const next: Side = { ...side, ...(x && { x }) };
  // Clicking the other part first swaps them.
  const rest = other?.part === side.part ? undefined : other;
  const chosen: Choice["sides"] = index === 0 ? [next, rest] : [rest, next];
  // The panel doesn't show that the old place was turned over, so a new one starts without it.
  const reverse = index === 0 ? false : draft.reverse;
  const isDone = chosen.every((each) => each?.at);
  return {
    sides: chosen,
    plain: undefined,
    reverse,
    flip: flipFor(draft, chosen),
    slot: !chosen[0]?.at ? 0 : !isDone ? 1 : kind === "pin-slot" && !chosen[0].x ? 2 : index,
  };
}
