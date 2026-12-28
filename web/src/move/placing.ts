import { Matrix4, Quaternion, Vector3 } from "three";

import type { PartPlace, Turn } from "@/format";

/*
 * Where a part is, once it has been moved from where its steps drew it. The engine has the same rules
 * in `placing.py`, and a test compares the two.
 */

type Triple = [number, number, number];

/** First turned around 0, 0, 0, and then moved. Never changed once it is made. */
export interface Placing {
  readonly turn: Quaternion;
  readonly moved: Vector3;
}

/** Where every part is until someone moves it. */
export const DRAWN: Placing = { turn: new Quaternion(), moved: new Vector3() };

const rounded = (value: number, places: number) => Number(value.toFixed(places)) + 0;

/** A turn around a line through a point. Around nothing, it turns nothing. */
export function turning(degrees: number, around: Triple, about: Triple = [0, 0, 0]): Placing {
  const most = Math.max(...around.map(Math.abs));
  if (!most) return DRAWN;
  const way = new Vector3(...around).divideScalar(most).normalize();
  const turn = new Quaternion().setFromAxisAngle(way, ((degrees % 720) * Math.PI) / 180);
  const center = new Vector3(...about);
  return { turn, moved: center.clone().sub(pointIn({ turn, moved: new Vector3() }, center)) };
}

export const moving = (...by: Triple): Placing => ({
  turn: DRAWN.turn,
  moved: new Vector3(...by),
});

/** What each place came to, as every part is asked for its place many times during a drag. */
const known = new WeakMap<PartPlace, Placing>();

export function placingOf(place: PartPlace | undefined): Placing {
  if (!place) return DRAWN;
  const last = known.get(place);
  if (last) return last;
  const { moved = [0, 0, 0], turned } = place;
  const turn = turned ? turning(turned.angle, turned.around).turn : DRAWN.turn;
  const placing = { turn, moved: new Vector3(...moved) };
  known.set(place, placing);
  return placing;
}

/** What it does to a part. Rounding errors are gone, so a quarter turn keeps flat things flat. */
export function matrixOf({ turn, moved }: Placing) {
  const matrix = new Matrix4().makeRotationFromQuaternion(turn);
  matrix.fromArray(matrix.elements.map((each) => rounded(each, 15)));
  return matrix.setPosition(moved);
}

/** A direction, turned along. */
export const wayIn = (placing: Placing, way: Vector3) =>
  way.clone().applyMatrix4(matrixOf({ ...placing, moved: DRAWN.moved }));

/** Where a point of the part as it was drawn is now. */
export const pointIn = (placing: Placing, at: Vector3) =>
  at.clone().applyMatrix4(matrixOf(placing));

/** One after the other, both seen in the document. */
export const andThen = (first: Placing, next: Placing): Placing => ({
  turn: next.turn.clone().multiply(first.turn).normalize(),
  moved: pointIn(next, first.moved),
});

/** What puts things back where they were drawn. */
export function undone({ turn, moved }: Placing): Placing {
  const back = { turn: turn.clone().conjugate(), moved: DRAWN.moved };
  return { turn: back.turn, moved: wayIn(back, moved).negate() };
}

/**
 * The turn as an angle in degrees, over -180 to 180, and the way it goes around. The largest number of
 * that way is above 0, so that the same turn is always written the same.
 */
function turnedBy({ turn: { x, y, z, w } }: Placing): Turn | undefined {
  const long = Math.hypot(x, y, z);
  const half = Math.atan2(long, w);
  const whole = (2 * half * 180) / Math.PI;
  const angle = rounded(whole > 180 ? whole - 360 : whole, 11);
  if (!angle || !long) return undefined;
  const most = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  const isBack = [x, y, z].find((each) => Math.abs(each) > most - 1e-9)! < 0;
  const size = isBack ? -long : long;
  const around: Triple = [rounded(x / size, 14), rounded(y / size, 14), rounded(z / size, 14)];
  const signed = isBack ? -angle : angle;
  return { angle: signed === -180 ? 180 : signed, around };
}

/** As the file has it, without rounding errors. Nothing for where it was drawn. */
export function writtenOf(placing: Placing): PartPlace | undefined {
  const { x, y, z } = placing.moved;
  const moved: Triple = [rounded(x, 10), rounded(y, 10), rounded(z, 10)];
  const turned = turnedBy(placing);
  if (!turned && Math.max(...moved.map(Math.abs)) < 1e-9) return undefined;
  return { ...(moved.some(Boolean) && { moved }), ...(turned && { turned }) };
}

/** Whether two places are the same but for rounding errors. */
export function isNear(one: PartPlace | undefined, other: PartPlace | undefined) {
  const [a, b] = [placingOf(one), placingOf(other)];
  return a.moved.distanceTo(b.moved) < 1e-6 && Math.abs(a.turn.dot(b.turn)) > 1 - 1e-14;
}

/** Whether a part isn't where it was drawn. By hand, someone may write a place that says nothing. */
export const isMoved = ({ place }: { place?: PartPlace }) =>
  place !== undefined && writtenOf(placingOf(place)) !== undefined;
