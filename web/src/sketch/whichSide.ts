import type { Conic, Curve, PairConstraint, Position, Sketch } from "@/format";
import { wordsFor } from "@/model/fits";
import { onSketchChange } from "@/state/file";

import { isFixed } from "./axes";
import { placeOf, solvedIn, useBuilt } from "./built";
import { conicAt, endsOf, rhoOf } from "./conic";
import { handleAt, lengthOf, minus, type Places, plus, times } from "./handles";
import { edgeCalled, isOutside } from "./outside";
import type { Constraint } from "./rules";
import { useSolving } from "./solving";

/*
 * Which side of something outside the sketch a distance or a tangent is on, by the axes of the
 * document. So it stays there when that grows or moves past it. A horizontal or vertical distance to a
 * point outside says it too. A plain one to a point can go anywhere around that. A tangent between two
 * round things also says whether it touches from the outside, from the inside, or goes around. Around
 * something round, the words are too rough to tell two answers apart, so `toward` has the exact way.
 * `whichside.py` says it all in the same way.
 */

type Dimension = Sketch["dimensions"][number];
type Sided = Dimension | PairConstraint;
/** What one of them says. */
export type Said = Pick<PairConstraint, "side" | "toward" | "touches">;

/** Where everything is, and how big. */
export interface At {
  points: Places;
  radii: ReadonlyMap<string, number>;
  rhos?: ReadonlyMap<string, number>;
}

/** Closer than this, in millimeters, it is on neither side. */
const NEAR = 1e-5;
/** How far the exact way can be from what the words say, and still need no saying. */
const ROUGHLY = 1e-4;
/** In how many parts a curve is looked at, to find where it touches something. */
const STEPS = 200;
/** How much of the way along a curve can go away from what it touches at its end. */
const FLAT = 0.1;

const SIDED = ["distance", "diameter", "horizontal", "vertical", "tangent"];

const canHaveSide = ({ kind, items }: Sided) =>
  SIDED.includes(kind) && items.length === 2 && items.some(isOutside) && !items.every(isFixed);

/** The dimensions and tangents that can say a side. */
const sidedIn = ({ dimensions, constraints }: Sketch): Sided[] =>
  [...dimensions, ...constraints.flatMap((rule) => (rule.kind === "tangent" ? [rule] : []))].filter(
    canHaveSide,
  );

/** The shortest way from a line to a point. */
function fromLine([a, b]: [Position, Position], spot: Position): Position {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const long = dx * dx + dy * dy || 1;
  const off = (dx * (spot[1] - a[1]) - dy * (spot[0] - a[0])) / long;
  return [-dy * off, dx * off];
}

/** Places along a curve or conic, close together. */
function placesAlong(sketch: Sketch, at: At, shape: Curve | Conic): Position[] {
  const parts = Array.from({ length: STEPS + 1 }, (_, index) => index / STEPS);
  if (shape.kind === "conic") {
    const ends = endsOf(at.points, shape);
    return ends ? parts.map((t) => conicAt(ends, rhoOf(shape, at), t)) : [];
  }
  const [a, d] = [at.points.get(shape.start), at.points.get(shape.end)];
  if (!a || !d) return [];
  const b = plus(a, handleAt(sketch, at.points, { shape, side: "start" }));
  const c = plus(d, handleAt(sketch, at.points, { shape, side: "end" }));
  return parts.map((t) => {
    const u = 1 - t;
    const first = plus(times(a, u ** 3), times(b, 3 * u * u * t));
    return plus(first, plus(times(c, 3 * u * t * t), times(d, t ** 3)));
  });
}

/**
 * Which way it is from the middle of something round to where a curve touches it. Or which way a curve
 * bends away from a line, as it can go on past it elsewhere.
 */
function wayOfCurve(spots: Position[], ends: [Position, Position] | Position, radius = 0) {
  const isLine = typeof ends[0] !== "number";
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The first tells them apart.
  const [line, center] = [ends as [Position, Position], ends as Position];
  const [ax, ay] = isLine ? minus(line[1], line[0]) : [0, 0];
  const left = times([-ay, ax], 1 / (Math.hypot(ax, ay) || 1));
  const ways = spots.map((spot) => (isLine ? fromLine(line, spot) : minus(spot, center)));
  const offs = ways.map((way) =>
    isLine ? way[0] * left[0] + way[1] * left[1] : lengthOf(way) - radius,
  );
  let best: { off: number; way: Position } | undefined;
  for (const [index, off] of offs.entries()) {
    const near = [index - 1, index + 1].filter((each) => each in offs);
    const rises = near.map((each) => offs[each]! - off);
    const [one = 0, other = 0] = rises;
    const isLevel =
      near.length === 2
        ? one * other >= 0 && (one !== 0 || other !== 0)
        : Math.abs(one) <= FLAT * lengthOf(minus(spots[near[0]!]!, spots[index]!));
    if (!isLevel || (best && best.off <= Math.abs(off))) continue;
    best = { off: Math.abs(off), way: isLine ? times(left, one + other) : ways[index]! };
  }
  return best && lengthOf(best.way) > 0 ? times(best.way, 1 / lengthOf(best.way)) : undefined;
}

/** What it is about, in the sketch and outside it. */
function pairOf(sketch: Sketch, { items }: Sided) {
  const own = items.find((id) => !isFixed(id));
  const other = items.find(isOutside);
  const edge = other === undefined ? undefined : edgeCalled(sketch, other);
  const shape = sketch.shapes.find(({ id }) => id === own);
  return own === undefined || !edge ? undefined : { own, shape, edge };
}

const roundIn = (shape: Sketch["shapes"][number] | undefined) =>
  shape?.kind === "circle" || shape?.kind === "arc" ? shape : undefined;

/**
 * The shortest way from a line outside to what is in the sketch, or the way along x or y from a point
 * there. Nothing if it is the other of the two. For a tangent, see `whichside.py`.
 */
function wayOf(sketch: Sketch, at: At, rule: Sided): Position | undefined {
  const pair = pairOf(sketch, rule);
  const [a, b, ...more] = pair?.edge.points ?? [];
  if (!pair || !a || more.length) return undefined;
  const { own, shape, edge } = pair;
  const { kind } = rule;
  const spot = at.points.get(
    shape?.kind === "line" ? shape.start : (roundIn(shape)?.center ?? own),
  );
  if (kind === "tangent") {
    if (shape?.kind === "curve" || shape?.kind === "conic")
      return wayOfCurve(placesAlong(sketch, at, shape), b ? [a, b] : a, edge.radius);
    if (!spot) return undefined;
    if (b) return shape?.kind === "line" ? undefined : fromLine([a, b], spot);
    if (shape?.kind !== "line") return minus(spot, a);
    const end = at.points.get(shape.end);
    return end && times(fromLine([spot, end], a), -1);
  }
  const isStraight = kind === "horizontal" || kind === "vertical";
  if (!spot || (b !== undefined) === isStraight) return undefined;
  if (b) return fromLine([a, b], spot);
  return kind === "horizontal" ? [spot[0] - a[0], 0] : [0, spot[1] - a[1]];
}

/** How a circle or arc touches something round outside. Nothing if that isn't clear. */
function touchingOf(sketch: Sketch, { points, radii }: At, rule: Sided): Said["touches"] {
  const pair = rule.kind === "tangent" ? pairOf(sketch, rule) : undefined;
  const round = roundIn(pair?.shape);
  const [center, there] = [round && points.get(round.center), pair?.edge.points[0]];
  const other = pair?.edge.radius;
  if (!round || !center || !there || other === undefined) return undefined;
  const start = round.kind === "arc" ? points.get(round.start) : undefined;
  const own =
    round.kind === "circle" ? radii.get(round.id) : start && lengthOf(minus(start, center));
  if (own === undefined) return undefined;
  const apart = lengthOf(minus(center, there));
  if (Math.abs(apart - (own + other)) <= Math.abs(apart - Math.abs(own - other))) return "outside";
  if (Math.abs(own - other) <= NEAR) return undefined;
  return own > other ? "around" : "inside";
}

/** The exact way, for a tangent to something round, if the words are only roughly that. */
function towardOf(sketch: Sketch, rule: Sided, side: string, way: number[]): Said["toward"] {
  if (rule.kind !== "tangent" || pairOf(sketch, rule)?.edge.radius === undefined) return undefined;
  const [x = 0, y = 0, z = 0] = way.map((each) => Math.round(each * 1e4) / 1e4 + 0);
  const words = side.split(" and ");
  const isRough = [x, y, z].some((each, axis) => {
    const word = words.find((one) => one.endsWith("xyz"[axis]!));
    const said = word ? (word.startsWith("-") ? -1 : 1) / Math.sqrt(words.length) : 0;
    return Math.abs(each - said) > ROUGHLY;
  });
  return isRough ? [x, y, z] : undefined;
}

/** What each distance and tangent to something outside should say, when everything is at these places. */
export function sidesIn(sketch: Sketch, at: At): ReadonlyMap<string, Said> {
  const sided = sidedIn(sketch);
  const plane = sided.length ? placeOf(sketch)?.plane : undefined;
  if (!plane) return new Map();
  return new Map(
    sided.flatMap((rule): [string, Said][] => {
      const [x, y] = wayOf(sketch, at, rule) ?? [0, 0];
      const far = Math.hypot(x, y);
      const way = plane.x.clone().multiplyScalar(x).addScaledVector(plane.y, y);
      const exact = way.divideScalar(far || 1).toArray();
      const side = far <= NEAR ? undefined : wordsFor(exact);
      const toward = side && towardOf(sketch, rule, side, exact);
      const touches = touchingOf(sketch, at, rule);
      return side || touches
        ? [
            [
              rule.id,
              { ...(side && { side }), ...(toward && { toward }), ...(touches && { touches }) },
            ],
          ]
        : [];
    }),
  );
}

function withThese(sketch: Sketch, sides: ReadonlyMap<string, Said>): Sketch {
  const isNew = (rule: Said & { id: string }) => {
    const said = sides.get(rule.id);
    const { side = rule.side, touches = rule.touches } = said ?? {};
    const toward = said?.side ? said.toward : rule.toward;
    return side !== rule.side || touches !== rule.touches || toward?.join() !== rule.toward?.join();
  };
  if (![...sketch.dimensions, ...sketch.constraints].some(isNew)) return sketch;
  const change = <Rule extends Dimension | Constraint>(rule: Rule): Rule => {
    if (!isNew(rule)) return rule;
    const said = sides.get(rule.id);
    const next = { ...rule, ...said };
    // The old one was about the old side.
    if (said?.side && !said.toward && "toward" in next) delete next.toward;
    return next;
  };
  return {
    ...sketch,
    constraints: sketch.constraints.map(change),
    dimensions: sketch.dimensions.map(change),
  };
}

/**
 * The sketch with every side as it is at these places, or only of those with these ids. For all of
 * them, the places have to be an answer of the engine.
 */
export function withSides(sketch: Sketch, at: At, only?: string[]) {
  const sides = [...sidesIn(sketch, at)];
  return withThese(sketch, new Map(only ? sides.filter(([id]) => only.includes(id)) : sides));
}

/**
 * An older file doesn't say any sides. Once its sketch is changed, each distance and tangent says the
 * one that it was on until then. Not if that isn't known, as when the sketch can't be solved.
 */
export function withOldSides(before: Sketch, after: Sketch): Sketch {
  const lacks = sidedIn(after).filter(({ side }) => side === undefined);
  if (!lacks.length || useSolving.getState().problem) return after;
  if (!Object.keys(useBuilt.getState().sketches.get(before.id)?.points ?? {}).length) return after;
  const sides = sidesIn(before, solvedIn(before));
  const old = new Map(sidedIn(before).map((rule) => [rule.id, rule.items.join()]));
  const found = lacks.flatMap(({ id, items }): [string, Said][] => {
    const said = old.get(id) === items.join() ? sides.get(id) : undefined;
    return said ? [[id, said]] : [];
  });
  return withThese(after, new Map(found));
}
onSketchChange(withOldSides);
