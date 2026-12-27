import type { AreaShape } from "@/server/messages";
import { useBuilt } from "@/sketch/built";
import { meet, planeOf } from "@/sketch/plane";
import { lensOf, pixelIn } from "@/view/lens";
import { rayAt } from "@/view/pick";

import { areaAt, areasOf } from "./areas";
import { aimAt, toggleArea } from "./mode";
import { useAreas } from "./state";

/* The mouse in the 3D view, while areas are being picked. They are drawn over the parts. */

function under(element: HTMLElement, mouse: { x: number; y: number }) {
  const sketch = useAreas.getState().picking?.sketch;
  const shape = useBuilt.getState().sketches.get(sketch ?? "");
  const { x, y } = pixelIn(element, mouse);
  const spot = shape && meet(planeOf(shape.plane), rayAt(lensOf(element), x, y));
  return spot && areaAt(areasOf(sketch), spot.at);
}

/** What the mouse was on here. The list lights areas up as well. */
let last: AreaShape | undefined;

export function aimArea(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  if (!mouse && useAreas.getState().aimed !== last) return; // It is on the list by now.
  last = mouse && under(element, mouse);
  aimAt(last);
}

export function clickArea(element: HTMLElement, mouse: { x: number; y: number }) {
  const area = under(element, mouse);
  if (area) toggleArea(area);
}
