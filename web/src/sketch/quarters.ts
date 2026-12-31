import { Vector3 } from "three";

import { saidWay, wordsFor } from "@/model/fits";
import type { Position } from "@/format";
import type { OutsideShape } from "@/server/messages";

import type { Plane } from "./plane";

/*
 * Circles and ellipses that a sketch sees at a slant. Such a one is an ellipse there, and a conic of a
 * sketch is less than half of one. So it comes in as four, which meet where the ellipse is widest and
 * narrowest. The name of one is that of the edge, and which way from the middle it is, by the axes of the
 * document: `peg/o1 & peg/top[quarter x and z]`. `quarters.py` in the engine does the same, and
 * `quarters.python.test.ts` compares them.
 */

/** Of a conic that is a quarter of an ellipse, from one axis to the other. */
const RHO = Math.SQRT2 - 1;
/** The same numbers as in the engine, as the page has these edges exactly. */
const LEVEL = 1e-6;
const LOOKS_ROUND = 1e-8;
const NARROWEST = 1e-4;
/** How much better than any other way round the names have to fit. As in `told.py`. */
const NEARER = 0.25;
const WITHIN = 0.5;

/** What `wholeAlong` says to a whole circle or ellipse that this is for. */
export const TILTED =
  "Seen from this sketch, that circle or ellipse is tilted, so it has to come in as four conics.";
const STANDS_UP = "That stands straight up from this sketch, so nothing of it is round.";

/** A whole circle or ellipse: its center, and from there to it, two ways that are square to each other. */
export interface Ring {
  center: Vector3;
  long: Vector3;
  short: Vector3;
  isCircle: boolean;
}

export interface Quarter {
  /** From the middle to it, in the document, with a length of 1. */
  toward: Vector3;
  seen: OutsideShape;
}

const QUARTER = /^(.+)\[quarter (-?[xyz](?: and -?[xyz])*)\]$/;

/** What this says about a quarter of a tilted circle, or nothing if it isn't the name of one. */
export function readQuarter(name: string): { edge: string; toward: string } | undefined {
  const [, edge, toward] = QUARTER.exec(name) ?? [];
  const axes = toward?.match(/[xyz]/g);
  return edge && toward && axes?.length === new Set(axes).size ? { edge, toward } : undefined;
}

const turned = ([x, y]: Position): Position => [-y, x];
const times = ([x, y]: Position, by: number): Position => [x * by, y * by];
const plus = (...all: Position[]): Position =>
  all.reduce(([a, b], [x, y]): Position => [a + x, b + y], [0, 0]);

/** The ellipse that it looks like: its center, and from there to where it is farthest and nearest. */
function seenRing(plane: Plane, { center, long: one, short: other, isCircle }: Ring) {
  const flat = (way: Vector3): Position => [way.dot(plane.x), way.dot(plane.y)];
  const at = flat(center.clone().sub(plane.at));
  if (isCircle) {
    // It looks as wide as it is along the line where the two planes meet.
    const out = one.clone().cross(other).normalize();
    const across = flat(plane.out.clone().cross(out));
    const lean = Math.hypot(...across);
    const radius = one.length();
    const narrow = Math.abs(out.dot(plane.out));
    const way = lean ? times(across, 1 / lean) : ([1, 0] satisfies Position);
    const isFlat = lean <= LEVEL;
    return { at, long: times(way, radius), short: times(turned(way), radius * narrow), isFlat };
  }
  const [a, b] = [flat(one), flat(other)];
  const turn =
    Math.atan2(2 * (a[0] * b[0] + a[1] * b[1]), a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2) / 2;
  const long = plus(times(a, Math.cos(turn)), times(b, Math.sin(turn)));
  const short = plus(times(b, Math.cos(turn)), times(a, -Math.sin(turn)));
  const [most, least] = [Math.hypot(...long), Math.hypot(...short)];
  const isFlat = most - least <= LOOKS_ROUND * most;
  return { at, long, short: times(turned(long), least / most), isFlat };
}

/** All of it as a sketch on this plane has it: a circle, a line, or why it is neither of them. */
export function wholeRing(plane: Plane, ring: Ring): OutsideShape | string {
  const { at, long, short, isFlat } = seenRing(plane, ring);
  const [most, least] = [Math.hypot(...long), Math.hypot(...short)];
  if (least <= LEVEL * most) return { points: [plus(at, times(long, -1)), plus(at, long)] };
  if (least <= NARROWEST) return STANDS_UP;
  return isFlat ? { points: [at], radius: (most + least) / 2 } : TILTED;
}

/** The four of a tilted one, going round. */
export function quartersOf(plane: Plane, ring: Ring): Quarter[] {
  const { at, long, short } = seenRing(plane, ring);
  const ends = [long, short, times(long, -1), times(short, -1), long];
  return ends.slice(1).map((end, index) => {
    const start = ends[index]!;
    const [x, y] = plus(times(start, 1 / Math.hypot(...start)), times(end, 1 / Math.hypot(...end)));
    const toward = plane.x.clone().multiplyScalar(x).addScaledVector(plane.y, y).normalize();
    const seen: OutsideShape = {
      points: [plus(at, start), plus(at, start, end), plus(at, end)],
      rho: RHO,
    };
    return { toward, seen };
  });
}

export const quarterNames = (plane: Plane, ring: Ring, edge: string) =>
  quartersOf(plane, ring).map(({ toward }) => `${edge}[quarter ${wordsFor(toward.toArray())}]`);

const fitOf = (words: string, { toward }: Quarter) => new Vector3(...saidWay(words)).dot(toward);

/** All ways to pick this many of these, in every order. */
const picks = (from: number[], count: number): number[][] =>
  count
    ? from.flatMap((first) =>
        picks(
          from.filter((each) => each !== first),
          count - 1,
        ).map((rest) => [first, ...rest]),
      )
    : [[]];

/**
 * The ones that names of one circle say, or nothing if others could be meant as well. The names decide
 * together: one can be about halfway between two while the others leave no doubt. No two get the same.
 */
export function whichQuarters(quarters: Quarter[], towards: string[]): (Quarter | undefined)[] {
  const fit = towards.map((words) => quarters.map((quarter) => fitOf(words, quarter)));
  const best = fit.map((sizes) => Math.max(...sizes));
  const found = towards.map(() => -1);
  // The one that fits best comes first, or else the one that was there first.
  const order = [...best.keys()].toSorted(
    (a, b) => Number(best[b]!.toFixed(9)) - Number(best[a]!.toFixed(9)),
  );
  for (const at of order) {
    // Right between two, it is the one that no other has.
    const free = fit[at]!.findIndex((size, way) => best[at]! - size < 1e-9 && !found.includes(way));
    if (best[at]! > WITHIN) found[at] = free;
  }
  const those = found.flatMap((way, at) => (way < 0 ? [] : [{ sizes: fit[at]!, way }]));
  const isClear = picks([...quarters.keys()], those.length).every((other) => {
    const better = those.flatMap(({ sizes, way }, at) =>
      way === other[at] ? [] : [sizes[way]! - sizes[other[at]!]!],
    );
    return !better.length || better.reduce((a, b) => a + b, 0) > NEARER * better.length;
  });
  return found.map((way) => (isClear ? quarters[way] : undefined));
}

/**
 * Which of these names each of the old ones gets, so that as a whole they stay as near as can be to where
 * they were. No two get the same one.
 */
export function pairQuarters(old: string[], quarters: { name: string; quarter: Quarter }[]) {
  const [first, ...others] = old;
  if (first === undefined) return { names: [] as string[], fit: 0 };
  const { toward = "x" } = readQuarter(first) ?? {};
  let best: { names: string[]; fit: number } | undefined;
  for (const each of quarters) {
    const rest = pairQuarters(
      others,
      quarters.filter((other) => other !== each),
    );
    const fit = fitOf(toward, each.quarter) + rest.fit;
    if (!best || fit > best.fit) best = { names: [each.name, ...rest.names], fit };
  }
  return best ?? { names: [] as string[], fit: 0 };
}
