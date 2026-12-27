import { type Bounds, usePanelBounds } from "@/pieces/ToolPanel";

import { type Label, LABEL_HEIGHT } from "./dimensions/labels";
import type { Pixel } from "./iconPlaces";

/* What the sketch puts over the view is under its panel, so it has to stay beside that. */

const GAP = 8; // pixels between them
interface Size {
  width: number;
  height: number;
}

/** Where the panel of the sketch is in the view, in pixels. */
export function usePanelIn(element: HTMLElement | undefined): Bounds | undefined {
  const panel = usePanelBounds((state) => state.bounds);
  if (!panel || !element) return undefined;
  const { left, top } = element.getBoundingClientRect();
  return {
    left: panel.left - left,
    right: panel.right - left,
    top: panel.top - top,
    bottom: panel.bottom - top,
  };
}

/** Where a label is in the view. */
export const labelBounds = ({ pixel: { x, y }, width }: Label): Bounds => ({
  left: x - width / 2,
  right: x + width / 2,
  top: y - LABEL_HEIGHT / 2,
  bottom: y + LABEL_HEIGHT / 2,
});

const NEAR = 300; // pixels, as what is further away is never in the way

/**
 * The place for something this big, moved the shortest way that keeps it off the panel and `others`.
 * If there is no such place, it at least stays off the panel.
 */
export function keepClear(
  at: Pixel,
  size: Size,
  panel: Bounds | undefined,
  view: Size,
  others: Bounds[] = [],
): Pixel {
  const { width, height } = size;
  const isOn =
    ({ x, y }: Pixel, room = 0) =>
    (it: Bounds) =>
      x - room < it.right &&
      x + width + room > it.left &&
      y - room < it.bottom &&
      y + height + room > it.top;
  const things = [...(panel ? [panel] : []), ...others.filter(isOn(at, NEAR))];
  if (!things.some(isOn(at))) return at;
  const across = things.flatMap(({ left, right }) => [left - GAP - width, right + GAP]);
  const down = things.flatMap(({ top, bottom }) => [top - GAP - height, bottom + GAP]);
  const far = (to: Pixel) => Math.hypot(to.x - at.x, to.y - at.y);
  const [nearest] = [at.x, ...across]
    .flatMap((x) => [at.y, ...down].map((y) => ({ x, y })))
    .filter(
      (to) =>
        to.x >= 0 &&
        to.y >= 0 &&
        to.x + width <= view.width &&
        to.y + height <= view.height &&
        !things.some(isOn(to)),
    )
    .toSorted((a, b) => far(a) - far(b));
  if (nearest) return nearest;
  return others.length ? keepClear(at, size, panel, view) : at;
}
