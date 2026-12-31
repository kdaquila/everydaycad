import type { Vector3 } from "three";

import type { Position } from "@/format";
import { PLANE_NAMES } from "@/model/origin";
import type { Ray } from "@/view/pick";
import { axes, type Pose } from "@/view/orbit";

import { meet, ORIGIN_PLANES, type Plane } from "./plane";

/** Parts of the distance from the camera, so the squares stay as big on screen. */
const NEAR = 0.012;
const FAR = 0.15;
/** Half of the square of a plane that a step made. */
const MADE = 0.06;
/** Seen from this close to its side, a plane can't be clicked. */
const EDGE_ON = 0.06;

export interface PlaneSquare {
  on: string;
  plane: Plane;
  /** Opposite corners, in the plane's x and y. */
  near: Position;
  far: Position;
}

/** A plane that a step made, by what the file calls it. */
export interface OnMade {
  on: string;
  plane: Plane;
}

/** The square of a plane that a step made: around its own 0, 0. */
export const squareOf = ({ on, plane }: OnMade, distance: number): PlaneSquare => ({
  on,
  plane,
  near: [-MADE * distance, -MADE * distance],
  far: [MADE * distance, MADE * distance],
});

/** All the way around a square, back to where it starts. */
export const cornersOf = ({ near: [a, b], far: [c, d] }: PlaneSquare): Position[] => [
  [a, b],
  [c, b],
  [c, d],
  [a, d],
  [a, b],
];

const side = (value: number) => (value < -1e-9 ? -1 : 1);
const isBetween = (value: number, a: number, b: number) =>
  value >= Math.min(a, b) && value <= Math.max(a, b);

const isEdgeOn = ({ out }: Plane, back: Vector3) => Math.abs(out.dot(back)) < EDGE_ON;

/**
 * A square to click on each plane: those that steps made, and these of the origin. Those are on the side
 * that faces you, so none covers another.
 */
export function planeSquares(
  pose: Pose,
  made: OnMade[] = [],
  ofOrigin: readonly string[] = PLANE_NAMES,
): PlaneSquare[] {
  const { back } = axes(pose);
  const others = made
    .filter(({ plane }) => !isEdgeOn(plane, back))
    .map((each) => squareOf(each, pose.distance));
  const origin = ofOrigin.flatMap((on) => {
    const plane = ORIGIN_PLANES[on]!;
    if (isEdgeOn(plane, back)) return [];
    const [x, y] = [side(plane.x.dot(back)), side(plane.y.dot(back))];
    const at = (part: number): Position => [x * part * pose.distance, y * part * pose.distance];
    return [{ on, plane, near: at(NEAR), far: at(FAR) }];
  });
  return [...origin, ...others];
}

/** The plane whose square is under the mouse. */
export function squareAt(pose: Pose, ray: Ray, made: OnMade[] = [], ofOrigin = PLANE_NAMES) {
  const hits = planeSquares(pose, made, ofOrigin).flatMap(({ on, plane, near, far }) => {
    const hit = meet(plane, ray);
    const isIn = hit && [0, 1].every((axis) => isBetween(hit.at[axis]!, near[axis]!, far[axis]!));
    return isIn ? [{ on, distance: hit.distance }] : [];
  });
  return hits.toSorted((a, b) => a.distance - b.distance)[0]?.on;
}
