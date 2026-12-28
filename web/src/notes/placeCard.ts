interface Size {
  width: number;
  height: number;
}

/** From the middle of a pin to the corner of its card. */
const BESIDE = 12;
/** Between a card and the edge of the view. */
const EDGE = 8;

/** After the pin or before it, on the other side if there is no room, and never outside. */
function along(pin: number, size: number, room: number, isBefore = false) {
  const after = pin + BESIDE;
  const before = pin - BESIDE - size;
  const [fitsAfter, fitsBefore] = [after + size <= room - EDGE, before >= EDGE];
  const goesBefore = isBefore ? fitsBefore || !fitsAfter : fitsBefore && !fitsAfter;
  return Math.max(EDGE, Math.min(goesBefore ? before : after, room - EDGE - size));
}

/** Where the card of a pin goes in the view, in pixels from the pin. */
export function placeCard(
  pin: { left: number; top: number },
  card: Size,
  view: Size,
  isLeft?: boolean,
) {
  return {
    left: along(pin.left, card.width, view.width, isLeft) - pin.left,
    top: along(pin.top, card.height, view.height) - pin.top,
  };
}

/** Whether a pin is in the view, and not past its edge. */
export const isInside = ({ left, top }: { left: number; top: number }, view: Size) =>
  left >= 0 && top >= 0 && left <= view.width && top <= view.height;
