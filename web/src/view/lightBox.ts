import { Color, Vector3 } from "three";

import { box, filmic as curveNumbers } from "./looks";

/*
 * The light of a product photo: a white box around the part, with one dark opening where the camera
 * looks in, and three upright strip lamps. Shiny metal mirrors the white, the lamps and the dark
 * opening, and that is what makes it look like metal.
 *
 * It is worked out as what there is to see from the middle of the box, so the part is as if it were
 * very small in there. The box is 2 wide, high and deep, whatever unit that is. `light_box.py` does
 * the same for pictures from Python. The numbers are in `looks.json`: how far each lamp is to the side
 * of the way to the camera, in degrees, counterclockwise from above, how far it is from the middle,
 * sideways and up, and its size.
 */

/** How much of the light the walls give back. */
const WHITE = box.white;
/** Each wall is worked out in this many squares across. */
const SQUARES = 8;
/** How often light goes on from one wall to the next. What is left after that is under 1%. */
const ROUNDS = 16;

export interface Axes {
  right: Vector3;
  up: Vector3;
  back: Vector3;
}

interface Strip {
  middle: Vector3;
  /** Along its width, and the way it shines. Its height is straight up. */
  along: Vector3;
  shines: Vector3;
  width: number;
  height: number;
  glow: number;
}

const UP = new Vector3(0, 0, 1);

/** The way to the camera along the ground. From straight above or below, that is down in the picture. */
function wayToCamera({ up, back }: Axes) {
  const way = new Vector3(back.x, back.y, 0);
  if (way.length() < 1e-6) way.set(up.x, up.y, 0).multiplyScalar(-Math.sign(back.z));
  return way.normalize();
}

/** The lamps, turned around the part by the angle in degrees. They stay upright when the camera tilts or rolls. */
function stripsFor(axes: Axes, angle: number): Strip[] {
  const toCamera = wayToCamera(axes);
  return box.lamps.map(({ aside, away, up, width, height, glow }) => {
    const out = toCamera.clone().applyAxisAngle(UP, ((aside + angle) * Math.PI) / 180);
    return {
      middle: out.clone().multiplyScalar(away).setZ(up),
      along: new Vector3().crossVectors(UP, out),
      shines: out.negate(),
      width,
      height,
      glow,
    };
  });
}

const strength = ({ glow, width, height }: Strip) => glow * width * height;

/**
 * Where the shadow on the ground of the 3D view comes from: the side of the strongest lamp, as in a
 * snapshot, but from higher up, so that it stays close to the part.
 */
export function shadowFrom(axes: Axes, angle: number) {
  const strongest = stripsFor(axes, angle).reduce((one, two) =>
    strength(two) > strength(one) ? two : one,
  );
  return strongest.middle.clone().setZ(0).setLength(0.3).setZ(1).normalize();
}

/** One wall, by the way it is from the middle. In the box, x is right, y is up and z is towards the camera. */
interface Wall {
  axis: 0 | 1 | 2;
  side: 1 | -1;
}
const WALLS: readonly Wall[] = [
  { axis: 0, side: 1 },
  { axis: 0, side: -1 },
  { axis: 1, side: 1 },
  { axis: 1, side: -1 },
  { axis: 2, side: -1 },
];
const acrossOf = (axis: number) => [(axis + 1) % 3, (axis + 2) % 3] as const;

const squares = WALLS.flatMap(({ axis, side }) => {
  const [first, second] = acrossOf(axis);
  return Array.from({ length: SQUARES ** 2 }, (_, at) => {
    const place = [0, 0, 0];
    place[axis] = side;
    place[first] = (((at % SQUARES) + 0.5) / SQUARES) * 2 - 1;
    place[second] = ((Math.floor(at / SQUARES) + 0.5) / SQUARES) * 2 - 1;
    const inward = [0, 0, 0];
    inward[axis] = -side;
    return { place: new Vector3().fromArray(place), inward: new Vector3().fromArray(inward) };
  });
});

/** How much of the light from each square gets to each other one. The box never changes, so neither does this. */
let shares: Float32Array | undefined;
function sharesOf() {
  if (shares) return shares;
  const count = squares.length;
  const size = (2 / SQUARES) ** 2;
  const made = new Float32Array(count * count);
  const between = new Vector3();
  squares.forEach((to, row) =>
    squares.forEach((from, column) => {
      between.copy(from.place).sub(to.place);
      const far = between.lengthSq();
      const facing = between.dot(to.inward) * -between.dot(from.inward);
      if (facing > 0) made[row * count + column] = (facing / far) * (size / (Math.PI * far + size));
    }),
  );
  return (shares = made);
}

/** How bright each square is. */
function wallsLitBy(strips: Strip[], { right, up, back }: Axes) {
  const count = squares.length;
  const fromLamps = new Float32Array(count);
  const PIECES = 12;
  const [place, inward, between] = [new Vector3(), new Vector3(), new Vector3()];
  const inWorld = (from: Vector3, to: Vector3) =>
    to
      .set(0, 0, 0)
      .addScaledVector(right, from.x)
      .addScaledVector(up, from.y)
      .addScaledVector(back, from.z);
  squares.forEach((square, at) => {
    inWorld(square.place, place);
    inWorld(square.inward, inward);
    for (const { middle, shines, width, height, glow } of strips) {
      const size = (width * height) / PIECES;
      for (let piece = 0; piece < PIECES; piece++) {
        between.copy(middle).sub(place);
        between.z += ((piece + 0.5) / PIECES - 0.5) * height;
        const far = between.lengthSq();
        const [here, there] = [between.dot(inward), -between.dot(shines)];
        if (here > 0 && there > 0)
          fromLamps[at]! += (WHITE * glow * here * there * size) / (far * (Math.PI * far + size));
      }
    }
  });
  const all = sharesOf();
  let bright = fromLamps;
  for (let round = 0; round < ROUNDS; round++) {
    const next = Float32Array.from(fromLamps);
    for (let row = 0; row < count; row++) {
      let sum = 0;
      for (let column = 0; column < count; column++)
        sum += all[row * count + column]! * bright[column]!;
      next[row]! += WHITE * sum;
    }
    bright = next;
  }
  return bright;
}

export interface LightBox {
  strips: Strip[];
  /** How much light comes from there. All of it is white. */
  from: (toward: Vector3) => number;
  /** The same for the walls alone, without the lamps. */
  wall: (toward: Vector3) => number;
}

/** The box as it is for a camera, with its lamps turned by the angle, in degrees. */
export function lightBox(axes: Axes, angle = 0): LightBox {
  const strips = stripsFor(axes, angle);
  const bright = wallsLitBy(strips, axes);

  function wall(toward: Vector3) {
    const way = [toward.dot(axes.right), toward.dot(axes.up), toward.dot(axes.back)];
    const sizes = way.map(Math.abs);
    const axis = sizes.indexOf(Math.max(...sizes));
    const which = WALLS.findIndex((each) => each.axis === axis && each.side * way[axis]! > 0);
    if (which === -1) return 0; // The opening.
    const [column, row] = acrossOf(axis).map((each) =>
      Math.min(Math.max((way[each]! / sizes[axis]! / 2 + 0.5) * SQUARES - 0.5, 0), SQUARES - 1),
    );
    const [left, low] = [column!, row!].map((each) => Math.min(Math.floor(each), SQUARES - 2));
    const [x, y] = [column! - left!, row! - low!];
    const at = (c: number, r: number) =>
      bright[(which * SQUARES + low! + r) * SQUARES + left! + c]!;
    return (at(0, 0) * (1 - x) + at(1, 0) * x) * (1 - y) + (at(0, 1) * (1 - x) + at(1, 1) * x) * y;
  }

  const across = new Vector3();
  function from(toward: Vector3) {
    for (const { middle, along, shines, width, height, glow } of strips) {
      const away = middle.dot(shines) / toward.dot(shines);
      if (!(away > 0)) continue;
      across.copy(toward).multiplyScalar(away).sub(middle);
      if (Math.abs(across.dot(along)) <= width / 2 && Math.abs(across.z) <= height / 2) return glow;
    }
    return wall(toward);
  }
  return { strips, from, wall };
}

/**
 * How light is turned into colors for the screen. This is like the Filmic view in Blender: red, green
 * and blue each go through the same curve by themselves, so dark yellow doesn't turn red. It was
 * measured there, and the numbers are a fit that is off by less than 1 of 255. `middle` and `half` are
 * doublings of the light, which the powers get as -1 to 1, and the first power is that of 0.
 *
 * It shows a white sheet as light gray, so that what shines can still be brighter.
 */
export const FILMIC = curveNumbers;

/** The same in numbers. It gives back amounts of light. */
export function filmic(light: Color) {
  const { exposure, middle, half, powers } = FILMIC;
  const curve = (part: number) => {
    const stops = Math.log2(Math.max((part * exposure) / 0.18, 1e-10));
    const at = Math.min(Math.max((stops - middle) / half, -1), 1);
    const shown = powers.reduceRight((sum, power) => sum * at + power, 0);
    return Math.min(Math.max(shown, 0), 1);
  };
  return new Color(curve(light.r), curve(light.g), curve(light.b)).convertSRGBToLinear();
}

/**
 * The ground under a snapshot only darkens the color that was chosen. Where no part keeps light from it,
 * it has to be pure white, so it is made this much brighter after the curve.
 */
export const GROUND_BRIGHTER = 1.3;

/** How much light the ground has to send out to be just white. */
export function lightForWhite() {
  let [low, high] = [0, 16];
  for (let round = 0; round < 40; round++) {
    const middle = (low + high) / 2;
    if (filmic(new Color(middle, middle, middle)).r * GROUND_BRIGHTER < 1) low = middle;
    else high = middle;
  }
  return high;
}
