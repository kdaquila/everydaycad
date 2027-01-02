import { Color, Matrix3, Matrix4, Vector3 } from "three";

import { type Axes, lightBox } from "@/view/lightBox";
import { exposure, lights, type RoomLight } from "@/view/looks";
import { radians, sunOf, UP } from "@/view/realMaterial";

/* The light of a render, from the same numbers as in the 3D view. */

const WIDTH = 1024;
const HEIGHT = 512;
/** Half of how wide the sun is, so that shadows get softer farther from the part. */
const SUN = (1.5 * Math.PI) / 180;

export interface Room {
  /** What there is to see all round, from the bottom up: red, green, blue and a 1. */
  picture: Float32Array<ArrayBuffer>;
  width: number;
  height: number;
  /** How much light falls on flat ground with nothing on it. */
  onGround: Color;
}

/** The glowing panels all round, and the sun, as one picture. All of it is turned by the angle, in degrees. */
export function pictureOfRoom(preset: RoomLight, angle = 0): Room {
  const { around, panels } = lights[preset];
  const walls = panels.map(({ size, at, glow }) => {
    const middle = new Vector3().fromArray(at);
    const turned = new Matrix4().lookAt(middle, new Vector3(), new Vector3(0, 1, 0));
    const [x, y, out] = [0, 1, 2].map((axis) => new Vector3().setFromMatrixColumn(turned, axis));
    return { x: x!, y: y!, out: out!, middle, size, glow };
  });
  const sun = sunOf(preset);
  const picture = new Float32Array(WIDTH * HEIGHT * 4);
  const inSun: number[] = [];
  let sizeOfSun = 0;
  const onGround = new Color(0, 0, 0);
  const light = new Color();
  const toward = new Vector3();
  const across = new Vector3();

  /** Which way a pixel is, and how much of the whole sphere it covers. */
  function look(pixel: number) {
    const up = ((Math.floor(pixel / WIDTH) + 0.5) / HEIGHT - 0.5) * Math.PI;
    const round = (((pixel % WIDTH) + 0.5) / WIDTH - 0.5) * 2 * Math.PI;
    toward.set(Math.cos(round) * Math.cos(up), Math.sin(up), Math.sin(round) * Math.cos(up));
    // What is there once the room is turned was here before.
    toward.applyAxisAngle(UP, -radians(angle));
    return Math.cos(up) * (Math.PI / HEIGHT) * ((2 * Math.PI) / WIDTH);
  }
  function add(pixel: number, color: number[], covers: number) {
    for (const part of [0, 1, 2]) picture[pixel * 4 + part]! += color[part]!;
    // The ground is flat, and up is z.
    if (toward.z > 0) onGround.add(light.fromArray(color).multiplyScalar(covers * toward.z));
  }

  for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) {
    const covers = look(pixel);
    let nearest = Infinity;
    let seen = around;
    for (const { x, y, out, middle, size, glow } of walls) {
      const away = middle.dot(out) / toward.dot(out);
      if (!(away > 0 && away < nearest)) continue;
      across.copy(toward).multiplyScalar(away).sub(middle);
      if (Math.abs(across.dot(x)) > size[0]! / 2 || Math.abs(across.dot(y)) > size[1]! / 2)
        continue;
      nearest = away;
      seen = glow;
    }
    add(pixel, seen, covers);
    picture[pixel * 4 + 3] = 1;
    if (toward.dot(sun.toward) > Math.cos(SUN)) {
      inSun.push(pixel);
      sizeOfSun += covers;
    }
  }
  // As strong as the lamp of the 3D view, spread over the pixels that it covers.
  const glow = sun.color.toArray().map((part) => (part * sun.intensity) / sizeOfSun);
  for (const pixel of inSun) add(pixel, glow, look(pixel));
  return { picture, width: WIDTH, height: HEIGHT, onGround };
}

/**
 * What there is to see all round in the light box, for a camera. The camera itself doesn't see the
 * lamps, so it gets a picture of the walls alone.
 */
export function pictureOfLightBox(axes: Axes, angle = 0) {
  const { from, wall } = lightBox(axes, angle);
  const toward = new Vector3();
  let onGround = 0;
  const [all, walls] = [from, wall].map((see) => {
    const picture = new Float32Array(WIDTH * HEIGHT * 4);
    for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) {
      const up = ((Math.floor(pixel / WIDTH) + 0.5) / HEIGHT - 0.5) * Math.PI;
      const round = (((pixel % WIDTH) + 0.5) / WIDTH - 0.5) * 2 * Math.PI;
      toward.set(Math.cos(round) * Math.cos(up), Math.sin(up), Math.sin(round) * Math.cos(up));
      const light = see(toward);
      picture.fill(light, pixel * 4, pixel * 4 + 3);
      if (see === from && toward.z > 0)
        onGround += light * toward.z * Math.cos(up) * (Math.PI / HEIGHT) * ((2 * Math.PI) / WIDTH);
      picture[pixel * 4 + 3] = 1;
    }
    return picture;
  });
  return { all: all!, walls: walls!, onGround, width: WIDTH, height: HEIGHT };
}

const { max } = Math;
// The numbers of `ACESFilmicToneMapping` in three.js, which the 3D view goes by too.
const INTO = new Matrix3(
  0.59719,
  0.35458,
  0.04823,
  0.076,
  0.90834,
  0.01566,
  0.0284,
  0.13383,
  0.83777,
);
const OUT_OF = new Matrix3(
  1.60475,
  -0.53108,
  -0.07367,
  -0.10208,
  1.10813,
  -0.00605,
  -0.00327,
  -0.07276,
  1.07602,
);
const curve = (light: number) =>
  (light * (light + 0.0245786) - 0.000090537) / (light * (0.983729 * light + 0.432951) + 0.238081);

/** What an amount of light comes out as in the picture. */
export function toneMapped(light: Color) {
  const { r, g, b } = light
    .clone()
    .multiplyScalar(exposure / 0.6)
    .applyMatrix3(INTO);
  return new Color(curve(r), curve(g), curve(b)).applyMatrix3(OUT_OF);
}

const apart = (one: Color, two: Color) =>
  Math.abs(one.r - two.r) + Math.abs(one.g - two.g) + Math.abs(one.b - two.b);

/**
 * How clear a surface has to be, and how bright, to look as in the 3D view. That mixes the colors on
 * the screen, where a render mixes light, and a bright surface would then cover far more. You look
 * through two of them, as a part has a front and a back, and both views show both.
 */
export function clearFor(opacity: number, surface: Color, behind: Color) {
  const all = apart(surface, behind);
  if (all < 1e-4) return { opacity, light: surface.clone() };
  const both = 1 - (1 - opacity) ** 2;
  const [here, there] = [surface, behind].map((light) => toneMapped(light).convertLinearToSRGB());
  const mixed = lightFor(there!.clone().lerp(here!, both).convertSRGBToLinear());
  const covered = Math.min(Math.max(apart(mixed, behind) / all, 1e-4), 1);
  // One number can't be right for red, green and blue at once, so the color makes up for the rest.
  const light = new Color(
    max(behind.r + (mixed.r - behind.r) / covered, 0),
    max(behind.g + (mixed.g - behind.g) / covered, 0),
    max(behind.b + (mixed.b - behind.b) / covered, 0),
  );
  return { opacity: 1 - Math.sqrt(1 - covered), light };
}

const nearer = (part: number, aim: number, now: number) =>
  max(part * (aim / max(now, 1e-6)) ** 0.7, 1e-6);

/** The amount of light that `toneMapped` turns into this. */
export function lightFor(wanted: Color) {
  const light = wanted.clone();
  for (let round = 0; round < 60; round++) {
    const now = toneMapped(light);
    light.setRGB(
      nearer(light.r, wanted.r, now.r),
      nearer(light.g, wanted.g, now.g),
      nearer(light.b, wanted.b, now.b),
    );
  }
  return light;
}
