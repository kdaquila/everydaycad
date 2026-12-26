import { type Box3, MathUtils, Matrix4, type Quaternion, Sphere, Vector3 } from "three";

/** Where the camera is: circling a target, with angles in radians. Z is up. Never changed in place. */
export interface Pose {
  target: Vector3;
  /** Around Z. Zero looks from +X, and a quarter turn from +Y. */
  yaw: number;
  /** Above the ground. A quarter turn looks straight down. */
  pitch: number;
  distance: number;
}

export const FIELD_OF_VIEW = MathUtils.degToRad(32);
const QUARTER = Math.PI / 2;
const NEAREST = 2;
const FARTHEST = 20_000;

export const HOME: Pose = { target: new Vector3(8, 8, 10), yaw: -1.05, pitch: 0.55, distance: 270 };

const clampPitch = (pitch: number) => MathUtils.clamp(pitch, -QUARTER, QUARTER);
const clampDistance = (distance: number) => MathUtils.clamp(distance, NEAREST, FARTHEST);

/** Half of what the view shows from top to bottom, measured at the target. */
export const halfHeight = (pose: Pose) => pose.distance * Math.tan(FIELD_OF_VIEW / 2);

/** The camera's own directions: right, up, and back towards the viewer. */
export function axes({ yaw, pitch }: Pose) {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  return {
    right: new Vector3(-sy, cy, 0),
    up: new Vector3(-sp * cy, -sp * sy, cp),
    back: new Vector3(cp * cy, cp * sy, sp),
  };
}

export function turnTo(pose: Pose, quaternion: Quaternion) {
  const { right, up, back } = axes(pose);
  return quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right, up, back));
}

export const turn = (pose: Pose, yaw: number, pitch: number): Pose => ({
  ...pose,
  yaw: pose.yaw + yaw,
  pitch: clampPitch(pose.pitch + pitch),
});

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
  const distance = clampDistance(pose.distance * factor);
  const kept = 1 - distance / pose.distance;
  return { ...pan(pose, pointer.right * kept, pointer.up * kept), distance };
}

/** Looks at the target from a direction, such as (0, 0, 1) for the top. */
export const lookFrom = (pose: Pose, x: number, y: number, z: number): Pose => ({
  ...pose,
  yaw: x || y ? Math.atan2(y, x) : -QUARTER,
  pitch: Math.atan2(z, Math.hypot(x, y)),
});

export function opposite(pose: Pose): Pose {
  const vertical = Math.abs(pose.pitch) > QUARTER - 0.01;
  return { ...pose, yaw: vertical ? pose.yaw : pose.yaw + Math.PI, pitch: -pose.pitch };
}

const isZero = (value: number) => Math.abs(value) < 0.001;

/** Whether the view faces a side squarely, so that perspective would only get in the way. */
export function isSquare({ yaw, pitch }: Pose) {
  return isZero(Math.abs(pitch) - QUARTER) || (isZero(pitch) && isZero(Math.sin(2 * yaw)));
}

export function fit(pose: Pose, box: Box3, aspect: number): Pose {
  const { center, radius } = box.getBoundingSphere(new Sphere());
  const across = Math.atan(Math.tan(FIELD_OF_VIEW / 2) * Math.min(aspect, 1));
  return { ...pose, target: center, distance: clampDistance((radius * 1.1) / Math.sin(across)) };
}

/** A pose part of the way between two others, turning the short way around. */
export function between(from: Pose, to: Pose, part: number): Pose {
  const spin = MathUtils.euclideanModulo(to.yaw - from.yaw + Math.PI, 2 * Math.PI) - Math.PI;
  return {
    target: from.target.clone().lerp(to.target, part),
    yaw: from.yaw + spin * part,
    pitch: MathUtils.lerp(from.pitch, to.pitch, part),
    distance: MathUtils.lerp(from.distance, to.distance, part),
  };
}

/** The size of a small grid square, in millimeters: a power of ten that suits the zoom. */
export const gridStep = (distance: number) => 10 ** Math.round(Math.log10(distance / 25));
