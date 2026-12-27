import { type RefObject, useEffect } from "react";

import { shownParts } from "@/model/open";
import { chooseShown, isPickingAgain } from "@/model/pickAgain";
import { hover, select } from "@/model/selection";
import { pinOn, rememberClick } from "@/notes/mode";
import { isNoting } from "@/notes/state";
import { aimBase, clickBase } from "@/plane/pickBase";
import { isPlacing, usePlane } from "@/plane/state";
import { useServer } from "@/server/store";
import { isSketching, useSketch } from "@/sketch/state";

import { lensOf, pixelIn } from "./lens";
import { pickFace, spot } from "./pick";
import { SLIP } from "./useMouse";
import { useView } from "./view";

/** What is at a place in the window, and where on it. */
function spotAt(element: HTMLElement, mouse: { x: number; y: number }) {
  const view = useView.getState();
  const { x, y } = pixelIn(element, mouse);
  const solids = shownParts().map(({ solid }) => solid);
  const seeThrough = view.xray || view.shading === "wireframe";
  return spot(solids, lensOf(element), x, y, seeThrough);
}

function pickAt(element: HTMLElement, mouse: { x: number; y: number }) {
  if (!isPickingAgain()) return spotAt(element, mouse)?.thing ?? null;
  const { x, y } = pixelIn(element, mouse);
  return pickFace(
    shownParts().map(({ solid }) => solid),
    lensOf(element),
    x,
    y,
  );
}

/**
 * Hover lights things up. Click selects, with Shift to add, and a double click selects the whole
 * part. While sketching, `useSketchMouse` has the mouse instead.
 */
export function usePicking(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    let mouse: { x: number; y: number } | undefined;
    let pressed: { x: number; y: number } | undefined;
    let wasDragged = false;
    let frame = 0;

    /** Once per picture is enough, however many times the mouse moves. */
    const look = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (pressed || isSketching()) return;
        if (!isPlacing()) hover(mouse ? pickAt(element, mouse) : null);
        // Without a mouse here, the keyboard may be on a button in the panel.
        else if (mouse) aimBase(element, mouse);
      });
    };
    const onMove = ({ clientX: x, clientY: y, buttons, pointerType }: PointerEvent) => {
      if (buttons === 0) pressed = undefined;
      if (pressed && Math.hypot(x - pressed.x, y - pressed.y) >= SLIP) wasDragged = true;
      mouse = pointerType === "touch" ? undefined : { x, y };
      look();
    };
    const onDown = ({ clientX: x, clientY: y }: PointerEvent) => {
      pressed = { x, y };
      wasDragged = false;
    };
    const onUp = () => {
      pressed = undefined;
      look();
    };
    const onLeave = () => {
      mouse = undefined;
      if (isPlacing()) aimBase(element, undefined);
      look();
    };
    const onClick = (event: MouseEvent) => {
      // The second click of a double click is for the whole part.
      if (wasDragged || event.detail > 1 || isSketching()) return;
      if (isPlacing()) {
        clickBase(element, event);
        return;
      }
      if (isPickingAgain()) {
        chooseShown(pickAt(element, event));
        return;
      }
      const spotted = spotAt(element, event);
      if (isNoting()) {
        pinOn(spotted);
        return;
      }
      select(spotted?.thing ?? null, event.shiftKey);
      // A note can go there next.
      rememberClick(spotted);
    };
    const onDoubleClick = (event: MouseEvent) => {
      const isTaken = wasDragged || isSketching() || isPickingAgain() || isPlacing() || isNoting();
      const thing = isTaken ? null : pickAt(element, event);
      if (thing) select({ kind: "part", part: thing.part, name: "" });
    };

    const listeners = new AbortController();
    const { signal } = listeners;
    element.addEventListener("pointermove", onMove, { signal });
    element.addEventListener("pointerdown", onDown, { signal });
    element.addEventListener("pointerup", onUp, { signal });
    element.addEventListener("pointercancel", onUp, { signal });
    element.addEventListener("pointerleave", onLeave, { signal });
    element.addEventListener("click", onClick, { signal });
    element.addEventListener("dblclick", onDoubleClick, { signal });
    // Things also move under a mouse that stays still.
    const stopView = useView.subscribe(look);
    const stopSketch = useSketch.subscribe((now, before) => {
      if (now.open !== before.open || now.isPicking !== before.isPicking) look();
    });
    const stopSolids = useServer.subscribe((now, before) => {
      if (now.solids !== before.solids) look();
    });
    const stopPlane = usePlane.subscribe((now, before) => {
      if (now.draft !== before.draft) look();
    });
    return () => {
      listeners.abort();
      stopPlane();
      stopView();
      stopSketch();
      stopSolids();
      cancelAnimationFrame(frame);
    };
  }, [ref]);
}
