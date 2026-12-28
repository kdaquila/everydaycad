import type { Arc, Conic, Curve, Line, Point, Position, Sketch } from "@/format";

/* Where the handles of a curve are, and what the type of a point says about them. */

export type PointType = NonNullable<Point["type"]>;
export type Side = "start" | "end";
export type Places = ReadonlyMap<string, Position>;

/** One end of a line, arc, curve or conic. */
export interface End<Shape = Line | Arc | Curve | Conic> {
  shape: Shape;
  side: Side;
}

const SIDES = ["start", "end"] as const;
/** The handle that a point works out reaches this part of the way to the next point. */
export const REACH = 1 / 3;
/** Shorter than this, in millimeters, is no length at all. */
export const NOTHING = 1e-6;

export const minus = (a: Position, b: Position): Position => [a[0] - b[0], a[1] - b[1]];
export const plus = (a: Position, b: Position): Position => [a[0] + b[0], a[1] + b[1]];
export const times = ([x, y]: Position, by: number): Position => [x * by, y * by];
export const lengthOf = ([x, y]: Position) => Math.hypot(x, y);

/** The same way, with this length. Nothing stays nothing. */
export function withLength(way: Position, length: number): Position {
  const now = lengthOf(way);
  return now < NOTHING ? [0, 0] : times(way, length / now);
}

export const farSide = (side: Side): Side => (side === "start" ? "end" : "start");
export const handleField = (side: Side) => `${side}_handle` as const;

/** Every line, arc, curve and conic that ends at a point. */
export const endsAt = (sketch: Sketch, point: string): End[] =>
  sketch.shapes.flatMap((shape) =>
    shape.kind === "circle"
      ? []
      : SIDES.filter((side) => shape[side] === point).map((side) => ({ shape, side })),
  );

/** What goes on from this end, if that is exactly one thing. Construction lines don't count. */
export function partnerOf(sketch: Sketch, { shape, side }: End): End | undefined {
  const isGuide = shape.construction === true;
  const others = endsAt(sketch, shape[side]).filter(
    (other) =>
      (other.shape.construction === true) === isGuide &&
      !(other.shape.id === shape.id && other.side === side),
  );
  return others.length === 1 ? others[0] : undefined;
}

/** The type a point has. One without a type can still have handles, from another program. */
export function typeOf(sketch: Sketch, id: string): PointType {
  const type = sketch.points.find((point) => point.id === id)?.type;
  if (type) return type;
  const hasHandle = endsAt(sketch, id).some(
    ({ shape, side }) => shape.kind === "curve" && shape[handleField(side)],
  );
  return hasHandle ? "free" : "corner";
}

/** Which way a line, arc or conic leaves its end, with a length of 1. */
export function wayOut(places: Places, { shape, side }: End): Position {
  const here = places.get(shape[side]);
  if (!here) return [0, 0];
  if (shape.kind === "arc") {
    const center = places.get(shape.center);
    if (!center) return [0, 0];
    const [x, y] = withLength(minus(here, center), 1);
    // Arcs go counter-clockwise from their start.
    return side === "start" ? [-y, x] : [y, -x];
  }
  if (shape.kind === "conic") {
    // Its corner can be right on an end.
    const way = withLength(minus(places.get(shape.corner) ?? here, here), 1);
    if (lengthOf(way) > NOTHING) return way;
  }
  const there = places.get(shape[farSide(side)]);
  return there ? withLength(minus(there, here), 1) : [0, 0];
}

/** How far it is from one end to the other, in a straight line. */
export function spanOf(places: Places, { shape }: End) {
  const [start, end] = [places.get(shape.start), places.get(shape.end)];
  return start && end ? lengthOf(minus(end, start)) : 0;
}

/**
 * The handle that an automatic point gives a curve. It goes in line with a straight line, arc or conic
 * on the other side, and evenly between two curves. `docs/file-format.md` describes this too.
 */
export function automaticHandle(sketch: Sketch, places: Places, end: End): Position {
  const partner = partnerOf(sketch, end);
  if (!partner) return [0, 0];
  const back = wayOut(places, partner);
  const way = partner.shape.kind === "curve" ? minus(wayOut(places, end), back) : times(back, -1);
  return withLength(way, spanOf(places, end) * REACH);
}

/** Where a curve's handle is, from its own point. */
export function handleAt(sketch: Sketch, places: Places, end: End<Curve>): Position {
  const own = end.shape[handleField(end.side)];
  if (own) return own;
  const point = sketch.points.find(({ id }) => id === end.shape[end.side]);
  return point?.type === "automatic" ? automaticHandle(sketch, places, end) : [0, 0];
}
