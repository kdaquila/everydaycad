import { Vector3 } from "three";

import { type Axes, lightBox } from "@/view/lightBox";

/* The light of a render, from the same numbers as in the 3D view. */

const WIDTH = 1024;
const HEIGHT = 512;

export interface Room {
  /** What there is to see all round, from the bottom up: red, green, blue and a 1. */
  picture: Float32Array<ArrayBuffer>;
  width: number;
  height: number;
  /** How much light falls on flat ground with nothing on it. */
  onGround: number;
}

/** What there is to see all round in the light box, for a camera, with the lamps turned by the angle, in degrees. */
export function pictureOfRoom(axes: Axes, angle = 0): Room {
  const { from } = lightBox(axes, angle);
  const picture = new Float32Array(WIDTH * HEIGHT * 4).fill(1);
  const toward = new Vector3();
  let onGround = 0;
  for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel++) {
    const up = ((Math.floor(pixel / WIDTH) + 0.5) / HEIGHT - 0.5) * Math.PI;
    const round = (((pixel % WIDTH) + 0.5) / WIDTH - 0.5) * 2 * Math.PI;
    toward.set(Math.cos(round) * Math.cos(up), Math.sin(up), Math.sin(round) * Math.cos(up));
    const light = from(toward);
    picture.fill(light, pixel * 4, pixel * 4 + 3);
    // The ground is flat, and up is z. How much of the whole sphere a pixel covers depends on how high it is.
    if (toward.z > 0)
      onGround += light * toward.z * Math.cos(up) * (Math.PI / HEIGHT) * ((2 * Math.PI) / WIDTH);
  }
  return { picture, width: WIDTH, height: HEIGHT, onGround };
}
