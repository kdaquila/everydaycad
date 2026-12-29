import type { Conic, Position } from "@/format";

import { lengthOf, minus, NOTHING, type Places, plus, times } from "./handles";

/*
 * Conic curves: parts of ellipses, parabolas and hyperbolas. They leave both ends towards a corner,
 * and rho says how far they go towards it. `Bow` in `flat.py` has the same sums.
 */

export type Ends = readonly [start: Position, corner: Position, end: Position];

const PARABOLA = 0.5;
export const [LEAST, MOST] = [0.01, 0.99];
/** This near to a special rho, it snaps to that. */
const NEAR = 0.015;

export const isRho = (rho: number) => rho >= LEAST && rho <= MOST;
const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
const cross = (a: Position, b: Position) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];

export function endsOf(places: Places, { start, corner, end }: Conic): Ends | undefined {
  const [a, c, b] = [start, corner, end].map((id) => places.get(id));
  return a && c && b && [a, c, b];
}

/** The rho of a conic as a number. A formula was worked out by the engine. */
export const rhoOf = (shape: Conic, solved: { rhos?: ReadonlyMap<string, number> }) =>
  typeof shape.rho === "number" ? shape.rho : (solved.rhos?.get(shape.id) ?? PARABOLA);

/** A place `t` of the way along, with 1 as the weight of both ends. */
export function conicAt([start, corner, end]: Ends, rho: number, t: number): Position {
  const weight = rho / (1 - rho);
  const [a, b, c] = [(1 - t) ** 2, 2 * t * (1 - t) * weight, t ** 2];
  const sum = plus(plus(times(start, a), times(corner, b)), times(end, c));
  return times(sum, 1 / (a + b + c));
}

/** The part between two of its places, as a conic of its own: its corner and its rho. */
export function partOf([start, corner, end]: Ends, rho: number, from: number, to: number) {
  const pull = rho / (1 - rho);
  const blend = (s: number, t: number) => {
    const [a, b, c] = [(1 - s) * (1 - t), (s + t - 2 * s * t) * pull, s * t];
    const weight = a + b + c;
    const sum = plus(plus(times(start, a), times(corner, b)), times(end, c));
    return { at: times(sum, 1 / weight), weight };
  };
  const [first, middle, last] = [blend(from, from), blend(from, to), blend(to, to)];
  const weight = middle.weight / Math.sqrt(first.weight * last.weight);
  return {
    corner: middle.at,
    rho: Math.min(Math.max(round(weight / (1 + weight), 9), LEAST), MOST),
  };
}

/** Whether these make a curve: not if the corner is in line with the ends. */
export function hasBend([start, corner, end]: Ends) {
  const way = minus(end, start);
  return lengthOf(way) > 1e-3 && Math.abs(cross(minus(corner, start), way)) > 1e-3 * dot(way, way);
}

/** The rho that makes it part of a circle, if the corner is as far from both ends. */
function roundRho([start, corner, end]: Ends) {
  const [a, b] = [lengthOf(minus(start, corner)), lengthOf(minus(end, corner))];
  if (Math.abs(a - b) > 1e-3 || a < NOTHING) return undefined;
  const weight = lengthOf(minus(end, start)) / 2 / a;
  return round(weight / (1 + weight), 9);
}

function snapped(ends: Ends, rho: number) {
  const special = [roundRho(ends), PARABOLA].find(
    (each) => each !== undefined && Math.abs(each - rho) < NEAR,
  );
  return special ?? Math.min(Math.max(round(rho, 3), LEAST), MOST);
}

/** The rho that brings the top of the curve as near as it gets to this place. */
export function rhoTowards(ends: Ends, at: Position) {
  const [start, corner, end] = ends;
  const middle = times(plus(start, end), 0.5);
  const way = minus(corner, middle);
  return snapped(ends, dot(minus(at, middle), way) / Math.max(dot(way, way), NOTHING));
}

/** The rho of the curve that goes through this place, which has to be between the ends and the corner. */
export function rhoThrough(ends: Ends, at: Position) {
  const [start, corner, end] = ends;
  const whole = cross(minus(corner, start), minus(end, start));
  const [a, b] = [
    cross(minus(corner, at), minus(end, at)) / whole,
    cross(minus(corner, start), minus(at, start)) / whole,
  ];
  const c = 1 - a - b;
  if (!(a > 0 && b > 0 && c > 0)) return rhoTowards(ends, at);
  const weight = c / (2 * Math.sqrt(a * b));
  return snapped(ends, weight / (1 + weight));
}
