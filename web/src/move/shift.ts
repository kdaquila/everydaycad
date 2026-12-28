import { Vector3 } from "three";

import type { PartPlace } from "@/format";
import type { Solid } from "@/server/shapes";

import { moving, type Placing, placingOf, pointIn, andThen, turning } from "./placing";
import type { Axis, Shift } from "./state";

/* How far a part goes, and around what. Nothing here knows about the window. */

export const WAYS: Record<Axis, [number, number, number]> = {
  X: [1, 0, 0],
  Y: [0, 1, 0],
  Z: [0, 0, 1],
};

/** The corner of the box around a solid with the lowest numbers, and the one with the highest. */
function boxOf(solid: Solid) {
  const last = known.get(solid);
  if (last) return last;
  const [least, most] = [new Vector3().setScalar(Infinity), new Vector3().setScalar(-Infinity)];
  const point = new Vector3();
  for (let i = 0; i < solid.positions.length; i += 3) {
    point.fromArray(solid.positions, i);
    least.min(point);
    most.max(point);
  }
  const box = { least, most };
  known.set(solid, box);
  return box;
}
const known = new WeakMap<Solid, { least: Vector3; most: Vector3 }>();

/** The corners of the box around a part, where it is now. */
export function cornersOf(drawn: Solid, place: PartPlace | undefined) {
  const { least, most } = boxOf(drawn);
  const placing = placingOf(place);
  return [least.x, most.x].flatMap((x) =>
    [least.y, most.y].flatMap((y) =>
      [least.z, most.z].map((z) => pointIn(placing, new Vector3(x, y, z))),
    ),
  );
}

/** The middle of a part as it was drawn. The view's numbers aren't exact, so this is rounded. */
export function middleOf(drawn: Solid) {
  const { least, most } = boxOf(drawn);
  const middle = least.clone().add(most).divideScalar(2);
  const [x, y, z] = middle.toArray().map((each) => Math.round(each * 1e4) / 1e4);
  return new Vector3(x, y, z);
}

/** Where a part goes from a place. It turns around its own middle. */
export function shifted(drawn: Solid, place: PartPlace | undefined, shift: Shift): Placing {
  const from = placingOf(place);
  const middle = pointIn(from, middleOf(drawn));
  const turned = turning(shift.angle, WAYS[shift.around], middle.toArray());
  return andThen(andThen(from, turned), moving(...shift.by));
}

const inShort = (value: number) => String(Math.round(value * 100) / 100 + 0);

/** How far a part is from where it was drawn, such as "by 5, 0, 2.5 mm, 30° around Z". */
export function howFar(drawn: Solid, place: PartPlace): string {
  const middle = middleOf(drawn);
  const by = pointIn(placingOf(place), middle).sub(middle).toArray().map(inShort);
  const { angle = 0, around = [0, 0, 1] } = place.turned ?? {};
  const [name] = Object.entries(WAYS).find(([, way]) =>
    way.every((each, i) => each === around[i]),
  ) ?? ["a slanted line"];
  return [
    by.some((each) => each !== "0") && `by ${by.join(", ")} mm`,
    place.turned && `${inShort(angle)}° around ${name}`,
  ]
    .filter(Boolean)
    .join(", ");
}
