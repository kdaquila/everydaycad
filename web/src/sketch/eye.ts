import { createContext, useContext, useMemo } from "react";
import { Vector3 } from "three";

import type { Position } from "@/format";
import { axes, settled, slope } from "@/view/orbit";
import { useView, type View } from "@/view/view";

import { type Eye, finely, finer } from "./fine";
import type { Plane } from "./plane";
import { useSketch } from "./state";

/** How far off a line may be drawn, as a part of the height of the view. That is a fifth of a pixel. */
const DETAIL = 1 / 5000;

const known = new Map<string, Eye>();

/**
 * Where the view looks at a plane from. It is rounded, so that what is drawn is only worked out again once
 * the view has moved by a good part of what it shows.
 */
function eyeIn(view: Pick<View, "pose" | "orthographic" | "facing">, plane: Plane): Eye {
  const isFlat = view.orthographic || view.facing;
  const pose = settled(view.pose, isFlat);
  const { back } = axes(pose);
  const from = pose.target.clone().sub(plane.at);
  if (!isFlat) from.addScaledVector(back, pose.distance);
  const size = 2 ** Math.floor(Math.log2(pose.distance));
  const inPlane = (it: Vector3, unit: number) => {
    const part = (axis: Vector3) => Math.round(it.dot(axis) / unit) * unit + 0;
    return [part(plane.x), part(plane.y), part(plane.out)] as const;
  };
  const at = inPlane(from, size / 4);
  const way = isFlat ? inPlane(back, 1 / 16) : undefined;
  const detail = 2 * slope(pose) * DETAIL;
  const key = [size, detail, ...at, ...(way ?? [])].join(" ");
  const last = known.get(key);
  if (last) return last;
  const least = isFlat ? size : Math.max(Math.abs(at[2]), size / 20);
  const eye: Eye = { key, at, way, least, detail };
  if (known.size > 200) known.clear();
  known.set(key, eye);
  return eye;
}

/** For the mouse, which only asks now and then. */
export const eyeOn = (plane: Plane) => eyeIn(useView.getState(), plane);

/** The same for the open sketch. */
export function openEye() {
  const { open } = useSketch.getState();
  return open && eyeOn(open.place.plane);
}

/** The plane that something is drawn on. `OnPlane` says it. */
export const PlaneContext = createContext<Plane | undefined>(undefined);

/** Where the view looks from, for what is drawn on this plane, or on the one that it is in. */
export function useEye(plane?: Plane) {
  const around = useContext(PlaneContext);
  const on = plane ?? around;
  return useView((view) => on && eyeIn(view, on));
}

/** Lines that are smooth from where they are seen. */
export function useFinely<Line extends { points: Position[] }>(lines: Line[]) {
  const eye = useEye();
  return useMemo(() => finely(lines, eye), [lines, eye]);
}

/** The same for a single one. */
export const useFiner = (points: Position[]) => finer(points, useEye());
