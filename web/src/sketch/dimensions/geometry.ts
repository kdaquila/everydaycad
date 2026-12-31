import type { Position, Sketch } from "@/format";
import { lengthOf, minus, plus, times } from "@/sketch/handles";
import type { Pixel } from "@/sketch/iconPlaces";
import { type Find, middle, type Where } from "@/sketch/where";
import { inchesIn, plainSize } from "@/units/formula";
import { lengthsNow } from "@/units/now";
import { inField } from "@/units/typing";

/*
 * What a dimension measures, which kind it is from where its label is, and the lines to draw it
 * with. The engine has the same rules for angles, in sizes.py.
 */

export type Dimension = Sketch["dimensions"][number];
/** A dimension that isn't in the sketch yet, or how one is about to be. */
export type Draft = Pick<Dimension, "kind" | "items" | "reverse" | "label">;

type Segment = [Position, Position];
/** Something straight, or nothing for an axis. That is wherever a dimension ends on it. */
type Side = Segment | undefined;

/** What a dimension measures, as it is now. A label goes by its `middle`. */
export type Span = { middle: Position; size: number } & (
  | {
      kind: "straight";
      /** The way it measures, one millimeter long. */
      way: Position;
      ends: Segment;
      /** What each end is on, for as far as that goes. For a point, that point twice. */
      sides: [Side, Side];
    }
  | { kind: "round"; isDiameter: boolean }
  | {
      kind: "angle";
      /** Where it starts and how far it goes, counter-clockwise, in radians. */
      from: number;
      sweep: number;
      lines: [Side, Side];
    }
);

const TURN = 2 * Math.PI;
const NOTHING = 1e-9;
const PARALLEL = 1e-6;

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Position, b: Position) => a[0] * b[1] - a[1] * b[0];
const left = ([x, y]: Position): Position => [-y, x];
const angleOf = ([x, y]: Position) => Math.atan2(y, x);
const turned = (angle: number) => ((angle % TURN) + TURN) % TURN;
const toward = (angle: number, far = 1): Position => [Math.cos(angle) * far, Math.sin(angle) * far];
const pointingAlong = ([a, b]: Segment): Position => {
  const way = minus(b, a);
  return times(way, 1 / (lengthOf(way) || 1));
};

/** The place on the endless line that is nearest. */
const footOn = ([a, b]: Segment, at: Position) => {
  const way = pointingAlong([a, b]);
  return plus(a, times(way, dot(minus(at, a), way)));
};

/** The place on the line itself that is nearest. */
function nearestOn([a, b]: Segment, at: Position) {
  const way = pointingAlong([a, b]);
  const far = Math.min(Math.max(dot(minus(at, a), way), 0), lengthOf(minus(b, a)));
  return plus(a, times(way, far));
}

function between(kind: Draft["kind"], a: Position, b: Position): Span | undefined {
  const apart = minus(b, a);
  const way: Position =
    kind === "horizontal" ? [1, 0] : kind === "vertical" ? [0, 1] : pointingAlong([a, b]);
  if (kind !== "horizontal" && kind !== "vertical" && kind !== "distance") return undefined;
  const size = Math.abs(dot(apart, way));
  return {
    kind: "straight",
    middle: middle(a, b),
    size,
    way,
    ends: [a, b],
    sides: [
      [a, a],
      [b, b],
    ],
  };
}

function toLine(
  kind: Draft["kind"],
  thing: Where,
  line: Segment,
  isEndless = false,
): Span | undefined {
  if (kind !== "distance" && kind !== "diameter") return undefined;
  const foot = footOn(line, thing.at);
  const out = minus(thing.at, foot);
  const far = lengthOf(out);
  const way = far < NOTHING ? left(pointingAlong(line)) : times(out, 1 / far);
  const side: Segment = thing.ends ?? [thing.at, thing.at];
  if (kind === "distance")
    return {
      kind: "straight",
      middle: middle(foot, thing.at),
      size: far,
      way,
      ends: [foot, thing.at],
      sides: [isEndless ? undefined : line, side],
    };
  const mirrored = (at: Position) => minus(at, times(way, 2 * dot(minus(at, foot), way)));
  return {
    kind: "straight",
    middle: foot,
    size: far * 2,
    way,
    ends: [mirrored(thing.at), thing.at],
    sides: [[mirrored(side[0]), mirrored(side[1])], side],
  };
}

function corner(a: Segment, b: Segment): Position | undefined {
  const [u, v] = [pointingAlong(a), pointingAlong(b)];
  const lean = cross(u, v);
  if (Math.abs(lean) < PARALLEL) return undefined;
  return plus(a[0], times(u, cross(minus(b[0], a[0]), v) / lean));
}

function turnedBy(a: Segment, b: Segment, sides: [Side, Side]): Span | undefined {
  const at = corner(a, b);
  if (!at) return undefined;
  const from = angleOf(pointingAlong(a));
  const sweep = turned(angleOf(pointingAlong(b)) - from);
  return {
    kind: "angle",
    middle: at,
    size: (sweep * 360) / TURN,
    from,
    sweep,
    lines: sides,
  };
}

/** What this measures, or nothing if some of it can't be found or doesn't fit. */
export function spanOf({ kind, items, reverse }: Draft, find: Find): Span | undefined {
  const [first, second] = items;
  const a = find(first);
  if (!a) return undefined;
  if (second === undefined) {
    if (a.ends) return between(kind, ...a.ends);
    if (a.radius === undefined || (kind !== "radius" && kind !== "diameter")) return undefined;
    const isDiameter = kind === "diameter";
    return { kind: "round", middle: a.at, size: a.radius * (isDiameter ? 2 : 1), isDiameter };
  }
  const b = find(second);
  if (!b) return undefined;
  if (kind === "angle") {
    const sides: [Side, Side] = [
      a.isEndless ? undefined : a.ends,
      b.isEndless ? undefined : b.ends,
    ];
    return a.ends && b.ends && turnedBy(a.ends, reverse ? [b.ends[1], b.ends[0]] : b.ends, sides);
  }
  // An axis has no middle to measure from, so it is always what the other one is measured to.
  if (a.ends && a.isEndless) return toLine(kind, b, a.ends, true);
  if (b.ends) return toLine(kind, a, b.ends, b.isEndless);
  return a.ends ? toLine(kind, b, a.ends) : between(kind, a.at, b.at);
}

// Which kind it is

/** Left-right if the label is above or below, up-down if it is beside, and otherwise straight. */
function kindBetween([ax, ay]: Position, [bx, by]: Position, [x, y]: Position): Draft["kind"] {
  if (Math.abs(ax - bx) < PARALLEL || Math.abs(ay - by) < PARALLEL) return "distance";
  const isOver = x >= Math.min(ax, bx) && x <= Math.max(ax, bx);
  const isBeside = y >= Math.min(ay, by) && y <= Math.max(ay, by);
  if (isOver === isBeside) return "distance";
  return isOver ? "horizontal" : "vertical";
}

/** The angle that the label lies in, or across from, as both are the same. */
function angleAt(items: [string, string], find: Find, at: Position): Draft | undefined {
  const [a, b] = items;
  const drafts = [
    { items: [a, b], reverse: false },
    { items: [b, a], reverse: false },
    { items: [a, b], reverse: true },
    { items: [b, a], reverse: true },
  ] satisfies Partial<Draft>[];
  for (const { items: order, reverse } of drafts) {
    const draft: Draft = { kind: "angle", items: order, ...(reverse && { reverse }) };
    const span = spanOf(draft, find);
    if (span?.kind !== "angle" || span.sweep > Math.PI) continue;
    const way = turned(angleOf(minus(at, span.middle)) - span.from);
    if (way % Math.PI <= span.sweep) return draft;
  }
  return undefined;
}

/**
 * The dimension on these things with its label at this place. A circle or arc counts by its center
 * when there are two.
 */
export function draftAt(picked: string[], find: Find, at: Position): Draft | undefined {
  const [first, second] = picked;
  const a = first === undefined ? undefined : find(first);
  if (first === undefined || !a) return undefined;
  const withLabel = (draft: Draft | undefined) => {
    const span = draft && spanOf(draft, find);
    return span && { ...draft, label: tidy(minus(at, span.middle)) };
  };
  if (second === undefined) {
    if (a.isEndless) return undefined;
    if (a.ends) return withLabel({ kind: kindBetween(...a.ends, at), items: [first] });
    if (a.radius === undefined) return undefined;
    return withLabel({ kind: a.isArc ? "radius" : "diameter", items: [first] });
  }
  const b = find(second);
  if (!b) return undefined;
  const items: [string, string] = [a.center ?? first, b.center ?? second];
  if (a.ends && b.ends && Math.abs(cross(pointingAlong(a.ends), pointingAlong(b.ends))) > PARALLEL)
    return withLabel(angleAt(items, find, at));
  if (a.ends || b.ends)
    return withLabel({ kind: "distance", items: a.isEndless ? [items[1], items[0]] : items });
  return withLabel({ kind: kindBetween(a.at, b.at, at), items });
}

export const tidy = ([x, y]: Position): Position => [
  Math.round(x * 100) / 100 + 0,
  Math.round(y * 100) / 100 + 0,
];

/**
 * The same dimension as a diameter, or the other way round. That is for circles, arcs, and what
 * goes around a construction line. `isGuide` says whether something is one.
 */
export function switched(draft: Draft, isGuide: (id: string) => boolean): Draft | undefined {
  const { kind, items } = draft;
  const [first, second] = items;
  if (second === undefined) {
    if (kind !== "radius" && kind !== "diameter") return undefined;
    return { ...draft, kind: kind === "radius" ? "diameter" : "radius" };
  }
  if (kind === "diameter") return { ...draft, kind: "distance" };
  if (kind !== "distance") return undefined;
  // The last line is the middle.
  if (isGuide(second)) return { ...draft, kind: "diameter" };
  return isGuide(first) ? { ...draft, kind: "diameter", items: [second, first] } : undefined;
}

// Drawing

/** How far out a label goes by itself, and how far apart they are, in pixels. */
const OUT = 34;
const STEP = 26;
const TRIES = 8;

/**
 * Where a label goes that nobody has moved, from the middle of what it measures: outside the shape,
 * and clear of the others. `pixel` is how long one is, in millimeters.
 */
export function placeLabel(
  span: Span,
  pixel: number,
  shape: Position,
  isTaken: (at: Position) => boolean,
): Position {
  let way: Position;
  let start = OUT * pixel;
  if (span.kind === "straight") {
    const out = left(span.way);
    const side = dot(minus(span.middle, shape), out);
    // Below or to the right, if neither side is outside.
    way = side > NOTHING || (Math.abs(side) <= NOTHING && out[1] < -NOTHING) ? out : times(out, -1);
    const reached = [...span.ends, ...span.sides.flatMap((ends) => ends ?? [])];
    start += Math.max(...reached.map((at) => dot(minus(at, span.middle), way)));
  } else if (span.kind === "round") {
    way = toward(Math.PI / 4);
    start += span.isDiameter ? span.size / 2 : span.size;
  } else {
    way = toward(span.from + span.sweep / 2);
    // Lines that hardly lean cross far away. It goes beside them, not there.
    const reached = span.lines.map((line) =>
      line ? lengthOf(minus(nearestOn(line, span.middle), span.middle)) : 0,
    );
    start = Math.max(start + 10 * pixel, ...reached);
  }
  for (let count = 0; count < TRIES; count++) {
    const offset = times(way, start + count * STEP * pixel);
    if (!isTaken(plus(span.middle, offset))) return offset;
  }
  return times(way, start);
}

export interface Drawing {
  lines: Pixel[][];
  /** The tip of each arrow, and a place that it points away from. */
  arrows: { tip: Pixel; from: Pixel }[];
}

/** Arrows need this much room between them, or else they go on the outside. */
const ROOM = 26;
const TAIL = 18;
/** The gap between a shape and the line that leads away from it, and how far that goes on. */
const [GAP, BEYOND] = [4, 5];

const apart = (a: Pixel, b: Pixel) => Math.hypot(b.x - a.x, b.y - a.y);
/** From one place, this many pixels toward another. */
function along(a: Pixel, b: Pixel, far: number): Pixel {
  const length = apart(a, b) || 1;
  return { x: a.x + ((b.x - a.x) * far) / length, y: a.y + ((b.y - a.y) * far) / length };
}

/** The line from a shape to where a dimension ends, if that is away from it. */
function leader(shape: Pixel, end: Pixel): Pixel[][] {
  return apart(shape, end) > GAP + 1 ? [[along(shape, end, GAP), along(end, shape, -BEYOND)]] : [];
}

/** The lines for a dimension with its label at this place, in the pixels of the view. */
export function drawingOf(span: Span, label: Position, pixelOf: (at: Position) => Pixel): Drawing {
  if (span.kind === "straight") return straight(span, label, pixelOf);
  if (span.kind === "round") return round(span, label, pixelOf);
  return arc(span, label, pixelOf);
}

function straight(
  { way, ends, sides }: Extract<Span, { kind: "straight" }>,
  label: Position,
  pixelOf: (at: Position) => Pixel,
): Drawing {
  const crossings = ends.map((end) => plus(label, times(way, dot(minus(end, label), way))));
  const [a, b] = [pixelOf(crossings[0]!), pixelOf(crossings[1]!)];
  const leaders = sides.flatMap((side, index) => {
    if (!side) return [];
    const at = crossings[index]!;
    return leader(pixelOf(nearestOn(side, at)), index ? b : a);
  });
  const text = pixelOf(label);
  const isTight = apart(a, b) < ROOM;
  const tails: [Pixel, Pixel] = isTight ? [along(a, b, -TAIL), along(b, a, -TAIL)] : [a, b];
  // It goes on to a label that is beside it.
  const [low, high] = [0, apart(a, b)];
  const at = apart(a, b) ? ((text.x - a.x) * (b.x - a.x) + (text.y - a.y) * (b.y - a.y)) / high : 0;
  const line = [at < low ? text : tails[0], at > high ? text : tails[1]];
  return {
    lines: [...leaders, line],
    arrows: [
      { tip: a, from: isTight ? tails[0] : b },
      { tip: b, from: isTight ? tails[1] : a },
    ],
  };
}

function round(
  { middle: center, size, isDiameter }: Extract<Span, { kind: "round" }>,
  label: Position,
  pixelOf: (at: Position) => Pixel,
): Drawing {
  const radius = isDiameter ? size / 2 : size;
  const out = minus(label, center);
  const way = lengthOf(out) < NOTHING ? toward(Math.PI / 4) : times(out, 1 / lengthOf(out));
  const rim = pixelOf(plus(center, times(way, radius)));
  const start = pixelOf(isDiameter ? minus(center, times(way, radius)) : center);
  const end = lengthOf(out) > radius ? pixelOf(label) : rim;
  return {
    lines: [[start, end]],
    arrows: [{ tip: rim, from: start }, ...(isDiameter ? [{ tip: start, from: rim }] : [])],
  };
}

const PARTS = 32;

function arc(
  { middle: center, from, sweep, lines }: Extract<Span, { kind: "angle" }>,
  label: Position,
  pixelOf: (at: Position) => Pixel,
): Drawing {
  const out = minus(label, center);
  const radius = lengthOf(out);
  const spin = turned(angleOf(out) - from);
  // The one across is as big, and drawn if the label is there.
  const isAcross = spin > sweep && spin - Math.PI >= 0 && spin - Math.PI <= sweep;
  const start = isAcross ? from + Math.PI : from;
  const place = isAcross ? spin - Math.PI : spin;
  // Beside it, the arc goes on to the label by the shorter way.
  const isPast = place > sweep;
  const isAhead = place - sweep < TURN - place;
  const [low, high] = [isPast && !isAhead ? place - TURN : 0, isPast && isAhead ? place : sweep];
  const on = (angle: number) => pixelOf(plus(center, toward(start + angle, radius)));
  const points = Array.from({ length: PARTS + 1 }, (_, index) =>
    on(low + ((high - low) * index) / PARTS),
  );
  const ends = [on(0), on(sweep)];
  const isTight = apart(ends[0]!, ends[1]!) < ROOM;
  const near = Math.min(sweep / 2, 0.2) * (isTight ? -1 : 1);
  return {
    lines: [
      ...lines.flatMap((line, index) => {
        if (!line) return [];
        const at = plus(center, toward(start + index * sweep, radius));
        return leader(pixelOf(nearestOn(line, at)), ends[index]!);
      }),
      points,
    ],
    arrows: [
      { tip: ends[0]!, from: on(near) },
      { tip: ends[1]!, from: on(sweep - near) },
    ],
  };
}

/** The three corners of an arrow, in the words of an SVG polygon. */
export function arrowPoints({ tip, from }: Drawing["arrows"][number]) {
  const [LONG, WIDE] = [9, 3.2];
  const back = along(tip, from, LONG);
  const length = apart(tip, from) || 1;
  const [x, y] = [((from.y - tip.y) / length) * WIDE, ((tip.x - from.x) / length) * WIDE];
  return `${tip.x},${tip.y} ${back.x + x},${back.y + y} ${back.x - x},${back.y - y}`;
}

// Words

/** A number without a long tail. */
export const short = (value: number) => Math.round(value * 1000) / 1000 + 0;

const BEFORE: Partial<Record<Draft["kind"], string>> = { radius: "R ", diameter: "⌀ " };

/** Such as "R 12", "40°" or "width = 40". `size` is how big it is, for a formula. */
export function labelText(kind: Draft["kind"], value: number | string, size: number | undefined) {
  const lengths = lengthsNow();
  const isInches = kind !== "angle" && lengths.isInches;
  // Where plain numbers are in inches, "2 in" is one too.
  const isNumber = typeof value === "number" || (isInches && inchesIn(value) !== undefined);
  const number = isNumber ? (plainSize(value) ?? size) : size;
  const inShort = (each: number) => (isInches ? lengths.size(each) : short(each));
  const shown = number === undefined ? "?" : `${inShort(number)}${kind === "angle" ? "°" : ""}`;
  const formula = isInches ? inField(String(value), lengths) : value;
  const text = isNumber ? shown : `${formula} = ${shown}`;
  return `${BEFORE[kind] ?? ""}${text}`;
}
