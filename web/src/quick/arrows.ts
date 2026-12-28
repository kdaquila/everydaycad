import type { Vector3 } from "three";

import { ARROW_LENGTH, type Arrow, draggedTo } from "@/extrude/arrow";
import { valueOf } from "@/model/worth";
import { toSpace } from "@/sketch/plane";
import { toSize } from "@/state/edits";

import { planeOn } from "./choices";
import { choose } from "./mode";
import { type Sizes, useQuick } from "./state";

/* The arrows that size a box or a cylinder. `extrude/arrow.ts` has the mouse for them. */

/** One for each size, unless that is a formula, as dragging would throw that away. */
export function quickArrows(far: number): Arrow[] {
  const { draft } = useQuick.getState();
  const plane = draft?.spot && planeOn(draft.spot);
  if (!draft?.spot || !plane) return [];
  const from = toSpace(plane, draft.spot.at);
  const arrow = (name: keyof Sizes, out: Vector3, part: number, drag: Arrow["drag"]): Arrow[] => {
    const size = valueOf(draft[name]);
    if (typeof toSize(draft[name]) !== "number" || !size || size < 0) return [];
    const distance = size * part;
    const start = from.clone().addScaledVector(out, distance);
    const tip = start.clone().addScaledVector(out, Math.sign(distance) * ARROW_LENGTH * far);
    return [{ name, from, start, tip, out, distance, drag }];
  };
  /** It grows to both sides, so the arrow is half as far as the size. */
  const both = (name: keyof Sizes, out: Vector3) =>
    arrow(name, out, 0.5, (distance, isSnapping) => {
      const size = draggedTo(distance * 2, isSnapping);
      if (size > 0) choose({ [name]: String(size) });
    });
  const height = arrow("height", plane.out, draft.reverse ? -1 : 1, (distance, isSnapping) => {
    const size = draggedTo(distance, isSnapping);
    // Through the plane it goes on at the other side. It can't be nothing at all.
    if (size) choose({ height: String(Math.abs(size)), reverse: size < 0 });
  });
  return draft.kind === "box"
    ? [...both("width", plane.x), ...both("depth", plane.y), ...height]
    : [...both("diameter", plane.x), ...height];
}
