interface Size {
  width: number;
  height: number;
}

/** From the middle of a pin to the corner of its card. */
const BESIDE = 12;
/** Between a card and the edge of the view. */
const EDGE = 8;

/** On the right of the pin or below it, on the other side if there is no room, and never outside. */
function along(pin: number, size: number, room: number) {
  const after = pin + BESIDE;
  const before = pin - BESIDE - size;
  const fits = after + size <= room - EDGE || before < EDGE;
  return Math.max(EDGE, Math.min(fits ? after : before, room - EDGE - size));
}

/** Where the card of a pin goes in the view, in pixels from the pin. */
export function placeCard(pin: { left: number; top: number }, card: Size, view: Size) {
  return {
    left: along(pin.left, card.width, view.width) - pin.left,
    top: along(pin.top, card.height, view.height) - pin.top,
  };
}

/** Whether a pin is in the view, and not past its edge. */
export const isInside = ({ left, top }: { left: number; top: number }, view: Size) =>
  left >= 0 && top >= 0 && left <= view.width && top <= view.height;
