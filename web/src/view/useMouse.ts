import { type RefObject, useEffect } from "react";

import { pan, turn } from "./orbit";
import { moveTo, useView, zoomAt } from "./view";

const RADIANS_PER_PIXEL = 0.008;
/** How far the mouse may slip during a click before it counts as a drag. */
export const SLIP = 3;

/** Turns by dragging. */
export const orbitBy = (dx: number, dy: number) =>
  moveTo(turn(useView.getState().pose, -dx * RADIANS_PER_PIXEL, dy * RADIANS_PER_PIXEL));

/**
 * Calls `onDrag` with each movement of a drag, in pixels. A press that doesn't move is left alone,
 * so it still arrives as a click.
 */
export function onDrag(
  element: HTMLElement,
  move: (dx: number, dy: number, event: PointerEvent) => void,
) {
  let last: { x: number; y: number; dragging: boolean } | undefined;

  const listeners = new AbortController();
  const { signal } = listeners;
  const end = () => {
    last = undefined;
  };
  element.addEventListener(
    "pointerdown",
    (event) => {
      last = { x: event.clientX, y: event.clientY, dragging: false };
    },
    { signal },
  );
  element.addEventListener(
    "pointermove",
    (event) => {
      // The button may have been let go outside, before the drag was captured.
      if (event.buttons === 0) end();
      if (!last) return;
      const [dx, dy] = [event.clientX - last.x, event.clientY - last.y];
      if (!last.dragging && Math.hypot(dx, dy) < SLIP) return;
      if (!last.dragging) element.setPointerCapture(event.pointerId);
      last = { x: event.clientX, y: event.clientY, dragging: true };
      move(dx, dy, event);
    },
    { signal },
  );
  element.addEventListener("pointerup", end, { signal });
  element.addEventListener("pointercancel", end, { signal });
  return () => listeners.abort();
}

/**
 * Drag to turn, right-drag or Shift-drag to slide, and scroll to zoom towards the pointer. A drag
 * that `isTaken` is for something else.
 */
export function useMouse(ref: RefObject<HTMLElement | null>, isTaken: () => boolean) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;

    const stopDragging = onDrag(element, (dx, dy, event) => {
      if (isTaken()) return undefined;
      const isRight = (event.buttons & 2) !== 0;
      if (!isRight && !event.shiftKey) return orbitBy(dx, dy);
      const half = element.clientHeight / 2;
      return moveTo(pan(useView.getState().pose, -dx / half, dy / half));
    });

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const half = box.height / 2;
      const pointer = {
        right: (event.clientX - box.left - box.width / 2) / half,
        up: (half - (event.clientY - box.top)) / half,
      };
      // Firefox counts in lines, everyone else in pixels.
      const pixels = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1);
      const factor = Math.exp(Math.max(-120, Math.min(120, pixels)) * 0.0013);
      zoomAt(factor, pointer);
    };
    // Chrome starts scrolling on a middle press unless this is stopped.
    const stopScrolling = (event: MouseEvent) => event.button === 1 && event.preventDefault();
    const stopMenu = (event: Event) => event.preventDefault();

    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("mousedown", stopScrolling);
    element.addEventListener("contextmenu", stopMenu);
    return () => {
      stopDragging();
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("mousedown", stopScrolling);
      element.removeEventListener("contextmenu", stopMenu);
    };
  }, [ref, isTaken]);
}
