import type { Position, Sketch } from "@/format";

import { AXES, isAxis } from "./axes";
import { solvedIn } from "./built";
import { conicAt, endsOf, rhoOf } from "./conic";
import { handleAt } from "./handles";
import { linesOf } from "./lines";
import { isEndlessLine } from "./markers";
import { edgeCalled, isOutside } from "./outside";

/** Where something is that a constraint or dimension holds. */
export interface Where {
  at: Position;
  /** For something straight. */
  ends?: [Position, Position];
  /** Whether it goes on forever, as an axis or a plane does. Then `ends` are just two places on it. */
  isEndless?: boolean;
  radius?: number;
  /** The id of the point it is around, if that has one. */
  center?: string;
  isArc?: boolean;
  /** For a curve or conic: places close together along it. */
  along?: Position[];
}

export type Find = (id: string) => Where | undefined;

export const middle = ([ax, ay]: Position, [bx, by]: Position): Position => [
  (ax + bx) / 2,
  (ay + by) / 2,
];

/** Where each thing is that a constraint or dimension of this sketch can hold. */
export function finder(sketch: Sketch): Find {
  const { points, radii, rhos } = solvedIn(sketch);
  const alongOf = (id: string) => linesOf(sketch).find((line) => line.id === id)?.points;
  return (id) => {
    if (id === "origin") return { at: [0, 0] };
    if (isAxis(id)) return { at: [0, 0], ends: [[0, 0], AXES[id].way], isEndless: true };
    if (isOutside(id)) {
      const edge = edgeCalled(sketch, id);
      const [a, b] = edge?.points ?? [];
      if (!edge || !a) return undefined;
      if (!b) return { at: a, radius: edge.radius };
      const isEndless = isEndlessLine(id, edge);
      return { at: middle(a, b), ends: [a, b], ...(isEndless && { isEndless }) };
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
    if (!shape) return undefined;
    const [a, b] = [points.get(shape.start), points.get(shape.end)];
    if (!a || !b) return undefined;
    const [x, y] = middle(a, b);
    if (shape.kind === "line") return { at: [x, y], ends: [a, b] };
    if (shape.kind === "conic") {
      const ends = endsOf(points, shape);
      return ends && { at: conicAt(ends, rhoOf(shape, { rhos }), 0.5), along: alongOf(id) };
    }
    const [out, back] = (["start", "end"] as const).map((side) =>
      handleAt(sketch, points, { shape, side }),
    );
    // Halfway along the curve.
    return {
      at: [x + (out![0] + back![0]) * 0.375, y + (out![1] + back![1]) * 0.375],
      along: alongOf(id),
    };
  };
}
