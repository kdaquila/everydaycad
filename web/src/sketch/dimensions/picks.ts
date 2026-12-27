import type { Sketch } from "@/format";
import { isOutside } from "@/sketch/outside";
import { selectItems } from "@/sketch/tools/editing/editing";
import { finder } from "@/sketch/where";

import { draftAt, spanOf } from "./geometry";
import { useSizing } from "./sizing";

/* What a dimension measures, while that is being picked. */

export const isFixed = (id: string) => id === "origin" || isOutside(id);

export function pick(picks: string[]) {
  useSizing.setState({ picks, mouse: undefined });
  selectItems(picks);
}

/** Why these can't be measured, or nothing. */
export function whyNotMeasure(sketch: Sketch, picks: string[]) {
  if (picks.length > 1 && picks.every(isFixed))
    return "Nothing can move either of these. Pick something in the sketch too.";
  const draft = draftAt(picks, finder(sketch), [0, 0]);
  const size = draft && spanOf(draft, finder(sketch))?.size;
  return draft && size !== undefined && size < 1e-6
    ? "These touch, so there's nothing between them to measure."
    : undefined;
}
