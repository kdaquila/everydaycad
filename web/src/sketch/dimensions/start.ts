import type { Sketch } from "@/format";
import { startTool } from "@/sketch/mode";
import { isOutside } from "@/sketch/outside";
import { openSketch, useSketch } from "@/sketch/state";
import { pickOf } from "@/sketch/tools/constraints/pairing";
import { selectItems, useEditing } from "@/sketch/tools/editing/editing";
import { finder } from "@/sketch/where";

import { draftAt, spanOf } from "./geometry";
import { askAgain, useSizing } from "./sizing";

/* Picking what a dimension measures, and starting its tool. */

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

/**
 * Measures what is selected, if that can be. A dimension that is selected can be typed in right
 * away. Otherwise it asks.
 */
export function startDimension() {
  const sketch = openSketch();
  const { selected } = useEditing.getState();
  const isIdle = !useSketch.getState().tool;
  const [only] = selected;
  if (isIdle && selected.length === 1 && sketch?.dimensions.some(({ id }) => id === only)) {
    askAgain(only!);
    return;
  }
  startTool("dimension");
  const fits =
    sketch && isIdle && selected.length <= 2 && selected.every((id) => pickOf(sketch, id));
  if (fits && selected.length && !whyNotMeasure(sketch, selected)) pick(selected);
}
