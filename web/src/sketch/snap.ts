import type { Position, Sketch } from "@/format";

import type { Place } from "./built";
import { solvedIn } from "./built";
import { nearestOn } from "./fine";
import { linesOf } from "./lines";

/** How near the mouse has to be, in pixels. */
const POINT_REACH = 13;
const LINE_REACH = 9;
/** Closer together than this, in pixels, the first one wins. */
const SAME_PLACE = 0.5;

export interface SnapPoint {
  at: Position;
  /** What to call it, such as "Corner". */
  name: string;
  /** Its id, if it is one of the sketch's own points. */
  id?: string;
}

export interface SnapLine {
  points: Position[];
  center?: Position;
  name: string;
}

export interface Targets {
  points: SnapPoint[];
  lines: SnapLine[];
}

export interface Snapped {
  at: Position;
  /** What it landed on, if that is something other than the grid. */
  name?: string;
  id?: string;
}

/** Without rounding error, such as 0.30000000000000004. */
export const tidy = (value: number) => Math.round(value * 1e6) / 1e6 + 0;
export const tidySpot = ([x, y]: Position): Position => [tidy(x), tidy(y)];

const isAt = (a: Position, b: Position) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

const middleOf = ([[ax, ay], [bx, by]]: [Position, Position]): Position => [
  (ax + bx) / 2,
  (ay + by) / 2,
];

/** The points that stand out on a line: its ends, its middle or its center. */
function pointsOn({ points, center }: Omit<SnapLine, "name">, endName?: string): SnapPoint[] {
  const [start, end] = [points[0], points.at(-1)];
  if (!start || !end) return [];
  const isClosed = isAt(start, end);
  return [
    ...(endName && !isClosed ? [start, end].map((at) => ({ at, name: endName })) : []),
    ...(points.length === 2 ? [{ at: middleOf([start, end]), name: "Middle" }] : []),
    ...(center ? [{ at: center, name: "Center" }] : []),
  ];
}

/** Everything a point can land on. `ignored` are the ids of what is being drawn or dragged. */
export function targetsOf(sketch: Sketch, { outline }: Place, ignored: string[] = []): Targets {
  const solved = solvedIn(sketch);
  const moving = new Set(ignored);
  const own = linesOf(sketch, solved).filter(({ id }) => !moving.has(id));
  const points = sketch.points.flatMap(({ id }): SnapPoint[] => {
    const at = solved.points.get(id);
    return at && !moving.has(id) ? [{ at, name: "Point", id }] : [];
  });
  return {
    points: [
      ...points,
      { at: [0, 0], name: "Origin" },
      ...outline.flatMap((edge) => pointsOn(edge, "Corner")),
      ...own.flatMap((line) => pointsOn(line)),
    ],
    lines: [
      ...own.map(({ points: along, center }) => ({ points: along, center, name: "On line" })),
      ...outline.map((edge) => ({ ...edge, name: "On edge" })),
    ],
  };
}

const clamp = (value: number, a: number, b: number) =>
  Math.min(Math.max(value, Math.min(a, b)), Math.max(a, b));

/** How far from a place something can be, in mm, to be within reach of the mouse there. */
function reachAt(at: Position, toPixel: (spot: Position) => { x: number; y: number }) {
  const small = 1e-3;
  const from = toPixel(at);
  const [x, y] = [toPixel([at[0] + small, at[1]]), toPixel([at[0], at[1] + small])];
  const [a, b] = [(x.x - from.x) / small, (x.y - from.y) / small];
  const [c, d] = [(y.x - from.x) / small, (y.y - from.y) / small];
  // At least this many pixels for a mm, whichever way that goes. Further away it can be a bit less.
  const least = Math.abs(a * d - b * c) / Math.hypot(a, b, c, d);
  return (2 * LINE_REACH) / least;
}

/** The place on a line that is nearest. On a level or upright line it also keeps to the grid. */
function landOn(
  { points, center }: SnapLine,
  at: Position,
  round: (value: number) => number,
  within: number,
) {
  const best = nearestOn(points, at, within);
  if (best.off === Infinity) return undefined;
  const [start, end] = [points[0], points[1]];
  if (!start || !end) return undefined;
  if (points.length === 2) {
    if (Math.abs(start[1] - end[1]) < 1e-6)
      return [clamp(round(at[0]), start[0], end[0]), start[1]] satisfies Position;
    if (Math.abs(start[0] - end[0]) < 1e-6)
      return [start[0], clamp(round(at[1]), start[1], end[1])] satisfies Position;
  }
  if (!center) return best.at;
  // The pieces of a round edge cut its corners, so go out to its real radius.
  const radius = Math.hypot(start[0] - center[0], start[1] - center[1]);
  const [dx, dy] = [best.at[0] - center[0], best.at[1] - center[1]];
  const stretch = radius / (Math.hypot(dx, dy) || 1);
  return [center[0] + dx * stretch, center[1] + dy * stretch] satisfies Position;
}

/**
 * Where a point lands when the mouse is at `at`. It only helps with placing, and ties nothing
 * together.
 */
export function snap(
  at: Position,
  targets: Targets,
  {
    isOn,
    step,
    toPixel,
  }: {
    isOn: boolean;
    /** The squares in millimeters, whether they show, and the size that suits the zoom. */
    step: { size: number; usual: number; shows: boolean };
    toPixel: (spot: Position) => { x: number; y: number };
  },
): Snapped {
  // Half squares, or fine enough to look free.
  const unit = isOn && step.shows ? step.size / 2 : step.usual / 100;
  const round = (value: number) => Math.round(value / unit) * unit;
  /** The grid can move it onto a point, such as the end of a line. */
  const pointAt = (spot: Position) => targets.points.find((each) => isAt(each.at, spot));
  if (isOn) {
    const mouse = toPixel(at);
    const offBy = (spot: Position) => {
      const { x, y } = toPixel(spot);
      return Math.hypot(x - mouse.x, y - mouse.y);
    };
    let best: { off: number; point: SnapPoint } | undefined;
    for (const point of targets.points) {
      const off = offBy(point.at);
      if (off < Math.min(POINT_REACH, (best?.off ?? Infinity) - SAME_PLACE)) best = { off, point };
    }
    if (best) return { ...best.point, at: tidySpot(best.point.at) };
    let nearest: { off: number; at: Position; name: string } | undefined;
    const within = reachAt(at, toPixel);
    for (const line of targets.lines) {
      // By how far away the line itself is, however far along it the grid moves the point.
      const free = landOn(line, at, (value) => value, within);
      const spot = free && landOn(line, at, round, within);
      if (!free || !spot) continue;
      const off = offBy(free);
      if (off < Math.min(LINE_REACH, nearest?.off ?? Infinity))
        nearest = { off, at: spot, name: line.name };
    }
    if (nearest) {
      const { at: spot, name } = nearest;
      return { name, ...pointAt(spot), at: tidySpot(spot) };
    }
  }
  const spot: Position = [round(at[0]), round(at[1])];
  return { ...(isOn && pointAt(spot)), at: tidySpot(spot) };
}
