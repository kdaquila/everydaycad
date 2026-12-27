import type { Sketch } from "@/format";
import { BOTH_FIXED, isFixed } from "@/sketch/axes";
import { selectItems } from "@/sketch/tools/editing/editing";
import { finder } from "@/sketch/where";

import { draftAt, spanOf } from "./geometry";
import { useSizing } from "./sizing";

/* What a dimension measures, while that is being picked. */

export function pick(picks: string[]) {
  useSizing.setState({ picks, mouse: undefined });
  selectItems(picks);
}

/** Why these can't be measured, or nothing. */
export function whyNotMeasure(sketch: Sketch, picks: string[]) {
  if (picks.length > 1 && picks.every(isFixed)) return BOTH_FIXED;
  const draft = draftAt(picks, finder(sketch), [0, 0]);
  const size = draft && spanOf(draft, finder(sketch))?.size;
  return draft && size !== undefined && size < 1e-6
    ? "These touch, so there's nothing between them to measure."
    : undefined;
}
