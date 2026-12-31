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

type Use = ReturnType<typeof dragOf>;

interface Uses {
  /** Whether a drag that starts with this press is one of these. */
  isWanted: (event: PointerEvent) => boolean;
  /** In pixels. */
  onMove: (dx: number, dy: number, event: PointerEvent, use: Use) => void;
  onEnd?: () => void;
  /** Towards `pointer`, in halves of the height from the middle. A larger factor is further away. */
  onZoom: (factor: number, pointer: { right: number; up: number }) => void;
}

/** Chrome starts scrolling on a middle press unless this is stopped. */
const stopScrolling = (event: MouseEvent) => event.button === 1 && event.preventDefault();

/** Drags and scrolling on what fills the view, without what the browser would do with them. */
export function onMouse(element: HTMLElement, { isWanted, onMove, onEnd, onZoom }: Uses) {
  // It stays the same until the button is let go, whatever happens to the keys.
  let use: Use;
  let wasMoved = false;
  const stopDragging = onDrag(
    element,
    (dx, dy, event) => {
      wasMoved = true;
      onMove(dx, dy, event, use);
    },
    onEnd,
    (event) => {
      use = dragOf(event);
      wasMoved = false;
      return isWanted(event);
    },
  );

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
    onZoom(Math.exp(Math.max(-120, Math.min(120, pixels)) * 0.0013), pointer);
  };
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

  const listeners = new AbortController();
  const { signal } = listeners;
  element.addEventListener("pointerdown", onPress, { signal });
  window.addEventListener("keyup", onKeyUp, { signal, capture: true });
  window.addEventListener("pointerdown", onPressAnywhere, { signal, capture: true });
  window.addEventListener("contextmenu", onMenuAnywhere, { signal, capture: true });
  element.addEventListener("wheel", onWheel, { signal, passive: false });
  element.addEventListener("mousedown", stopScrolling, { signal });
  return () => {
    stopDragging();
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

    const stopMouse = onMouse(element, {
      isWanted: (event) => isForView(event) && !isTaken(),
      onMove: (dx, dy, event, use) => {
        if (use === "turn") {
          // Where the mouse was before it moved.
          const from = { x: event.clientX - dx, y: event.clientY - dy };
          return orbitBy(dx, dy, () => placeAt(element, from));
        }
        letGo();
        const half = element.clientHeight / 2;
        return slideView(-dx / half, dy / half);
      },
      onEnd: letGo,
      onZoom: zoomAt,
    });

    /** Takes a press that moves the view from what lies over it. */
    const onPressOver = (event: PointerEvent) => {
      const isOver = event.target instanceof Element && event.target.closest("[data-in-view]");
      if (!isOver || isForTools(event) || !isForView(event)) return;
      event.stopPropagation();
      element.setPointerCapture(event.pointerId);
      element.dispatchEvent(new PointerEvent(event.type, event));
    };
    const stopMenu = (event: Event) => event.preventDefault();

    const around = element.parentElement;
    around?.addEventListener("pointerdown", onPressOver, { capture: true });
    element.addEventListener("contextmenu", stopMenu);
    return () => {
      stopMouse();
      around?.removeEventListener("pointerdown", onPressOver, { capture: true });
      element.removeEventListener("contextmenu", stopMenu);
    };
  }, [ref, isTaken]);
}
