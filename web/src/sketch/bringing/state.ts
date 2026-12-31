import { create } from "zustand";

import type { Position } from "@/format";
import { useSketch } from "@/sketch/state";
import { type Linework, middleOf, type Placing, type Unit } from "@/state/linework";

/** A drawing from a DXF or SVG file that isn't in the sketch yet. */
export interface Bringing {
  /** What the file is called on their computer. */
  called: string;
  lines: Linework;
  /** How many mm a length of 1 in the file is. */
  scale: number;
  /** The unit that says so. Nothing if the size was typed or measured. */
  unit?: Unit;
  /** Whether it goes where the file has it, instead of with its middle at 0, 0. */
  isInPlace: boolean;
  /** The places that were clicked to measure between, once that has started. As in the file. */
  ends?: Position[];
  /** Whether the sketch was started for this, and goes away with it. */
  hasOwnSketch: boolean;
}

export const useBringing = create<{ draft?: Bringing }>(() => ({}));

export const BRING = "bring";

/** Whether one waits for Import in the open sketch. */
export const isBringing = () => {
  const { open, tool } = useSketch.getState();
  return Boolean(open && tool === BRING && useBringing.getState().draft);
};

/** Where it goes in the sketch. */
export function placingOf({ lines, scale, isInPlace }: Bringing): Placing {
  const [x, y] = middleOf(lines);
  return { scale, shift: isInPlace ? [0, 0] : [-x * scale, -y * scale] };
}
export const intoSketch = ([x, y]: Position, { scale, shift }: Placing): Position => [
  x * scale + shift[0],
  y * scale + shift[1],
];
export const intoFile = ([x, y]: Position, { scale, shift }: Placing): Position => [
  (x - shift[0]) / scale,
  (y - shift[1]) / scale,
];

/** Two corners of the box around it, for what has to fit in the view. */
export function cornersOf(draft: Bringing): Position[] {
  const [x0, y0, x1, y1] = draft.lines.box;
  const corners: Position[] = [
    [x0, y0],
    [x1, y1],
  ];
  return corners.map((at) => intoSketch(at, placingOf(draft)));
}
