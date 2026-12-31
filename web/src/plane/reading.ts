import type { PointRef, Size } from "@/format";
import { isSame } from "@/isSame";
import { type Marker, type Placing, tidyPlace, toSize } from "@/state/edits";

import type { Base, Draft, Kind, Taken, Typed } from "./state";

/*
 * What was clicked, read as a place in the file, and the other way around. Two flat faces mean the
 * plane halfway between them, for example. Nothing here looks at the parts.
 */

/** The ways a place can be given. Those of `Place` in the schema, where a point alone has no name. */
export type Way =
  | "lean"
  | "touching"
  | "middle"
  | "square"
  | "through"
  | "along"
  | "meeting"
  | "measured"
  | "spot"
  | "ucs";

type Role = "flat" | "line" | "straight" | "round" | "spot";

/** What each way needs, in the order of the file. The first that fits is taken. */
const WAYS: Record<Exclude<Kind, "ucs">, [Way, Role[]][]> = {
  plane: [
    ["lean", ["flat"]],
    ["lean", ["line"]],
    ["touching", ["round"]],
    ["middle", ["flat", "flat"]],
    ["square", ["straight", "spot"]],
    ["through", ["spot", "spot", "spot"]],
  ],
  axis: [
    ["along", ["straight"]],
    ["through", ["spot", "spot"]],
    ["square", ["flat", "spot"]],
    ["meeting", ["flat", "flat"]],
  ],
  point: [
    ["spot", ["spot"]],
    ["measured", ["flat"]],
    ["meeting", ["straight", "flat"]],
    ["meeting", ["straight", "straight"]],
  ],
};

/** Anything that isn't flat or a point has a direction, so it can be just that. */
const canBe = ({ as }: Base, role: Role) =>
  as === role || (role === "straight" && (as === "line" || as === "round"));

/** The picks in the order that these roles are in, or nothing if one of them has no role. */
function fill(picks: Base[], roles: Role[]): (Base | undefined)[] | undefined {
  const [role, ...others] = roles;
  if (!role) return picks.length ? undefined : [];
  for (const [index, pick] of picks.entries()) {
    const rest = canBe(pick, role) && fill(picks.toSpliced(index, 1), others);
    if (rest) return [pick, ...rest];
  }
  // One can still be missing.
  const rest = roles.length > picks.length ? fill(picks, others) : undefined;
  return rest && [undefined, ...rest];
}

/** Everything that was picked, taken in each way that it can be. The likeliest comes first. */
const waysToTake = (picks: Taken[]): Base[][] =>
  picks.reduce<Base[][]>(
    (lists, { or = [], isGone: _isGone, ...pick }) =>
      lists.flatMap((list) => [pick, ...or].map((each) => [...list, each])),
    [[]],
  );

export interface Reading {
  /** Nothing while more has to be picked. */
  way?: Way;
  /** In the order of the file. */
  bases: Base[];
}

const isWhole = (bases: (Base | undefined)[]): bases is Base[] => bases.every(Boolean);

/** The middle of something round, which is on the line that it stands for. */
export const centerOf = ({ or = [] }: Taken) => or.find(({ at }) => at === "center");

/** What the picks mean together, or nothing if they don't go together. */
export function read(kind: Kind, picks: Draft["picks"]): Reading | undefined {
  if (kind === "ucs") {
    const [place, z, x] = picks;
    const at = spotIn(place);
    const isWrong = [z, x].some((pick) => pick && !directionOf(pick)) || (place && !at);
    return isWrong ? undefined : { way: at && "ucs", bases: at ? [at] : [] };
  }
  const there = picks.filter((pick) => pick !== undefined);
  const [first, second] = there;
  // The end of a hole says it all: square to the hole, at its center.
  const center = kind === "plane" && first?.as === "straight" && !second && centerOf(first);
  if (first && center) return { way: "square", bases: [first, center] };
  let partly: Reading | undefined;
  for (const bases of waysToTake(there)) {
    for (const [way, roles] of WAYS[kind]) {
      const found = bases.length <= roles.length ? fill(bases, roles) : undefined;
      if (found && isWhole(found)) return { way, bases: found };
      if (found) partly ??= { bases };
    }
  }
  return partly;
}

/** The point that something gives, if it has one. */
export const spotIn = (pick: Taken | undefined): Base | undefined =>
  pick && [pick, ...(pick.or ?? [])].find(({ as }) => as === "spot");

/** The direction that something gives, if it has one. */
export const directionOf = (pick: Taken | undefined): Base | undefined =>
  pick && [pick, ...(pick.or ?? [])].find(({ as }) => as !== "spot");

const isIt = (pick: Taken | undefined, { on, at, as }: Base) =>
  pick?.on === on && (pick.at === at || pick.as !== as);

/**
 * What is picked after a click. It goes with the rest if it can, and else in the place of the last one
 * or of all of them. A click on something that is picked already takes it out.
 */
export function pickNext(
  { kind, picks, slot }: Pick<Draft, "kind" | "picks" | "slot">,
  pick: Taken,
  isLost: (pick: Taken) => boolean,
): { picks: Draft["picks"]; slot: number } {
  if (kind === "ucs") return pickForUcs(picks, slot, pick);
  const lost = picks.findIndex((each) => each && isLost(each));
  if (lost >= 0) {
    const mended = picks.with(lost, pick);
    if (read(kind, mended)) return { picks: mended, slot };
  }
  if (picks.some((each) => isIt(each, pick)))
    return { picks: picks.filter((each) => !isIt(each, pick)), slot };
  const found = [[...picks, pick], [...picks.slice(0, -1), pick], [pick]].find((list) =>
    read(kind, list),
  );
  return { picks: found ?? picks, slot };
}

function pickForUcs(picks: Draft["picks"], slot: number, pick: Taken) {
  const [place, z, x] = picks;
  // An axis has no place of its own, so it can only be a direction.
  if (slot === 0 && !spotIn(pick)) return { picks: [place, pick, x], slot };
  // Only a place can be without a direction, whatever the next click was for.
  if (slot === 0 || !directionOf(pick)) {
    const wasFromPlace = !z || z.on === place?.on;
    const next = wasFromPlace ? (directionOf(pick) ? pick : undefined) : z;
    return { picks: [pick, next, x], slot: slot || 1 };
  }
  if (isIt(picks[slot], pick) && !(slot === 1 && z?.on === place?.on))
    return { picks: picks.with(slot, undefined), slot };
  return slot === 1 ? { picks: [place, pick, x], slot: 2 } : { picks: [place, z, pick], slot };
}

// To the file

const refOf = ({ at = "point", on }: Base): PointRef => ({ kind: at, on });

/** What goes in the file, or nothing while something has to be picked. */
export function placingOf(draft: Draft): Placing | undefined {
  const { kind, picks, reverse } = draft;
  const { way, bases } = read(kind, picks) ?? { bases: [] };
  const [a, b, c] = bases;
  if (!way || !a) return undefined;
  const at: [Size, Size] = [toSize(draft.x), toSize(draft.y)];
  const offset = toSize(draft.offset);
  const placed = (): Placing | undefined => {
    if (kind === "ucs") {
      const [z, x] = [directionOf(picks[1])?.on, directionOf(picks[2])?.on];
      const turn = toSize(draft.turn);
      return { kind, place: { at: refOf(a), z, x, reverse, turn, offset: [...at, offset] } };
    }
    if (kind === "axis") {
      if (way === "along") return { kind, place: { kind: way, on: a.on, reverse } };
      if (!b) return undefined;
      if (way === "through")
        return { kind, place: { kind: way, through: [refOf(a), refOf(b)], reverse } };
      return way === "square"
        ? { kind, place: { kind: way, on: a.on, through: refOf(b), reverse } }
        : { kind, place: { kind: "meeting", between: [a.on, b.on], reverse } };
    }
    if (kind === "point") {
      if (way === "spot") return { kind, place: refOf(a) };
      if (way === "measured") return { kind, place: { kind: way, on: a.on, at, offset } };
      return b && { kind, place: { kind: "meeting", on: a.on, through: b.on } };
    }
    if (way === "lean") {
      const [toward_x, toward_y] = [toSize(draft.towardX), toSize(draft.towardY)];
      const { on, face } = a;
      return { kind, place: { kind: way, on, face, at, offset, toward_x, toward_y } };
    }
    if (way === "touching")
      return { kind, place: { kind: way, on: a.on, angle: toSize(draft.angle) } };
    if (!b) return undefined;
    if (way === "middle") return { kind, place: { kind: way, between: [a.on, b.on] } };
    if (way === "square") return { kind, place: { kind: way, on: a.on, through: refOf(b) } };
    return c && { kind, place: { kind: "through", through: [refOf(a), refOf(b), refOf(c)] } };
  };
  const placing = placed();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only what is 0 was left out.
  return placing && ({ kind, place: tidyPlace<Placing["place"]>(placing.place) } as Placing);
}

// From the file

export const EMPTY: Typed & { reverse: boolean } = {
  towardX: "0",
  towardY: "0",
  x: "0",
  y: "0",
  offset: "0",
  angle: "0",
  turn: "0",
  reverse: false,
};

/** What the fields show for a place that is in the file. */
export function typedIn(place: Marker["place"]): Typed & { reverse: boolean } {
  const at = "at" in place && Array.isArray(place.at) ? place.at : undefined;
  const offset = "offset" in place ? place.offset : undefined;
  // A UCS moves in three directions, and the others go along something first and then out from it.
  const [x, y] = Array.isArray(offset) ? offset : (at ?? [0, 0]);
  return {
    towardX: String(("toward_x" in place && place.toward_x) || 0),
    towardY: String(("toward_y" in place && place.toward_y) || 0),
    x: String(x),
    y: String(y),
    offset: String((Array.isArray(offset) ? offset[2] : offset) ?? 0),
    angle: String(("angle" in place && place.angle) || 0),
    turn: String(("turn" in place && place.turn) || 0),
    reverse: "reverse" in place && place.reverse === true,
  };
}

/** Whether a name is of a sketch line or an edge, such as row/l1. */
type IsLine = (on: string) => boolean;

const spot = (field: string, { kind: at, on }: PointRef) => ({
  field,
  pick: { as: "spot", at, on } satisfies Taken,
});
const other = (field: string, as: Role, on: string) => ({ field, pick: { as, on } });

/** What a place in the file is measured from, each with the field that names it. */
export function picksIn(
  kind: Kind,
  place: Marker["place"],
  isLine: IsLine,
): { field: string; pick: Taken }[] {
  const direction = (field: string, on: string) => {
    const isFlat = /^(?:XY|XZ|YZ)$|\/(?:plane|ucs)$/.test(on);
    const isStraight = /^[XYZ]$|\/axis$/.test(on) || isLine(on);
    return other(field, isFlat || !isStraight ? "flat" : "straight", on);
  };
  if (!("kind" in place)) {
    const { at, z, x } = place;
    return [
      spot("at", at),
      ...(z === undefined ? [] : [direction("z", z)]),
      ...(x === undefined ? [] : [direction("x", x)]),
    ];
  }
  switch (place.kind) {
    case "lean": {
      const { on, face } = place;
      const as = face !== undefined || isLine(on) ? "line" : "flat";
      return [{ field: "", pick: { as, on, ...(face !== undefined && { face }) } }];
    }
    case "touching":
      return [other("", "round", place.on)];
    case "along":
      return [other("", "straight", place.on)];
    case "measured":
      return [other("", "flat", place.on)];
    case "middle":
      // Halfway along an edge, unless it is halfway between two flat things.
      if (!("between" in place)) return [spot("", place)];
      return place.between.map((on, index) => other(`between/item ${index + 1}`, "flat", on));
    case "through":
      return place.through.map((ref, index) => spot(`through/item ${index + 1}`, ref));
    case "square": {
      const { on, through } = place;
      if (kind === "plane" && through.kind === "center" && through.on === on) {
        const { pick } = spot("", through);
        return [{ field: "", pick: { as: "straight", on, or: [pick] } }];
      }
      return [other("on", kind === "axis" ? "flat" : "straight", on), spot("through", through)];
    }
    case "meeting":
      if ("between" in place)
        return place.between.map((on, index) => other(`between/item ${index + 1}`, "flat", on));
      return [other("on", "straight", place.on), direction("through", place.through)];
    default:
      return [spot("", place)];
  }
}

/** Whether two lists of picks mean the same, whatever has been typed. */
export function isSamePicks(kind: Kind, a: Draft["picks"], b: Draft["picks"]) {
  const bare = (picks: Draft["picks"]) =>
    placingOf({ ...EMPTY, kind, picks, slot: 0, documentId: "", isTouched: false }) ??
    picks.filter(Boolean).length;
  return isSame(bare(a), bare(b));
}
