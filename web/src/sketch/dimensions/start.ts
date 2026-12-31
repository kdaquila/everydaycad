import { startTool } from "@/sketch/mode";
import { openSketch, useSketch } from "@/sketch/state";
import { pickOf } from "@/sketch/tools/constraints/pairing";
import { useEditing } from "@/sketch/tools/editing/editing";
import { withoutOwnPoints } from "@/sketch/tools/editing/reshape";

import { pick, whyNotMeasure } from "./picks";
import { askAgain } from "./sizing";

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
  const items = sketch ? withoutOwnPoints(sketch, selected) : [];
  const fits =
    sketch &&
    isIdle &&
    items.length <= 2 &&
    items.every((id) => (pickOf(sketch, id)?.kind ?? "curve") !== "curve");
  if (fits && items.length && !whyNotMeasure(sketch, items)) pick(items);
}
