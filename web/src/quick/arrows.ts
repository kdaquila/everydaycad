import type { Vector3 } from "three";

import { ARROW_LENGTH, type Arrow, draggedTo } from "@/extrude/arrow";
import type { Position } from "@/format";
import { valueOf } from "@/model/worth";
import { type Plane, toSpace } from "@/sketch/plane";
import { plainSize } from "@/units/formula";

import { askFor, planeOn } from "./choices";
import { choose } from "./mode";
import { startOfPath } from "./pipe";
import { type Draft, type Sizes, useQuick } from "./state";

/* The arrows that size a quick solid. `extrude/arrow.ts` has the mouse for them. */

/** Where it is: the plane of its middle, or the one that a pipe starts in. */
export function baseOf({ kind, spot, path }: Draft): { plane: Plane; at: Position } | undefined {
  if (kind === "pipe") {
    const start = path.length ? startOfPath(path) : "";
    return typeof start === "string" ? undefined : { plane: start.plane, at: [0, 0] };
  }
  const plane = spot && planeOn(spot);
  return plane && { plane, at: spot.at };
}

const tidyTurns = (count: number) => Math.round(count * 100) / 100;

/** One for each size, unless that is a formula, as dragging would throw that away. */
export function quickArrows(far: number): Arrow[] {
  const { draft } = useQuick.getState();
  const base = draft && baseOf(draft);
  if (!draft || !base || askFor(draft)) return [];
  const { plane, at } = base;
  const from = toSpace(plane, at);
  const arrow = (name: keyof Sizes, out: Vector3, part: number, drag: Arrow["drag"]): Arrow[] => {
    const size = valueOf(draft[name]);
    if (plainSize(draft[name]) === undefined || !size || size < 0) return [];
    const distance = size * part;
    const start = from.clone().addScaledVector(out, distance);
    const tip = start.clone().addScaledVector(out, Math.sign(distance) * ARROW_LENGTH * far);
    return [{ name, from, start, tip, out, distance, drag }];
  };
  /** At the end of a coil. Dragging it adds turns, or takes some away. */
  function turns(): Arrow[] {
    const pitch = valueOf(draft!.pitch);
    if (!pitch || pitch < 0) return [];
    const part = draft!.reverse ? -pitch : pitch;
    return arrow("turns", plane.out, part, (distance, isSnapping) => {
      const count = isSnapping ? Math.round(distance / pitch) : tidyTurns(distance / pitch);
      if (count) choose({ turns: String(Math.abs(count)), reverse: count < 0 });
    });
  }
  /** It grows to both sides, so the arrow is half as far as the size. */
  const both = (name: keyof Sizes, out: Vector3) =>
    arrow(name, out, 0.5, (distance, isSnapping) => {
      const size = draggedTo(distance * 2, isSnapping);
      if (size > 0) choose({ [name]: String(size) });
    });
  if (draft.kind === "sphere" || draft.kind === "pipe") return both("diameter", plane.x);
  if (draft.kind === "coil") return [...both("diameter", plane.x), ...turns()];
  const height = arrow("height", plane.out, draft.reverse ? -1 : 1, (distance, isSnapping) => {
    const size = draggedTo(distance, isSnapping);
    // Through the plane it goes on at the other side. It can't be nothing at all.
    if (size) choose({ height: String(Math.abs(size)), reverse: size < 0 });
  });
  return draft.kind === "box"
    ? [...both("width", plane.x), ...both("depth", plane.y), ...height]
    : [...both("diameter", plane.x), ...height];
}
