export interface Size {
  width: number;
  height: number;
}

/** No graphics chip has to take a longer side than this. */
const LONGEST = 8192;

/**
 * How many pixels a render gets. `frame` is how wide the picture of a camera is to how high, while
 * its edge shows. Such a picture has as many pixels as the whole view, so a narrow one isn't small,
 * and takes no longer.
 */
export function sizeOf(view: Size, frame?: number): Size {
  if (frame === undefined) return view;
  const height = Math.sqrt((view.width * view.height) / frame);
  const smaller = Math.min(1, LONGEST / Math.max(height, height * frame));
  const whole = (length: number) => Math.max(1, Math.round(length * smaller));
  return { width: whole(height * frame), height: whole(height) };
}
