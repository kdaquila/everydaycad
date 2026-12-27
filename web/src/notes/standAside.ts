import { Box3, MathUtils, Vector2, Vector3 } from "three";

import type { Place } from "@/server/messages";
import type { Solid } from "@/server/shapes";

/*
 * Where the pins go. Each stands a little beside its spot, so that what is under the spot can still
 * be clicked. All of it changes little by little while the view turns, so pins don't jump about.
 */

/** From a spot to the middle of its pin, in pixels. */
export const ASIDE = 30;
/** Between the middles of two pins. One with two digits is 27 wide. */
const APART = 30;
/** Between a pin and the spot of another note. */
const CLEAR = 18;
/** Between the middle of a pin and the edge of the view. */
const EDGE = 14;
/** Between the pins of notes on the same spot, in degrees, and how many go around it. */
const [FAN, AROUND] = [60, 6];
const ROUNDS = 12;
/** Spots that are closer than this, in millimeters, are the same one. */
const SAME = 1e-3;
/** How much a pin wants to stand above its spot, for when no other side is better. */
const UP = 0.25;

const boxes = new WeakMap<Solid, Box3>();

/** The way out of a part from a spot on it. On a flat plate that is up, except near its sides. */
export function wayOut([x, y, z]: Place, solid: Solid | undefined) {
  const way = new Vector3();
  if (!solid) return way;
  const box = boxes.get(solid) ?? new Box3().setFromArray(solid.positions);
  boxes.set(solid, box);
  if (box.isEmpty()) return way;
  const half = box.getSize(new Vector3()).divideScalar(2);
  way.set(x, y, z).sub(box.getCenter(new Vector3()));
  // As a share of the size in each direction. Nothing sticks out of something flat sideways.
  return way.set(way.x / (half.x || 1), way.y / (half.y || 1), way.z / (half.z || 1)).normalize();
}

/** That way in the picture, where y points down. */
export const wayInView = (way: Vector3, { right, up }: { right: Vector3; up: Vector3 }) =>
  new Vector2(way.dot(right), -way.dot(up) - UP);

export interface Flag {
  id: string;
  /** Where the spot is on the part, and in the view. */
  at: Place;
  spot: { left: number; top: number };
  way: Vector2;
}

interface View {
  width: number;
  height: number;
}

const clamp = (value: number, size: number) => MathUtils.clamp(value, EDGE, size - EDGE);

/** Goes around the spot to where it is in the view, as far from the spot as before. */
function keepInView(pin: Vector2, spot: Vector2, view: View, distance: number) {
  const slide = (on: "x" | "y", across: "x" | "y", size: number, room: number) => {
    const inside = clamp(pin[on], size);
    if (inside === pin[on]) return;
    pin[on] = inside;
    const rest = Math.sqrt(Math.max(0, distance ** 2 - (inside - spot[on]) ** 2));
    const side = pin[across] < spot[across] ? -1 : 1;
    const there = spot[across] + side * rest;
    pin[across] = clamp(there, room) === there ? there : spot[across] - side * rest;
  };
  slide("x", "y", view.width, view.height);
  slide("y", "x", view.height, view.width);
  pin.set(clamp(pin.x, view.width), clamp(pin.y, view.height));
}

/** The middle of each pin in the view, in pixels. */
export function standAside(flags: Flag[], view: View) {
  const spots = flags.map(({ spot }) => new Vector2(spot.left, spot.top));
  const isSame = (a: Flag, b: Flag) =>
    a.at.every((value, axis) => Math.abs(value - b.at[axis]!) < SAME);
  const pins = flags.map((flag, index) => {
    // Notes on the same spot stand around it like a fan: in the middle, right, left, and so on.
    const first = flags.findIndex((other) => isSame(other, flag));
    const nth = flags.slice(0, index).filter((other) => isSame(other, flag)).length;
    const step = nth % AROUND;
    const turn = Math.ceil(step / 2) * (step % 2 ? 1 : -1) * FAN;
    const distance = ASIDE + Math.floor(nth / AROUND) * APART;
    const way = flags[first]!.way.clone();
    if (way.lengthSq() < 1e-12) way.set(0, -1);
    const pin = way
      .setLength(distance)
      .rotateAround(new Vector2(), MathUtils.degToRad(turn))
      .add(spots[index]!);
    keepInView(pin, spots[index]!, view, distance);
    return pin;
  });

  // Those that are still too close push each other away, all at the same time.
  for (let round = 0; round < ROUNDS; round++) {
    const pushes = pins.map(() => new Vector2());
    pins.forEach((pin, index) => {
      for (let other = 0; other < pins.length; other++) {
        if (other === index) continue;
        const away = pin.clone().sub(pins[other]!);
        const gap = away.length();
        if (gap < APART) {
          if (gap < 1e-6) away.set(index < other ? -1 : 1, 0);
          pushes[index]!.add(away.setLength((APART - gap) / 2));
        }
        const fromSpot = pin.clone().sub(spots[other]!);
        const room = fromSpot.length();
        if (room > 1e-6 && room < CLEAR) pushes[index]!.add(fromSpot.setLength(CLEAR - room));
      }
    });
    if (pushes.every((push) => push.lengthSq() < 1e-4)) break;
    pins.forEach((pin, index) => {
      pin.add(pushes[index]!);
      pin.set(clamp(pin.x, view.width), clamp(pin.y, view.height));
    });
  }
  return new Map(flags.map(({ id }, index) => [id, { left: pins[index]!.x, top: pins[index]!.y }]));
}
