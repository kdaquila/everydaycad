import { useMemo } from "react";

import type { Position } from "@/format";
import type { AreaShape } from "@/server/messages";
import { type Built, solvedIn, useBuilt } from "@/sketch/built";
import { useEye } from "@/sketch/eye";
import { type Eye, finerAlong } from "@/sketch/fine";
import { type DrawnLine, linesOf } from "@/sketch/lines";
import { sketchIn } from "@/state/file";

import { areaAt, areasOf } from "./areas";

/* The outlines of areas, as smooth as the lines around them. The engine doesn't know what the view shows. */

/** The shapes that an area is named after. */
export const shapesAround = ({ around }: Pick<AreaShape, "around">) =>
  new Set(around.map((name) => name.replace(/^-/, "")));

const known = new WeakMap<AreaShape, { key: string; lines: DrawnLine[]; outlines: Position[][] }>();

/** `lines` are all of the sketch, as a hole has other shapes around it than the area is named after. */
export function outlinesFrom(area: AreaShape, lines: DrawnLine[], eye: Eye | undefined) {
  if (!eye) return area.outlines;
  const last = known.get(area);
  if (last?.key === eye.key && last.lines === lines) return last.outlines;
  const ids = shapesAround(area);
  const own = lines.filter(({ id }) => ids.has(id));
  const found = area.outlines.map((outline, index) =>
    finerAlong(outline, index ? lines : own, eye),
  );
  const isSame = found.every((outline, index) => outline === area.outlines[index]);
  const outlines = isSame ? area.outlines : found;
  known.set(area, { key: eye.key, lines, outlines });
  return outlines;
}

/** The lines of a sketch as they were when the engine found its areas. */
function linesIn(sketch: string | undefined, built: Built) {
  for (const document of (sketch !== undefined && built.file?.documents) || []) {
    const found = sketchIn(document, sketch);
    if (found) return linesOf(found, solvedIn(found, built));
  }
  return [];
}

/** The outlines of an area, for drawing it on the plane that this is in. */
export function useOutlines(area: AreaShape, sketch: string | undefined) {
  const built = useBuilt();
  const eye = useEye();
  return useMemo(() => outlinesFrom(area, linesIn(sketch, built), eye), [area, sketch, built, eye]);
}

/** The area of a sketch at a place, as it looks from there. */
export function areaSeenAt(sketch: string | undefined, spot: Position, eye: Eye | undefined) {
  const lines = linesIn(sketch, useBuilt.getState());
  return areasOf(sketch).find((area) =>
    areaAt([{ ...area, outlines: outlinesFrom(area, lines, eye) }], spot),
  );
}
