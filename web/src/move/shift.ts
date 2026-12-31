import { Vector3 } from "three";

import type { PartPlace } from "@/format";
import type { PartShift } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { lengthsNow } from "@/units/now";

import { andThen, moving, type Placing, placingOf, pointIn, turning, writtenOf } from "./placing";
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

/** The middle of a part as it was drawn. */
export const middleOf = (drawn: Solid) => new Vector3(...drawn.middle);

/** Where a part goes from a place. It turns around its own middle. */
export function shifted(drawn: Solid, place: PartPlace | undefined, shift: Shift): Placing {
  const from = placingOf(place);
  const middle = pointIn(from, middleOf(drawn));
  const turned = turning(shift.angle, WAYS[shift.around], middle.toArray());
  return andThen(andThen(from, turned), moving(...shift.by));
}

/** How far a part went from one place to another, as far as a shift around this axis can say it. */
export function shiftTo(
  drawn: Solid,
  from: PartPlace | undefined,
  to: PartPlace | undefined,
  { around, angle: near }: Pick<Shift, "around" | "angle">,
): Shift {
  const [before, now] = [placingOf(from), placingOf(to)];
  const middle = middleOf(drawn);
  const by = pointIn(now, middle).sub(pointIn(before, middle)).toArray();
  const { x, y, z, w } = now.turn.clone().multiply(before.turn.clone().conjugate());
  const angle =
    (2 * Math.atan2(new Vector3(x, y, z).dot(new Vector3(...WAYS[around])), w)) / RADIAN;
  // It can have gone round more than once.
  return { by, angle: angle + 360 * Math.round((near - angle) / 360), around };
}
const RADIAN = Math.PI / 180;

/** The shift that takes a part from one place to another, around whatever line that needs. */
export function wholeShift(
  drawn: Solid,
  from: PartPlace | undefined,
  to: PartPlace | undefined,
): Required<PartShift> {
  const [before, now] = [placingOf(from), placingOf(to)];
  const middle = middleOf(drawn);
  const [x, y, z] = pointIn(now, middle).sub(pointIn(before, middle)).toArray();
  const turn = now.turn.clone().multiply(before.turn.clone().conjugate());
  const { angle = 0, around = WAYS.Z } = writtenOf({ turn, moved: new Vector3() })?.turned ?? {};
  return { x, y, z, angle, around };
}

const inShort = (value: number) => String(Math.round(value * 100) / 100 + 0);

/**
 * How far a part is from where it was drawn, such as "by 5, 0, 2.5 mm, 30° around Z". Nothing if that
 * is too little to say.
 */
export function howFar(drawn: Solid, place: PartPlace): string {
  const middle = middleOf(drawn);
  const lengths = lengthsNow();
  const { shortly } = lengths;
  const by = pointIn(placingOf(place), middle).sub(middle).toArray().map(shortly);
  const { angle = 0, around = [0, 0, 1] } = place.turned ?? {};
  const [name] = Object.entries(WAYS).find(([, way]) =>
    way.every((each, i) => Math.abs(each - around[i]!) < 1e-6),
  ) ?? ["a slanted line"];
  return [
    by.some((each) => each !== "0") && `by ${by.join(", ")} ${lengths.unit}`,
    inShort(angle) !== "0" && `${inShort(angle)}° around ${name}`,
  ]
    .filter(Boolean)
    .join(", ");
}
