import { type RefObject, useEffect } from "react";

import { hover, isIn, type Picked, useSelection } from "@/model/selection";
import { visibleSolids } from "@/section/shown";
import { openSketch, useSketch } from "@/sketch/state";
import { selectItems, useEditing } from "@/sketch/tools/editing/editing";
import { dropPiece } from "@/sketch/tools/editing/piece";
import { canBoxItems } from "@/sketch/useSketchMouse";

import { boxBetween, clearBox, itemsIn, partsIn, useBox } from "./box";
import { lensOf, pixelIn } from "./lens";
import { dragOf } from "./mouse";
import { SLIP } from "./useMouse";
import { canBoxParts } from "./usePicking";
import { useView } from "./view";

/** What a box can select: whole parts, or what is in the open sketch. */
const USES = {
  parts: {
    canDraw: canBoxParts,
    find: (...[box, lens]: Look) => partsIn(box, visibleSolids(), lens),
    choose(ids: string[], isAdding: boolean) {
      const before = isAdding ? useSelection.getState().selected : [];
      const parts = ids.map((part): Picked => ({ kind: "part", part, name: "" }));
      const added = parts.filter((part) => !isIn(before, part));
      useSelection.setState({ selected: [...before, ...added] });
    },
  },
  items: {
    canDraw: canBoxItems,
    find(...[box, lens]: Look) {
      const [sketch, { open }] = [openSketch(), useSketch.getState()];
      return sketch && open ? itemsIn(box, sketch, open.place.plane, lens) : [];
    },
    choose(ids: string[], isAdding: boolean) {
      dropPiece();
      const before = isAdding ? useEditing.getState().selected : [];
      selectItems([...new Set([...before, ...ids])]);
    },
  },
};
type Look = [box: ReturnType<typeof boxBetween>, lens: ReturnType<typeof lensOf>];

const isSame = (ids: string[], before: ReadonlySet<string>) =>
  ids.length === before.size && ids.every((id) => before.has(id));

/**
 * Draws a box with the left button, and selects what is in it. This has to come after everything else
 * that takes a press in the view.
 */
export function useBoxSelect(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    let press:
      | {
          kind: keyof typeof USES;
          x: number;
          y: number;
          /** Where that is in the view. */
          from: { x: number; y: number };
          isAdding: boolean;
          isDrawing: boolean;
        }
      | undefined;
    let mouse = { x: 0, y: 0 };
    let frame = 0;

    const giveUp = () => {
      cancelAnimationFrame(frame);
      press = undefined;
      clearBox();
    };
    /** The box as it is now, and what is in it. Nothing if it can't be drawn any more. */
    const look = () => {
      if (!press?.isDrawing || !USES[press.kind].canDraw()) return undefined;
      const lens = lensOf(element);
      const box = boxBetween(press.from, pixelIn(element, mouse), lens);
      return { box, ids: USES[press.kind].find(box, lens) };
    };
    const show = () => {
      if (!press?.isDrawing) return;
      cancelAnimationFrame(frame);
      // Once per picture is enough, however many times the mouse moves.
      frame = requestAnimationFrame(() => {
        const seen = look();
        if (!press || !seen) {
          giveUp();
          return;
        }
        const { box, ids } = seen;
        const isChanged = !isSame(ids, useBox.getState()[press.kind]);
        useBox.setState({ box, ...(isChanged && { [press.kind]: new Set(ids) }) });
      });
    };

    const onDown = (event: PointerEvent) => {
      giveUp();
      const kind = canBoxItems() ? "items" : "parts";
      if (dragOf(event) !== "select" || !USES[kind].canDraw()) return;
      const { clientX: x, clientY: y, shiftKey } = event;
      const from = pixelIn(element, { x, y });
      press = { kind, x, y, from, isAdding: shiftKey, isDrawing: false };
    };
    const onMove = (event: PointerEvent) => {
      // It was let go outside.
      if (event.buttons === 0) giveUp();
      if (!press) return;
      mouse = { x: event.clientX, y: event.clientY };
      if (!press.isDrawing) {
        if (Math.hypot(mouse.x - press.x, mouse.y - press.y) < SLIP) return; // Only a click.
        press.isDrawing = true;
        element.setPointerCapture(event.pointerId);
        hover(null);
      }
      show();
    };
    const onUp = (event: PointerEvent) => {
      mouse = { x: event.clientX, y: event.clientY };
      const seen = look();
      if (press && seen) USES[press.kind].choose(seen.ids, press.isAdding);
      giveUp();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !press?.isDrawing) return;
      event.stopPropagation();
      event.preventDefault();
      giveUp();
    };

    const listeners = new AbortController();
    const { signal } = listeners;
    element.addEventListener("pointerdown", onDown, { signal });
    element.addEventListener("pointermove", onMove, { signal });
    element.addEventListener("pointerup", onUp, { signal });
    element.addEventListener("pointercancel", giveUp, { signal });
    window.addEventListener("keydown", onKey, { signal, capture: true });
    // Scrolling zooms, also while a box is drawn.
    const stopView = useView.subscribe(show);
    return () => {
      listeners.abort();
      stopView();
      giveUp();
    };
  }, [ref]);
}
