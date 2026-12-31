import { type RefObject, useEffect } from "react";

import { dragOf, isForTools, isForView } from "./mouse";
import { letGo, placeAt, slideView, turnView } from "./pivot";
import { zoomAt } from "./view";

const RADIANS_PER_PIXEL = 0.008;
/** How far the mouse may slip during a click before it counts as a drag. */
export const SLIP = 3;

/** Turns by dragging. `find` says what to turn around, if that isn't the middle of the view. */
export const orbitBy = (dx: number, dy: number, find?: Parameters<typeof turnView>[2]) =>
  turnView(-dx * RADIANS_PER_PIXEL, dy * RADIANS_PER_PIXEL, find);

/**
 * Calls `move` with each movement of a drag, in pixels. A press that doesn't move is left alone,
 * so it still arrives as a click. `onEnd` comes after each press, moved or not. Presses that
 * `isWanted` doesn't want are for something else.
 */
export function onDrag(
  element: HTMLElement,
  move: (dx: number, dy: number, event: PointerEvent) => void,
  onEnd: () => void = () => {},
  isWanted: (event: PointerEvent) => boolean = () => true,
) {
  let last: { x: number; y: number; dragging: boolean } | undefined;

  const listeners = new AbortController();
  const { signal } = listeners;
  const end = () => {
    if (last) onEnd();
    last = undefined;
  };
  element.addEventListener(
    "pointerdown",
    (event) => {
      end();
      if (isWanted(event)) last = { x: event.clientX, y: event.clientY, dragging: false };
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
  return () => {
    end();
    listeners.abort();
  };
}

/** Marks what lies over the view as a part of it, so that the view can be turned from there too. */
export const IN_VIEW = { "data-in-view": "" };

/**
 * Turns, slides and zooms the view. `mouse.ts` says with which drags, and scrolling zooms towards the
 * pointer. A press that `isTaken` is for something else, even with those.
 */
export function useMouse(ref: RefObject<HTMLElement | null>, isTaken: () => boolean) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;

    // It stays the same until the button is let go, whatever happens to the keys.
    let use: ReturnType<typeof dragOf>;
    let wasMoved = false;
    const isWanted = (event: PointerEvent) => {
      use = dragOf(event);
      wasMoved = false;
      return isForView(event) && !isTaken();
    };
    const onMove = (dx: number, dy: number, event: PointerEvent) => {
      wasMoved = true;
      if (use === "turn") {
        // Where the mouse was before it moved.
        const from = { x: event.clientX - dx, y: event.clientY - dy };
        return orbitBy(dx, dy, () => placeAt(element, from));
      }
      letGo();
      const half = element.clientHeight / 2;
      return slideView(-dx / half, dy / half);
    };
    const stopDragging = onDrag(element, onMove, letGo, isWanted);

    /** Takes a press that moves the view from what lies over it. */
    const onPressOver = (event: PointerEvent) => {
      const isOver = event.target instanceof Element && event.target.closest("[data-in-view]");
      if (!isOver || isForTools(event) || !isForView(event)) return;
      event.stopPropagation();
      element.setPointerCapture(event.pointerId);
      element.dispatchEvent(new PointerEvent(event.type, event));
    };

    // Letting go of Alt by itself would open the menu of the browser, also after a drag.
    let wasAltUsed = false;
    const onPress = ({ altKey }: PointerEvent) => {
      wasAltUsed = altKey;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Alt" && !event.code.startsWith("Alt")) return;
      if (wasAltUsed) event.preventDefault();
      wasAltUsed = false;
    };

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
    // A right drag can end over a panel, and that would open its menu, or that of the browser.
    const onMenuAnywhere = (event: MouseEvent) => {
      if (!wasMoved || use !== "slide" || event.button !== 2) return;
      wasMoved = false;
      event.preventDefault();
      event.stopPropagation();
    };
    // The next press is for something else, wherever that is.
    const onPressAnywhere = () => {
      wasMoved = false;
    };

    const around = element.parentElement;
    around?.addEventListener("pointerdown", onPressOver, { capture: true });
    element.addEventListener("pointerdown", onPress);
    window.addEventListener("keyup", onKeyUp, { capture: true });
    window.addEventListener("pointerdown", onPressAnywhere, { capture: true });
    window.addEventListener("contextmenu", onMenuAnywhere, { capture: true });
    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("mousedown", stopScrolling);
    element.addEventListener("contextmenu", stopMenu);
    return () => {
      stopDragging();
      around?.removeEventListener("pointerdown", onPressOver, { capture: true });
      element.removeEventListener("pointerdown", onPress);
      window.removeEventListener("keyup", onKeyUp, { capture: true });
      window.removeEventListener("pointerdown", onPressAnywhere, { capture: true });
      window.removeEventListener("contextmenu", onMenuAnywhere, { capture: true });
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("mousedown", stopScrolling);
      element.removeEventListener("contextmenu", stopMenu);
    };
  }, [ref, isTaken]);
}
