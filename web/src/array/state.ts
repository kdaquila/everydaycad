import { create } from "zustand";

import { EVERY } from "@/extrude/state";
import type { PathItem } from "@/format";
import type { ArrayStep, CopyNumber } from "@/state/repeating";

export type ShapeKind = ArrayStep["shape"]["kind"];

/** What the next click in the view is for. Without any, it leaves copies out, or brings them back. */
export type Picking = "what" | "axis" | "path" | "point";

/** The array that is being made or changed. Sizes are as they were typed, and can be formulas. */
export interface Draft {
  /** The step, if it is there already. */
  id?: string;
  /** What that step was the last time this looked, to notice when something else changes it. */
  before?: ArrayStep;
  /** The document it goes in. */
  documentId: string;
  /** Whether it repeats steps of a part, or whole parts. */
  of: "steps" | "parts";
  /** The part of the steps. Nothing until one is picked. */
  part?: string;
  /** The steps, and for whole parts the other arrays of those. */
  repeats: string[];
  /** The whole parts. */
  parts: string[];
  kind: ShapeKind;
  /** For a line: along something that was picked, or by X, Y and Z. */
  way: "axis" | "by";
  /** What a line goes along, or what copies turn around. */
  axis?: string;
  count: string;
  /** From one copy to the next. */
  distance: string;
  /** For a circle and a curve: which of those two is given. */
  goesBy: "count" | "distance";
  by: [string, string, string];
  toLast: boolean;
  /** Whether the original is the middle one. Only `goesBothWays` says if it can be. */
  bothWays: boolean;
  reverse: boolean;
  /** How much of a circle it takes. All of it if this is empty. */
  angle: string;
  /** How far each copy is turned from the one before, for a transform. */
  turn: string;
  path: PathItem[];
  align: boolean;
  sketch?: string;
  /** The point where the original is. */
  first?: string;
  skip: CopyNumber[];
  picking?: Picking;
  /** Whether anything was chosen or typed here. */
  isTouched: boolean;
}

export const useArray = create<{ draft?: Draft }>(() => ({}));

export const isArraying = () => useArray.getState().draft !== undefined;

/** Whether the view has the parts where they were drawn, as steps go by that. */
export const isRepeatingSteps = () => useArray.getState().draft?.of === "steps";

/**
 * The sketches whose lines stay in the view for it: all of them while something is picked from one. The
 * ones that it goes by do so even if they are hidden.
 */
export const keptByArray = ({ draft }: { draft?: Draft }) =>
  draft &&
  (draft.picking !== undefined && draft.picking !== "what"
    ? [
        ...(draft.kind === "points" && draft.sketch !== undefined ? [draft.sketch] : []),
        ...(draft.kind === "curve" ? draft.path.map(({ on }) => on.split("/")[0]) : []),
        EVERY,
      ].join(" ")
    : draft.kind === "points"
      ? draft.sketch
      : undefined);
