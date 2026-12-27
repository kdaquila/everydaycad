/* Finds room for the small icons beside what they are about, so that they never cover a point. */

export interface Pixel {
  x: number;
  y: number;
}

/** What an icon belongs to: a place, and for something straight also the way that it runs. */
export interface Anchor extends Pixel {
  id: string;
  /** One pixel along the line. */
  along?: Pixel;
}

export interface Around {
  points: Pixel[];
  lines: [Pixel, Pixel][];
}

export interface IconPlace extends Pixel {
  /** There was no room for a whole icon, so this is only a dot until the mouse is on it. */
  isSmall: boolean;
}

/** The icons are 20 pixels wide, and need this much from middle to middle. */
const PITCH = 23;
const DOT_PITCH = 11;
/** How far an icon stays from a point, so that the point can still be clicked. */
const FROM_POINT = 19;
const DOT_FROM_POINT = 12;
const FROM_LINE = 13;
const DOT_FROM_LINE = 5;

/** No icon is further from its anchor than this, with some room around it. */
const NEAR = 110;

const SLIDES = [0, 24, -24, 48, -48, 72, -72];

/** Places to try, the best one first. */
function placesFor({ x, y, along }: Anchor, beside: number): Pixel[] {
  if (along) {
    const out = { x: -along.y, y: along.x };
    return SLIDES.flatMap((slide) =>
      [beside, -beside].map((off) => ({
        x: x + along.x * slide + out.x * off,
        y: y + along.y * slide + out.y * off,
      })),
    );
  }
  return [1, 1.9].flatMap((ring) =>
    Array.from({ length: 8 }, (_, index) => {
      // Below and to the right first, away from the lines that are level or upright.
      const angle = ((index % 2 ? index + 7 : index) * Math.PI) / 4 + Math.PI / 4;
      const reach = beside * 1.45 * ring;
      return { x: x + Math.cos(angle) * reach, y: y + Math.sin(angle) * reach };
    }),
  );
}

const apart = (a: Pixel, b: Pixel) => Math.hypot(a.x - b.x, a.y - b.y);

function fromLine(at: Pixel, [a, b]: [Pixel, Pixel]) {
  const way = { x: b.x - a.x, y: b.y - a.y };
  const length = way.x ** 2 + way.y ** 2 || 1;
  const part = ((at.x - a.x) * way.x + (at.y - a.y) * way.y) / length;
  const held = Math.min(Math.max(part, 0), 1);
  return apart(at, { x: a.x + way.x * held, y: a.y + way.y * held });
}

/**
 * Gives each icon a place. `before` holds which one it had, by its number, and is kept up to date:
 * an icon stays on its side while that is fine, so it doesn't jump about during a drag.
 */
export function placeIcons(anchors: Anchor[], around: Around, before: Map<string, number>) {
  const placed: IconPlace[] = [];
  // Quicker to look at than the lines themselves.
  const boxes = around.lines.map((line) => {
    const [a, b] = line;
    return {
      line,
      left: Math.min(a.x, b.x) - NEAR,
      right: Math.max(a.x, b.x) + NEAR,
      top: Math.min(a.y, b.y) - NEAR,
      bottom: Math.max(a.y, b.y) + NEAR,
    };
  });
  const found = new Map<string, IconPlace>();
  for (const anchor of anchors) {
    // Only what is near can be in the way, and that is little of a big sketch.
    const { x, y } = anchor;
    const isNear = (other: Pixel) => Math.abs(other.x - x) < NEAR && Math.abs(other.y - y) < NEAR;
    const points = around.points.filter(isNear);
    const icons = placed.filter(isNear);
    const lines = boxes
      .filter((box) => x > box.left && x < box.right && y > box.top && y < box.bottom)
      .map(({ line }) => line);
    const choose = (isSmall: boolean) => {
      const [pointRoom, lineRoom] = isSmall
        ? [DOT_FROM_POINT, DOT_FROM_LINE]
        : [FROM_POINT, FROM_LINE];
      let best: { at: Pixel; index: number; cost: number } | undefined;
      for (const [index, at] of placesFor(anchor, isSmall ? 11 : 17).entries()) {
        // Before the slow part, as no later place can beat this one.
        if (best && best.cost <= index * 0.1 - 1) break;
        const isOnIcon = icons.some(
          (other) => apart(at, other) < (isSmall || other.isSmall ? DOT_PITCH : PITCH),
        );
        const isOnPoint = points.some((point) => apart(at, point) < pointRoom);
        const crossed = lines.filter((line) => fromLine(at, line) < lineRoom).length;
        const cost =
          (isOnIcon ? 100 : 0) +
          (isOnPoint ? 100 : 0) +
          Math.min(crossed, 5) * 2 +
          index * 0.1 -
          (before.get(anchor.id) === index ? 1 : 0);
        if (!best || cost < best.cost) best = { at, index, cost };
      }
      return best!;
    };
    const whole = choose(false);
    const isSmall = whole.cost >= 100;
    if (!isSmall) before.set(anchor.id, whole.index);
    const place = { ...(isSmall ? choose(true) : whole).at, isSmall };
    placed.push(place);
    found.set(anchor.id, place);
  }
  return found;
}
