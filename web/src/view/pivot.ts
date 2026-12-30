import type { Vector3 } from "three";
import { create } from "zustand";

import { visibleSolids } from "@/section/shown";

import { lensOf, pixelIn } from "./lens";
import { asFarAs, pan, turn } from "./orbit";
import { castRay, rayAt, spot } from "./pick";
import { heading, isOrthographic, moveTo, poseNow, useView } from "./view";

/** What the view turns around, during a drag that turns it. */
export const usePivot = create<{ at: Vector3 | undefined }>(() => ({ at: undefined }));

/**
 * The place on the parts that is seen at a place in the window. An edge counts from close by, where
 * there is no face, and also in front of one if you see through the parts.
 */
export function placeAt(element: HTMLElement, mouse: { x: number; y: number }) {
  const { xray, shading } = useView.getState();
  const seeThrough = xray || shading === "wireframe";
  const [solids, lens] = [visibleSolids(), lensOf(element)];
  const { x, y } = pixelIn(element, mouse);
  const ray = rayAt(lens, x, y);
  const hit = seeThrough ? null : castRay(solids, ray);
  if (hit) return ray.from.addScaledVector(ray.way, hit.distance);
  return spot(solids, lens, x, y, seeThrough)?.place;
}

/**
 * Turns the view by angles. The first time in a drag, `find` looks for what to turn around, and
 * otherwise it is the middle of the view. It stays the same until `letGo`.
 */
export function turnView(yaw: number, pitch: number, find?: () => Vector3 | undefined) {
  const view = useView.getState();
  const at = usePivot.getState().at ?? find?.() ?? poseNow().target;
  usePivot.setState({ at });
  // The first turn away from a side brings perspective back, so its size must fit that place.
  const isLeaving = isOrthographic(view) && !heading().orthographic;
  moveTo(turn(isLeaving ? asFarAs(view.pose, at) : view.pose, yaw, pitch, at));
}

/** Slides the view, as `pan` does, so that what it last turned around keeps up with the mouse. */
export function slideView(right: number, up: number) {
  const { pose } = useView.getState();
  const now = poseNow();
  const target = pan(now, right, up).target.sub(now.target).add(pose.target);
  moveTo({ ...pose, target });
}

export const letGo = () => usePivot.setState({ at: undefined });
