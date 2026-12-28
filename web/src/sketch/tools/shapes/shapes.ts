import type { Position } from "@/format";

import { type Ends, hasBend, rhoThrough } from "../../conic";
import type { Corner, Draft } from "./draft";

/*
 * What each shape adds to a sketch, from the places that were clicked. The Python API adds the same,
 * down to the ids, and sizes on top: `rectangle`, `circle`, `arc`, `conic`, `polygon`, `slot` and `point` in
 * `api.py`. `edits.python.test.ts` compares them.
 *
 * Each gives back whether there was anything to draw. If not, it hasn't added anything.
 */

/** Anything smaller, in millimeters, is nothing. */
const NOTHING = 1e-3;
/** An arc is flat if it bends less than this part of the distance between its ends. */
const FLAT = 1e-3;

const minus = (a: Position, b: Position): Position => [a[0] - b[0], a[1] - b[1]];
const length = ([x, y]: Position) => Math.hypot(x, y);
const inOrder = (a: number, b: number): Position => (a < b ? [a, b] : [b, a]);
const apart = (a: Position, b: Position) => length(minus(a, b));
/** How far `at` is to the left of the way from `a` to `b`. */
function beside(at: Position, a: Position, b: Position) {
  const [dx, dy] = minus(b, a);
  const [x, y] = minus(at, a);
  return (dx * y - dy * x) / Math.hypot(dx, dy);
}

export function addPoint(draft: Draft, [at]: [Corner]) {
  if (at.id) return false;
  draft.point(at);
  return true;
}

export function addRectangle(draft: Draft, [a, b]: [Corner, Corner]) {
  const [left, right] = inOrder(a.at[0], b.at[0]);
  const [low, high] = inOrder(a.at[1], b.at[1]);
  if (right - left < NOTHING || high - low < NOTHING) return false;
  const places: Position[] = [
    [left, low],
    [right, low],
    [right, high],
    [left, high],
  ];
  const points = places.map((at) =>
    draft.point([a, b].find((clicked) => apart(clicked.at, at) < NOTHING) ?? { at }),
  );
  const lines = points.map((point, index) => draft.line(point, points[(index + 1) % 4]!));
  lines.forEach((line, index) => draft.level(index % 2 ? "vertical" : "horizontal", line));
  return true;
}

export function addCircle(draft: Draft, [center, edge]: [Corner, Corner]) {
  const radius = apart(center.at, edge.at);
  if (radius < NOTHING) return false;
  draft.circle(draft.point(center), radius);
  return true;
}

/** From one end to the other, through a third place. That one only says how far it bends. */
export function addArc(draft: Draft, [a, b, through]: [Corner, Corner, Corner]) {
  const across = apart(a.at, b.at);
  if (across < NOTHING) return false;
  const [dx, dy] = minus(b.at, a.at);
  const [x, y] = minus(through.at, a.at);
  const off = beside(through.at, a.at, b.at);
  if (Math.abs(off) < FLAT * across) return false;
  // The center is as far from all three.
  const along = (x * dx + y * dy) / across;
  const out = (along * (along - across) + off * off) / (2 * off);
  const center: Position = [
    a.at[0] + dx / 2 - (dy / across) * out,
    a.at[1] + dy / 2 + (dx / across) * out,
  ];
  if (apart(center, a.at) > across / FLAT) return false;
  const [start, end] = [draft.point(a), draft.point(b)];
  const middle = draft.point({ at: center });
  // An arc always goes counter-clockwise, so one that bends to the left runs the other way.
  if (off < 0) draft.arc(middle, start, end);
  else draft.arc(middle, end, start);
  return true;
}

const endsIn = ([a, b, corner]: readonly [Corner, Corner, Corner, ...Corner[]]): Ends => [
  a.at,
  corner.at,
  b.at,
];
/** Why a conic can't have its corner here, or nothing. */
export function whyNotCorner([a, b, corner]: Corner[]) {
  if (!a || !b || !corner || hasBend(endsIn([a, b, corner]))) return undefined;
  return "Click further away from the line between the ends, so that the curve bends.";
}

/** From one end to the other, towards the corner, and through the last place. */
export function addConic(draft: Draft, places: [Corner, Corner, Corner, Corner]) {
  const [a, b, corner, through] = places;
  const ends = endsIn(places);
  if (!hasBend(ends)) return false;
  const rho = rhoThrough(ends, (!through.id && through.exact) || through.at);
  draft.conic(draft.point(a), draft.point(b), draft.point(corner), rho);
  return true;
}

/** From the center to the first corner. */
export function addPolygon(draft: Draft, [center, first]: [Corner, Corner], sides: number) {
  const radius = apart(center.at, first.at);
  if (radius < NOTHING) return false;
  const [x, y] = center.at;
  const angle = Math.atan2(first.at[1] - y, first.at[0] - x);
  const middle = draft.point(center);
  const corners = Array.from({ length: sides }, (_, index) => {
    if (!index) return draft.point(first);
    const turned = angle + (2 * Math.PI * index) / sides;
    return draft.point({ at: [x + radius * Math.cos(turned), y + radius * Math.sin(turned)] });
  });
  const lines = corners.map((corner, index) => draft.line(corner, corners[(index + 1) % sides]!));
  draft.regular(lines, middle);
  return true;
}

/** From the center of one round end to the center of the other. The third place is on its side. */
export function addSlot(draft: Draft, [a, b, side]: [Corner, Corner, Corner]) {
  const long = apart(a.at, b.at);
  if (long < NOTHING) return false;
  const radius = Math.abs(beside(side.at, a.at, b.at));
  if (radius < NOTHING) return false;
  const [dx, dy] = minus(b.at, a.at);
  const [x, y] = [(-dy / long) * radius, (dx / long) * radius];
  const [from, to] = [draft.point(a), draft.point(b)];
  const corner = ({ at }: Corner, way: number) =>
    draft.point({ at: [at[0] + way * x, at[1] + way * y] });
  const [p, q, r, s] = [corner(a, -1), corner(b, -1), corner(b, 1), corner(a, 1)];
  const lines = [draft.line(p, q), draft.line(r, s)] as const;
  const ends = [draft.arc(to, q, r), draft.arc(from, s, p)] as const;
  keepSlot(draft, lines, ends);
  return true;
}

type Two = readonly [string, string];

/** Keeps its ends round. It can still move, turn, and change length and width. */
function keepSlot(draft: Draft, lines: Two, ends: Two) {
  for (const line of lines) for (const end of ends) draft.tie("tangent", line, end);
  draft.tie("equal", ...ends);
}
