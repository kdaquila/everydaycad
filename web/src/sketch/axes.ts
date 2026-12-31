import type { Position, Sketch } from "@/format";

import { isOutside } from "./outside";

/*
 * The lines through a sketch's 0, 0 along its x and y. The file always calls them this. They have no
 * ends and never move, but otherwise they are lines like any other to constraints and dimensions.
 */

export type AxisId = "x-axis" | "y-axis";

export const AXES: Record<AxisId, { name: string; way: Position }> = {
  "x-axis": { name: "x axis", way: [1, 0] },
  "y-axis": { name: "y axis", way: [0, 1] },
};

export const isAxis = (id: string): id is AxisId => Object.hasOwn(AXES, id);

/** Whether nothing can move this. */
export const isFixed = (id: string) => id === "origin" || isAxis(id) || isOutside(id);

/** The axis that is this near, in millimeters. */
export function axisNear([x, y]: Position, reach: number): AxisId | undefined {
  if (Math.min(Math.abs(x), Math.abs(y)) > reach) return undefined;
  return Math.abs(y) <= Math.abs(x) ? "x-axis" : "y-axis";
}

type Rule = Pick<Sketch["constraints"][number], "kind"> & { items: string[]; about?: string };

export const BOTH_FIXED = "Nothing can move either of these. Pick something in the sketch too.";

/**
 * Why a constraint can't be about an axis or a plane, or nothing. The engine has the same rules, in
 * format.py and rebuild.py. `isEndless` says which things are such lines.
 */
export function whyNotAxis({ kind, items }: Rule, isEndless: (id: string) => boolean = isAxis) {
  const found = items.find(isEndless);
  if (found === undefined) return undefined;
  const it = found.endsWith("/plane") ? "A plane" : "An axis";
  if (kind === "equal") return `${it} goes on forever, so nothing can be as long.`;
  if (kind === "midpoint") return `${it} goes on forever, so it has no middle.`;
  if (kind === "horizontal" || kind === "vertical")
    return `${it} can't turn. Pick a ${items.length > 1 ? "point" : "line"}.`;
  if (kind === "symmetric")
    return `${it} can only be the line to mirror across. Pick the two things first.`;
  if (kind === "polygon") return `${it} can't be the side of a shape.`;
  return items.length > 1 && items.every(isFixed) ? BOTH_FIXED : undefined;
}
