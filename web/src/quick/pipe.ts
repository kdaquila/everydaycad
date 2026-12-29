import { Vector3 } from "three";

import type { PlanePlace, PointRef, Position } from "@/format";
import { savedSolids } from "@/hole/look";
import { fits } from "@/model/fits";
import { isOnlyCounted } from "@/model/selection";
import { itemIn } from "@/plane/bases";
import { endsOf, leaning } from "@/plane/lean";
import { squarePlane, upward } from "@/plane/maths";
import { placeOf, solvedIn } from "@/sketch/built";
import { handleAt } from "@/sketch/handles";
import { type Plane, planeOf, toSketch, toSpace } from "@/sketch/plane";
import { tidySpot } from "@/sketch/snap";

/*
 * Where a pipe starts: at an end of its path that a plane can be put square to, as the outline of a
 * sweep has to be. The plane goes by the path wherever it can, and so follows it.
 */

/** A plane square to the path, as the file has it and as the view needs it. */
export interface Start {
  place: PlanePlace;
  plane: Plane;
}

/** One place on a path. */
interface End {
  at: Vector3;
  /** Nothing if no plane can be put there. */
  start?: Start;
  /** Whether that plane goes by the path. If not, it only has numbers. */
  follows: boolean;
}

/** One line, curve or edge. */
interface Run {
  home?: string;
  /** Its two ends. Something that goes all the way round has none. */
  ends: End[];
  /** Where a path that goes all the way round could start on it. */
  between?: End;
}

/** As far apart as two ends can be and still meet. The points of the view are only this exact. */
const NEAR = 1e-3;
/** How far off, in radians, a curve can be from the x or y of what it is drawn on. */
const ALONG = 1e-4;

/** Something flat that the file has a name for. */
interface Flat {
  on: string;
  plane: Plane;
}

/** Straight up from something flat, and square to a curve on it that goes along its x or y there. */
function standing({ on, plane }: Flat, spot: Position, way: Position): Start | undefined {
  const length = Math.hypot(...way);
  const [x, y] = [Math.abs(way[0]), Math.abs(way[1])];
  if (!length || Math.min(x, y) / length > ALONG) return undefined;
  const at = tidySpot(spot);
  const lean = x > y ? { toward_x: 90 } : { toward_y: 90 };
  return {
    place: { kind: "lean", on, ...(at.some(Boolean) && { at }), ...lean },
    plane: leaning(plane, at, lean.toward_x ?? 0, lean.toward_y ?? 0),
  };
}

const straight = (on: string, way: Vector3, at: Vector3, through: PointRef): End => ({
  at,
  start: { place: { kind: "square", on, through }, plane: squarePlane({ at, way }, at) },
  follows: true,
});

const curved = (flat: Flat, spot: Position, way: Position | undefined): End => ({
  at: toSpace(flat.plane, spot),
  start: way && standing(flat, spot, way),
  follows: false,
});

/** Square to the way from one place to another. */
const across = ([ax, ay]: Position, [bx, by]: Position): Position => [ay - by, bx - ax];

/** A shape of a sketch. */
function runInSketch(on: string): Run | undefined {
  const { sketch, shape } = itemIn(on) ?? {};
  const plane = sketch && placeOf(sketch)?.plane;
  if (!sketch || !shape || !plane) return undefined;
  const flat = { on: sketch.on, plane };
  const { points, radii } = solvedIn(sketch);
  const home = sketch.part;
  if (shape.kind === "circle") {
    const center = points.get(shape.center);
    const radius = radii.get(shape.id) ?? shape.radius;
    if (!center) return undefined;
    return { home, ends: [], between: curved(flat, [center[0] + radius, center[1]], [0, 1]) };
  }
  const [start, end] = [points.get(shape.start), points.get(shape.end)];
  if (!start || !end) return undefined;
  if (shape.kind === "line") {
    const [a, b] = [toSpace(plane, start), toSpace(plane, end)];
    const way = b.clone().sub(a).normalize();
    const point = (id: string) => ({ kind: "point", on: `${sketch.id}/${id}` }) as const;
    return {
      home,
      ends: [straight(on, way, a, point(shape.start)), straight(on, way, b, point(shape.end))],
      between: straight(on, way, a.clone().lerp(b, 0.5), { kind: "middle", on }),
    };
  }
  /** The way it leaves an end, whichever way round. */
  const wayAt = (side: "start" | "end"): Position | undefined => {
    const spot = side === "start" ? start : end;
    if (shape.kind === "curve") return handleAt(sketch, points, { shape, side });
    const other = points.get(shape.kind === "arc" ? shape.center : shape.corner);
    if (!other) return undefined;
    return shape.kind === "arc" ? across(other, spot) : [other[0] - spot[0], other[1] - spot[1]];
  };
  return { home, ends: [curved(flat, start, wayAt("start")), curved(flat, end, wayAt("end"))] };
}

/** An edge of a part, as it is saved. */
function runOnPart(on: string): Run | undefined {
  const found = savedSolids().flatMap((solid) =>
    solid.edges.filter((edge) => fits(on, edge, solid.faces)).map((edge) => ({ solid, edge })),
  );
  const [first, ...others] = found;
  if (!first || others.length) return undefined;
  const { solid, edge } = first;
  const home = solid.id;
  const ends = endsOf(edge);
  if (ends) {
    const way = upward(ends[1].clone().sub(ends[0]));
    const atCorner = (at: Vector3): End => {
      const corner = solid.corners.find((each) => new Vector3(...each.at).distanceTo(at) < NEAR);
      // One that can't be told apart from others has no name for the file.
      return corner && !isOnlyCounted(corner.name)
        ? straight(on, way, at, { kind: "corner", on: corner.name })
        : { at, follows: false };
    };
    const middle = ends[0].clone().lerp(ends[1], 0.5);
    return {
      home,
      ends: ends.map(atCorner),
      between: straight(on, way, middle, { kind: "middle", on }),
    };
  }
  const { line, center, closed } = edge;
  const places = [0, line.length - 3].map((index) => new Vector3().fromArray(line, index));
  const face = edge.faces
    .map((index) => solid.faces[index])
    .find((each) => each?.plane && !isOnlyCounted(each.name));
  if (!face?.plane || !center)
    return { home, ends: closed ? [] : places.map((at) => ({ at, follows: false })) };
  const flat = { on: face.name, plane: planeOf(face.plane) };
  const middle = toSketch(flat.plane, new Vector3(...center));
  const [spot, last] = places.map((at) => toSketch(flat.plane, at));
  if (!spot || !last) return undefined;
  if (closed) {
    const radius = edge.radius ?? Math.hypot(spot[0] - middle[0], spot[1] - middle[1]);
    return { home, ends: [], between: curved(flat, [middle[0] + radius, middle[1]], [0, 1]) };
  }
  return { home, ends: [spot, last].map((at) => curved(flat, at, across(middle, at))) };
}

export const runOf = (on: string) => runInSketch(on) ?? runOnPart(on);

export const GONE = "Part of the path is gone. Take that out, or pick another path.";
export const APART = "The pieces of the path don't join up. All of them have to meet, end to end.";
export const SPLIT = "The path splits, or something in it is closed by itself. Leave a piece out.";
export const NO_START =
  "The pipe can't start at a curve like this one. Add a short straight line at one end of the path.";

const isSame = (a: End, b: End) => a.at.distanceTo(b.at) < NEAR;

/** Whether one can be reached from the other, through ends that meet. */
function isJoined(runs: Run[]) {
  const [first, ...rest] = runs;
  let left = rest;
  let reached = first ? [first] : [];
  while (reached.length) {
    const ends = reached.flatMap((run) => run.ends);
    reached = left.filter((run) => run.ends.some((end) => ends.some((each) => isSame(each, end))));
    left = left.filter((run) => !reached.includes(run));
  }
  return !left.length;
}

/** Where a pipe along these starts, or why it can't. The first piece that can be is the one. */
export function startOfPath(path: { on: string }[]): Start | string {
  const runs = path.map(({ on }) => runOf(on));
  const known = runs.filter((run) => run !== undefined);
  if (known.length < runs.length) return GONE;
  const ends = known.flatMap((run) => run.ends);
  const countAt = (end: End) => ends.filter((each) => isSame(each, end)).length;
  if (ends.some((end) => countAt(end) > 2)) return SPLIT;
  if (known.length > 1 && known.some((run) => !run.ends.length)) return SPLIT;
  if (!isJoined(known)) return APART;
  const loose = ends.filter((end) => countAt(end) === 1);
  // One that goes all the way round can start anywhere, but best where there is no turn.
  const places = loose.length ? loose : [...known.flatMap(({ between }) => between ?? []), ...ends];
  const can = places.filter(({ start }) => start);
  return (can.find(({ follows }) => follows) ?? can[0])?.start ?? NO_START;
}
