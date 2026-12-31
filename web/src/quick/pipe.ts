import { Vector3 } from "three";

import type { PlanePlace, PointRef, Position } from "@/format";
import { solidsBefore } from "@/saving/solidsBefore";
import { fits } from "@/model/fits";
import { isOnlyCounted } from "@/model/selection";
import { itemIn } from "@/plane/bases";
import { endsOf, leaning, linePlane } from "@/plane/lean";
import { squarePlane, upward } from "@/plane/maths";
import type { OutsideShape } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { placeOf, solvedIn } from "@/sketch/built";
import { handleAt } from "@/sketch/handles";
import { type Plane, planeOf, toSketch, toSpace } from "@/sketch/plane";
import { homeOf } from "@/state/belonging";
import { currentDocument } from "@/state/file";

/*
 * Where a pipe starts: at an end of its path that a plane can be put square to, as the outline of a
 * sweep has to be. The plane always goes by the path, and so follows it. At a curve, it needs a
 * construction line for that: see `guide.ts`.
 */

/** A plane square to the path, as the view needs it and as the file gets it. */
export interface Start {
  plane: Plane;
  /** The plane in the file, or the line that it needs first. */
  by: { place: PlanePlace } | { guide: Guide };
}

/**
 * A line in a sketch, from where a pipe starts. It goes to the center of a circle or an arc, and
 * along any other curve.
 */
export interface Guide {
  /** The circle or curve of a sketch, such as route/a1, or the edge. */
  on: string;
  /** For an edge: its part, the flat face for a sketch to have it in, and what it is there. */
  edge?: { part: string; face: string; seen: OutsideShape };
  /** The end that it starts at. A circle has none. */
  side?: Side;
  from: Position;
  to: Position;
  /** True along the handle of a curve, which it only has the numbers of. */
  isCopied?: boolean;
}

type Side = "start" | "end";

/** One place on a path. */
interface End {
  at: Vector3;
  /** Nothing if no plane can be put there. */
  start?: Start;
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

const straight = (on: string, way: Vector3, at: Vector3, through: PointRef): End => ({
  at,
  start: { plane: squarePlane({ at, way }, at), by: { place: { kind: "square", on, through } } },
});

/** At a circle or an arc, whose middle the line goes to. */
function round(plane: Plane, guide: Guide): End {
  const line = linePlane(plane, guide.from, guide.to);
  const start = line && { plane: leaning(line, [0, 0], 0, 90), by: { guide } };
  return { at: toSpace(plane, guide.from), start };
}

/** At any other curve, which leaves that end the way that the line goes. */
function bent(plane: Plane, guide: Guide): End {
  const [at, to] = [toSpace(plane, guide.from), toSpace(plane, guide.to)];
  const way = to.sub(at);
  // One without a handle doesn't say which way it goes.
  if (way.length() < NEAR) return { at };
  return { at, start: { plane: squarePlane({ at, way: way.normalize() }, at), by: { guide } } };
}

/** A shape of a sketch. */
function runInSketch(on: string): Run | undefined {
  const { sketch, shape } = itemIn(on) ?? {};
  const plane = sketch && placeOf(sketch)?.plane;
  if (!sketch || !shape || !plane) return undefined;
  const { points, radii } = solvedIn(sketch);
  const home = homeOf(sketch, currentDocument());
  if (shape.kind === "circle") {
    const center = points.get(shape.center);
    const radius = radii.get(shape.id) ?? shape.radius;
    if (!center) return undefined;
    const from: Position = [center[0] + radius, center[1]];
    return { home, ends: [], between: round(plane, { on, from, to: center }) };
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
  const endAt = (side: Side): End => {
    const from = side === "start" ? start : end;
    if (shape.kind === "curve") {
      const [x, y] = handleAt(sketch, points, { shape, side });
      return bent(plane, { on, side, from, to: [from[0] + x, from[1] + y], isCopied: true });
    }
    const to = points.get(shape.kind === "arc" ? shape.center : shape.corner);
    if (!to) return { at: toSpace(plane, from) };
    return (shape.kind === "arc" ? round : bent)(plane, { on, side, from, to });
  };
  return { home, ends: [endAt("start"), endAt("end")] };
}

/** An edge of a part, as it is saved. */
function runOnPart(on: string): Run | undefined {
  const found = solidsBefore().flatMap((solid) =>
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
        : { at };
    };
    const middle = ends[0].clone().lerp(ends[1], 0.5);
    return {
      home,
      ends: ends.map(atCorner),
      between: straight(on, way, middle, { kind: "middle", on }),
    };
  }
  const face = edge.faces
    .map((index) => solid.faces[index])
    .find((each) => each?.plane && !isOnlyCounted(each.name));
  const seen = face?.plane && seenOn(planeOf(face.plane), edge);
  if (!face?.plane || !seen) {
    const places = [0, edge.line.length - 3].map((at) => new Vector3().fromArray(edge.line, at));
    return { home, ends: edge.closed ? [] : places.map((at) => ({ at })) };
  }
  const plane = planeOf(face.plane);
  const guide = { on, edge: { part: home, face: face.name, seen } };
  const [a, b, c, d] = seen.points;
  if (seen.rho !== undefined)
    return {
      home,
      ends: [
        bent(plane, { ...guide, side: "start", from: a, to: b! }),
        bent(plane, { ...guide, side: "end", from: c!, to: b! }),
      ],
    };
  if (seen.radius === undefined)
    return {
      home,
      ends: [
        bent(plane, { ...guide, side: "start", from: a, to: b!, isCopied: true }),
        bent(plane, { ...guide, side: "end", from: d!, to: c!, isCopied: true }),
      ],
    };
  if (edge.closed) {
    const from: Position = [a[0] + seen.radius, a[1]];
    return { home, ends: [], between: round(plane, { ...guide, from, to: a }) };
  }
  return {
    home,
    ends: [
      round(plane, { ...guide, side: "start", from: b!, to: a }),
      round(plane, { ...guide, side: "end", from: c!, to: a }),
    ],
  };
}

/**
 * All of an edge of something flat, as `all_of` in `places.py` has it: the center of a circle, with
 * the ends of an arc, a curve with its handles, or a conic with its corner. Nothing for one that a sketch can't have.
 */
function seenOn(plane: Plane, edge: Solid["edges"][number]): OutsideShape | undefined {
  const spot = (at: Vector3) => toSketch(plane, at);
  if (edge.poles) {
    const [a, b, c, d] = edge.poles.map((at) => spot(new Vector3(...at)));
    return { points: [a!, b!, c!, d!] };
  }
  const { line, center, radius, closed, conic } = edge;
  if (conic && radius === undefined) {
    const [a, b, c] = conic.points.map((at) => spot(new Vector3(...at)));
    return { points: [a!, b!, c!], rho: conic.rho };
  }
  if (!center || radius === undefined) return undefined;
  const middle = spot(new Vector3(...center));
  if (closed) return { points: [middle], radius };
  const count = line.length / 3;
  const [start, half, end] = [0, Math.floor(count / 2), count - 1].map((index) =>
    spot(new Vector3().fromArray(line, index * 3)),
  );
  const turn = ([x, y]: Position) => Math.atan2(y - middle[1], x - middle[0]);
  const after = (at: Position) => (turn(at) - turn(start!) + 4 * Math.PI) % (2 * Math.PI);
  // An arc of a sketch goes counter-clockwise.
  const [from, to] = after(half!) < after(end!) ? [start!, end!] : [end!, start!];
  return { points: [middle, from, to], radius };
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

/**
 * Where a pipe along these starts, or why it can't. Best is a straight piece, which needs no line, and
 * then one that the line can be tied to.
 */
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
  const can = places.flatMap(({ start }) => start ?? []);
  const firm = can.find(({ by }) => "guide" in by && !by.guide.isCopied);
  return can.find(({ by }) => "place" in by) ?? firm ?? can[0] ?? NO_START;
}
