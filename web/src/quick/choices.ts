import { madeBefore } from "@/extrude/choices";
import type { EcadDocument, EcadFile, Position, Sketch } from "@/format";
import { placeOn } from "@/hole/look";
import { lengthProblem, valueOf } from "@/model/worth";
import { drawnPlanes } from "@/plane/bases";
import { ORIGIN_PLANES, type Plane } from "@/sketch/plane";
import { tidy } from "@/sketch/snap";
import { Draft as Drawing } from "@/sketch/tools/shapes/draft";
import { addCircle, addRectangle } from "@/sketch/tools/shapes/shapes";
import {
  addExtrude,
  addSketch,
  changeSketch,
  extrudePart,
  itemIds,
  newId,
  toSize,
} from "@/state/edits";
import { nextName } from "@/state/file";

import type { Draft, Kind, Sizes, Spot } from "./state";

/* What the choices in the panel come to, and what the file would be with them. */

export const PICK_START = "Click a plane or a flat face.";
export const LOST = "That is gone. Click another plane or face.";

/** The sizes that each has, in the order of the panel. */
export const SIZES: Record<Kind, (keyof Sizes)[]> = {
  box: ["width", "depth", "height"],
  cylinder: ["diameter", "height"],
};

/** Where a plane or a face is, unless it is gone. */
export const planeOn = ({ on, home }: Pick<Spot, "on" | "home">): Plane | undefined =>
  ORIGIN_PLANES[on] ??
  drawnPlanes().find((each) => each.on === on)?.plane ??
  placeOn({ on, part: home })?.place.plane;

/** What is wrong with each field, or nothing. */
export const problemsIn = (draft: Draft): Partial<Record<keyof Sizes, string>> =>
  Object.fromEntries(SIZES[draft.kind].map((name) => [name, lengthProblem(draft[name])]));

/** What still has to be chosen, or nothing when that is all of it. */
export function whyNotReady(draft: Draft) {
  if (!draft.spot) return PICK_START;
  if (!planeOn(draft.spot)) return LOST;
  return Object.values(problemsIn(draft)).find(Boolean);
}

/** A size as a number, or about what it will be. The engine works out the real one. */
export const about = (typed: string, otherwise = 10) => {
  const size = valueOf(typed);
  return size !== undefined && size > 0 ? size : otherwise;
};

/** Holds a point where it is, measured from the origin. As `_place` in `api.py` does it. */
function pinned(
  sketch: Sketch,
  point: string,
  [x, y]: Position,
  newItem: (prefix: string) => string,
) {
  const { constraints, dimensions } = sketch;
  if (!x && !y)
    constraints.push({ id: newItem("c"), kind: "coincident", items: [point, "origin"] });
  else
    for (const [kind, across, value] of [
      ["horizontal", "vertical", x],
      ["vertical", "horizontal", y],
    ] as const) {
      const items: [string, string] = ["origin", point];
      // Nothing can be 0 apart, but it can be level.
      if (value) dimensions.push({ id: newItem("d"), kind, items, value: Math.abs(value) });
      else constraints.push({ id: newItem("c"), kind: across, items });
    }
  return sketch;
}

/**
 * The outline, with a dimension for each size, and its middle held where it was clicked. The middle of
 * a rectangle is on a construction line between two corners, so it grows the same way on all sides.
 */
function drawnIn(
  empty: Sketch,
  draft: Draft,
  [x, y]: Position,
  newItem: (prefix: string) => string,
) {
  const drawing = new Drawing({ ...empty, dimensions: [] }, newItem);
  const { sketch } = drawing;
  if (draft.kind === "cylinder") {
    const radius = about(draft.diameter) / 2;
    addCircle(drawing, [{ at: [x, y] }, { at: [x + radius, y] }]);
    const [circle] = sketch.shapes;
    if (circle?.kind !== "circle") return empty;
    const value = toSize(draft.diameter);
    sketch.dimensions.push({ id: newItem("d"), kind: "diameter", items: [circle.id], value });
    return pinned(sketch, circle.center, [x, y], newItem);
  }
  const [across, up] = [about(draft.width) / 2, about(draft.depth) / 2];
  addRectangle(drawing, [{ at: [x - across, y - up] }, { at: [x + across, y + up] }]);
  const [bottom, right] = sketch.shapes;
  const [corner, , opposite] = sketch.points;
  if (!bottom || !right || !corner || !opposite) return empty;
  const id = newItem("l");
  sketch.shapes.push({ id, kind: "line", start: corner.id, end: opposite.id, construction: true });
  const middle = drawing.point({ at: [x, y] });
  drawing.tie("midpoint", middle, id);
  for (const [line, typed] of [
    [bottom, draft.width],
    [right, draft.depth],
  ] as const) {
    const value = toSize(typed);
    sketch.dimensions.push({ id: newItem("d"), kind: "distance", items: [line.id], value });
  }
  return pinned(sketch, middle, [x, y], newItem);
}

/** What the file would be with this, and its new steps. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  const { spot, operation, reverse } = draft;
  if (!spot || whyNotReady(draft)) return undefined;
  const { on, home } = spot;
  const made = new Set(madeBefore(document).map(({ id }) => id));
  // As with Extrude, a new part goes in the empty one that its plane is in.
  const part = operation !== "new" ? draft.part : home && !made.has(home) ? home : "";
  if (part === undefined) return undefined;
  const sketchName = nextName(document, "Sketch");
  const sketch = newId(file, "step", sketchName);
  const added = addSketch(file, document.id, { name: sketchName, on, part: home });
  const at: Position = [tidy(spot.at[0]), tidy(spot.at[1])];
  const drawn = changeSketch(added, sketch, (empty) =>
    drawnIn(empty, draft, at, itemIds(added, empty)),
  );
  const push = {
    name: nextName(document, "Extrude"),
    sketch,
    extent: { kind: "distance" as const, distance: toSize(draft.height) },
    reverse,
  };
  const next = part
    ? addExtrude(drawn, document.id, { ...push, part, operation })
    : extrudePart(drawn, document.id, { ...push, partName: nextName(document, "Part") });
  const step = next.documents.find(({ id }) => id === document.id)?.steps.at(-1)?.id;
  return step ? { file: next, sketch, step } : undefined;
}
