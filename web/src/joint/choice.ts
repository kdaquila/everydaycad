import type { Joint, JointPlace, JointPlaces, Limits, RelationshipSide } from "@/format";
import { isSame } from "@/isSame";
import { directionOf, picksIn, spotIn, typedIn } from "@/plane/reading";
import { middleOf, ORIGIN_AXES } from "@/plane/bases";
import type { Base, Taken } from "@/plane/state";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { tidyPlace, toSize } from "@/state/edits";

import {
  FREE,
  type Free,
  freeIn,
  isAllFree,
  movesInWords,
  wayRound,
  type NamedKind,
  named,
  needsX,
  type SeatedKind,
  type Turns,
} from "./freeing";
import {
  canFlip,
  hasOffset,
  heldBy,
  isRelated,
  isRelationship,
  isRound,
  ON_FACE,
  relatedChoice,
  RELATIONSHIPS,
  relationshipOf,
  withRelatedPick,
} from "./relating";
import type { Choice, Draft, Kind, Side, Way, Warning } from "./state";

/* What is chosen in the panel, read from a joint in the file and written to it again. */

export const FRESH: Choice = {
  kind: "rigid",
  ...FREE.rigid,
  onFace: false,
  sides: [undefined, undefined],
  stays: false,
  flip: false,
  isHalf: false,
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

/** What each kind is called, and what it is like. */
export const KINDS: Record<Kind, { name: string; like?: string }> = {
  rigid: { name: "Rigid" },
  revolute: { name: "Revolute", like: "as a hinge does" },
  slider: { name: "Slider", like: "as a drawer does" },
  cylindrical: { name: "Cylindrical", like: "as a rod in a sleeve does" },
  "pin-slot": { name: "Pin-slot", like: "as a pin in a slot does. The first part has the slot" },
  planar: { name: "Planar", like: "as a book on a table does" },
  ball: { name: "Ball", like: "around one point" },
  custom: { name: "Custom" },
  ...RELATIONSHIPS,
};

/** What goes on a face, by its name: an edge, an axis or a line of a sketch. */
const isEdgeName = ({ on = "" }: RelationshipSide) => on.includes(" & ") || on.endsWith("/axis");

/** What the list calls a joint. It goes by the file, as nothing needs to be built for that. */
export function nameOfKind(joint: Joint) {
  if (isRelationship(joint) && (joint.kind === "align" || joint.kind === "center")) {
    const [one, two] = joint.sides;
    if (!one.at && !two.at && isEdgeName(one) !== isEdgeName(two)) return ON_FACE.name;
  }
  return KINDS[joint.kind].name;
}

/** What the chosen kind does. The lines in the view have the colors that it names. */
export function saysOf(choice: Choice) {
  const { kind, onFace } = choice;
  if (onFace) return ON_FACE.says;
  if (isRelated(kind)) return RELATIONSHIPS[kind].says;
  const { like } = KINDS[kind];
  const text = movesInWords(choice);
  return like ? `${text.slice(0, -1)}${kind === "ball" ? "" : ","} ${like}.` : text;
}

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
export const hasTurn = (choice: Choice) =>
  !choice.turns || needsX(choice) || choice.turn.trim() !== "0";

// What is free

/** What the switches show. An angle or a tangent has none, and neither does an edge on a face. */
export const switchesOf = (choice: Choice): Free | undefined =>
  isRelated(choice.kind) ? heldBy(choice) : { slides: choice.slides, turns: choice.turns };

/** The kind that goes with what is free. */
export const kindFor = (free: Free): SeatedKind => named(free)?.kind ?? "custom";

export const isNamed = (kind: Kind): kind is NamedKind => kind in FREE;

/** Everything can move, so there is nothing for a joint to do. */
export const holdsNothing = (choice: Choice) => !isRelated(choice.kind) && isAllFree(choice);

/** With other things free. An align or a center becomes a joint that sits on the same things. */
export function withFree(draft: Draft, free: Free): Partial<Draft> {
  const isSpecial = isRelated(draft.kind);
  const { sides, slot } = isSpecial ? asPlaces(draft) : draft;
  const [one, two] = sides;
  // Which way the red line goes was only picked for what goes by that.
  const isXOver = one?.x && !isSpecial && needsX(draft) && !needsX(free);
  const own = isXOver ? { ...one, x: undefined } : one;
  const isXNext = needsX(free) && own?.at && !own.x && two?.at;
  const { slides, turns } = free;
  return {
    kind: kindFor(free),
    slides,
    turns,
    onFace: false,
    // An align holds the same way round as a joint does, and as far off, if it holds that at all.
    ...(isOtherLine(isSpecial ? (heldBy(draft)?.turns ?? "free") : draft.turns, turns) && NEAREST),
    ...(draft.kind === "tangent" && { offset: "0" }),
    sides: [own, two],
    slot: isXNext ? "x" : slot === "x" && !needsX(free) ? 0 : slot,
  };
}

/** Whether which way round it was says nothing any more. Held and around z, that is the same. */
const isOtherLine = (before: Turns, now: Turns) =>
  now !== before && now !== "free" && [before, now].some((turns) => turns && turns !== "z");

const rank = (side: Side | undefined) =>
  !side?.at || side.at.as === "spot" ? 2 : side.other || side.at.as === "flat" ? 0 : 1;

/** What an align or another special kind was picked on, as the places of a joint. */
function asPlaces({ sides, slot }: Draft): Pick<Draft, "sides" | "slot"> {
  // The directions are those of the first place, so what has the least of them comes last.
  const [one, two] = sides.map((side) => side && asPlace(side));
  const isSwapped = one?.at && two?.at && rank(sides[1]) < rank(sides[0]);
  const next: Choice["sides"] = isSwapped ? [two, one] : [one, two];
  const empty = next.findIndex((side) => !side?.at);
  return { sides: next, slot: empty === 0 ? 0 : empty === 1 ? 1 : slot === 1 ? 1 : 0 };
}

function asPlace({ part, at, other }: Side): Side {
  if (!at || at.as === "spot") return { part, at };
  const { on, as, isGone } = at;
  const more = { part, ...(isGone && { isGone }) };
  if (other) return { part, at: { as: "spot", at: "center", on, ...more }, other };
  // An axis of a part has no place of its own.
  if (on.endsWith("/axis")) return { part };
  const spot: Base =
    on in ORIGIN_AXES || on in ORIGIN_PLANES || /\/(?:plane|ucs)$/.test(on)
      ? { as: "spot", at: "point", on: on.includes("/") ? on : "origin" }
      : as === "flat"
        ? { as: "spot", at: "center", on }
        : middleOf(on);
  return { part, at: { ...spot, ...more }, z: at };
}

// From the file

/** Whether a field of a place is one of these, or in one. */
export const isAmong = (lost: string[], field: string) =>
  lost.some((name) => !name || `${name}/`.startsWith(`${field}/`));

/** What a place is measured from, as if it had been clicked. */
function sideOf(
  part: string,
  { between, ...place }: JointPlace,
  isLine: (on: string) => boolean,
  lost: string[] = [],
): Side {
  const [one = "", two] = between ?? [];
  const at = place.at ?? { kind: "center", on: one };
  const halfway =
    two === undefined ? [] : [{ field: "other", pick: { as: "flat", on: two } as const }];
  const picks = [...picksIn("ucs", { ...place, at }, isLine), ...halfway].map(
    ({ field, pick }): [string, Taken] => {
      const isGone = isAmong(lost, field);
      return [field, { ...pick, part, ...(isGone && { isGone }) }];
    },
  );
  return { part, ...Object.fromEntries(picks) };
}

/** What a joint in the file says about where it stops. */
const limitsIn = (joint: Joint): Partial<Record<Way, Limits>> =>
  isRelationship(joint) || joint.kind === "custom"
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
    const free = freeIn(joint);
    return {
      ...FRESH,
      kind,
      ...free,
      sides,
      isNearest: false,
      stays: true,
      plain: { at, direction },
      ...endsIn(joint),
    };
  }
  const [own, another] = places;
  const other = another && tidyPlace(another);
  const free = freeIn(joint);
  const { x, y, offset, turn, reverse } = typedIn({ at: NOWHERE, ...own });
  const round = [false, true].flatMap((flip) => [false, true].map((isHalf) => ({ flip, isHalf })));
  const way = round.find(
    ({ flip, isHalf }) => other && isSame(other, wayRound(bareOf(other), free.turns, flip, isHalf)),
  );
  // Only parts that stay need more than something to be on.
  const stays = !way;
  const isPicked = other && !(stays && other.at?.on === "origin");
  return {
    ...FRESH,
    kind,
    ...free,
    sides: [
      sideOf(first, own, isLine, lost[0]),
      isPicked ? sideOf(second, other, isLine, lost[1]) : { part: second },
    ],
    stays,
    ...way,
    isNearest: false,
    x,
    y,
    offset,
    turn,
    reverse,
    ...endsIn(joint),
  };
}

const NOWHERE = { kind: "point", on: "origin" } as const;
/** Only what a place is on. */
const bareOf = ({ reverse: _r, turn: _t, offset: _o, ...place }: JointPlace): JointPlace => place;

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
  isSame(waysIn(draft), waysIn(draft.start)) &&
  isSame(placeIn(draft), placeIn(draft.start));

const waysIn = ({ kind, slides, turns }: Choice) => [kind, slides, turns];

const typedOf = ({ x, y, offset, turn }: Choice): Pick<JointPlace, "turn" | "offset"> => ({
  turn: toSize(turn),
  offset: [toSize(x), toSize(y), toSize(offset)],
});

const placeOf = ({ at, z, x, other }: Side, more: Partial<JointPlace> = {}) =>
  at &&
  tidyPlace<JointPlace>({
    ...(other ? { between: [at.on, other.on] } : { at: { kind: at.at ?? "point", on: at.on } }),
    z: z?.on,
    x: x?.on,
    ...more,
  });

/** How the file says what is free. */
function waysFor(free: Free) {
  const found = named(free);
  if (!found) {
    const { slides, turns } = free;
    return {
      kind: "custom" as const,
      ...(slides.length && { slides }),
      ...(turns && { turns_around: turns }),
    };
  }
  const { kind, z, x } = found;
  return { kind, ...(z !== "z" && { z_is: z }), ...(x !== "x" && { x_is: x }) };
}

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
  const { sides, stays, flip, isHalf, isNearest, plain, before, reverse, slides, turns } = draft;
  const ways = waysFor({ slides, turns });
  const [one, two] = sides;
  if (!one || !two) return undefined;
  const more = {
    id,
    name: before?.name ?? name,
    ...(before?.description !== undefined && { description: before.description }),
    parts: [one.part, two.part] satisfies Joint["parts"],
  };
  const limits = limitsOf(draft);
  const settled = isSettled(draft) ? placesIn(before) : undefined;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The kind is what it was.
  if (settled) return { ...more, ...ways, places: settled, ...limits } as Joint;
  if (plain && !one.at)
    return ways.kind === "revolute"
      ? { ...more, kind: "revolute", ...plain, ...limits }
      : undefined;
  const first = placeOf(one, { ...typedOf(draft), reverse });
  const bare = placeOf(two);
  // Which way round is nearer comes on top of this, once the engine has said it.
  const second = bare && !stays && !isNearest ? wayRound(bare, turns, flip, isHalf) : bare;
  if (!first || (!second && !stays)) return undefined;
  const places: JointPlaces = second ? [first, second] : [first];
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Every kind has its own fields.
  return { ...more, ...ways, places, ...limits } as Joint;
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
function placeIn(choice: Choice) {
  const { sides, stays, flip, isHalf, isNearest, x, y, offset, turn, reverse, plain } = choice;
  const typed = [x, y, offset, turn].map((each) => each.trim());
  return [
    ...sides.map(bare),
    stays,
    !stays && (isNearest ? "nearest" : [flip, isHalf]),
    ...typed,
    reverse,
    plain,
  ];
}

/** All that makes a difference in the file. */
function contentOf(choice: Choice) {
  const { kind, onFace, sides, isNearest, flip, offset, angle } = choice;
  if (!isRelated(kind)) return [...waysIn(choice), ...placeIn(choice), limitsOf(choice)];
  const way = canFlip(choice) && (isNearest ? "nearest" : flip);
  const typed = [hasOffset(choice) && offset.trim(), kind === "angle" && angle.trim()];
  return [kind, onFace, ...sides.map(bare), way, ...typed];
}

// Picking

const isFlatFace = (pick: Base | undefined): pick is Base =>
  pick?.as === "flat" && !isRound(pick) && !/^(?:XY|XZ|YZ)$|\/(?:plane|ucs)$/.test(pick.on);

/** Whether a place is on a flat face, so that it can also go halfway to another one. */
export const canGoHalfway = (side: Side | undefined) =>
  side?.at !== undefined &&
  !side.other &&
  isFlatFace(side.at.as === "spot" ? side.z : side.at) &&
  (side.at.as !== "spot" || side.z?.on === side.at.on);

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
  if (slot === "x" && one && pick.part === one.part) {
    const way = directionOf(pick);
    if (!way) return "Pick something with a direction, such as an edge of the slot.";
    const next: Side = { ...one, x: { ...way, part: one.part } };
    return { sides: [next, two], slot: two?.at || draft.stays ? "x" : 1 };
  }
  if (slot === 2 || slot === 3) {
    const side = sides[slot === 2 ? 0 : 1];
    if (side?.at && pick.part === side.part) return withOther(draft, slot, side, pick);
  }
  const side = sideFrom(pick);
  if (typeof side === "string") return side;
  if (slot === "x" && !two?.at) return put(draft, 1, side);
  if (slot === "x") return "Pick an edge or a face on the first part for this.";
  const there = sides.findIndex((each) => each?.part === side.part);
  const own = slot === 1 || slot === 2 ? 1 : 0; // The other face of a place is only on its own part.
  // The line of a hinge in numbers isn't on a part, so any click starts with a new one.
  const index = plain && !one?.at ? 0 : there < 0 ? own : there;
  return put(draft, index === 0 ? 0 : 1, side);
}

/** Puts a place halfway between the face that it is on and another one. */
function withOther(draft: Draft, slot: 2 | 3, side: Side, pick: Taken): Partial<Draft> | string {
  const { or: _, ...face } = pick;
  if (!isFlatFace(face)) return "Pick a flat face, as it goes halfway between two of those.";
  if (face.on === side.at?.on) return "That is the same face. Pick the one on the other side.";
  const { z, ...rest } = side;
  // Without a z of its own, it faces the way that the first one of the two does.
  const next: Side = { ...rest, ...(z && z.on !== side.at?.on && { z }), other: face };
  const [one, two] = draft.sides;
  const sides: Choice["sides"] = slot === 2 ? [next, two] : [one, next];
  return { sides, slot: nextSlot(draft, sides, slot === 2 ? 0 : 1), ...NEAREST };
}

/** Another place can make the other way round the nearer one. */
export const NEAREST = { flip: false, isNearest: true };

const nextSlot = (free: Free, [one, two]: Choice["sides"], index: 0 | 1): Draft["slot"] =>
  !one?.at ? 0 : !two?.at ? 1 : needsX(free) && !one.x ? "x" : index;

function put(draft: Draft, index: 0 | 1, side: Side): Partial<Draft> {
  const { sides } = draft;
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
  return {
    sides: chosen,
    plain: undefined,
    reverse,
    ...NEAREST,
    slot: nextSlot(draft, chosen, index),
  };
}

/** On its first face again, and not halfway to another one. */
const alone = (side: Side | undefined): Side | undefined => {
  if (!side?.at) return side;
  const { other: _, ...rest } = side;
  return { z: { as: "flat", on: side.at.on, part: side.part }, ...rest };
};

/** A place without what was picked for this slot. */
export function withoutPlace([one, two]: Choice["sides"], slot: Draft["slot"]): Choice["sides"] {
  if (slot === 0) return [undefined, two];
  if (slot === 1) return [one, undefined];
  if (slot === "x") {
    return [one && { ...one, x: undefined }, two];
  }
  return slot === 2 ? [alone(one), two] : [one, alone(two)];
}

/** What to warn of, for all that was changed since the panel opened. */
export function warningsOf(draft: Draft): Warning[] {
  const now = {
    formulas: isChanged(draft) && !isSettled(draft) && losesFormulas(draft),
    moved: movesLimits(draft),
    limits: losesLimits(draft),
  };
  return (["formulas", "moved", "limits"] as const).filter(
    (each) => now[each] || draft.kept?.includes(each),
  );
}
