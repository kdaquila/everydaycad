import type { Position, Sketch } from "@/format";

import { type Solved, solvedIn } from "./built";
import { conicAt, endsOf, rhoOf } from "./conic";
import { sampled } from "./fine";
import { handleAt } from "./handles";
import { asDrawn } from "./mirroring";

const PIECES = 64; // in a whole circle, or a curve. The engine uses the same number.

/** A shape of a sketch, ready to draw or to snap to. */
export interface DrawnLine {
  id: string;
  /** Two for a straight line, and evenly along anything else. `finely` adds more where that shows. */
  points: Position[];
  /** Of a circle or an arc. */
  center?: Position;
  isConstruction: boolean;
}

/** From one angle to another, both in radians. */
export function around([x, y]: Position, radius: number, from: number, to: number): Position[] {
  const count = Math.max(2, Math.ceil((Math.abs(to - from) / (2 * Math.PI)) * PIECES));
  return sampled((t) => {
    const angle = from + (to - from) * t;
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
  }, count);
}

/** An edge of a face, which the engine sends as pieces. One around a center is drawn again from that. */
export function edgeLine({ points, center }: Pick<DrawnLine, "points" | "center">): Position[] {
  const [first, second] = points;
  if (!center || !first || !second || points.length < 3) return points;
  const angleOf = ([x, y]: Position) => Math.atan2(y - center[1], x - center[0]);
  let turn = 0;
  for (let index = 1; index < points.length; index++) {
    const step = angleOf(points[index]!) - angleOf(points[index - 1]!);
    turn += step - 2 * Math.PI * Math.round(step / (2 * Math.PI));
  }
  const start = angleOf(first);
  return around(
    center,
    Math.hypot(first[0] - center[0], first[1] - center[1]),
    start,
    start + turn,
  );
}

/** A cubic curve, with its handles measured from their own points. */
function bend(from: Position, to: Position, out: Position, back: Position) {
  const held = [
    from,
    [from[0] + out[0], from[1] + out[1]],
    [to[0] + back[0], to[1] + back[1]],
    to,
  ] as const;
  return sampled((t) => {
    const parts = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t ** 2 * (1 - t), t ** 3] as const;
    const along = (axis: 0 | 1) =>
      held[0][axis] * parts[0] +
      held[1][axis] * parts[1] +
      held[2][axis] * parts[2] +
      held[3][axis] * parts[3];
    return [along(0), along(1)];
  }, PIECES);
}

/** Without the rhos, those are as they are written. */
type Drawn = Omit<Solved, "rhos"> & Partial<Solved>;

const known = new WeakMap<Drawn, { sketch: Sketch; lines: DrawnLine[] }>();

/** How much of the length of two lines the first one has. */
export function partOfFirst(sketch: Sketch, first: string, second: string) {
  const [a, b] = [first, second].map((id) => {
    const points = linesOf(sketch).find((line) => line.id === id)?.points ?? [];
    return points
      .slice(1)
      .reduce((sum, [x, y], at) => sum + Math.hypot(x - points[at]![0], y - points[at]![1]), 0);
  });
  return a! / (a! + b! || 1);
}

/** The shapes of a sketch as lines, in the sketch's own x and y. The last answer is remembered. */
export function linesOf(sketch: Sketch, solved: Drawn = solvedIn(sketch)): DrawnLine[] {
  const last = known.get(solved);
  if (last?.sketch === sketch) return last.lines;
  const lines = workOut(sketch, solved);
  known.set(solved, { sketch, lines });
  return lines;
}

interface Kept {
  from: readonly number[];
  points: Position[];
}
/** Of each sketch, what its round shapes were drawn from last. A drag leaves most of them where they are. */
const kept = new Map<string, Map<string, Kept>>();
const MOST_KEPT = 50; // sketches

/** Draws a shape, or gives what it was last time if it is still made of the same numbers. */
function keeper(sketch: string) {
  const before = kept.get(sketch);
  const now = new Map<string, Kept>();
  if (!before && kept.size >= MOST_KEPT) kept.clear();
  kept.set(sketch, now);
  return (id: string, from: readonly number[], draw: () => Position[]) => {
    const last = before?.get(id);
    const isSame =
      last?.from.length === from.length && from.every((value, index) => value === last.from[index]);
    const each = isSame ? last : { from, points: draw() };
    now.set(id, each);
    return each.points;
  };
}

function workOut(saved: Sketch, solved: Drawn): DrawnLine[] {
  const keep = keeper(saved.id);
  const { points, radii } = solved;
  const sketch = asDrawn(saved, points);
  return sketch.shapes.flatMap((shape): DrawnLine[] => {
    const line = { id: shape.id, isConstruction: shape.construction === true };
    if (shape.kind === "circle") {
      const center = points.get(shape.center);
      const radius = radii.get(shape.id) ?? shape.radius;
      if (!center) return [];
      const draw = () => around(center, radius, 0, 2 * Math.PI);
      return [{ ...line, center, points: keep(shape.id, [...center, radius], draw) }];
    }
    const [start, end] = [points.get(shape.start), points.get(shape.end)];
    if (!start || !end) return [];
    if (shape.kind === "line") return [{ ...line, points: [start, end] }];
    if (shape.kind === "curve") {
      const [out, back] = (["start", "end"] as const).map((side) =>
        handleAt(sketch, points, { shape, side }),
      );
      const from = [...start, ...end, ...out!, ...back!];
      return [{ ...line, points: keep(shape.id, from, () => bend(start, end, out!, back!)) }];
    }
    if (shape.kind === "conic") {
      const ends = endsOf(points, shape);
      if (!ends) return [];
      const rho = rhoOf(shape, solved);
      const from = [...ends.flat(), rho];
      const draw = () => sampled((t) => conicAt(ends, rho, t), PIECES);
      return [{ ...line, points: keep(shape.id, from, draw) }];
    }
    const center = points.get(shape.center);
    if (!center) return [];
    const [from, to] = [start, end].map(([x, y]) => Math.atan2(y - center[1], x - center[0]));
    if (from === undefined || to === undefined) return [];
    // Always counter-clockwise, as the schema says.
    const turn = to > from ? to : to + 2 * Math.PI;
    const radius = Math.hypot(start[0] - center[0], start[1] - center[1]);
    const draw = () => around(center, radius, from, turn);
    return [{ ...line, center, points: keep(shape.id, [...center, radius, from, turn], draw) }];
  });
}
