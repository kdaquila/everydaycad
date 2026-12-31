import { areaAt, areasOf, isUpToDate } from "@/area/areas";
import { outlinesFrom, shapesAround } from "@/area/drawn";
import type { Position, Sketch } from "@/format";
import { solvedIn } from "@/sketch/built";
import { openEye } from "@/sketch/eye";
import { bendOf, type Eye, finely } from "@/sketch/fine";
import { endsAt } from "@/sketch/handles";
import { type DrawnLine, linesOf } from "@/sketch/lines";

/*
 * Closed shapes, which have a middle to drag them by. This is about what was drawn as one, so it is
 * something else than the areas that lines cut out when they cross. The engine finds those.
 */

export interface Closed {
  /** The lines around it. */
  ids: string[];
  /** Points close together. */
  outline: Position[];
  /** No other one has this. Both halves of a circle that was cut have the same lines around them. */
  key: string;
}

/** One answer for all points that a constraint holds together. */
function joined(sketch: Sketch) {
  const points = new Set(sketch.points.map(({ id }) => id));
  const same = new Map<string, string>();
  const first = (id: string): string => {
    const next = same.get(id);
    return next === undefined ? id : first(next);
  };
  for (const { kind, items } of sketch.constraints) {
    const [a, b] = items;
    if (kind !== "coincident" || !a || !b || !points.has(a) || !points.has(b)) continue;
    if (first(a) !== first(b)) same.set(first(a), first(b));
  }
  return first;
}

const known = new WeakMap<DrawnLine[], Closed[]>();

/** Which side of a line from a to b a place is on. On the line counts as one of them. */
const isLeft = (a: Position, b: Position, [x, y]: Position) =>
  (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) >= 0;

type Piece = [from: Position, to: Position];

/** The straight pieces of a line that can be in a box. */
function piecesIn(points: Position[], [x0, y0]: Position, [x1, y1]: Position) {
  const found: Piece[] = [];
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1]!, points[index]!];
    if (a[0] < x0 && b[0] < x0) continue;
    if (a[0] > x1 && b[0] > x1) continue;
    if (a[1] < y0 && b[1] < y0) continue;
    if (a[1] > y1 && b[1] > y1) continue;
    found.push([a, b]);
  }
  return found;
}

/** Closer together than this, in mm, two ends are the same corner. */
const SAME_CORNER = 1e-4;
const isSamePlace = (a: Position, b: Position) =>
  Math.abs(a[0] - b[0]) < SAME_CORNER && Math.abs(a[1] - b[1]) < SAME_CORNER;
const haveCorner = (one: Position[], other: Position[]) =>
  one.some((a) => other.some((b) => isSamePlace(a, b)));

/** Whether two pieces cross, other than in a corner that they have in common. */
const isCrossed = ([a, b]: Piece, [c, d]: Piece) =>
  isLeft(a, b, c) !== isLeft(a, b, d) &&
  isLeft(c, d, a) !== isLeft(c, d, b) &&
  !haveCorner([a, b], [c, d]);

/** Whether a curve goes back on itself, without which it can't cross itself. */
function turnsBack(points: Position[]) {
  const [start, end] = [points[0]!, points.at(-1)!];
  const [x, y] = [end[0] - start[0], end[1] - start[1]];
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1]!, points[index]!];
    if ((b[0] - a[0]) * x + (b[1] - a[1]) * y <= 0) return true;
  }
  return false;
}

type Around = { points: Position[]; isCurve: boolean }[];

/** By a round line of each loop, as a drag leaves most loops where they are. */
const answers = new WeakMap<Position[], { lines: Around; crosses: boolean }>();
const isSameLine = (one: Position[], other: Position[] | undefined) =>
  one === other ||
  (one.length === 2 &&
    other?.length === 2 &&
    one.every(([x, y], index) => x === other[index]![0] && y === other[index]![1]));

/** Whether lines in a loop cross each other or themselves. */
function haveCrossing(lines: Around) {
  const round = lines.find(({ points }) => points.length > 2)?.points;
  const last = round && answers.get(round);
  const isKnown =
    last?.lines.length === lines.length &&
    lines.every(({ points }, index) => isSameLine(points, last.lines[index]?.points));
  if (isKnown) return last.crosses;
  const crosses = findCrossing(lines);
  if (round) answers.set(round, { lines, crosses });
  return crosses;
}

/** Only what is beside each other is looked at. */
function findCrossing(lines: Around) {
  const boxes = lines
    .map((line) => ({ ...line, ...bendOf(line.points) }))
    .toSorted((a, b) => a.low[0] - b.low[0]);
  let open: typeof boxes = [];
  for (const { points, isCurve, ...box } of boxes) {
    if (isCurve && turnsBack(points)) {
      const all = piecesIn(points, box.low, box.high);
      if (all.some((piece, at) => all.slice(at + 2).some((each) => isCrossed(piece, each))))
        return true;
    }
    open = open.filter((other) => other.high[0] >= box.low[0]);
    for (const other of open) {
      const from: Position = [box.low[0], Math.max(box.low[1], other.low[1])];
      const to: Position = [
        Math.min(box.high[0], other.high[0]),
        Math.min(box.high[1], other.high[1]),
      ];
      if (from[1] > to[1]) continue;
      const beside = piecesIn(other.points, from, to);
      if (piecesIn(points, from, to).some((piece) => beside.some((each) => isCrossed(piece, each))))
        return true;
    }
    open.push({ points, isCurve, ...box });
  }
  return false;
}

/**
 * Circles, and lines that go round in one loop without anything else joined to them. One that crosses
 * itself has more than one middle, and those are areas. The last answer is remembered, as the same lines
 * always give the same. With an eye, they are as smooth as they have to be from there.
 */
export function closedShapes(sketch: Sketch, eye?: Eye): Closed[] {
  const lines = finely(linesOf(sketch, solvedIn(sketch)), eye);
  const found = known.get(lines) ?? findClosed(sketch, lines);
  known.set(lines, found);
  return found;
}

function findClosed(sketch: Sketch, lines: DrawnLine[]): Closed[] {
  const drawn = new Map(lines.map((line) => [line.id, line.points]));
  const cornerOf = joined(sketch);
  const found: Closed[] = [];
  const at = new Map<string, { id: string; from: string; to: string; isCurve: boolean }[]>();
  const edges = sketch.shapes.flatMap((shape) => {
    const outline = drawn.get(shape.id);
    if (shape.construction || !outline) return [];
    if (shape.kind === "circle") {
      found.push({ ids: [shape.id], outline, key: shape.id });
      return [];
    }
    return [
      {
        id: shape.id,
        from: cornerOf(shape.start),
        to: cornerOf(shape.end),
        isCurve: shape.kind === "curve",
      },
    ];
  });
  for (const edge of edges)
    for (const corner of [edge.from, edge.to]) at.set(corner, [...(at.get(corner) ?? []), edge]);

  const seen = new Set<string>();
  for (const start of edges) {
    if (seen.has(start.id)) continue;
    const ids: string[] = [];
    const outline: Position[] = [];
    const around: typeof edges = [];
    let edge: typeof start | undefined = start;
    let corner = start.from;
    while (edge && !seen.has(edge.id)) {
      seen.add(edge.id);
      ids.push(edge.id);
      around.push(edge);
      const isForward: boolean = edge.from === corner;
      const points = drawn.get(edge.id) ?? [];
      outline.push(...(isForward ? points : points.toReversed()).slice(1));
      corner = isForward ? edge.to : edge.from;
      edge = at.get(corner)?.find(({ id }) => !seen.has(id));
    }
    const corners = around.flatMap(({ from, to }) => [from, to]);
    const isLoop = corner === start.from && corners.every((each) => at.get(each)?.length === 2);
    if (
      isLoop &&
      !haveCrossing(around.map(({ id, isCurve }) => ({ points: drawn.get(id)!, isCurve })))
    )
      found.push({ ids, outline, key: ids.join() });
  }
  return found;
}

export const isInside = ({ outline }: Pick<Closed, "outline">, spot: Position) =>
  areaAt([{ around: [], size: 0, is_in_whole: true, outlines: [outline] }], spot) !== undefined;

const sizeOf = ({ outline }: Closed) =>
  Math.abs(
    outline.reduce((sum, [x, y], index) => {
      const [nextX, nextY] = outline[(index + 1) % outline.length]!;
      return sum + x * nextY - y * nextX;
    }, 0),
  );

/** Everything joined to a line, through its points. */
function allJoined(sketch: Sketch, ids: string[]) {
  const all = new Set(ids);
  for (const id of all) {
    const shape = sketch.shapes.find((each) => each.id === id);
    if (!shape || shape.kind === "circle") continue;
    for (const point of [shape.start, shape.end])
      for (const { shape: next } of endsAt(sketch, point)) if (!next.construction) all.add(next.id);
  }
  return [...all];
}

/** The areas that lines cut out where no closed shape is, such as in a box with a line across it. */
export const otherAreas = (sketch: Sketch, eye?: Eye): Closed[] => {
  if (!isUpToDate(sketch.id)) return [];
  const closed = new Set(closedShapes(sketch).flatMap(({ ids }) => ids));
  const lines = linesOf(sketch, solvedIn(sketch));
  return areasOf(sketch.id).flatMap((area) => {
    const ids = [...shapesAround(area)];
    const [outline] = area.outlines;
    if (!outline || ids.every((id) => closed.has(id))) return [];
    const [fine = outline] = outlinesFrom(area, lines, eye);
    return [{ ids, outline: fine, key: [...ids, ...outline.slice(0, 2)].join() }];
  });
};

/** The shapes whose middle this place is in. The smallest one wins, as it lies on the others. */
export function middleAt(sketch: Sketch, spot: Position): string[] | undefined {
  const eye = openEye();
  const within = closedShapes(sketch, eye).filter((shape) => isInside(shape, spot));
  const smallest = within.toSorted((a, b) => sizeOf(a) - sizeOf(b))[0];
  if (smallest) return smallest.ids;
  const area = otherAreas(sketch, eye).find((each) => isInside(each, spot));
  return area && allJoined(sketch, area.ids);
}

/** The box around a shape: its lowest x and y, and its highest. */
function boxOf({ outline }: Closed) {
  const box = [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number];
  for (const [x, y] of outline) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** The outermost shape that each closed shape is in, for those that are inside another one. */
export function outermost(sketch: Sketch, eye?: Eye): Map<Closed, Closed> {
  const outer: { shape: Closed; size: number; box: ReturnType<typeof boxOf> }[] = [];
  const found = new Map<Closed, Closed>();
  const all = closedShapes(sketch, eye).map((shape) => ({
    shape,
    size: sizeOf(shape),
    box: boxOf(shape),
  }));
  for (const each of all.toSorted((a, b) => b.size - a.size)) {
    const [x0, y0, x1, y1] = each.box;
    // The boxes say most of it, so a drawing with hundreds of holes stays quick.
    const around = outer.find(
      ({ shape, size, box }) =>
        size > each.size &&
        box[0] <= x0 &&
        box[1] <= y0 &&
        box[2] >= x1 &&
        box[3] >= y1 &&
        each.shape.outline.every((spot) => isInside(shape, spot)),
    );
    if (around) found.set(each.shape, around.shape);
    else outer.push(each);
  }
  return found;
}

/** What to fill in. A shape inside another one is in its filling already. */
export function fillings(sketch: Sketch, isMoving: boolean, eye?: Eye): Closed[] {
  const inner = outermost(sketch, eye);
  const outer = closedShapes(sketch, eye).filter((shape) => !inner.has(shape));
  // What the engine found is where things were before the drag.
  return isMoving ? outer : [...outer, ...otherAreas(sketch, eye)];
}
