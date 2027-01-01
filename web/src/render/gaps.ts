/** How much smaller the picture gets each time, to fill larger and larger gaps. */
const SMALLER = 4;

/**
 * Puts the colors around them in the pixels of a picture that are still clear. What lies under it is
 * the picture itself, made smaller and large again, so that the colors run into the gaps.
 */
export function fillGaps(to: CanvasRenderingContext2D) {
  const { canvas } = to;
  const { width, height } = canvas;
  const sizes: HTMLCanvasElement[] = [];
  let from = canvas;
  while (from.width > 1 || from.height > 1) {
    const small = document.createElement("canvas");
    small.width = Math.ceil(from.width / SMALLER);
    small.height = Math.ceil(from.height / SMALLER);
    const into = small.getContext("2d");
    if (!into) return;
    into.imageSmoothingQuality = "high";
    into.drawImage(from, 0, 0, small.width, small.height);
    sizes.push(small);
    from = small;
  }
  to.globalCompositeOperation = "destination-over";
  // Where there is only a little color, it covers only a little. Drawing it again makes up for that,
  // and the smallest one, a single pixel, leaves nothing clear.
  for (const small of sizes) {
    const times = small === from ? 12 : 3;
    for (let time = 0; time < times; time += 1) to.drawImage(small, 0, 0, width, height);
  }
}
