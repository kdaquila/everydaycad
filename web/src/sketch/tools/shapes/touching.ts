import type { Position, Sketch } from "@/format";

import { solvedIn } from "../../built";
import { type Aim, itemUnder } from "../editing/editing";
import type { Corner } from "./draft";

/*
 * Circles that touch what is in the sketch, and arcs that go on from it. A line is endless here, and
 * an arc is its whole circle, as they are for a tangent constraint.
 */

/** Something that a circle can touch. */
export type Touchable = { a: Position; b: Position } | { center: Position; radius: number };

interface Round {
  center: Position;
  radius: number;
}

const minus = (a: Position, b: Position): Position => [a[0] - b[0], a[1] - b[1]];
const length = ([x, y]: Position) => Math.hypot(x, y);
const scaled = ([x, y]: Position, by: number): Position => [x * by, y * by];

/** A line, arc or circle as the engine has it now, or nothing for anything else. */
export function touchableIn(sketch: Sketch, id: string): Touchable | undefined {
  const { points, radii } = solvedIn(sketch);
  const shape = sketch.shapes.find((each) => each.id === id);
  if (shape?.kind === "line") {
    const [a, b] = [points.get(shape.start), points.get(shape.end)];
    return a && b && length(minus(a, b)) > 0 ? { a, b } : undefined;
  }
  if (shape?.kind !== "arc" && shape?.kind !== "circle") return undefined;
  const center = points.get(shape.center);
  const start = shape.kind === "arc" ? points.get(shape.start) : undefined;
  const radius =
    shape.kind === "arc" ? start && center && length(minus(start, center)) : radii.get(id);
  return center && radius ? { center, radius } : undefined;
}

/** The line, arc or circle under the mouse. */
export function touchableUnder(sketch: Sketch, aim: Aim) {
  const id = itemUnder(sketch, aim, false)?.id;
  return id !== undefined && touchableIn(sketch, id) ? id : undefined;
}

/** How far a place is from it, below 0 on one of its sides, and the way that gets more. */
function off(at: Position, thing: Touchable): { by: number; way: Position } {
  if ("a" in thing) {
    const along = minus(thing.b, thing.a);
    const way = scaled([-along[1], along[0]], 1 / length(along));
    const there = minus(at, thing.a);
    return { by: way[0] * there[0] + way[1] * there[1], way };
  }
  const out = minus(at, thing.center);
  const far = length(out);
  return { by: far - thing.radius, way: far ? scaled(out, 1 / far) : [1, 0] };
}

/** The nearest place on it. */
export function nearestOn(at: Position, thing: Touchable): Position {
  const { by, way } = off(at, thing);
  return minus(at, scaled(way, by));
}

const CLOSE = 1e-9;
const SAME = 1e-6;
const FARTHEST = 1e6;

/** How far a circle is from touching the things where they were clicked. */
const missedBy = (round: Round, things: Touchable[], clicked: Position[]) =>
  things.reduce((far, thing, index) => {
    const { way } = off(round.center, thing);
    // One that is all around a circle touches it on its far side.
    const isAround =
      "center" in thing && length(minus(round.center, thing.center)) + CLOSE < round.radius;
    const at = isAround
      ? minus(thing.center, scaled(way, thing.radius))
      : nearestOn(round.center, thing);
    return far + length(minus(at, clicked[index]!));
  }, 0);

/** Right on top of a circle or arc isn't touching it, and could move in no way of its own. */
const isOnTop = ({ center, radius }: Round, things: Touchable[]) =>
  things.some(
    (thing) =>
      "center" in thing &&
      length(minus(center, thing.center)) < SAME &&
      Math.abs(radius - thing.radius) < SAME,
  );

/** The one that touches closest to where the things were clicked. */
function closest(rounds: Round[], things: Touchable[], clicked: Position[]): Round | undefined {
  let best: { round: Round; far: number } | undefined;
  for (const round of rounds) {
    if (isOnTop(round, things)) continue;
    const far = missedBy(round, things, clicked);
    if (!best || far < best.far - CLOSE) best = { round, far };
  }
  return best?.round;
}

/**
 * The circle that touches both, with its center as near to `at` as it goes. It is on the same side of
 * a line as that. Of several, it is the one that touches closest to where both were clicked.
 */
export function touchingTwo(
  things: [Touchable, Touchable],
  at: Position,
  clicked: [Position, Position],
): Round | undefined {
  const [one, other] = things;
  const rounds = sizesFrom(one, at).flatMap((a) =>
    sizesFrom(other, at).flatMap((b) => between([one, a], [other, b], at) ?? []),
  );
  return closest(rounds, things, clicked);
}

/** What the radius is with the center at a place: `times` how far it is off, plus `more`. */
interface Size {
  times: 1 | -1;
  more: number;
}
/** On the side where a place is, or all around a circle. */
const sizesFrom = (thing: Touchable, at: Position): Size[] => [
  { times: off(at, thing).by < 0 ? -1 : 1, more: 0 },
  ...("a" in thing ? [] : [{ times: 1 as const, more: 2 * thing.radius }]),
];

/** Straight from a place to where both sizes are the same. */
function between(
  [one, a]: [Touchable, Size],
  [other, b]: [Touchable, Size],
  at: Position,
): Round | undefined {
  let center = at;
  for (let step = 0; step < 50; step++) {
    const [from, to] = [off(center, one), off(center, other)];
    const [p, q] = [from.by * a.times + a.more, to.by * b.times + b.more];
    if (Math.abs(p - q) < CLOSE) return p > 0 ? { center, radius: p } : undefined;
    const slope = minus(scaled(from.way, a.times), scaled(to.way, b.times));
    const steep = slope[0] ** 2 + slope[1] ** 2;
    if (steep < CLOSE) return undefined;
    center = minus(center, scaled(slope, (p - q) / steep));
    if (length(minus(center, at)) > FARTHEST) return undefined;
  }
  return undefined;
}

/** The circle through three places, unless they are in line. */
export function throughThree(a: Position, b: Position, c: Position): Round | undefined {
  const [[x1, y1], [x2, y2]] = [minus(b, a), minus(c, a)];
  const twice = 2 * (x1 * y2 - y1 * x2);
  const [one, two] = [x1 ** 2 + y1 ** 2, x2 ** 2 + y2 ** 2];
  if (Math.abs(twice) < 1e-6 * Math.max(one, two)) return undefined;
  const out: Position = [(y2 * one - y1 * two) / twice, (x1 * two - x2 * one) / twice];
  return { center: [a[0] + out[0], a[1] + out[1]], radius: length(out) };
}

type Row = [number, number, number, number];

/** Three equations with three unknowns, by Cramer's rule. */
function solveThree(rows: [Row, Row, Row]) {
  const [a, b, c] = rows;
  const minor = (i: number, j: number, k: number) =>
    a[i]! * (b[j]! * c[k]! - b[k]! * c[j]!) -
    a[j]! * (b[i]! * c[k]! - b[k]! * c[i]!) +
    a[k]! * (b[i]! * c[j]! - b[j]! * c[i]!);
  const whole = minor(0, 1, 2);
  if (Math.abs(whole) < 1e-9) return undefined;
  return [minor(3, 1, 2) / whole, minor(0, 3, 2) / whole, minor(0, 1, 3) / whole] as const;
}

/** How a circle touches something: `by` is this many of its radii, plus `more`. */
interface Way {
  radii: 1 | -1;
  more: number;
}
/** Beside it on either side. A circle can also be all around another one. */
const waysOf = (thing: Touchable): Way[] => [
  { radii: 1, more: 0 },
  { radii: -1, more: 0 },
  ...("a" in thing ? [] : [{ radii: 1 as const, more: -2 * thing.radius }]),
];

type Three<Thing> = [Thing, Thing, Thing];

/** Follows the slopes from one circle to one that touches all three in these ways. */
function follow(things: Three<Touchable>, ways: Three<Way>, start: Round): Round | undefined {
  let { center, radius } = start;
  for (let step = 0; step < 30; step++) {
    const row = (index: 0 | 1 | 2): Row => {
      const { by, way } = off(center, things[index]);
      const { radii, more } = ways[index];
      return [way[0], way[1], -radii, radii * radius + more - by];
    };
    const rows: [Row, Row, Row] = [row(0), row(1), row(2)];
    if (rows.every(([, , , left]) => Math.abs(left) < CLOSE))
      return radius > CLOSE ? { center, radius } : undefined;
    const move = solveThree(rows);
    if (!move) return undefined;
    center = [center[0] + move[0], center[1] + move[1]];
    radius += move[2];
    if (length(center) > FARTHEST || Math.abs(radius) > FARTHEST) return undefined;
  }
  return undefined;
}

/** The circle that touches all three. Of several, the one that does so closest to the places. */
export function touchingThree(things: Three<Touchable>, at: Three<Position>): Round | undefined {
  const middle = scaled([at[0][0] + at[1][0] + at[2][0], at[0][1] + at[1][1] + at[2][1]], 1 / 3);
  const starts = [
    throughThree(...at),
    { center: middle, radius: length(minus(at[0], middle)) },
  ].filter((start) => start !== undefined);
  const rounds = waysOf(things[0]).flatMap((a) =>
    waysOf(things[1]).flatMap((b) =>
      waysOf(things[2]).flatMap((c) =>
        starts.flatMap((start) => follow(things, [a, b, c], start) ?? []),
      ),
    ),
  );
  return closest(rounds, things, at);
}

/** The lines and arcs that end at a point, and the way each would go on from there. */
export function endingAt(sketch: Sketch, point: string): NonNullable<Corner["goesOn"]> {
  const { points } = solvedIn(sketch);
  return sketch.shapes.flatMap((shape) => {
    if (shape.kind !== "line" && shape.kind !== "arc") return [];
    const isStart = shape.start === point;
    if (!isStart && shape.end !== point) return [];
    const at = points.get(point);
    const from = points.get(
      shape.kind === "arc" ? shape.center : isStart ? shape.end : shape.start,
    );
    if (!at || !from) return [];
    const [x, y] = minus(at, from);
    const far = Math.hypot(x, y);
    if (!far) return [];
    // An arc goes counter-clockwise, so on from its end, and the other way from its start.
    const turn = isStart ? -1 : 1;
    const way: Position =
      shape.kind === "line" ? [x / far, y / far] : [(-y / far) * turn, (x / far) * turn];
    return [{ id: shape.id, way }];
  });
}
