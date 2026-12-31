import { type RefObject, useEffect } from "react";
import { Vector3 } from "three";
import { create } from "zustand";

import { areasOf } from "@/area/areas";
import { isChosen } from "@/area/mode";
import { useAreas } from "@/area/state";
import type { AreaShape } from "@/server/messages";
import { quickArrows } from "@/quick/arrows";
import { isQuick, useQuick } from "@/quick/state";
import { dragSection, sectionArrow } from "@/section/arrow";
import { isSectioning, useSection } from "@/section/state";
import { useBuilt } from "@/sketch/built";
import { planeOf, toSpace } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { toSize } from "@/state/edits";
import { useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { type Lens, type Ray, rayAt } from "@/view/pick";
import { isForTools } from "@/view/mouse";
import { SLIP } from "@/view/useMouse";
import { useView } from "@/view/view";

import { choose } from "./mode";
import { type Draft, useExtrude } from "./state";

/* The arrow at the end of an extrude or on a section. Dragging it changes the distance. */

/** How long it is, as a part of the distance from the camera. */
export const ARROW_LENGTH = 0.085;
/** How near the mouse has to be, in pixels. */
const REACH = 12;

export interface Arrow {
  /** The middle of the areas, on the sketch. */
  from: Vector3;
  /** Where the solid ends, and the arrow starts. */
  start: Vector3;
  tip: Vector3;
  /** The way the sketch faces. */
  out: Vector3;
  /** How far it goes that way. Less than 0 when it goes the opposite way. */
  distance: number;
  /** What it changes, if there is more than one. */
  name?: string;
  /** What dragging it that far does, if that isn't for an extrude or a section. */
  drag?: (distance: number, isSnapping: boolean) => void;
}

/** What the mouse does with it. */
export const useArrow = create<{ isAimed: boolean; isHeld: boolean; name?: string }>(() => ({
  isAimed: false,
  isHeld: false,
}));

const middle = (values: number[]) =>
  (values.reduce((a, b) => Math.min(a, b), Infinity) +
    values.reduce((a, b) => Math.max(a, b), -Infinity)) /
  2;

/** The middle of the box around these areas, in the sketch. */
function middleOf(areas: AreaShape[]): [number, number] {
  const points = areas.flatMap(({ outlines: [outside = []] }) => outside);
  return [middle(points.map(([x]) => x)), middle(points.map(([, y]) => y))];
}

/** Where the arrow is. There is none for a formula, as dragging would throw that away. */
export function arrowOf(draft: Draft | undefined, far: number): Arrow | undefined {
  const { picking } = useAreas.getState();
  const shape = useBuilt.getState().sketches.get(draft?.sketch ?? "");
  const size = draft && toSize(draft.distance);
  if (!draft || !picking || !shape) return undefined;
  if (draft.kind !== "extrude" || draft.goes !== "distance") return undefined;
  if (typeof size !== "number" || size <= 0) return undefined;
  const areas = areasOf(picking.sketch).filter((area) => isChosen(area, picking));
  if (!areas.length) return undefined;
  const plane = planeOf(shape.plane);
  const from = toSpace(plane, middleOf(areas));
  const distance = draft.reverse ? -size : size;
  const start = from.clone().addScaledVector(plane.out, distance);
  const length = Math.sign(distance) * ARROW_LENGTH * far;
  const tip = start.clone().addScaledVector(plane.out, length);
  return { from, start, tip, out: plane.out, distance };
}

/** How far along a line the place is that is closest to a ray, unless they go the same way. */
export function alongLine(from: Vector3, way: Vector3, ray: Ray) {
  const across = way.dot(ray.way);
  const rest = 1 - across * across;
  if (rest < 1e-4) return undefined;
  const apart = from.clone().sub(ray.from);
  return (across * ray.way.dot(apart) - way.dot(apart)) / rest;
}

/** How far the mouse is from the arrow, in pixels. */
function offBy({ start, tip }: Arrow, { camera, width, height }: Lens, x: number, y: number) {
  const pixel = (at: Vector3) => {
    const spot = at.clone().project(camera);
    return { x: ((spot.x + 1) / 2) * width, y: ((1 - spot.y) / 2) * height };
  };
  const [a, b] = [pixel(start), pixel(tip)];
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const along = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1);
  const part = Math.min(Math.max(along, 0), 1);
  return Math.hypot(a.x + dx * part - x, a.y + dy * part - y);
}

const round = (value: number, step: number) => Math.round(value / step) * step;

/** What the distance is after dragging it, in whole millimeters while snapping is on. */
export function draggedTo(distance: number, isSnapping: boolean) {
  const rounded = round(distance, isSnapping ? 1 : 0.01);
  return Number(rounded.toFixed(2));
}

/** Whether the drag under way moves the arrow, instead of turning the view. */
export const isArrowHeld = () => useArrow.getState().isHeld;

/** Lets the mouse drag the arrow. This has to come before what turns the view and what selects. */
export function useArrowMouse(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    /** What is being dragged: where it was, and how far along the mouse was then. */
    let held: { arrow: Arrow; grip: number; x: number; y: number; isMoved: boolean } | undefined;
    const arrowsNow = () => {
      const far = useView.getState().pose.distance;
      if (isQuick()) return quickArrows(far);
      const arrow = isSectioning() ? sectionArrow(far) : arrowOf(useExtrude.getState().draft, far);
      return arrow ? [arrow] : [];
    };

    function look(event: PointerEvent) {
      const { x, y } = pixelIn(element!, event);
      const near = arrowsNow()
        .map((arrow) => ({ arrow, off: offBy(arrow, lensOf(element!), x, y) }))
        // Seen from its end it can't be dragged, so the mouse is for what is behind it.
        .filter(({ arrow, off }) => off < REACH && along(arrow, event) !== undefined);
      return near.toSorted((a, b) => a.off - b.off)[0]?.arrow;
    }
    function along({ from, out }: Arrow, event: PointerEvent) {
      const { x, y } = pixelIn(element!, event);
      return alongLine(from, out, rayAt(lensOf(element!), x, y));
    }
    const set = (isAimed: boolean, isHeld: boolean, name?: string) => {
      const now = useArrow.getState();
      if (now.isAimed === isAimed && now.isHeld === isHeld && now.name === name) return;
      if (now.isAimed && !isAimed) useWindow.setState({ hovered: "" });
      useArrow.setState({ isAimed, isHeld, name });
    };
    const onDown = (event: PointerEvent) => {
      held = undefined;
      const arrow = event.button === 0 ? look(event) : undefined;
      const grip = arrow && isForTools(event) ? along(arrow, event) : undefined;
      if (arrow && grip !== undefined)
        held = { arrow, grip, x: event.x, y: event.y, isMoved: false };
      set(Boolean(arrow), Boolean(held), arrow?.name);
    };
    const onMove = (event: PointerEvent) => {
      if (event.buttons === 0) held = undefined;
      if (!held) {
        const arrow = event.buttons === 0 ? look(event) : undefined;
        set(Boolean(arrow), false, arrow?.name);
        if (arrow)
          useWindow.setState({ hovered: `Drag to change the ${arrow.name ?? "distance"}` });
        return;
      }
      held.isMoved ||= Math.hypot(event.x - held.x, event.y - held.y) >= SLIP;
      if (!held.isMoved) return; // Only a click.
      const now = along(held.arrow, event);
      if (now === undefined) return;
      const isSnapping = useSketch.getState().isSnapping !== event.ctrlKey;
      const reached = held.arrow.distance + now - held.grip;
      if (held.arrow.drag) {
        held.arrow.drag(reached, isSnapping);
        return;
      }
      const distance = draggedTo(reached, isSnapping);
      if (isSectioning()) {
        dragSection(distance);
        return;
      }
      // Through the sketch it goes on at the other side. It can't be nothing at all.
      if (distance !== 0) choose({ distance: String(Math.abs(distance)), reverse: distance < 0 });
    };
    const onEnd = () => {
      held = undefined;
      const { isAimed, name } = useArrow.getState();
      set(isAimed, false, name);
    };
    const onLeave = () => {
      if (!held) set(false, false);
    };
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    element.addEventListener("pointerdown", onDown, options);
    element.addEventListener("pointermove", onMove, options);
    element.addEventListener("pointerup", onEnd, options);
    element.addEventListener("pointercancel", onEnd, options);
    element.addEventListener("pointerleave", onLeave, options);
    // It can go away under a mouse that stays still, such as with Esc.
    const letGo = () => {
      held = undefined;
      set(false, false);
    };
    const stopDraft = useExtrude.subscribe(({ draft }) => {
      if (!draft && !isSectioning()) letGo();
    });
    const stopQuick = useQuick.subscribe(({ draft }, before) => {
      if (!draft && before.draft) letGo();
    });
    const stopSection = useSection.subscribe(({ isOpen }, before) => {
      if (!isOpen && before.isOpen) letGo();
    });
    return () => {
      listeners.abort();
      stopDraft();
      stopSection();
      stopQuick();
    };
  }, [ref]);
}
