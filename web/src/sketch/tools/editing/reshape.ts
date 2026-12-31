import type { Conic, Curve, EcadFile, Line, Point, Position, Sketch } from "@/format";
import { conicAt, endsOf, partOf, rhoOf } from "@/sketch/conic";
import {
  automaticHandle,
  type End,
  endsAt,
  farSide,
  handleAt,
  handleField,
  lengthOf,
  minus,
  NOTHING,
  partnerOf,
  type Places,
  plus,
  type PointType,
  REACH,
  type Side,
  spanOf,
  times,
  typeOf,
  wayOut,
  withLength,
} from "@/sketch/handles";
import { newItemId } from "@/state/edits";

/*
 * Changes to the points, lines and curves of a sketch, as functions from one sketch to the next.
 * `places` is where its points really are, as solved. A string instead of a sketch says why not.
 */

type Shape = Sketch["shapes"][number];

const tidy = (value: number) => Math.round(value * 1e6) / 1e6 + 0;
export const tidySpot = ([x, y]: Position): Position => [tidy(x), tidy(y)];

const isLoose = (shape: Shape): shape is Line | Curve =>
  shape.kind === "line" || shape.kind === "curve";
const isCurveEnd = (end: End): end is End<Curve> => end.shape.kind === "curve";

const replaceShape = (sketch: Sketch, next: Shape): Sketch => ({
  ...sketch,
  shapes: sketch.shapes.map((shape) => (shape.id === next.id ? next : shape)),
});

export const changePoint = (sketch: Sketch, id: string, next: Partial<Point>): Sketch => ({
  ...sketch,
  points: sketch.points.map((point) => (point.id === id ? { ...point, ...next } : point)),
});

/** A corner is what a point is without a type, so the file leaves that out. */
export function withType(sketch: Sketch, id: string, type: PointType): Sketch {
  if (type !== "corner") return changePoint(sketch, id, { type });
  return {
    ...sketch,
    points: sketch.points.map((point) => {
      if (point.id !== id) return point;
      const { type: _, ...rest } = point;
      return rest;
    }),
  };
}

export function withHandle(curve: Curve, side: Side, handle: Position | undefined): Curve {
  const { [handleField(side)]: _, ...rest } = curve;
  if (!handle || lengthOf(handle) < NOTHING) return rest;
  return { ...rest, [handleField(side)]: tidySpot(handle) };
}

type Rule<List extends "constraints" | "dimensions" = "constraints" | "dimensions"> =
  Sketch[List][number];

/** Everything a constraint or dimension is about. */
export const itemsOf = (rule: Rule): string[] => [
  ...rule.items,
  ...("about" in rule ? [rule.about] : []),
  ...("center" in rule && rule.center ? [rule.center] : []),
];
const refersTo = (rule: Rule, ids: Set<string>) => itemsOf(rule).some((item) => ids.has(item));

/** These, and all of each drawing that any of them belongs to, as that goes along. */
export function withDrawings(sketch: Sketch, items: string[]): string[] {
  const held = sketch.shapes.filter(({ drawing }) => drawing !== undefined);
  const mine = new Set(items);
  const touched = new Set<string | undefined>();
  for (let count = -1; count !== touched.size;) {
    count = touched.size;
    for (const shape of held)
      if ([shape.id, ...pointsOf(shape)].some((id) => mine.has(id))) touched.add(shape.drawing);
    // Two drawings can have a point together, and then the other one goes along.
    for (const shape of held)
      if (touched.has(shape.drawing)) for (const id of [shape.id, ...pointsOf(shape)]) mine.add(id);
  }
  if (!touched.size) return items;
  const more = held.filter(({ drawing }) => touched.has(drawing));
  return [...new Set([...items, ...more.map(({ id }) => id)])];
}

/** All that hangs together with these through shapes, drawings, constraints and dimensions. */
export function tiedTo(sketch: Sketch, ids: string[]) {
  const there = new Set([...sketch.points, ...sketch.shapes].map(({ id }) => id));
  const drawings = new Map<string, string[]>();
  for (const { id, drawing } of sketch.shapes)
    if (drawing !== undefined) drawings.set(drawing, [...(drawings.get(drawing) ?? []), id]);
  const groups = [
    ...drawings.values(),
    ...sketch.shapes.map((shape) => [shape.id, ...pointsOf(shape)]),
    ...[...sketch.constraints, ...sketch.dimensions].map(itemsOf),
  ].map((group) => group.filter((id) => there.has(id)));
  const tied = new Set(ids.filter((id) => there.has(id)));
  for (let before = -1; before !== tied.size;) {
    before = tied.size;
    for (const group of groups)
      if (group.some((id) => tied.has(id))) for (const id of group) tied.add(id);
  }
  return tied;
}

/**
 * The sketch with all that these constraints and dimensions held in place written down where it is
 * shown. Without this, it jumps back to where it was drawn once they are gone. Nothing else is
 * touched, as someone else could be changing that.
 */
export function whereShown(sketch: Sketch, solved: Solved, lost: string[]): Sketch {
  const rules = [...sketch.constraints, ...sketch.dimensions];
  const items = rules.flatMap((rule) => (lost.includes(rule.id) ? itemsOf(rule) : []));
  return writeDown(sketch, solved, tiedTo(sketch, items));
}

interface Solved {
  points: Places;
  radii: ReadonlyMap<string, number>;
}

/** The sketch with these points and circles written down where they were solved to be. */
export function writeDown(
  sketch: Sketch,
  { points, radii }: Solved,
  tied: ReadonlySet<string>,
): Sketch {
  return {
    ...sketch,
    points: sketch.points.map((point) => {
      if (!tied.has(point.id)) return point;
      const at = tidySpot(points.get(point.id) ?? point.at);
      return lengthOf(minus(at, point.at)) > 1e-5 ? { ...point, at } : point;
    }),
    shapes: sketch.shapes.map((shape) => {
      if (shape.kind !== "circle" || !tied.has(shape.id)) return shape;
      const radius = tidy(radii.get(shape.id) ?? shape.radius);
      return Math.abs(radius - shape.radius) > 1e-5 ? { ...shape, radius } : shape;
    }),
  };
}

/** Whether a constraint or dimension is tied to one of these. */
export function isTied(sketch: Sketch, ...ids: string[]) {
  const those = new Set(ids);
  return [...sketch.constraints, ...sketch.dimensions].some((rule) => refersTo(rule, those));
}

/**
 * A side of a polygon can be changed by itself, and then it isn't a polygon any more. So Polygon
 * doesn't stand in the way of that, as other constraints do.
 */
const withoutPolygon = (sketch: Sketch, side: string): Sketch => ({
  ...sketch,
  constraints: sketch.constraints.filter(
    ({ kind, items }) => kind !== "polygon" || !items.some((item) => item === side),
  ),
});
const isHeld = (sketch: Sketch, id: string) => isTied(withoutPolygon(sketch, id), id);

/** Whether a constraint keeps two things tangent where they meet at this point. */
function isKeptSmooth(sketch: Sketch, id: string) {
  const here = new Set(endsAt(sketch, id).map(({ shape }) => shape.id));
  return sketch.constraints.some(
    ({ kind, items }) => kind === "tangent" && items.every((item) => here.has(item)),
  );
}

/** Whether this has the shape of an edge that it is projected from. */
const isProjection = (sketch: Sketch, id: string) =>
  sketch.constraints.some(({ kind, items }) => kind === "projected" && items[0] === id);

// Lines and curves

function toCurve(sketch: Sketch, { id, name, drawing, start, end, construction }: Line): Sketch {
  return replaceShape(withoutPolygon(sketch, id), {
    id,
    ...(name && { name }),
    ...(drawing && { drawing }),
    kind: "curve",
    start,
    end,
    ...(construction && { construction }),
  });
}

function toLine(sketch: Sketch, { id, name, drawing, start, end, construction }: Curve): Sketch {
  return replaceShape(sketch, {
    id,
    ...(name && { name }),
    ...(drawing && { drawing }),
    kind: "line",
    start,
    end,
    ...(construction && { construction }),
  });
}

/** Bends a line at this point. If its other end is smooth, it goes on from what is there. */
function bendAt(sketch: Sketch, places: Places, line: Line, point: string): Sketch {
  const bent = toCurve(sketch, line);
  const side = line.start === point ? "end" : "start";
  const curve = bent.shapes.find(({ id }) => id === line.id);
  const partner = curve?.kind === "curve" && partnerOf(bent, { shape: curve, side });
  if (!curve || curve.kind !== "curve" || !partner) return bent;
  const type = typeOf(bent, line[side]);
  const span = spanOf(places, { shape: curve, side });
  return replaceShape(
    bent,
    withHandle(curve, side, smoothHandle(bent, places, type, partner, span)),
  );
}

/** Turns curves that nothing bends any more into lines, among those at this point. */
function straightenAt(sketch: Sketch, id: string): Sketch {
  let next = sketch;
  for (const { shape } of endsAt(sketch, id)) {
    if (shape.kind !== "curve" || shape.start_handle || shape.end_handle) continue;
    const isBent = [shape.start, shape.end].some((end) => typeOf(sketch, end) === "automatic");
    if (!isBent && !isTied(sketch, shape.id)) next = toLine(next, shape);
  }
  return next;
}

/** The handle that makes a curve go on smoothly from what is on the other side of its end. */
export function smoothHandle(
  sketch: Sketch,
  places: Places,
  type: PointType,
  partner: End,
  span: number,
): Position {
  if (type !== "symmetric" && type !== "smooth") return [0, 0];
  if (!isCurveEnd(partner)) return times(wayOut(places, partner), -span * REACH);
  return times(handleAt(sketch, places, partner), -1);
}

/** Keeps the handles in line at points that say so, after something beside them moved. */
export function settle(sketch: Sketch, places: Places): Sketch {
  let next = sketch;
  for (const { id, type } of sketch.points) {
    if (type !== "symmetric" && type !== "smooth") continue;
    for (const end of endsAt(next, id)) {
      if (!isCurveEnd(end)) continue;
      const handle = end.shape[handleField(end.side)];
      const partner = partnerOf(next, end);
      if (!handle || !partner || isCurveEnd(partner)) continue;
      const way = times(wayOut(places, partner), -1);
      const turned = withLength(way, lengthOf(handle));
      if (lengthOf(turned) > NOTHING && lengthOf(minus(turned, handle)) > 1e-5)
        next = replaceShape(next, withHandle(end.shape, end.side, turned));
    }
  }
  return next;
}

/** How short a handle beside a straight line can get, as a part of the way to the other end. */
const SHORTEST = 0.02;

/** Moves one handle. What the one across the point does follows from the point's type. */
export function setHandle(
  sketch: Sketch,
  places: Places,
  curve: string,
  side: Side,
  to: Position,
): Sketch {
  const shape = sketch.shapes.find(({ id }) => id === curve);
  if (shape?.kind !== "curve") return sketch;
  const point = shape[side];
  const partner = partnerOf(sketch, { shape, side });
  const was = typeOf(sketch, point);
  const next = replaceShape(sketch, withHandle(shape, side, to));
  if (was === "corner" || was === "free") return withType(next, point, "free");
  // Pulling at a handle that was worked out makes it your own. It stays in line.
  const typed = was === "automatic" ? withType(next, point, "smooth") : next;
  // Without any length there would be nothing left to pull on.
  if (lengthOf(to) < NOTHING) return sketch;
  if (!partner) return typed;
  if (!isCurveEnd(partner)) {
    // A straight line or arc holds the direction, so only the length follows.
    const way = times(wayOut(places, partner), -1);
    const least = spanOf(places, { shape, side }) * SHORTEST;
    const along = Math.max(to[0] * way[0] + to[1] * way[1], least);
    return replaceShape(typed, withHandle(shape, side, withLength(way, along)));
  }
  const length = was === "symmetric" ? lengthOf(to) : lengthOf(handleAt(sketch, places, partner));
  // With both ends of one curve at this point, the handle that was just set has to stay.
  const across = partner.shape.id === curve ? withHandle(shape, side, to) : partner.shape;
  return replaceShape(typed, withHandle(across, partner.side, withLength(to, -length)));
}

export const TYPES: { type: PointType; name: string; help: string }[] = [
  { type: "corner", name: "Corner", help: "No handles, so lines meet at an angle." },
  { type: "automatic", name: "Automatic", help: "Smooth. The handles are worked out for you." },
  { type: "symmetric", name: "Symmetric", help: "Handles in line, and equally long." },
  { type: "smooth", name: "Smooth", help: "Handles in line, each with its own length." },
  { type: "free", name: "Free", help: "Each handle goes its own way." },
];

/** Why a point can't have a type, or nothing. Undefined ends mean that types don't matter there. */
export function whyNotType(sketch: Sketch, id: string, type: PointType) {
  if (type === typeOf(sketch, id)) return undefined;
  const ends = endsAt(sketch, id);
  if (isKeptSmooth(sketch, id))
    return "A constraint keeps the lines tangent here. Delete that first.";
  if (ends.some(({ shape }) => shape.kind === "curve" && isProjection(sketch, shape.id)))
    return "The curve here is projected, so it has the shape of what it came from.";
  if (type === "corner") return undefined;
  if (type !== "free" && ends.length > 2) return "Only works where no more than two lines meet.";
  if (!ends.some(({ shape }) => shape.kind === "curve" || canBend(sketch, shape)))
    return "A constraint or dimension keeps the lines here straight. Delete that first.";
  return undefined;
}

const canBend = (sketch: Sketch, shape: Shape) =>
  shape.kind === "line" && !isHeld(sketch, shape.id);

/** Whether a line or curve ends at this point, so that its type makes a difference. */
export const hasType = (sketch: Sketch, id: string) =>
  endsAt(sketch, id).some(({ shape }) => isLoose(shape));

/** Gives a point another type. Lines beside it become curves if it needs that. */
export function setType(sketch: Sketch, places: Places, id: string, type: PointType): Sketch {
  if (type === typeOf(sketch, id) || whyNotType(sketch, id, type)) return sketch;
  let next = sketch;
  if (type === "corner" || type === "automatic") {
    for (const { shape, side } of endsAt(sketch, id)) {
      const now = next.shapes.find((each) => each.id === shape.id);
      if (now?.kind === "curve") next = replaceShape(next, withHandle(now, side, undefined));
      else if (type === "automatic" && now?.kind === "line" && canBend(sketch, now))
        next = bendAt(next, places, now, id);
    }
    return straightenAt(withType(next, id, type), id);
  }
  // Start from the handles there are, or else from what an automatic point would do.
  for (const { shape } of endsAt(sketch, id)) {
    if (shape.kind === "line" && canBend(sketch, shape)) next = bendAt(next, places, shape, id);
  }
  const ends = endsAt(next, id).filter(isCurveEnd);
  const handles = ends.map((end) => {
    const own = handleAt(next, places, end);
    if (lengthOf(own) > NOTHING) return own;
    const worked = automaticHandle(next, places, end);
    if (lengthOf(worked) > NOTHING) return worked;
    return times(wayOut(places, end), spanOf(places, end) * REACH);
  });
  const [a, b] = handles;
  if (type !== "free" && a && b) {
    const way = minus(withLength(a, 1), withLength(b, 1));
    const middle = (lengthOf(a) + lengthOf(b)) / 2;
    const isEven = type === "symmetric";
    // Two that point the same way have nothing between them, so the first one leads.
    const lead = lengthOf(way) < 1e-3 ? a : way;
    handles[0] = withLength(lead, isEven ? middle : lengthOf(a));
    handles[1] = withLength(lead, -(isEven ? middle : lengthOf(b)));
  }
  ends.forEach(({ shape, side }, index) => {
    // Both ends can belong to the same curve.
    const now = next.shapes.find((each) => each.id === shape.id);
    if (now?.kind === "curve") next = replaceShape(next, withHandle(now, side, handles[index]));
  });
  return settle(withType(next, id, type), places);
}

/** Why a line can't be bent or a curve straightened, or nothing. */
export const whyNotBend = (sketch: Sketch, id: string) =>
  isHeld(sketch, id) ? "A constraint or dimension holds its shape. Delete that first." : undefined;

/** Turns a line into a curve, or a curve into a line. */
export function bendOrStraighten(sketch: Sketch, places: Places, id: string): Sketch {
  const shape = sketch.shapes.find((each) => each.id === id);
  if (!shape || whyNotBend(sketch, id)) return sketch;
  if (shape.kind === "curve") {
    // An automatic point would go on bending it, but that only matters to a curve.
    return settle(toLine(sketch, shape), places);
  }
  if (shape.kind !== "line") return sketch;
  let next = toCurve(sketch, shape);
  for (const side of ["start", "end"] as const) {
    const point = shape[side];
    const type = typeOf(sketch, point);
    if (type === "automatic") continue;
    const curve = next.shapes.find((each) => each.id === id);
    if (curve?.kind !== "curve") break;
    const end = { shape: curve, side };
    const partner = partnerOf(next, end);
    const span = spanOf(places, end);
    const smooth = partner ? smoothHandle(next, places, type, partner, span) : ([0, 0] as Position);
    // It starts out straight, with handles to pull on.
    const handle = lengthOf(smooth) > NOTHING ? smooth : times(wayOut(places, end), span * REACH);
    next = replaceShape(next, withHandle(curve, side, handle));
    if (type === "corner") next = withType(next, point, "free");
  }
  return next;
}

export function switchConstruction(sketch: Sketch, ids: string[]): Sketch {
  const those = new Set(ids);
  const all = sketch.shapes.filter(({ id }) => those.has(id));
  const isOn = !all.every(({ construction }) => construction);
  return {
    ...sketch,
    shapes: sketch.shapes.map((shape) => {
      if (!those.has(shape.id)) return shape;
      const { construction: _, ...rest } = shape;
      return isOn ? { ...rest, construction: true } : rest;
    }),
  };
}

// Deleting

/** Every point that a shape is drawn with. */
export const pointsOf = (shape: Shape) =>
  shape.kind === "circle"
    ? [shape.center]
    : [
        shape.start,
        shape.end,
        ...(shape.kind === "arc" ? [shape.center] : []),
        ...(shape.kind === "conic" ? [shape.corner] : []),
      ];

/** What is selected, without the points that come with a shape that is selected too, as in a box. */
export function withoutOwnPoints(sketch: Sketch, ids: string[]) {
  const own = new Set(sketch.shapes.filter(({ id }) => ids.includes(id)).flatMap(pointsOf));
  return ids.filter((id) => !own.has(id));
}

/** Whether a shape, constraint or dimension needs this point. */
export const isUsed = (sketch: Sketch, id: string) =>
  sketch.shapes.some((shape) => pointsOf(shape).includes(id)) ||
  [...sketch.constraints, ...sketch.dimensions].some((rule) => refersTo(rule, new Set([id])));

/** A polygon can do without its center, but every side has to be there. */
const withoutRules = (sketch: Sketch, gone: Set<string>): Sketch => ({
  ...sketch,
  constraints: sketch.constraints.flatMap((rule): Rule<"constraints">[] => {
    if (gone.has(rule.id)) return [];
    if (rule.kind !== "polygon" || !rule.center || !gone.has(rule.center))
      return refersTo(rule, gone) ? [] : [rule];
    const { center: _, ...rest } = rule;
    return refersTo(rest, gone) ? [] : [rest];
  }),
  dimensions: sketch.dimensions.filter((rule) => !refersTo(rule, gone) && !gone.has(rule.id)),
});

/**
 * Takes out points and shapes, and what can't be there without them: the lines at a point, points
 * that nothing uses any more, and constraints and dimensions. Those can go by themselves too.
 * `kept` are points to leave alone.
 */
export function remove(sketch: Sketch, ids: string[], kept: string[] = []): Sketch {
  const gone = new Set(ids);
  const isGone = (shape: Shape) =>
    gone.has(shape.id) || pointsOf(shape).some((point) => gone.has(point));
  const left = sketch.shapes.filter((shape) => !isGone(shape));
  const removed = sketch.shapes.filter(isGone);
  for (const { id } of removed) gone.add(id);
  // The center of a polygon goes once all of its sides do, like the center of a circle.
  const centers = (areUsed: boolean) =>
    sketch.constraints.flatMap((rule) =>
      rule.kind === "polygon" && rule.center && areUsed !== rule.items.every((id) => gone.has(id))
        ? [rule.center]
        : [],
    );
  const used = new Set([...left.flatMap(pointsOf), ...centers(true), ...kept]);
  for (const point of [...removed.flatMap(pointsOf), ...centers(false)])
    if (!used.has(point)) gone.add(point);
  const points = sketch.points.filter(({ id }) => !gone.has(id));
  return withoutRules({ ...sketch, points, shapes: left }, gone);
}

/** Takes out a point and closes the gap, keeping the shape as it was as well as one curve can. */
export function dissolve(sketch: Sketch, places: Places, id: string): Sketch | string {
  const ends = endsAt(sketch, id);
  const [a, b] = ends;
  if (!a) return remove(sketch, [id]);
  if (
    sketch.shapes.some(
      (shape) => shape.kind !== "line" && shape.kind !== "curve" && pointsOf(shape).includes(id),
    )
  )
    return "Only lines and curves can close the gap. Delete it instead.";
  if (!b) return remove(sketch, [id]);
  if (ends.length > 2) return "More than two lines meet here, so there's no one gap to close.";
  const [from, to] = [a, b].map(({ shape, side }) => shape[farSide(side)]);
  if (!from || !to || from === to || from === id || to === id)
    return "There would be nothing left. Delete it instead.";
  const first = sketch.shapes.find(({ id: each }) => each === a.shape.id);
  if (!first || !isLoose(first)) return sketch;

  if ((a.shape.construction === true) !== (b.shape.construction === true))
    return "One of these is a construction line, so they can't be one line. Delete it instead.";

  const handle = ({ shape, side }: End) =>
    shape.kind === "curve" ? handleAt(sketch, places, { shape, side }) : ([0, 0] as Position);
  /** The other end's handle, unless that point works it out by itself. */
  const outer = ({ shape, side }: End) =>
    shape.kind === "curve" &&
    (typeOf(sketch, shape[farSide(side)]) !== "automatic" || shape[handleField(farSide(side))])
      ? handle({ shape, side: farSide(side) })
      : undefined;
  // Adding a point to a curve splits it in this ratio, so this undoes that exactly.
  const [before, after] = [lengthOf(handle(a)), lengthOf(handle(b))];
  const isBent = before > NOTHING && after > NOTHING;
  const [near, far] = isBent ? [before, after] : [spanOf(places, a), spanOf(places, b)];
  const share = near + far > NOTHING ? near / (near + far) : 0.5;
  const isLine = a.shape.kind === "line" && b.shape.kind === "line";
  if (
    isLine &&
    sketch.shapes.some(
      (each) =>
        each.kind === "line" &&
        ((each.start === from && each.end === to) || (each.start === to && each.end === from)),
    )
  )
    return "There is already a line across the gap. Delete it instead.";

  // It keeps the direction of the first one, as an area can count on that.
  const isForward = a.side === "end";
  const [startHandle, endHandle] = [
    outer(a) && times(outer(a)!, 1 / share),
    outer(b) && times(outer(b)!, 1 / (1 - share)),
  ];
  const { name, construction } = first;
  const drawing = a.shape.drawing === b.shape.drawing ? first.drawing : undefined;
  const base = {
    id: first.id,
    ...(name && { name }),
    ...(drawing && { drawing }),
    start: isForward ? from : to,
    end: isForward ? to : from,
    ...(construction && { construction }),
  };
  let joined: Line | Curve = { ...base, kind: "line" };
  if (!isLine) {
    joined = withHandle({ ...base, kind: "curve" }, isForward ? "start" : "end", startHandle);
    joined = withHandle(joined, isForward ? "end" : "start", endHandle);
  }
  const gone = new Set([id, b.shape.id]);
  const next = replaceShape(
    {
      ...sketch,
      points: sketch.points.filter((point) => point.id !== id),
      shapes: sketch.shapes.filter((shape) => shape.id !== b.shape.id),
    },
    joined,
  );
  // What was said about the first one was about a shorter line.
  const freed = withoutRules(next, new Set([...gone, first.id]));
  return settle(straightenAt(evenOut(freed, places, [from, to]), base.start), places);
}

/** A symmetric point whose handles aren't equally long any more is a smooth one. */
function evenOut(sketch: Sketch, places: Places, points: string[]): Sketch {
  let next = sketch;
  for (const id of points) {
    if (typeOf(next, id) !== "symmetric") continue;
    const [a, b] = endsAt(next, id).filter(isCurveEnd);
    if (!a || !b) continue;
    const [one, other] = [a, b].map((end) => lengthOf(handleAt(next, places, end)));
    if (Math.abs(one! - other!) > 1e-5) next = withType(next, id, "smooth");
  }
  return next;
}

/** The constraints and dimensions that are in the first sketch and not in the second. */
export function rulesLost(before: Sketch, after: Sketch) {
  const left = new Set([...after.constraints, ...after.dimensions].map(({ id }) => id));
  const lost = (rules: { id: string }[]) =>
    rules.filter(({ id }) => !left.has(id)).map(({ id }) => id);
  return { constraints: lost(before.constraints), dimensions: lost(before.dimensions) };
}

// Adding a point

/** Constraints that are as true for half of a line or arc. Any other kind needs all of it. */
const FITS_HALF = new Set<string>([
  "horizontal",
  "vertical",
  "coincident",
  "tangent",
  "parallel",
  "perpendicular",
]);

/** Why a point can't be added to a shape, or nothing. */
export function whyNotSplit(sketch: Sketch, id: string) {
  const those = new Set([id]);
  // Half of a line lies on the same endless line, but half of a curve is something else.
  const isCurve = sketch.shapes.some(
    (shape) => shape.id === id && (shape.kind === "curve" || shape.kind === "conic"),
  );
  return (isCurve && isTied(sketch, id)) ||
    withoutPolygon(sketch, id).constraints.some(
      (rule) => !FITS_HALF.has(rule.kind) && refersTo(rule, those),
    )
    ? "A constraint needs this in one piece. Delete that first."
    : undefined;
}

/** What said something about a whole line goes on saying it about the points at its ends. */
function aboutEnds(sketch: Sketch, { id, start, end }: Line): Sketch {
  const move = <Each extends Rule>(rule: Each): Each =>
    ["horizontal", "vertical", "distance"].includes(rule.kind) &&
    rule.items.length === 1 &&
    rule.items[0] === id
      ? { ...rule, items: [start, end] }
      : rule;
  return {
    ...sketch,
    constraints: sketch.constraints.map(move),
    dimensions: sketch.dimensions.map(move),
  };
}

const between = (a: Position, b: Position, t: number): Position => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];

/**
 * Both halves get a corner and rho that keep them on the whole. What held the corner that it had goes
 * with that, unless something else uses it.
 */
function splitConic(
  file: EcadFile,
  sketch: Sketch,
  places: Places,
  shape: Conic,
  t: number,
  rho: number,
) {
  const ends = endsOf(places, shape);
  if (!ends) return undefined;
  const point = newItemId(file, sketch, "p");
  const [one, other] = [partOf(ends, rho, 0, t), partOf(ends, rho, t, 1)];
  const { name: _, ...rest } = shape;
  let next: Sketch = {
    ...sketch,
    points: [...sketch.points, { id: point, at: tidySpot(conicAt(ends, rho, t)) }],
  };
  const second = newItemId(file, next, "k");
  const corner = (at: Position) => {
    const id = newItemId(file, next, "p");
    next = { ...next, points: [...next.points, { id, at: tidySpot(at) }] };
    return id;
  };
  const halves: Conic[] = [
    { ...shape, end: point, rho: one.rho, corner: corner(one.corner) },
    { ...rest, id: second, start: point, rho: other.rho, corner: corner(other.corner) },
  ];
  next = {
    ...next,
    shapes: next.shapes.flatMap((each) => (each.id === shape.id ? halves : [each])),
  };
  if (!next.shapes.some((each) => pointsOf(each).includes(shape.corner))) {
    const points = next.points.filter(({ id }) => id !== shape.corner);
    next = withoutRules({ ...next, points }, new Set([shape.corner]));
  }
  return { sketch: next, point, second };
}

/** Makes a conic go further towards its corner, or less far. */
export function setRho(sketch: Sketch, id: string, rho: Conic["rho"]): Sketch {
  const shape = sketch.shapes.find((each) => each.id === id);
  return shape?.kind === "conic" ? replaceShape(sketch, { ...shape, rho }) : sketch;
}

/**
 * Adds a point to a line, arc, curve or conic, `t` of the way along, without changing how it looks. Only
 * between two automatic points the new one is automatic too, and that moves the curve a little. The
 * first half keeps the id. Gives back the new point's id too. `rhos` is what the formulas of conics come to.
 */
export function split(
  file: EcadFile,
  sketch: Sketch,
  places: Places,
  id: string,
  t: number,
  rhos?: ReadonlyMap<string, number>,
): { sketch: Sketch; point: string; second: string } | undefined {
  const shape = sketch.shapes.find((each) => each.id === id);
  if (!shape || shape.kind === "circle" || whyNotSplit(sketch, id)) return undefined;
  const [start, end] = [places.get(shape.start), places.get(shape.end)];
  if (!start || !end || t <= 0 || t >= 1) return undefined;
  const point = newItemId(file, sketch, "p");
  const add = (at: Position, type?: PointType): Sketch => ({
    ...sketch,
    points: [...sketch.points, { id: point, at: tidySpot(at), ...(type && { type }) }],
  });
  /** Puts the two halves where the whole was. */
  const halve = (next: Sketch, first: Shape, second: Shape): Sketch => ({
    ...next,
    shapes: next.shapes.flatMap((each) => (each.id === id ? [first, second] : [each])),
  });
  if (shape.kind === "line") {
    const next = aboutEnds(withoutPolygon(add(between(start, end, t)), id), shape);
    const second: Line = { ...shape, id: newItemId(file, next, "l"), start: point };
    delete second.name;
    return { sketch: halve(next, { ...shape, end: point }, second), point, second: second.id };
  }
  if (shape.kind === "arc") {
    const center = places.get(shape.center);
    if (!center) return undefined;
    const angleOf = (at: Position) => Math.atan2(at[1] - center[1], at[0] - center[0]);
    const [from, to] = [angleOf(start), angleOf(end)];
    const angle = from + (to > from ? to - from : to - from + 2 * Math.PI) * t;
    const radius = lengthOf(minus(start, center));
    const next = add([center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)]);
    const second = { ...shape, id: newItemId(file, next, "a"), start: point };
    delete second.name;
    return { sketch: halve(next, { ...shape, end: point }, second), point, second: second.id };
  }

  if (shape.kind === "conic")
    return splitConic(file, sketch, places, shape, t, rhoOf(shape, { rhos }));

  // De Casteljau: the two halves lie exactly on the whole.
  const out = handleAt(sketch, places, { shape, side: "start" });
  const back = handleAt(sketch, places, { shape, side: "end" });
  const [a, b, c] = [
    between(start, plus(start, out), t),
    between(plus(start, out), plus(end, back), t),
    between(plus(end, back), end, t),
  ];
  const [d, e] = [between(a, b, t), between(b, c, t)];
  const at = between(d, e, t);
  const areAutomatic = [shape.start, shape.end].every(
    (each, index) =>
      typeOf(sketch, each) === "automatic" && !shape[handleField(index ? "end" : "start")],
  );
  const next = add(at, areAutomatic ? "automatic" : "smooth");
  const second: Curve = { ...shape, id: newItemId(file, next, "s"), start: point };
  delete second.name;
  if (areAutomatic)
    return { sketch: halve(next, { ...shape, end: point }, second), point, second: second.id };
  const halves = halve(
    next,
    withHandle(withHandle({ ...shape, end: point }, "start", times(out, t)), "end", minus(d, at)),
    withHandle(withHandle(second, "start", minus(e, at)), "end", times(back, 1 - t)),
  );
  // An automatic point would work its handle out again, and bend what was there.
  let kept = halves;
  for (const each of [shape.start, shape.end])
    if (typeOf(halves, each) === "automatic") kept = ownHandles(kept, sketch, places, each, id);
  return { sketch: evenOut(kept, places, [shape.start, shape.end]), point, second: second.id };
}

/** The line that is left of the two at a point once they are one, and the one that goes into it. */
export function joinedAt(sketch: Sketch, point: string): { joined: [string, string] } | undefined {
  const [a, b] = endsAt(sketch, point);
  return a && b && { joined: [a.shape.id, b.shape.id] };
}

/**
 * What an area is called once the two lines at a point are one, which has the id of the first of them.
 * `aroundSplit.ts` is for the other way round, and `reshape.py` does both.
 */
export function aroundJoined(sketch: Sketch, point: string) {
  const [a, b] = endsAt(sketch, point);
  return (around: string[]) => {
    if (!a || !b) return around;
    const [kept, gone] = [a.shape.id, b.shape.id];
    const [same, other] = a.side === b.side ? [`-${kept}`, kept] : [kept, `-${kept}`];
    const names = around.map((name) => (name === gone ? same : name === `-${gone}` ? other : name));
    // They were beside each other, so now it is there twice.
    return names.filter(
      (name, index) =>
        name !== names.at(index - 1) ||
        names.length === 1 ||
        around[index] === around.at(index - 1),
    );
  };
}

/** Makes an automatic point smooth, with the handles it has now, so that new lines don't change it. */
export const keepHandles = (sketch: Sketch, places: Places, point: string) =>
  ownHandles(sketch, sketch, places, point, "");

/** Writes down what an automatic point had worked out, for the curve that isn't being split. */
function ownHandles(next: Sketch, was: Sketch, places: Places, point: string, but: string): Sketch {
  let kept = next;
  for (const end of endsAt(was, point)) {
    const now = kept.shapes.find(({ id }) => id === end.shape.id);
    if (end.shape.id === but || !isCurveEnd(end) || now?.kind !== "curve") continue;
    kept = replaceShape(kept, withHandle(now, end.side, handleAt(was, places, end)));
  }
  return withType(kept, point, "smooth");
}
