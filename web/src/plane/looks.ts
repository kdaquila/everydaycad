import type { Line } from "./maths";

/** How far an axis is drawn to each side of its middle, as a part of the distance from the camera. */
const AXIS = 0.16;

/** How long the three directions of a UCS that is there already are, as the same kind of part. */
export const UCS = 0.07;

/** The two ends that an axis is drawn between. It really goes on forever. */
export const ends = ({ at, way }: Line, distance: number) =>
  [-1, 1].map((side) => at.clone().addScaledVector(way, side * AXIS * distance));
