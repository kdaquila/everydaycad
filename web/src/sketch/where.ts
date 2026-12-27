import type { Position, Sketch } from "@/format";

import { AXES, isAxis } from "./axes";
import { solvedIn } from "./built";
import { edgeCalled, isOutside } from "./outside";

/** Where something is that a constraint or dimension holds. */
export interface Where {
  at: Position;
  /** For something straight. */
  ends?: [Position, Position];
  /** Whether it goes on forever, as an axis does. Then `ends` are just two places on it. */
  isEndless?: boolean;
  radius?: number;
  /** The id of the point it is around, if that has one. */
  center?: string;
  isArc?: boolean;
}

export type Find = (id: string) => Where | undefined;

export const middle = ([ax, ay]: Position, [bx, by]: Position): Position => [
  (ax + bx) / 2,
  (ay + by) / 2,
];

/** Where each thing is that a constraint or dimension of this sketch can hold. */
export function finder(sketch: Sketch): Find {
  const { points, radii } = solvedIn(sketch);
  return (id) => {
    if (id === "origin") return { at: [0, 0] };
    if (isAxis(id)) return { at: [0, 0], ends: [[0, 0], AXES[id].way], isEndless: true };
    if (isOutside(id)) {
      const edge = edgeCalled(sketch, id);
      const [a, b] = edge?.points ?? [];
      return a && (b ? { at: middle(a, b), ends: [a, b] } : { at: a, radius: edge?.radius });
    }
    const point = points.get(id);
    if (point) return { at: point };
    const shape = sketch.shapes.find((each) => each.id === id);
    if (shape?.kind === "circle" || shape?.kind === "arc") {
      const at = points.get(shape.center);
      const start = shape.kind === "arc" ? points.get(shape.start) : undefined;
      const radius =
        shape.kind === "circle"
          ? radii.get(id)
          : start && at && Math.hypot(start[0] - at[0], start[1] - at[1]);
      return at && { at, radius, center: shape.center, isArc: shape.kind === "arc" };
    }
    if (shape?.kind !== "line") return undefined;
    const [a, b] = [points.get(shape.start), points.get(shape.end)];
    return a && b && { at: middle(a, b), ends: [a, b] };
  };
}
