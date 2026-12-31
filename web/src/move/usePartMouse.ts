import { type RefObject, useEffect } from "react";
import type { Vector3 } from "three";

import { select } from "@/model/selection";
import { visibleSolids } from "@/section/shown";
import { meet, ORIGIN_PLANES, type Plane } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { lensOf, pixelIn } from "@/view/lens";
import { axes } from "@/view/orbit";
import { castRay, rayAt } from "@/view/pick";
import { isForTools } from "@/view/mouse";
import { SLIP } from "@/view/useMouse";
import { useView } from "@/view/view";
import { lengthsNow } from "@/units/now";

import { dragTo, dragUnder, dropDrag, isDragging, isLoose, letGo, takeHold } from "./mode";
import { isMoving, useMove } from "./state";

/*
 * Dragging a part itself. It slides along XY, XZ or YZ, whichever is seen most squarely. If joints
 * decide where it goes, the spot that was pressed stays under the mouse instead, as near as they let it.
 */

/** Whether the drag under way moves a part, instead of turning the view. */
export const isPartHeld = () => useMove.getState().drag?.handle.kind === "part" || isPressed;
let isPressed = false;

/** Whether a drag goes in steps. Ctrl switches that. */
export const isSnapping = (event: { ctrlKey: boolean }) =>
  useSketch.getState().isSnapping !== event.ctrlKey;

/** A distance in whole steps, or as fine as makes sense in the unit of the file. */
export const inSteps = (distance: number, event: { ctrlKey: boolean }) =>
  lengthsNow().dragged(distance, isSnapping(event));

/** The plane through a point that it slides along. */
function slideOn(at: Vector3): Plane {
  const { back } = axes(useView.getState().pose);
  const [facing] = Object.values(ORIGIN_PLANES).toSorted(
    (a, b) => Math.abs(b.out.dot(back)) - Math.abs(a.out.dot(back)),
  );
  return { ...facing!, at };
}

/** Lets the mouse drag parts. This has to come before what turns the view and what selects. */
export function usePartMouse(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    let held:
      | {
          part: string;
          /** Through the spot that was pressed. */
          plane: Plane;
          x: number;
          y: number;
          isMoved: boolean;
          isLoose?: boolean;
        }
      | undefined;
    const rayOf = (event: PointerEvent) => {
      const { x, y } = pixelIn(element, event);
      return rayAt(lensOf(element), x, y);
    };
    const letGoOf = () => {
      held = undefined;
      isPressed = false;
    };
    const onDown = (event: PointerEvent) => {
      letGoOf();
      if (!isMoving() || !isForTools(event)) return;
      const ray = rayOf(event);
      const hit = castRay(visibleSolids(), ray);
      if (!hit) return;
      const plane = slideOn(ray.from.clone().addScaledVector(ray.way, hit.distance));
      held = { part: hit.thing.part, plane, x: event.x, y: event.y, isMoved: false };
      isPressed = true;
    };
    const onMove = (event: PointerEvent) => {
      if (event.buttons === 0) onEnd();
      if (!held) return;
      if (!held.isMoved) {
        if (Math.hypot(event.x - held.x, event.y - held.y) < SLIP) return; // Only a click.
        held.isMoved = true;
        select({ kind: "part", part: held.part, name: "" });
        takeHold(held.part, { kind: "part" }, held.plane.at);
        held.isLoose = isLoose(held.part);
      }
      // Esc or a change by someone else ended it. Only a new press starts another one.
      if (!isDragging()) return;
      if (held.isLoose) {
        dragUnder(rayOf(event));
        return;
      }
      const at = meet(held.plane, rayOf(event))?.at;
      if (!at) return;
      const [across, up] = [inSteps(at[0], event), inSteps(at[1], event)];
      const { x, y } = held.plane;
      const [a, b, c] = x.clone().multiplyScalar(across).addScaledVector(y, up).toArray();
      dragTo({ by: [a, b, c] });
    };
    const onEnd = () => {
      if (held?.isMoved && isDragging()) letGo();
      letGoOf();
    };
    const onCancel = () => {
      if (held?.isMoved) dropDrag();
      letGoOf();
    };
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    element.addEventListener("pointerdown", onDown, options);
    element.addEventListener("pointermove", onMove, options);
    element.addEventListener("pointerup", onEnd, options);
    element.addEventListener("pointercancel", onCancel, options);
    return () => {
      listeners.abort();
      letGoOf();
    };
  }, [ref]);
}
