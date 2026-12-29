import type { EcadDocument, EcadFile, PlanePlace, Position, Sketch } from "@/format";
import { withProjected } from "@/sketch/projecting";
import { tidy } from "@/sketch/snap";
import { Draft as Drawing } from "@/sketch/tools/shapes/draft";
import { addSketch, changeSketch, itemIds, newId } from "@/state/edits";
import { nextName } from "@/state/file";

import type { Guide } from "./pipe";

/*
 * The construction line that a pipe along a curve starts by. Only something straight can say where a
 * plane goes, so this is what makes the pipe follow the curve. Only the way that a handle
 * goes can't be followed: the line has a copy of its numbers. It goes in the sketch of the curve. For
 * an edge it goes in a sketch of its own, with that edge projected into it.
 */

export type NewItem = (prefix: string) => string;

/** Holds a point where it is, measured from the origin or another point. As `_place` in `api.py`. */
export function pinned(
  sketch: Sketch,
  point: string,
  [x, y]: Position,
  newItem: NewItem,
  from = "origin",
) {
  const { constraints, dimensions } = sketch;
  if (!x && !y) constraints.push({ id: newItem("c"), kind: "coincident", items: [point, from] });
  else
    for (const [kind, across, value] of [
      ["horizontal", "vertical", x],
      ["vertical", "horizontal", y],
    ] as const) {
      const items: [string, string] = [from, point];
      // Nothing can be 0 apart, but it can be level.
      if (value) dimensions.push({ id: newItem("d"), kind, items, value: Math.abs(value) });
      else constraints.push({ id: newItem("c"), kind: across, items });
    }
  return sketch;
}

/** The sketch with everything new in it as construction lines, and the plane that goes by them. */
function drawnBy(guide: Guide, sketch: Sketch, id: string, newItem: NewItem) {
  const { side, from, to } = guide;
  const drawing = new Drawing({ ...sketch, dimensions: [...sketch.dimensions] }, newItem);
  const shape = sketch.shapes.find((each) => each.id === id);
  if (!shape || shape.kind === "line") return undefined;
  const start =
    shape.kind === "circle" ? drawing.point({ at: from }) : shape[side === "end" ? "end" : "start"];
  let end: string;
  if (shape.kind === "circle" || shape.kind === "arc") end = shape.center;
  else end = shape.kind === "conic" ? shape.corner : drawing.point({ at: to });
  const line = drawing.line(start, end);
  const next = drawing.sketch;
  next.shapes = next.shapes.map((each) =>
    each.id === line ? { ...each, construction: true } : each,
  );
  if (shape.kind === "circle") {
    drawing.tie("coincident", start, id);
    drawing.level("horizontal", line);
  }
  // Nothing in a sketch can be tied to the handle of a curve, but its numbers can be used again.
  if (shape.kind === "curve") {
    const way: Position = [tidy(to[0] - from[0]), tidy(to[1] - from[1])];
    pinned(next, end, way, newItem, start);
  }
  const on = `${sketch.id}/${line}`;
  const isRound = shape.kind === "circle" || shape.kind === "arc";
  const place: PlanePlace = isRound
    ? { kind: "lean", on, toward_y: 90 }
    : { kind: "square", on, through: { kind: "point", on: `${sketch.id}/${start}` } };
  return { sketch: next, place };
}

/** The file with the line in it, and where the plane goes then. */
export function withGuide(
  file: EcadFile,
  document: EcadDocument,
  guide: Guide,
): { file: EcadFile; place?: PlanePlace } {
  const { on, edge } = guide;
  const name = nextName(document, "Sketch");
  const [id = "", shape = ""] = edge ? [newId(file, "step", name)] : on.split("/");
  const added = edge
    ? addSketch(file, document.id, { name, on: edge.face, part: edge.part })
    : file;
  let place: PlanePlace | undefined;
  const next = changeSketch(added, id, (sketch) => {
    const having = edge && withProjected(added, sketch, on, edge.seen);
    const base = having
      ? {
          ...having.sketch,
          shapes: having.sketch.shapes.map((each) => ({ ...each, construction: true })),
        }
      : sketch;
    const drawn = drawnBy(guide, base, having?.id ?? shape, itemIds(added, base));
    place = drawn?.place;
    return drawn?.sketch ?? sketch;
  });
  return { file: next, place };
}
