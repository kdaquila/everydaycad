import type { Position } from "@/format";
import type { Ray } from "@/view/pick";
import { axes, type Pose } from "@/view/orbit";

import { meet, ORIGIN_PLANES, type Plane } from "./plane";

/** Parts of the distance from the camera, so the squares stay as big on screen. */
const NEAR = 0.012;
const FAR = 0.15;
/** Seen from this close to its side, a plane can't be clicked. */
const EDGE_ON = 0.06;

export interface PlaneSquare {
  on: string;
  plane: Plane;
  /** Opposite corners, in the plane's x and y. */
  near: Position;
  far: Position;
}

const side = (value: number) => (value < -1e-9 ? -1 : 1);
const isBetween = (value: number, a: number, b: number) =>
  value >= Math.min(a, b) && value <= Math.max(a, b);

/** A square to click on each plane. They are on the side that faces you, so none covers another. */
export function planeSquares(pose: Pose): PlaneSquare[] {
  const { back } = axes(pose);
  return Object.entries(ORIGIN_PLANES).flatMap(([on, plane]) => {
    if (Math.abs(plane.out.dot(back)) < EDGE_ON) return [];
    const [x, y] = [side(plane.x.dot(back)), side(plane.y.dot(back))];
    const at = (part: number): Position => [x * part * pose.distance, y * part * pose.distance];
    return [{ on, plane, near: at(NEAR), far: at(FAR) }];
  });
}

/** The plane whose square is under the mouse. */
export function squareAt(pose: Pose, ray: Ray) {
  const hits = planeSquares(pose).flatMap(({ on, plane, near, far }) => {
    const hit = meet(plane, ray);
    const isIn = hit && [0, 1].every((axis) => isBetween(hit.at[axis]!, near[axis]!, far[axis]!));
    return isIn ? [{ on, distance: hit.distance }] : [];
  });
  return hits.toSorted((a, b) => a.distance - b.distance)[0]?.on;
}
