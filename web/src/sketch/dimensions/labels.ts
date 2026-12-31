import type { Position, Sketch } from "@/format";
import { solvedIn } from "@/sketch/built";
import { lengthOf, minus, plus } from "@/sketch/handles";
import type { Pixel } from "@/sketch/iconPlaces";
import { type Find, finder } from "@/sketch/where";

import {
  type Dimension,
  type Draft,
  type Drawing,
  drawingOf,
  placeLabel,
  spanOf,
} from "./geometry";
import { labelText } from "./words";

/* Where the labels of dimensions are in the view, with their lines. */

export interface Label {
  id: string;
  text: string;
  /** The middle of the label, in the sketch and in the view. */
  at: Position;
  pixel: Pixel;
  /** About how wide it is, in pixels. */
  width: number;
  /** Missing if what it measures can't be found any more. */
  drawing?: Drawing;
}

export const LABEL_HEIGHT = 22;
const widthOf = (text: string) => text.length * 7.6 + 14;

type PixelOf = (at: Position) => Pixel;

/** How long one pixel is around here, in millimeters. */
function pixelSize(at: Position, pixelOf: PixelOf) {
  const [a, b] = [pixelOf(at), pixelOf(plus(at, [1, 0]))];
  const up = pixelOf(plus(at, [0, 1]));
  // Seen from the side, one of these is short.
  return 1 / (Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(up.x - a.x, up.y - a.y)) || 1);
}

/** The middle of all points, which labels stay away from. */
function middleOf(sketch: Sketch): Position {
  const points = [...solvedIn(sketch).points.values()];
  if (!points.length) return [0, 0];
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

interface Asked {
  id: string;
  draft: Draft;
  value?: Dimension["value"];
}

function labelOf(
  { id, draft, value }: Asked,
  find: Find,
  shape: Position,
  placed: Label[],
  pixelOf: PixelOf,
): Label | undefined {
  const span = spanOf(draft, find);
  if (!span) {
    // What is left of it still says what there is to remove, or to put right.
    const left = draft.items.map(find).find((where) => where !== undefined);
    if (!left) return undefined;
    const text = labelText(draft.kind, value ?? 0, undefined);
    const at = pixelOf(left.at);
    const pixel = { x: at.x + 40, y: at.y + 30 };
    return { id, text, at: left.at, pixel, width: widthOf(text) };
  }
  const text = labelText(draft.kind, value ?? span.size, span.size);
  const width = widthOf(text);
  const isTaken = (at: Position) => {
    const here = pixelOf(at);
    return placed.some(
      ({ pixel, width: other }) =>
        Math.abs(pixel.x - here.x) < (width + other) / 2 + 4 &&
        Math.abs(pixel.y - here.y) < LABEL_HEIGHT + 2,
    );
  };
  const offset = draft.label ?? placeLabel(span, pixelSize(span.middle, pixelOf), shape, isTaken);
  const at = plus(span.middle, offset);
  return { id, text, at, pixel: pixelOf(at), width, drawing: drawingOf(span, at, pixelOf) };
}

/** The labels of a sketch, and of dimensions that aren't in it yet. Those that were put somewhere get their place first. */
export function labelsOf(sketch: Sketch, pixelOf: PixelOf, extra: Asked[] = []): Label[] {
  const all = [
    ...sketch.dimensions
      .filter(({ id }) => !extra.some((each) => each.id === id))
      .map((dimension): Asked => ({
        id: dimension.id,
        draft: dimension,
        value: dimension.value,
      })),
    ...extra,
  ];
  if (!all.length) return [];
  const find = finder(sketch);
  const shape = middleOf(sketch);
  const placed: Label[] = [];
  const isLoose = ({ draft }: Asked) => !draft.label;
  for (const asked of [...all.filter((each) => !isLoose(each)), ...all.filter(isLoose)]) {
    const label = labelOf(asked, find, shape, placed, pixelOf);
    if (label) placed.push(label);
  }
  // Always in the same order, as a label that changes places in the page lets go of the mouse.
  const order = [...sketch.dimensions.map(({ id }) => id), ...extra.map(({ id }) => id)];
  return placed.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

/** Places on a label, for what has to stay clear of it. */
export const placesOn = ({ pixel, width }: Label): Pixel[] =>
  [-0.35, 0, 0.35].map((part) => ({ x: pixel.x + width * part, y: pixel.y }));

/** Where a label is from the middle of what it measures, for saving that. */
export function offsetTo(sketch: Sketch, draft: Draft, at: Position): Position | undefined {
  const span = spanOf(draft, finder(sketch));
  if (!span) return undefined;
  const offset = minus(at, span.middle);
  return lengthOf(offset) < Infinity ? offset : undefined;
}
