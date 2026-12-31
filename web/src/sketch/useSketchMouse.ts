import type { Position } from "@/format";
import { type RefObject, useEffect } from "react";

import { hover } from "@/model/selection";
import { whyNotWith } from "@/model/works";
import { madePlanes, nameOf } from "@/plane/bases";
import { notHidden } from "@/hiding/look";
import { visibleSolids } from "@/section/shown";
import { currentDocument } from "@/state/file";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { gridStep } from "@/units/now";
import { halfHeight } from "@/view/orbit";
import { castRay, rayAt } from "@/view/pick";
import { isForTools } from "@/view/mouse";
import { SLIP } from "@/view/useMouse";
import { useView } from "@/view/view";

import { keepBox, useSizing } from "./dimensions/sizing";
import { PICK_ONE, sketchOn, startOn, startOnPlane } from "./mode";
import { squareAt } from "./originPlanes";
import { meet, toPixel } from "./plane";
import { selectByRightClick } from "./rightClick";
import { snap, targetsOf } from "./snap";
import { openSketch, useSketch } from "./state";
import { type DrawingTool, type Spot, toolCalled } from "./tools";

/** A second click this soon, in milliseconds, belongs to the one that started the sketch. */
const DOUBLE_CLICK = 500;

/** Tools that can pick edges and faces of parts. A mesh has none, so a click on it gets the reason. */
const TAKES_EDGES = new Set<string>([
  "project",
  "dimension",
  "coincident",
  "tangent",
  "parallel",
  "perpendicular",
  "symmetric",
]);

/** The tool that has the press under way. */
let holder: DrawingTool | undefined;
/** Where that press got to. */
let lastSpot: Spot | undefined;

/** Ends the press. The tool hears of it even if the mouse is outside, unless it was put away. */
function letGo(spot = lastSpot) {
  const tool = holder;
  holder = undefined;
  lastSpot = undefined;
  const { open, tool: id } = useSketch.getState();
  if (tool && spot && open && toolCalled(id) === tool) tool.release?.(spot);
}

/** Whether the drag under way draws, instead of moving the view. */
export const isPressTaken = () => holder !== undefined;

/** Whether no tool is in use, and the press under way isn't on anything that can be dragged. */
let isOnNothing = false;
/** Whether the press under way can draw a box around things in the open sketch. */
export const canBoxItems = () => {
  const { open, tool } = useSketch.getState();
  return isOnNothing && open !== undefined && tool === undefined;
};

type Mouse = PointerEvent | MouseEvent;

/** The plane or face under the mouse, for starting a sketch. Planes are drawn over the parts. */
function aimAt(element: HTMLElement, event: Mouse) {
  const { x, y } = pixelIn(element, event);
  const ray = rayAt(lensOf(element), x, y);
  const on = squareAt(useView.getState().pose, ray, notHidden(madePlanes()));
  const face = on ? null : castRay(visibleSolids(), ray);
  return { on, face: face?.thing ?? null };
}

function aim(element: HTMLElement, event: Mouse | undefined) {
  const { on, face } = event ? aimAt(element, event) : { on: undefined, face: null };
  if (useSketch.getState().aimed !== on) useSketch.setState({ aimed: on });
  useWindow.setState({ hovered: on ? nameOf({ on }, currentDocument()) : "" });
  hover(face && typeof startOn(face) === "object" ? face : null);
}

function choose(element: HTMLElement, event: Mouse) {
  const { on, face } = aimAt(element, event);
  const start = face ? startOn(face) : PICK_ONE;
  if (on) startOnPlane(on);
  else if (typeof start === "string") say(whyNotWith(face?.part, "sketchOn") ?? start);
  else sketchOn(start);
}

/** Where the mouse is in the open sketch, and where a point would land. */
function spotAt(element: HTMLElement, event: Mouse): Spot | undefined {
  const { open, tool, isSnapping } = useSketch.getState();
  const sketch = openSketch();
  if (!open || !sketch) return undefined;
  const { plane } = open.place;
  const lens = lensOf(element);
  const { x, y } = pixelIn(element, event);
  const hit = meet(plane, rayAt(lens, x, y));
  if (!hit) return undefined;
  const { pose } = useView.getState();
  const how = {
    isOn: isSnapping !== event.ctrlKey,
    step: { size: gridStep(pose.distance), shows: useWindow.getState().showGrid },
    toPixel: (spot: Position) => toPixel(plane, spot, lens),
  };
  const grid = snap(hit.at, { points: [], lines: [] }, how);
  const ignored = toolCalled(tool)?.ignored?.();
  const landed =
    ignored === "everything" ? grid : snap(hit.at, targetsOf(sketch, open.place, ignored), how);
  const pixel = (2 * halfHeight(pose)) / lens.height;
  return { ...landed, exact: hit.at, grid: grid.at, pixel, event };
}

/** Shows where the next point would land. */
function show(element: HTMLElement, spot: Spot | undefined) {
  const { open } = useSketch.getState();
  if (!open || !spot) {
    // Saying it again would ask for another look, and so on forever.
    if (useSketch.getState().mark) useSketch.setState({ mark: undefined });
    return;
  }
  const { at, name } = spot;
  const pixel = toPixel(open.place.plane, at, lensOf(element));
  useSketch.setState({ mark: { at, name, pixel } });
}

/** The mouse while a sketch is open, or while picking what to start one on. */
export function useSketchMouse(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    /** The last thing the mouse did over the view, until it leaves. */
    let mouse: Mouse | undefined;
    let pressed: { x: number; y: number } | undefined;
    let wasDragged = false;
    /** Whether a tool had the last press, so that its click isn't for anything else. */
    let wasTaken = false;
    /** Whether the last press moves the view if it is dragged, and is a click for the tool if not. */
    let isHeldBack = false;
    let frame = 0;
    let startedAt = -Infinity;
    useSketch.setState({ element });

    function look() {
      cancelAnimationFrame(frame);
      const { isPicking, open } = useSketch.getState();
      if (!isPicking && !open) return;
      // Once per picture is enough, however many times the mouse moves.
      frame = requestAnimationFrame(() => {
        // The view turns with the mouse, so nothing is pointed at.
        const isTurning = pressed && wasDragged && !holder;
        const event = isTurning ? undefined : mouse;
        if (useSketch.getState().isPicking) {
          // Without a mouse here, the keyboard may be on the button of a plane.
          if (mouse) aim(element!, event);
          return;
        }
        const spot = event && spotAt(element!, event);
        show(element!, spot);
        if (!spot) return;
        if (holder) {
          lastSpot = spot;
          holder.drag?.(spot);
        } else if (!pressed) toolCalled(useSketch.getState().tool)?.move?.(spot);
      });
    }

    /** What the last look would have done, right now. */
    const current = (event: Mouse) =>
      useSketch.getState().open ? spotAt(element, event) : undefined;

    const isStarting = (event: Mouse) => event.timeStamp - startedAt < DOUBLE_CLICK;

    const onMove = (event: PointerEvent) => {
      if (event.buttons === 0) {
        // It was let go outside.
        pressed = undefined;
        letGo();
      }
      if (pressed && Math.hypot(event.x - pressed.x, event.y - pressed.y) >= SLIP)
        wasDragged = true;
      mouse = event;
      look();
    };
    /** Lets the tool have a press of the left button. */
    const press = (event: Mouse) => {
      if (useSizing.getState().box) {
        // This only uses what was typed in the box.
        wasTaken = true;
        void keepBox();
        return;
      }
      const tool = toolCalled(useSketch.getState().tool);
      const spot = current(event);
      if (tool?.press && spot && tool.press(spot) !== false) {
        holder = tool;
        lastSpot = spot;
        wasTaken = true;
      } else if (tool && TAKES_EDGES.has(tool.id)) {
        const { x, y } = pixelIn(element, event);
        const met = castRay(visibleSolids(), rayAt(lensOf(element), x, y));
        const whyNot = whyNotWith(met?.thing.part, "project");
        if (whyNot) say(whyNot);
      } else isOnNothing = true;
    };
    const onDown = (event: PointerEvent) => {
      pressed = { x: event.x, y: event.y };
      wasDragged = false;
      wasTaken = false;
      isHeldBack = false;
      isOnNothing = false;
      letGo();
      mouse = event;
      if (event.button !== 0 || isStarting(event)) return;
      const spot = isForTools(event) ? undefined : current(event);
      isHeldBack = Boolean(spot && !toolCalled(useSketch.getState().tool)?.takesAlt?.(spot));
      if (isHeldBack) return;
      press(event);
      look();
    };
    const onUp = (event: PointerEvent) => {
      pressed = undefined;
      letGo(holder && current(event));
      look();
    };
    const onLeave = () => {
      if (pressed) return;
      mouse = undefined;
      if (useSketch.getState().isPicking) aim(element, undefined);
      look();
    };
    const onClick = (event: MouseEvent) => {
      if (wasDragged) return;
      if (!useSketch.getState().isPicking) {
        if (isHeldBack) {
          isHeldBack = false;
          press(event);
          letGo();
        }
        const spot = wasTaken || isStarting(event) ? undefined : current(event);
        if (spot) toolCalled(useSketch.getState().tool)?.click?.(spot);
        return;
      }
      choose(element, event);
      if (useSketch.getState().open) startedAt = event.timeStamp;
    };
    const onDoubleClick = (event: MouseEvent) => {
      if (wasDragged || isStarting(event)) return;
      const tool = toolCalled(useSketch.getState().tool);
      const spot = tool?.doubleClick && current(event);
      if (spot) tool.doubleClick?.(spot);
      else tool?.stop?.();
    };
    const onRightClick = (event: MouseEvent) => {
      const spot = wasDragged ? undefined : current(event);
      const items = spot && toolCalled(useSketch.getState().tool)?.rightClick?.(spot);
      if (items) selectByRightClick(items);
    };
    /** Ctrl flips snapping, even while the mouse stays still. */
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Control" || !mouse) return;
      const { clientX, clientY, shiftKey, altKey } = mouse;
      const { ctrlKey } = event;
      mouse = new MouseEvent(mouse.type, { clientX, clientY, shiftKey, altKey, ctrlKey });
      look();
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
    element.addEventListener("contextmenu", onRightClick, { signal });
    window.addEventListener("keydown", onKey, { signal });
    window.addEventListener("keyup", onKey, { signal });
    // Things also move under a mouse that stays still.
    const stopView = useView.subscribe(look);
    const stopSketch = useSketch.subscribe((now, before) => {
      if (now.mark === before.mark && now.aimed === before.aimed) look();
    });
    return () => {
      listeners.abort();
      useSketch.setState({ element: undefined });
      stopView();
      stopSketch();
      cancelAnimationFrame(frame);
    };
  }, [ref]);
}
