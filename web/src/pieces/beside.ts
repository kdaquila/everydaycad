import type { Bounds } from "./ToolPanel";

export interface Pixel {
  x: number;
  y: number;
}
interface Size {
  width: number;
  height: number;
}

/** Pixels to stay clear of the edge of the view. */
export const EDGE = 16;

export const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/** Where a box of controls goes: under a shape, or else beside it, so that it covers none of it. */
export function placeBeside(
  { left, right, top, bottom }: Bounds,
  { width, height }: Size,
  view: Size,
  aside: number,
): Pixel {
  const x = clamp((left + right - width) / 2, EDGE, view.width - width - EDGE);
  const y = clamp((top + bottom - height) / 2, EDGE, view.height - height - EDGE);
  if (bottom + aside + height + EDGE < view.height) return { x, y: bottom + aside };
  if (right + aside + width + EDGE < view.width) return { x: right + aside, y };
  if (left - aside - width - EDGE > 0) return { x: left - aside - width, y };
  return { x, y: view.height - height - EDGE };
}
