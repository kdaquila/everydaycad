import { type RefObject, useEffect } from "react";
import { OrthographicCamera, PerspectiveCamera } from "three";

import { shownParts } from "@/model/open";
import { chooseShown, isPickingAgain } from "@/model/pickAgain";
import { hover, select } from "@/model/selection";
import { useServer } from "@/server/store";

import { place } from "./Camera";
import { pick, pickFace } from "./pick";
import { SLIP } from "./useMouse";
import { isOrthographic, useView } from "./view";

const perspective = new PerspectiveCamera();
const orthographic = new OrthographicCamera();

/** What is at a place in the window. */
function pickAt(element: HTMLElement, { x, y }: { x: number; y: number }) {
  const view = useView.getState();
  const { left, top, width, height } = element.getBoundingClientRect();
  const camera = isOrthographic(view) ? orthographic : perspective;
  place(camera, view.pose, width / height);
  const solids = shownParts().map(({ solid }) => solid);
  const lens = { camera, width, height };
  if (isPickingAgain()) return pickFace(solids, lens, x - left, y - top);
  const seeThrough = view.xray || view.shading === "wireframe";
  return pick(solids, lens, x - left, y - top, seeThrough);
}

/**
 * Hover lights things up. Click selects, with Shift to add, and a double click selects the whole
 * part.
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
        if (!pressed) hover(mouse ? pickAt(element, mouse) : null);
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
      look();
    };
    const onClick = (event: MouseEvent) => {
      // The second click of a double click is for the whole part.
      if (wasDragged || event.detail > 1) return;
      const thing = pickAt(element, event);
      if (isPickingAgain()) chooseShown(thing);
      else select(thing, event.shiftKey);
    };
    const onDoubleClick = (event: MouseEvent) => {
      const thing = wasDragged || isPickingAgain() ? null : pickAt(element, event);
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
    const stopSolids = useServer.subscribe((now, before) => {
      if (now.solids !== before.solids) look();
    });
    return () => {
      listeners.abort();
      stopView();
      stopSolids();
      cancelAnimationFrame(frame);
    };
  }, [ref]);
}
