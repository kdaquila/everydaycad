import type { PointerEvent as ReactPointerEvent } from "react";
import { create } from "zustand";

import type { CommandId } from "@/commands/commands";

import { type ListName, moveHeld, pickUp, putBack, putDown, useCustomizing } from "./state";

/** What follows the mouse: the top left corner of the tool, and how wide it was. */
export const useCarried = create<{ at?: { left: number; top: number; width: number } }>(() => ({}));

/** In pixels. Less than this is a click. */
const LEAST = 4;
/** How near the edge of a list the mouse has to be to scroll it. */
const EDGE = 24;
const SPEED = 6;

/** How lists are marked, to find them on the page. There is one of each while customizing. */
export const listMark = (name: ListName) => ({ "data-customizing": name });
const listElement = (name: ListName) =>
  document.querySelector<HTMLElement>(`[data-customizing=${name}]`);

/** Where the keyboard starts: in the flap-out, or in the column if that has all of the tools. */
export const firstTool = () =>
  listElement("flapOut")?.querySelector<HTMLElement>("[data-tool]") ??
  listElement("column")?.querySelector<HTMLElement>("[data-tool]") ??
  null;

export const focusTool = (tool: CommandId) =>
  document.querySelector<HTMLElement>(`[data-tool=${tool}]`)?.focus();

/** What someone sees as one of the two: the whole panel, or the whole flap-out. */
const areaOf = (name: ListName) =>
  listElement(name)?.closest(name === "column" ? "[data-tools-panel]" : "[role=dialog]");
const scrollerOf = (name: ListName) =>
  name === "column" ? areaOf(name)?.parentElement : listElement(name);

function distance(x: number, y: number, area: Element | null | undefined) {
  if (!area) return Infinity;
  const { left, right, top, bottom } = area.getBoundingClientRect();
  return Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));
}

/** The nearer of the two. The flap-out can be on top of the panel, so it goes first. */
function listAt(x: number, y: number): ListName {
  const toFlapOut = distance(x, y, areaOf("flapOut"));
  const panel = areaOf("column")?.parentElement;
  return toFlapOut > 0 && distance(x, y, panel) < toFlapOut ? "column" : "flapOut";
}

function indexAt(y: number, name: ListName, tool: CommandId) {
  const rows = [...(listElement(name)?.querySelectorAll("[data-tool]") ?? [])];
  const others = useCustomizing.getState().lists[name].filter((each) => each !== tool).length;
  const [first, last] = [rows[0], rows.at(-1)];
  if (!first || !last) return 0;
  const { top } = first.getBoundingClientRect();
  const height = (last.getBoundingClientRect().bottom - top) / rows.length;
  return Math.max(0, Math.min(Math.floor((y - top) / height), others));
}

/**
 * Drags a tool from where it was pressed. It listens to the window, as the button goes away when the
 * tool moves to the other list.
 */
export function startDrag(tool: CommandId, event: ReactPointerEvent<HTMLElement>) {
  if (event.button !== 0 || !event.isPrimary) return;
  const { pointerId, clientX, clientY } = event;
  const box = event.currentTarget.getBoundingClientRect();
  const listening = new AbortController();
  const { signal } = listening;
  let [x, y] = [clientX, clientY];
  let frame = 0;
  let isDragging = false;

  const isHeld = () => {
    const { held } = useCustomizing.getState();
    return held?.tool === tool && held.by === "mouse";
  };
  function stop() {
    listening.abort();
    cancelAnimationFrame(frame);
    useCarried.setState({ at: undefined });
  }
  function follow() {
    const list = listAt(x, y);
    moveHeld(list, indexAt(y, list, tool));
  }
  function scroll() {
    // Esc puts it back, and leaves nothing to follow.
    if (!isHeld()) {
      stop();
      return;
    }
    const scroller = scrollerOf(listAt(x, y));
    if (scroller) {
      const { top, bottom } = scroller.getBoundingClientRect();
      const before = scroller.scrollTop;
      if (y < top + EDGE) scroller.scrollTop -= SPEED;
      else if (y > bottom - EDGE) scroller.scrollTop += SPEED;
      if (scroller.scrollTop !== before) follow();
    }
    frame = requestAnimationFrame(scroll);
  }
  function drop() {
    if (isDragging && isHeld()) putDown();
    stop();
  }

  const onMove = (move: PointerEvent) => {
    if (move.pointerId !== pointerId) return;
    // Esc can end all of it between the press and the first move.
    if (isDragging ? !isHeld() : !useCustomizing.getState().section) {
      stop();
      return;
    }
    // The button was let go where the page couldn't see it.
    if (move.buttons === 0) {
      drop();
      return;
    }
    ({ clientX: x, clientY: y } = move);
    if (!isDragging) {
      if (Math.hypot(x - clientX, y - clientY) < LEAST) return;
      isDragging = true;
      pickUp(tool, "mouse");
      frame = requestAnimationFrame(scroll);
    }
    const at = { left: box.left + x - clientX, top: box.top + y - clientY, width: box.width };
    useCarried.setState({ at });
    follow();
  };
  window.addEventListener("pointermove", onMove, { signal });
  window.addEventListener("pointerup", (up) => up.pointerId === pointerId && drop(), { signal });
  window.addEventListener(
    "pointercancel",
    (lost) => {
      if (lost.pointerId !== pointerId) return;
      if (isDragging && isHeld()) putBack();
      stop();
    },
    { signal },
  );
}
