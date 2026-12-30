import type { Vector3 } from "three";
import { create } from "zustand";

import { visibleSolids } from "@/section/shown";

import { lensOf, pixelIn } from "./lens";
import { asFarAs, settled, turn } from "./orbit";
import { castRay, rayAt, spot } from "./pick";
import { isOrthographic, moveTo, useView } from "./view";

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
  const { pose } = view;
  const at = usePivot.getState().at ?? find?.() ?? settled(pose).target;
  usePivot.setState({ at });
  // The first turn away from a side brings perspective back, so its size must fit that place.
  moveTo(turn(isOrthographic(view) ? asFarAs(pose, at) : pose, yaw, pitch, at));
}

export const letGo = () => usePivot.setState({ at: undefined });
