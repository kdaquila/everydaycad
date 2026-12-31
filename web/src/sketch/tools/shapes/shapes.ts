import type { Position } from "@/format";

import { around } from "../../lines";
import { type Ends, hasBend, rhoThrough } from "../../conic";
import type { Corner, Draft } from "./draft";
import { throughThree, touchingThree, touchingTwo } from "./touching";

/*
 * What each shape adds to a sketch, from the places that were clicked. For the first way to draw each,
 * the Python API adds the same, down to the ids, and sizes on top: `rectangle`, `circle`, `arc`, `conic`,
 * `polygon`, `slot` and `point` in `api.py`. `edits.python.test.ts` compares them.
 *
 * The other ways only save work. They leave the points, lines and constraints that someone could have
 * added one by one, and none that says the same twice. `shapes.python.test.ts` asks the engine.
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

const mirrored = (at: Position, middle: Position): Position => [
  2 * middle[0] - at[0],
  2 * middle[1] - at[1],
];

/** From its middle to one end. */
export function addMidLine(draft: Draft, [middle, end]: [Corner, Corner]) {
  if (apart(middle.at, end.at) < NOTHING) return false;
  const center = draft.point(middle);
  const line = draft.line(draft.point({ at: mirrored(end.at, middle.at) }), draft.point(end));
  draft.tie("midpoint", center, line);
  return true;
}

export const addRectangle = (draft: Draft, places: [Corner, Corner]) =>
  Boolean(levelRectangle(draft, places));

/** Its corners, from the lowest left one on, or nothing. */
function levelRectangle(draft: Draft, [a, b]: [Corner, Corner]) {
  const [left, right] = inOrder(a.at[0], b.at[0]);
  const [low, high] = inOrder(a.at[1], b.at[1]);
  if (right - left < NOTHING || high - low < NOTHING) return undefined;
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
  return points;
}

/** From its center to a corner. Lines from corner to corner keep the center there. */
export function addCenterRectangle(draft: Draft, [center, corner]: [Corner, Corner]) {
  const corners = levelRectangle(draft, [{ at: mirrored(corner.at, center.at) }, corner]);
  if (!corners) return false;
  const [a, b, c, d] = corners;
  const across = draft.guide(a!, c!);
  draft.guide(b!, d!);
  // One is enough. The other goes through the same place by itself.
  draft.tie("midpoint", draft.point(center), across);
  return true;
}

/** Along one side, and then to the side opposite of it. */
export function addThreeRectangle(draft: Draft, [a, b, third]: [Corner, Corner, Corner]) {
  const long = apart(a.at, b.at);
  if (long < NOTHING) return false;
  const wide = beside(third.at, a.at, b.at);
  if (Math.abs(wide) < NOTHING) return false;
  const [dx, dy] = minus(b.at, a.at);
  const across: Position = [(-dy / long) * wide, (dx / long) * wide];
  const corner = ({ at }: Corner): Corner => {
    const there: Position = [at[0] + across[0], at[1] + across[1]];
    return apart(there, third.at) < NOTHING ? third : { at: there };
  };
  const [c, d] = [corner(b), corner(a)];
  const points = [a, b, c, d].map((each) => draft.point(each));
  const lines = points.map((point, index) => draft.line(point, points[(index + 1) % 4]!));
  // The corner that was clicked comes last. It can be a right angle already.
  for (const index of [2, 3, 1]) draft.tie("perpendicular", lines[index - 1]!, lines[index]!);
  // A point that isn't at the corner is still one that this side goes through.
  if (third.id && c !== third && d !== third) draft.tie("coincident", third.id, lines[2]!);
  return true;
}

export function addCircle(draft: Draft, [center, edge]: [Corner, Corner]) {
  const radius = apart(center.at, edge.at);
  if (radius < NOTHING) return false;
  draft.circle(draft.point(center), radius);
  return true;
}

/** Straight across. A line between both places keeps them opposite each other. */
export function addTwoCircle(draft: Draft, [a, b]: [Corner, Corner]) {
  const across = apart(a.at, b.at);
  if (across < NOTHING) return false;
  const middle: Position = [(a.at[0] + b.at[0]) / 2, (a.at[1] + b.at[1]) / 2];
  const [start, end] = [draft.point(a), draft.point(b)];
  const line = draft.guide(start, end);
  const center = draft.point({ at: middle });
  const circle = draft.circle(center, across / 2);
  draft.tie("midpoint", center, line);
  draft.tie("coincident", start, circle);
  return true;
}

/** Through three places. It stays on those that are points of the sketch. */
export function addThreeCircle(draft: Draft, places: [Corner, Corner, Corner]) {
  const [a, b, c] = places;
  const round = throughThree(a.at, b.at, c.at);
  if (!round) return false;
  const circle = draft.circle(draft.point({ at: round.center }), round.radius);
  for (const { id } of places) if (id) draft.tie("coincident", id, circle);
  return true;
}

/** Touching two things. The third place says how big, as the center goes as near to it as it can. */
export function addTouchTwoCircle(draft: Draft, [a, b, near]: [Corner, Corner, Corner]) {
  const round = a.on && b.on && touchingTwo([a.on.shape, b.on.shape], near.at, [a.at, b.at]);
  if (!round || round.radius < NOTHING) return false;
  // On a point only if that is exactly where the center goes.
  const center = apart(round.center, near.at) < NOTHING ? near : { at: round.center };
  const circle = draft.circle(draft.point(center), round.radius);
  for (const { on } of [a, b]) draft.tie("tangent", on!.id, circle);
  return true;
}

export function addTouchThreeCircle(draft: Draft, [a, b, c]: [Corner, Corner, Corner]) {
  if (!a.on || !b.on || !c.on) return false;
  const round = touchingThree([a.on.shape, b.on.shape, c.on.shape], [a.at, b.at, c.at]);
  if (!round || round.radius < NOTHING) return false;
  const circle = draft.circle(draft.point({ at: round.center }), round.radius);
  for (const { on } of [a, b, c]) draft.tie("tangent", on!.id, circle);
  return true;
}

/** Around a center, from one end the way that the mouse went. Without that, the short way. */
export function addCenterArc(draft: Draft, [center, from, to]: [Corner, Corner, Corner]) {
  const radius = apart(center.at, from.at);
  const far = apart(center.at, to.at);
  if (radius < NOTHING || far < NOTHING) return false;
  const [x, y] = minus(to.at, center.at);
  const at: Position = [center.at[0] + (x / far) * radius, center.at[1] + (y / far) * radius];
  if (apart(at, from.at) < NOTHING) return false;
  const turned = to.turned ?? beside(from.at, to.at, center.at);
  const middle = draft.point(center);
  const start = draft.point(from);
  const end = draft.point(apart(at, to.at) < NOTHING ? to : { at });
  if (turned > 0) draft.arc(middle, start, end);
  else draft.arc(middle, end, start);
  return true;
}

/** On from the end of a line or arc. Where several end, it is the one that it bends least from. */
export function addTangentArc(draft: Draft, [from, to]: [Corner, Corner]) {
  const across = apart(from.at, to.at);
  if (!from.id || across < NOTHING) return false;
  const [dx, dy] = minus(to.at, from.at);
  const straight = ({ way }: { way: Position }) => way[0] * dx + way[1] * dy;
  const [before] = (from.goesOn ?? []).toSorted((a, b) => straight(b) - straight(a));
  if (!before) return false;
  const left: Position = [-before.way[1], before.way[0]];
  const off = left[0] * dx + left[1] * dy;
  if (Math.abs(off) < FLAT * across) return false;
  // As far from both ends, straight to the side of the way it starts.
  const out = across ** 2 / (2 * off);
  const [start, end] = [draft.point(from), draft.point(to)];
  const center = draft.point({ at: [from.at[0] + left[0] * out, from.at[1] + left[1] * out] });
  const arc = out > 0 ? draft.arc(center, start, end) : draft.arc(center, end, start);
  draft.tie("tangent", before.id, arc);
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
  const angle = Math.atan2(first.at[1] - center.at[1], first.at[0] - center.at[0]);
  const middle = draft.point(center);
  draft.regular(sidesAround(draft, center.at, radius, angle, sides, [first]), middle);
  return true;
}

/** The sides of a polygon, counter-clockwise from an angle. The first corners can be there already. */
function sidesAround(
  draft: Draft,
  [x, y]: Position,
  radius: number,
  angle: number,
  sides: number,
  first: Corner[] = [],
) {
  const corners = Array.from({ length: sides }, (_, index) => {
    const turned = angle + (2 * Math.PI * index) / sides;
    const at: Position = [x + radius * Math.cos(turned), y + radius * Math.sin(turned)];
    return draft.point(first[index] ?? { at });
  });
  return corners.map((corner, index) => draft.line(corner, corners[(index + 1) % sides]!));
}

/** From the center to the middle of a side. */
export function addMidSidePolygon(draft: Draft, [center, side]: [Corner, Corner], sides: number) {
  const short = apart(center.at, side.at);
  if (short < NOTHING) return false;
  const half = Math.PI / sides;
  const angle = Math.atan2(side.at[1] - center.at[1], side.at[0] - center.at[0]);
  const middle = draft.point(center);
  const lines = sidesAround(draft, center.at, short / Math.cos(half), angle - half, sides);
  const on = draft.point(side);
  draft.guide(middle, on);
  draft.regular(lines, middle);
  draft.tie("midpoint", on, lines[0]!);
  return true;
}

/** Along one side. The third place says on which side of that the rest is. */
export function addEdgePolygon(
  draft: Draft,
  [a, b, towards]: [Corner, Corner, Corner],
  sides: number,
) {
  const long = apart(a.at, b.at);
  if (long < NOTHING) return false;
  const wide = beside(towards.at, a.at, b.at);
  if (Math.abs(wide) < NOTHING) return false;
  // Counter-clockwise, so that the rest is on the left.
  const [from, to] = wide > 0 ? [a, b] : [b, a];
  const half = Math.PI / sides;
  const high = long / 2 / Math.tan(half);
  const [dx, dy] = minus(to.at, from.at);
  const middle: Position = [
    from.at[0] + dx / 2 - (dy / long) * high,
    from.at[1] + dy / 2 + (dx / long) * high,
  ];
  const angle = Math.atan2(from.at[1] - middle[1], from.at[0] - middle[0]);
  const center = draft.point({ at: middle });
  const lines = sidesAround(draft, middle, long / 2 / Math.sin(half), angle, sides, [from, to]);
  draft.regular(lines, center);
  return true;
}

/** From the center of one round end to the center of the other. The third place is on its side. */
export const addSlot = (draft: Draft, places: [Corner, Corner, Corner]) =>
  Boolean(straightSlot(draft, places));

/** Its centers, and the round end at the second one and at the first, or nothing. */
function straightSlot(draft: Draft, [a, b, side]: [Corner, Corner, Corner]) {
  const long = apart(a.at, b.at);
  if (long < NOTHING) return undefined;
  const radius = Math.abs(beside(side.at, a.at, b.at));
  if (radius < NOTHING) return undefined;
  const [dx, dy] = minus(b.at, a.at);
  const [x, y] = [(-dy / long) * radius, (dx / long) * radius];
  const [from, to] = [draft.point(a), draft.point(b)];
  const corner = ({ at }: Corner, way: number) =>
    draft.point({ at: [at[0] + way * x, at[1] + way * y] });
  const [p, q, r, s] = [corner(a, -1), corner(b, -1), corner(b, 1), corner(a, 1)];
  const lines = [draft.line(p, q), draft.line(r, s)] as const;
  const ends = [draft.arc(to, q, r), draft.arc(from, s, p)] as const;
  keepSlot(draft, lines, ends);
  return { from, to, ends };
}

/** From its middle to the center of one round end. A line between both centers keeps it there. */
export function addCenterSlot(draft: Draft, [middle, end, side]: [Corner, Corner, Corner]) {
  const slot = straightSlot(draft, [{ at: mirrored(end.at, middle.at) }, end, side]);
  if (!slot) return false;
  draft.tie("midpoint", draft.point(middle), draft.guide(slot.from, slot.to));
  return true;
}

/** From the tip of one round end to the tip of the other. Its middle line goes through both. */
export function addEndSlot(draft: Draft, [a, b, side]: [Corner, Corner, Corner]) {
  const long = apart(a.at, b.at);
  if (long < NOTHING) return false;
  const radius = Math.abs(beside(side.at, a.at, b.at));
  if (radius > long / 2 - NOTHING) return false;
  const [dx, dy] = minus(b.at, a.at);
  const [x, y] = [(dx / long) * radius, (dy / long) * radius];
  const slot = straightSlot(draft, [
    { at: [a.at[0] + x, a.at[1] + y] },
    { at: [b.at[0] - x, b.at[1] - y] },
    { at: side.at },
  ]);
  if (!slot) return false;
  const tips = [draft.point(a), draft.point(b)] as const;
  const line = draft.guide(...tips);
  draft.tie("coincident", slot.from, line);
  draft.tie("coincident", slot.to, line);
  draft.tie("coincident", tips[0], slot.ends[1]);
  draft.tie("coincident", tips[1], slot.ends[0]);
  return true;
}

/** Why a slot can't be bent through the third place, or nothing. */
export function whyNotBent([a, b, through]: Corner[]) {
  if (!a || !b || !through) return undefined;
  const round = throughThree(a.at, b.at, through.at);
  if (round && round.radius <= apart(a.at, b.at) / FLAT) return undefined;
  return "Click further away from the line between the ends, so that the slot bends.";
}

/** The arc that it is bent along, as soon as three places say which. */
export function middleOfArcSlot([a, b, through]: Corner[]): Position[][] {
  const round = a && b && through && throughThree(a.at, b.at, through.at);
  if (!round || whyNotBent([a, b, through])) return [];
  const angle = (at: Position) => Math.atan2(at[1] - round.center[1], at[0] - round.center[0]);
  const [from, to] = beside(through.at, a.at, b.at) < 0 ? [a, b] : [b, a];
  const start = angle(from.at);
  const turn = (angle(to.at) - start + 2 * Math.PI) % (2 * Math.PI);
  return [around(round.center, round.radius, start, start + turn)];
}

/** Between the centers of both round ends, through a third place. The fourth is on its side. */
export function addArcSlot(draft: Draft, [a, b, through, side]: [Corner, Corner, Corner, Corner]) {
  const across = apart(a.at, b.at);
  const round = throughThree(a.at, b.at, through.at);
  if (!round || across < NOTHING || round.radius > across / FLAT) return false;
  const { center, radius } = round;
  const half = Math.abs(apart(side.at, center) - radius);
  if (half < NOTHING || half > radius - NOTHING) return false;
  // Counter-clockwise, as arcs always go.
  const [from, to] = beside(through.at, a.at, b.at) < 0 ? [a, b] : [b, a];
  const middle = draft.point({ at: center });
  const [start, end] = [draft.point(from), draft.point(to)];
  const corner = ({ at }: Corner, far: number) => {
    const [x, y] = minus(at, center);
    return draft.point({ at: [center[0] + (x / radius) * far, center[1] + (y / radius) * far] });
  };
  const [p, q, r, s] = [
    corner(from, radius + half),
    corner(to, radius + half),
    corner(to, radius - half),
    corner(from, radius - half),
  ];
  const outer = draft.arc(middle, p, q);
  const last = draft.arc(end, q, r);
  const inner = draft.arc(middle, s, r);
  const first = draft.arc(start, s, p);
  // Both ends are as wide by themselves, as the sides have the same center.
  for (const bent of [outer, inner])
    for (const cap of [last, first]) draft.tie("tangent", bent, cap);
  return true;
}

type Two = readonly [string, string];

/** Keeps its ends round. It can still move, turn, and change length and width. */
function keepSlot(draft: Draft, lines: Two, ends: Two) {
  for (const line of lines) for (const end of ends) draft.tie("tangent", line, end);
  draft.tie("equal", ...ends);
}
