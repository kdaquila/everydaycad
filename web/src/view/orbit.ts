import { type Box3, MathUtils, Matrix4, type Quaternion, Sphere, Vector3 } from "three";

/** Where the camera is: circling a target, with angles in radians. Z is up. Never changed in place. */
export interface Pose {
  target: Vector3;
  /** Around Z. Zero looks from +X, and a quarter turn from +Y. */
  yaw: number;
  /** Above the ground. A quarter turn looks straight down. */
  pitch: number;
  distance: number;
  /** Turned around the way it looks, counter-clockwise. For a plane that leans, or a saved camera. */
  roll?: number;
  /** How many times more it shows than `FIELD_OF_VIEW`, for room around the picture of a camera. */
  wide?: number;
  /** How much nearer than the target the place is that it last turned around. `settled` puts the
   * target there. */
  ahead?: number;
}

export const FIELD_OF_VIEW = MathUtils.degToRad(32);
const QUARTER = Math.PI / 2;
const NEAREST = 2;
const FARTHEST = 20_000;

export const HOME: Pose = { target: new Vector3(8, 8, 10), yaw: -1.05, pitch: 0.55, distance: 270 };

const clampPitch = (pitch: number) => MathUtils.clamp(pitch, -QUARTER, QUARTER);
const clampDistance = (distance: number) => MathUtils.clamp(distance, NEAREST, FARTHEST);

/** Half of what the view shows from top to bottom, 1 mm away. */
export const slope = ({ wide = 1 }: Pick<Pose, "wide">) => Math.tan(FIELD_OF_VIEW / 2) * wide;

/** Half of what the view shows from top to bottom, measured at the target. */
export const halfHeight = (pose: Pose) => pose.distance * slope(pose);

/** The camera's own directions: right, up, and back towards the viewer. */
export function axes({ yaw, pitch, roll }: Pose) {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const [right, up] = [new Vector3(-sy, cy, 0), new Vector3(-sp * cy, -sp * sy, cp)];
  const back = new Vector3(cp * cy, cp * sy, sp);
  if (roll) [right, up].forEach((each) => each.applyAxisAngle(back, roll));
  return { right, up, back };
}

/** Rolls the view so that a direction in the picture points to the right. */
export function rollTo(pose: Pose, way: Vector3): Pose {
  const { right, up } = axes({ ...pose, roll: undefined });
  const roll = Math.atan2(way.dot(up), way.dot(right));
  return { ...pose, roll: Math.abs(roll) < 1e-6 ? undefined : roll };
}

/** Leveling keeps what points right, if it turns the view by less than 25 degrees. */
const CLOSE = Math.cos(MathUtils.degToRad(25));

/** A view close by that isn't rolled, as turning goes around an upright axis. */
function level(pose: Pose): Pose {
  if (!pose.roll) return pose;
  const { right, back } = axes(pose);
  const yaw = Math.atan2(-right.x, right.y);
  const pitch = Math.atan2(back.z, back.x * Math.cos(yaw) + back.y * Math.sin(yaw));
  const upright = { ...pose, yaw, pitch: clampPitch(pitch), roll: undefined };
  // Keeping right where it is can mean facing something else, such as when it was upside down.
  const isClose = axes(upright).back.dot(back) > CLOSE;
  return isClose ? upright : lookFrom(pose, back.x, back.y, back.z);
}

export function turnTo(pose: Pose, quaternion: Quaternion) {
  const { right, up, back } = axes(pose);
  return quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right, up, back));
}

/**
 * Turns around a place, which stays where it is in the picture, and as big. That is the target if
 * there is no other. The distance stays the same too, so that the grid doesn't change its size.
 */
export function turn(before: Pose, yaw: number, pitch: number, around?: Vector3): Pose {
  const pose = level(before);
  const after = { ...pose, yaw: pose.yaw + yaw, pitch: clampPitch(pose.pitch + pitch) };
  if (!around) return after;
  const [from, to] = [axes(before), axes(after)];
  const off = around.clone().sub(before.target);
  const target = around
    .clone()
    .addScaledVector(to.right, -off.dot(from.right))
    .addScaledVector(to.up, -off.dot(from.up))
    .addScaledVector(to.back, -off.dot(from.back));
  const { ahead: _, ...rest } = after;
  const ahead = off.dot(from.back);
  const isThere = Math.abs(ahead) < before.distance * 1e-9;
  return isThere ? { ...rest, target } : { ...rest, target, ahead };
}

/**
 * The same view, with its target as far away as the place that it last turned around. Otherwise
 * the target ends up far from the parts after a few turns, and zooming in would go through them.
 * Without perspective (`isFlat`) the distance only says how much shows, so that stays.
 */
export function settled(pose: Pose, isFlat: boolean): Pose {
  const { ahead, ...rest } = pose;
  if (ahead === undefined) return pose;
  // Something else can have moved the view past that place.
  if (!isFlat && ahead >= pose.distance) return rest;
  const target = pose.target.clone().addScaledVector(axes(pose).back, ahead);
  return { ...rest, target, distance: isFlat ? pose.distance : pose.distance - ahead };
}

/** Puts the target as far away as a place. Without perspective nobody sees a difference. */
export function asFarAs(pose: Pose, place: Vector3): Pose {
  const { back } = axes(pose);
  const off = place.clone().sub(pose.target).dot(back);
  const { ahead: _, ...rest } = pose;
  return { ...rest, target: pose.target.clone().addScaledVector(back, off) };
}

/** Slides the view. `right` and `up` are parts of half the view's height. */
export function pan(pose: Pose, right: number, up: number): Pose {
  const half = halfHeight(pose);
  const directions = axes(pose);
  const target = pose.target
    .clone()
    .addScaledVector(directions.right, right * half)
    .addScaledVector(directions.up, up * half);
  return { ...pose, target };
}

/** Zooms while keeping what is under the pointer still. The pointer is measured as in `pan`. */
export function zoom(pose: Pose, factor: number, pointer = { right: 0, up: 0 }): Pose {
  // A saved camera can be nearer or farther than that. Zooming out from there must not go in.
  const [nearest, farthest] = [Math.min(NEAREST, pose.distance), Math.max(FARTHEST, pose.distance)];
  const distance = MathUtils.clamp(pose.distance * factor, nearest, farthest);
  const kept = 1 - distance / pose.distance;
  return { ...pan(pose, pointer.right * kept, pointer.up * kept), distance };
}

/** Looks at the target from a direction, such as (0, 0, 1) for the top. */
export const lookFrom = (pose: Pose, x: number, y: number, z: number): Pose => ({
  ...pose,
  yaw: x || y ? Math.atan2(y, x) : -QUARTER,
  pitch: Math.atan2(z, Math.hypot(x, y)),
  roll: undefined,
});

export function opposite(before: Pose): Pose {
  const pose = level(before);
  const vertical = Math.abs(pose.pitch) > QUARTER - 0.01;
  return { ...pose, yaw: vertical ? pose.yaw : pose.yaw + Math.PI, pitch: -pose.pitch };
}

const isZero = (value: number) => Math.abs(value) < 0.001;

/** Whether the view faces a side squarely, so that perspective would only get in the way. */
export function isSquare({ yaw, pitch, roll }: Pose) {
  if (roll) return false;
  return isZero(Math.abs(pitch) - QUARTER) || (isZero(pitch) && isZero(Math.sin(2 * yaw)));
}

/** This pose, showing so many times more. */
export function widened(pose: Pose, wide: number): Pose {
  if ((pose.wide ?? 1) === wide) return pose;
  const { wide: _, ...rest } = pose;
  return wide === 1 ? rest : { ...rest, wide };
}

/** Shows all of a box, and at least this far around its middle, in millimeters. */
export function fit(pose: Pose, box: Box3, aspect: number, least = 0): Pose {
  const { center, radius } = box.getBoundingSphere(new Sphere());
  const across = Math.atan(Math.tan(FIELD_OF_VIEW / 2) * Math.min(aspect, 1));
  const distance = (Math.max(radius, least) * 1.1) / Math.sin(across);
  return { ...pose, target: center, distance: clampDistance(distance) };
}

/** The same turn, the short way around. */
const shortest = (angle: number) =>
  MathUtils.euclideanModulo(angle + Math.PI, 2 * Math.PI) - Math.PI;

/** A pose part of the way between two others, turning the short way around. */
export function between(from: Pose, to: Pose, part: number): Pose {
  const spin = shortest(to.yaw - from.yaw);
  const roll = (from.roll ?? 0) + shortest((to.roll ?? 0) - (from.roll ?? 0)) * part;
  return {
    target: from.target.clone().lerp(to.target, part),
    yaw: from.yaw + spin * part,
    pitch: MathUtils.lerp(from.pitch, to.pitch, part),
    distance: MathUtils.lerp(from.distance, to.distance, part),
    ...(roll && { roll }),
    ...((from.wide ?? to.wide) && { wide: MathUtils.lerp(from.wide ?? 1, to.wide ?? 1, part) }),
  };
}

/** The size of a small grid square, in millimeters: a power of ten that suits the zoom. */
export const gridStep = (distance: number) => 10 ** Math.round(Math.log10(distance / 25));
