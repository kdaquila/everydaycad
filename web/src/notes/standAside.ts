import { Box3, MathUtils, Vector2, Vector3 } from "three";

import type { Bounds } from "@/pieces/ToolPanel";
import type { Place } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { keepClear } from "@/sketch/clear";

/*
 * Where the pins go. Each stands a little beside its spot, so that what is under the spot can still
 * be clicked. Sometimes another side of the spot becomes the better one while the view turns. Then the
 * pin glides there instead of jumping.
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
/** How far a pin goes around its spot at a time to find a side without buttons, in degrees. */
const TRY = 15;
/** Spots that are closer than this, in millimeters, are the same one. */
const SAME = 1e-3;
/** How much a pin wants to stand above its spot, for when no other side is better. */
const UP = 0.1;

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

/** Puts a pin in the view and beside the buttons over it, the shortest way. */
function keepFree(pin: Vector2, view: View, buttons: Bounds[]) {
  const corner = { x: clamp(pin.x, view.width) - EDGE, y: clamp(pin.y, view.height) - EDGE };
  const size = { width: 2 * EDGE, height: 2 * EDGE };
  const { x, y } = keepClear(corner, size, undefined, view, buttons);
  return pin.set(x + EDGE, y + EDGE);
}

/** Goes around the spot to the nearest side without buttons. Without one, it goes further away. */
function goAround(pin: Vector2, spot: Vector2, view: View, buttons: Bounds[]) {
  for (let turn = 0; turn <= 180; turn += TRY) {
    for (const way of [turn, -turn]) {
      const there = pin.clone().rotateAround(spot, MathUtils.degToRad(way));
      if (keepFree(there.clone(), view, buttons).distanceTo(there) < 1e-6) {
        pin.copy(there);
        return;
      }
    }
  }
  keepFree(pin, view, buttons);
}

/** The middle of each pin in the view, in pixels. They stay clear of the buttons over the view. */
export function standAside(flags: Flag[], view: View, buttons: Bounds[] = []) {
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
    goAround(pin, spots[index]!, view, buttons);
    return pin;
  });

  // Those that are still too close push each other away, all at the same time.
  for (let round = 0; round < ROUNDS; round++) {
    const pushes = pins.map(() => new Vector2());
    /** Pushes one away from something, if that is nearer than it should be. */
    const push = (index: number, from: Vector2, least: number, share: number, side: number) => {
      const x = pins[index]!.x - from.x;
      const y = pins[index]!.y - from.y;
      const squared = x * x + y * y;
      if (squared >= least * least) return;
      const gap = Math.sqrt(squared);
      const way = pushes[index]!;
      if (gap < 1e-6) way.x += side * least * share;
      else
        way.set(
          way.x + (x / gap) * (least - gap) * share,
          way.y + (y / gap) * (least - gap) * share,
        );
    };
    for (let index = 0; index < pins.length; index++) {
      for (let other = 0; other < pins.length; other++) {
        const side = index < other ? -1 : 1;
        if (index !== other) push(index, pins[other]!, APART, 0.5, side);
        push(index, spots[other]!, CLEAR, 1, side);
      }
    }
    if (pushes.every((each) => each.lengthSq() < 1e-4)) break;
    pins.forEach((pin, index) => {
      keepFree(pin.add(pushes[index]!), view, buttons);
    });
  }
  return new Map(flags.map(({ id }, index) => [id, { left: pins[index]!.x, top: pins[index]!.y }]));
}

/** Where a pin was drawn, from its spot, and on which side its card goes. */
export interface Stand {
  x: number;
  y: number;
  isLeft: boolean;
}

/** How far a pin may move beside its spot, in pixels per picture. Usually it needs far less. */
export const GLIDE = 6;

/** Where to draw a pin next, on its way from where it was to where it should be. */
export function glide(before: Stand | undefined, x: number, y: number): Stand {
  if (!before) return { x, y, isLeft: x < -8 };
  const far = Math.hypot(x - before.x, y - before.y);
  const share = far > GLIDE ? GLIDE / far : 1;
  const now = { x: before.x + (x - before.x) * share, y: before.y + (y - before.y) * share };
  // The card only changes sides once its pin is clearly on the other one.
  return { ...now, isLeft: before.isLeft ? now.x < 20 : now.x < -20 };
}
