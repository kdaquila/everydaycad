import type { Position } from "@/format";

/*
 * Arcs, circles and curves are drawn as short straight pieces. The same few do for most of them, but where
 * someone looks from close by, their corners would show. There they get more, and only there: a big circle
 * that is hardly in the view would otherwise need thousands.
 */

type Way = (t: number) => Position;
type Spot = readonly [x: number, y: number, z: number];

/** Where someone looks from, in the x and y of a plane, and z above it. */
export interface Eye {
  /** The same for eyes that see the same. */
  key: string;
  at: Spot;
  /** Without perspective: the way it looks. Then only what is beside that line is further away. */
  way?: Spot;
  /** Nothing in the view counts as nearer than this. */
  least: number;
  /** How far a piece may be off at a distance of 1. */
  detail: number;
}

export interface Bend {
  /** How far the straight pieces are off, at most. */
  most: number;
  /** The box around its places. */
  low: Position;
  high: Position;
  /** Around all of it. */
  middle: Position;
  reach: number;
}

const ways = new WeakMap<readonly Position[], Way>();
const bends = new WeakMap<readonly Position[], Bend>();
const refined = new WeakMap<readonly Position[], { key: string; points: Position[] }>();

/** Places along something round, evenly from `t` = 0 to 1. What it really is gets remembered with them. */
export function sampled(way: Way, count: number): Position[] {
  const points = Array.from({ length: count + 1 }, (_, index) => way(index / count));
  ways.set(points, way);
  return points;
}

/** How far a straight piece is from what is round, going by how it turns at both its ends. */
function offAt(points: readonly Position[], index: number) {
  const turn = (at: number) => {
    const [a, b, c] = [points[at - 1], points[at], points[at + 1]];
    if (!a || !b || !c) return 0;
    const [x, y] = [a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1]];
    return Math.sqrt(x * x + y * y);
  };
  return Math.max(turn(index), turn(index + 1)) / 8;
}

/** How big a line is, and how round. The answer is remembered. */
export function bendOf(points: readonly Position[]): Bend {
  const last = bends.get(points);
  if (last) return last;
  let [x0, y0, x1, y1, most] = [Infinity, Infinity, -Infinity, -Infinity, 0];
  for (const [index, [x, y]] of points.entries()) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
    if (index) most = Math.max(most, offAt(points, index - 1));
  }
  const bend: Bend = {
    most,
    low: [x0, y0],
    high: [x1, y1],
    middle: [(x0 + x1) / 2, (y0 + y1) / 2],
    reach: Math.hypot(x1 - x0, y1 - y0) / 2 + most,
  };
  bends.set(points, bend);
  return bend;
}

function farFrom({ at, way }: Eye, [x, y]: Position) {
  const [a, b, c] = [x - at[0], y - at[1], -at[2]];
  if (!way) return Math.hypot(a, b, c);
  const [u, v, w] = way;
  return Math.hypot(b * w - c * v, c * u - a * w, a * v - b * u);
}

/** How many pieces to make of one between two places, if it is this far off. */
function piecesOf(eye: Eye, a: Position, b: Position, off: number) {
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const near = Math.max(farFrom(eye, a), farFrom(eye, b)) - long;
  return Math.ceil(Math.sqrt(off / (eye.detail * Math.max(near, eye.least))));
}

/** The same line with more places where it is seen from close by, or else just the same. */
export function finer(points: Position[], eye: Eye | undefined): Position[] {
  const way = ways.get(points);
  if (!way || !eye) return points;
  const { most, middle, reach } = bendOf(points);
  if (most <= eye.detail * Math.max(farFrom(eye, middle) - reach, eye.least)) return points;
  const last = refined.get(points);
  if (last?.key === eye.key) return last.points;
  const step = 1 / (points.length - 1);
  const found = points.slice(0, 1);
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1]!, points[index]!];
    const count = piecesOf(eye, a, b, offAt(points, index - 1));
    for (let part = 1; part < count; part++) found.push(way((index - 1 + part / count) * step));
    found.push(b);
  }
  const result = found.length > points.length ? found : points;
  refined.set(points, { key: eye.key, points: result });
  return result;
}

const known = new WeakMap<object, { key: string; lines: unknown }>();

/** The same for all lines of a sketch. They stay the same list while none of them needs it. */
export function finely<Line extends { points: Position[] }>(
  lines: Line[],
  eye: Eye | undefined,
): Line[] {
  if (!eye) return lines;
  const last = known.get(lines);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- They were made of the same lines.
  if (last?.key === eye.key) return last.lines as Line[];
  let hasNew = false;
  const all = lines.map((line) => {
    const points = finer(line.points, eye);
    if (points === line.points) return line;
    hasNew = true;
    return { ...line, points };
  });
  const result = hasNew ? all : lines;
  known.set(lines, { key: eye.key, lines: result });
  return result;
}

export interface Nearest {
  at: Position;
  off: number;
  /** How far along it is, from 0 to 1, evenly over its pieces. */
  along: number;
}

/**
 * The place on a line that is nearest: on what it really is, and not on its straight pieces. What is
 * further away than `within` for certain isn't looked at, and is `Infinity` off.
 */
export function nearestOn(points: Position[], spot: Position, within = Infinity): Nearest {
  const { most, middle, reach } = bendOf(points);
  const none: Nearest = { off: Infinity, along: 0, at: spot };
  if (Math.hypot(spot[0] - middle[0], spot[1] - middle[1]) > reach + within) return none;
  let best = none;
  const last = points.length - 1;
  for (let index = 1; index <= last; index++) {
    const [[ax, ay], [bx, by]] = [points[index - 1]!, points[index]!];
    const [u, v, x, y] = [bx - ax, by - ay, spot[0] - ax, spot[1] - ay];
    const part = Math.min(Math.max((u * x + v * y) / (u * u + v * v || 1), 0), 1);
    const off = Math.hypot(x - u * part, y - v * part);
    if (off < best.off)
      best = { off, along: (index - 1 + part) / last, at: [ax + u * part, ay + v * part] };
  }
  const way = ways.get(points);
  if (!way || last < 1) return best;
  if (best.off > within + most) return none;
  const offAlong = (t: number) => {
    const [x, y] = way(t);
    return Math.hypot(x - spot[0], y - spot[1]);
  };
  let [low, high] = [Math.max(best.along - 1 / last, 0), Math.min(best.along + 1 / last, 1)];
  for (let round = 0; round < 40; round++) {
    const third = (high - low) / 3;
    if (offAlong(low + third) < offAlong(high - third)) high -= third;
    else low += third;
  }
  // An end is exactly there, where halving only comes close to it.
  const [along] = [0, 1, (low + high) / 2].toSorted((a, b) => offAlong(a) - offAlong(b));
  return { at: way(along!), off: offAlong(along!), along: along! };
}

/** This near to a shape, in mm, a place of an outline is on it. The engine rounds them. */
const ON = 2e-5;

/** How far along a line a place is, if it is on it. */
function placeOn(points: Position[], spot: Position) {
  const { off, along } = nearestOn(points, spot, ON);
  return off <= ON ? along : undefined;
}

const placed = new WeakMap<Position[], WeakMap<Position[], (number | undefined)[]>>();

/** How far along a line each place of an outline is. Neither changes with the view, so it is remembered. */
function placesOn(points: Position[], outline: Position[]) {
  const byLine = placed.get(outline) ?? new WeakMap<Position[], (number | undefined)[]>();
  placed.set(outline, byLine);
  const places = byLine.get(points) ?? outline.map((spot) => placeOn(points, spot));
  byLine.set(points, places);
  return places;
}

/**
 * An outline that the engine found, with more places where it is seen from close by. `lines` are the
 * shapes that it can go along. It is the same list while it doesn't need any.
 */
export function finerAlong(
  outline: Position[],
  lines: readonly { points: Position[] }[],
  eye: Eye | undefined,
  isClosed = true,
): Position[] {
  if (!eye) return outline;
  const round = lines.filter(({ points }) => finer(points, eye) !== points);
  if (!round.length) return outline;
  const straight = lines.filter(({ points }) => points.length === 2);
  const more = new Map<number, Position[]>();
  const isStraight = (a: Position, b: Position) =>
    straight.some(
      ({ points }) => placeOn(points, a) !== undefined && placeOn(points, b) !== undefined,
    );
  for (const { points } of round) {
    const way = ways.get(points)!;
    const step = 1 / (points.length - 1);
    const goesRound =
      Math.hypot(points[0]![0] - points.at(-1)![0], points[0]![1] - points.at(-1)![1]) < ON;
    const places = placesOn(points, outline);
    for (let index = isClosed ? 0 : 1; index < outline.length; index++) {
      const [a, b] = [outline.at(index - 1)!, outline[index]!];
      const [from, to] = [places.at(index - 1), places[index]];
      if (from === undefined || to === undefined || more.has(index)) continue;
      let far = to - from;
      if (goesRound) far -= Math.round(far);
      const part = Math.abs(far) / step;
      // The engine has a place in each of these pieces, so further apart it goes along something else.
      if (part > 2.01 || isStraight(a, b)) continue;
      const near = Math.min(Math.floor(((from + far / 2 + 1) % 1) / step), points.length - 2);
      const count = piecesOf(eye, a, b, offAt(points, near) * part ** 2);
      if (count < 2) continue;
      const inside = Array.from({ length: count - 1 }, (_, at) => from + (far * (at + 1)) / count);
      more.set(
        index,
        inside.map((t) => way(goesRound ? (t + 1) % 1 : t)),
      );
    }
  }
  if (!more.size) return outline;
  return outline.flatMap((spot, index) => [...(more.get(index) ?? []), spot]);
}

/** The same eye, for what is drawn from its own 0, 0 and in its own size. */
export const eyeWithin = (eye: Eye, [x, y]: Position, scale: number): Eye => ({
  ...eye,
  key: [eye.key, x, y, scale].join(" "),
  at: [(eye.at[0] - x) / scale, (eye.at[1] - y) / scale, eye.at[2] / scale],
  least: eye.least / scale,
});
