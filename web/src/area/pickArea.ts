import type { AreaShape } from "@/server/messages";
import { useBuilt } from "@/sketch/built";
import { eyeOn } from "@/sketch/eye";
import { meet, planeOf } from "@/sketch/plane";
import { lensOf, pixelIn } from "@/view/lens";
import { rayAt } from "@/view/pick";

import { areaSeenAt } from "./drawn";
import { aimAt, toggleArea } from "./mode";
import { useAreas } from "./state";

/* The mouse in the 3D view, while areas are being picked. They are drawn over the parts. */

function under(element: HTMLElement, mouse: { x: number; y: number }) {
  const sketch = useAreas.getState().picking?.sketch;
  const shape = useBuilt.getState().sketches.get(sketch ?? "");
  const { x, y } = pixelIn(element, mouse);
  if (!shape) return undefined;
  const plane = planeOf(shape.plane);
  const spot = meet(plane, rayAt(lensOf(element), x, y));
  return spot && areaSeenAt(sketch, spot.at, eyeOn(plane));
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
