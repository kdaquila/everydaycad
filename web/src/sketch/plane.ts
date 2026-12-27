import { Matrix4, Quaternion, Vector3 } from "three";

import type { Position } from "@/format";
import type { SketchPlane } from "@/server/messages";
import type { Lens, Ray } from "@/view/pick";

/** Where a sketch lies. `at` is its 0, 0, and `out` is the way it faces. */
export interface Plane {
  at: Vector3;
  x: Vector3;
  y: Vector3;
  out: Vector3;
}

export function planeOf({ at, x, y }: SketchPlane): Plane {
  const [across, up] = [new Vector3(...x), new Vector3(...y)];
  return { at: new Vector3(...at), x: across, y: up, out: across.clone().cross(up) };
}

/** The ones every document has. The schema says the same, under `on`. */
export const ORIGIN_PLANES: Record<string, Plane> = {
  XY: planeOf({ at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] }),
  XZ: planeOf({ at: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] }),
  YZ: planeOf({ at: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1] }),
};

export const toSpace = ({ at, x, y }: Plane, [across, up]: Position) =>
  at.clone().addScaledVector(x, across).addScaledVector(y, up);

export function toSketch({ at, x, y }: Plane, point: Vector3): Position {
  const there = point.clone().sub(at);
  return [there.dot(x), there.dot(y)];
}

/** Where a ray goes through the plane, in the sketch, and how far along the ray that is. */
export function meet(plane: Plane, { from, way }: Ray) {
  const slope = way.dot(plane.out);
  if (Math.abs(slope) < 1e-6) return undefined; // seen from the side
  const distance = plane.at.clone().sub(from).dot(plane.out) / slope;
  if (distance <= 0) return undefined;
  return { at: toSketch(plane, from.clone().addScaledVector(way, distance)), distance };
}

/** Turns something flat, drawn in x and y, onto the plane. */
export const turnOnto = ({ x, y, out }: Plane) =>
  new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, out));

/** Where something in the sketch is in the view, in pixels. */
export const toPixel = (plane: Plane, spot: Position, { camera, width, height }: Lens) => {
  const { x, y } = toSpace(plane, spot).project(camera);
  return { x: ((x + 1) / 2) * width, y: ((1 - y) / 2) * height };
};
