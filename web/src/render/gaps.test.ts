import { afterEach, expect, test } from "vite-plus/test";

import { fillGaps } from "./gaps";

/* There is no canvas to draw on here, so this one does what the browser does, but with sharp edges. */

/** Red, multiplied by the other, and how much it covers, both from 0 to 1. */
type Pixel = [red: number, cover: number];
const pictures = new WeakMap<HTMLCanvasElement, Pixel[]>();
const pixelsOf = (canvas: HTMLCanvasElement) => {
  const size = canvas.width * canvas.height;
  const pixels = pictures.get(canvas) ?? Array.from({ length: size }, (): Pixel => [0, 0]);
  pictures.set(canvas, pixels);
  return pixels;
};

class Brush {
  globalCompositeOperation = "source-over";
  imageSmoothingQuality = "low";
  constructor(readonly canvas: HTMLCanvasElement) {}
  /** Each pixel gets the middle of those that it covers. */
  drawImage(from: HTMLCanvasElement, _x: number, _y: number, width: number, height: number) {
    const [source, target] = [pixelsOf(from), pixelsOf(this.canvas)];
    const across = from.width / width;
    const down = from.height / height;
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1) {
        let [red, cover, count] = [0, 0, 0];
        for (let row = Math.floor(y * down); row < Math.min((y + 1) * down, from.height); row += 1)
          for (
            let at = Math.floor(x * across);
            at < Math.min((x + 1) * across, from.width);
            at += 1
          ) {
            const pixel = source[row * from.width + at]!;
            [red, cover, count] = [red + pixel[0], cover + pixel[1], count + 1];
          }
        const pixel = target[y * width + x]!;
        const isUnder = this.globalCompositeOperation === "destination-over";
        const share = isUnder ? 1 - pixel[1] : 1;
        target[y * width + x] = [
          (isUnder ? pixel[0] : 0) + (red / count) * share,
          (isUnder ? pixel[1] : 0) + (cover / count) * share,
        ];
      }
  }
}

const before: unknown = Reflect.get(HTMLCanvasElement.prototype, "getContext");
afterEach(() => void Reflect.set(HTMLCanvasElement.prototype, "getContext", before));

/** Dark on the left and bright on the right, 50 pixels wide. */
const colorAt = (at: number) => (at % 50 < 24 ? 0.2 : 0.8);

test("gaps get the colors around them, and the other pixels stay", () => {
  const brushes = new WeakMap<HTMLCanvasElement, Brush>();
  Reflect.set(HTMLCanvasElement.prototype, "getContext", function (this: HTMLCanvasElement) {
    const brush = brushes.get(this) ?? new Brush(this);
    brushes.set(this, brush);
    return brush;
  });
  const canvas = Object.assign(document.createElement("canvas"), { width: 50, height: 30 });
  const picture = Array.from({ length: 1500 }, (_, at): Pixel => [colorAt(at), 1]);
  const clear = (x: number, y: number) => void (picture[y * 50 + x] = [0, 0]);
  // A single pixel, and a hole with nothing in it.
  clear(5, 5);
  for (let x = 32; x < 44; x += 1) for (let y = 8; y < 20; y += 1) clear(x, y);
  pictures.set(canvas, [...picture]);

  fillGaps(canvas.getContext("2d")!);
  const after = pictures.get(canvas)!;
  const isGap = (_: unknown, at: number) => picture[at]![1] === 0;
  const isKept = (_: unknown, at: number) => picture[at]![1] === 1;
  expect(after.filter(isKept)).toEqual(picture.filter(isKept));
  const filled = after.map(([red, cover], at) => ({ cover, off: Math.abs(red - colorAt(at)) }));
  const gaps = filled.filter(isGap);
  expect(gaps).toHaveLength(145);
  expect(Math.min(...gaps.map(({ cover }) => cover))).toBeGreaterThan(0.999);
  expect(Math.max(...gaps.map(({ off }) => off))).toBeLessThan(0.15);
});
