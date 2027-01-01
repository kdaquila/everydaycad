import { type Bounds, startingPlace, WIDTH } from "@/pieces/ToolPanel";

/** Marks what the small panel never covers, such as the view cube. */
export const KEEP_CLEAR = { "data-keep-clear": "" };

const GAP = 10; // pixels

const isOver = (a: Bounds, b: Bounds) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Where a panel as wide as all others goes in the view. That is where the one of a sketch is, if it fits
 * there. Else it is beside or under what it has to stay clear of, or nowhere if the view is too small.
 */
export function placeIn(
  view: Bounds,
  clear: Bounds[],
  height: number,
  start: { x: number; y: number },
) {
  const right = view.right - GAP - WIDTH;
  const beside = Math.min(right, ...clear.map(({ left }) => left - GAP - WIDTH));
  const places = [
    start,
    { x: beside, y: start.y },
    { x: beside, y: view.top + GAP }, // In a low view there is more room higher up.
    { x: right, y: Math.max(view.top, ...clear.map(({ bottom }) => bottom)) + GAP },
  ];
  return places.find(({ x, y }) => {
    const box = { left: x, right: x + WIDTH, top: y, bottom: y + height };
    const isInside =
      x >= view.left + GAP && x <= right && y >= view.top + GAP && box.bottom <= view.bottom - GAP;
    return isInside && !clear.some((other) => isOver(box, other));
  });
}

const boxOf = (element: Element): Bounds => element.getBoundingClientRect();

/** The same, for the window as it is now. */
export function placeNow(height: number) {
  const main = document.querySelector("main");
  const start = startingPlace();
  if (!main?.clientWidth) return start;
  const clear = [...main.querySelectorAll("[data-keep-clear]")].map(boxOf);
  return placeIn(boxOf(main), clear, height, start);
}
