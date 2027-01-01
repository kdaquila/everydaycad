import { MathUtils, Vector3 } from "three";

import type { Camera } from "@/format";
import type { CameraView } from "@/state/edits";
import { axes, HOME, lookFrom, type Pose, rollTo } from "@/view/orbit";

type Shape = Camera["shape"];

/** From wide to high. */
export const SHAPES: Shape[] = [
  [16, 9],
  [3, 2],
  [4, 3],
  [1, 1],
  [3, 4],
  [2, 3],
  [9, 16],
];

export const ratioOf = ([wide, high]: Shape) => wide / high;
export const shapeName = (shape: Shape) => shape.join(":");

/** The one of `SHAPES` that is most like a view of this shape. */
export function nearestShape(aspect: number): Shape {
  const off = (shape: Shape) => Math.abs(Math.log(ratioOf(shape) / aspect));
  return SHAPES.reduce((best, shape) => (off(shape) < off(best) ? shape : best));
}

/** The first one that is as wide as this or wider. If none is, one of its own, which the file allows
 * up to 10 times as wide as high. */
export const shapeAround = (ratio: number): Shape =>
  SHAPES.findLast((shape) => ratioOf(shape) >= ratio) ?? [
    Math.min(Math.ceil(ratio * 100) / 100, 10),
    1,
  ];

/** Without a turn it is upright, or has x to the right if it looks straight down or up. */
function lookingAt(at: Vector3, target: Vector3): Pose {
  const distance = at.distanceTo(target);
  // Rounding must not turn a view that is straight up or down, as in `picture.py`.
  const straight = (way: number) => (Math.abs(way) < distance * 1e-9 ? 0 : way);
  const { x, y, z } = at.clone().sub(target);
  return lookFrom({ ...HOME, target, distance }, straight(x), straight(y), straight(z));
}

/** Where the 3D view is when it looks through this camera. */
export function poseOf({ at, look_at, turn }: CameraView): Pose {
  const pose = lookingAt(new Vector3(...at), new Vector3(...look_at));
  return turn ? { ...pose, roll: MathUtils.degToRad(turn) } : pose;
}

/**
 * Moves the view back until a picture that has to show `more` times as much has all that it showed.
 * With perspective, what is farther away than the target needs more than that. `farthest` is how far
 * away the last of it is.
 */
export function movedBack(pose: Pose, more: number, isOrthographic: boolean, farthest: number) {
  if (more <= 1) return pose;
  const beyond = isOrthographic ? 1 : Math.max(1, farthest / pose.distance);
  return { ...pose, distance: pose.distance * (1 + (more - 1) * beyond) };
}

/** Not -0, which is another number in the file. */
const rounded = (value: number, to: number) => Math.round(value * to) / to + 0;
const written = ({ x, y, z }: Vector3): [number, number, number] => [
  rounded(x, 10_000),
  rounded(y, 10_000),
  rounded(z, 10_000),
];

/** What a camera has to be to see what this view shows. */
export function cameraAt(pose: Pose, isOrthographic: boolean, shape: Shape): CameraView {
  const { right, back } = axes(pose);
  const look_at = written(pose.target);
  const at = written(pose.target.clone().addScaledVector(back, pose.distance));
  // Straight down, any turn is possible. Going by what was written down is what gets that right.
  const { roll = 0 } = rollTo(lookingAt(new Vector3(...at), new Vector3(...look_at)), right);
  const turn = rounded(MathUtils.radToDeg(roll), 100);
  return {
    at,
    look_at,
    ...(turn && { turn }),
    ...(isOrthographic && { lens: "orthographic" }),
    shape,
  };
}
