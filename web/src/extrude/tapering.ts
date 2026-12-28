import { areasOf } from "@/area/areas";
import { isChosen } from "@/area/mode";
import { useAreas } from "@/area/state";
import type { Extrude, Width } from "@/format";
import { toSize } from "@/state/edits";
import { currentDocument, sketchIn } from "@/state/file";

import type { Draft, TypedWidth } from "./state";

/* The widths of an extrude: pieces that are wider or narrower than its outline. */

/** The steepest that a side can lean. `format.py` has the same. */
const STEEPEST = 89;

/** How wide the picked areas are, if all of them are plain circles. They can differ. */
export function roundness() {
  const { picking } = useAreas.getState();
  const sketch = sketchIn(currentDocument(), picking?.sketch);
  const areas = areasOf(picking?.sketch).filter((area) => picking && isChosen(area, picking));
  const isRound = areas.every(({ around, outlines }) => {
    const [name, ...others] = new Set(around.map((each) => each.replace(/^-/, "")));
    const shape = sketch?.shapes.find(({ id }) => id === name);
    return !others.length && outlines.length === 1 && shape?.kind === "circle";
  });
  if (!areas.length || !isRound) return undefined;
  const across = areas.map(({ outlines: [outside = []] }) => {
    const along = outside.map(([x]) => x);
    return Math.max(...along) - Math.min(...along);
  });
  return { widest: Math.max(...across), narrowest: Math.min(...across) };
}

/** How a width can say how wide it is. Circles can do it by their diameter. */
export type By = "out" | "diameter";

export const byOf = ({ diameter }: TypedWidth): By => (diameter === undefined ? "out" : "diameter");

/** What the panel shows for those in the file. */
export const typedWidths = (widths: Extrude["widths"]): TypedWidth[] =>
  (widths ?? []).map(({ id, depth = "", out, diameter, taper = "" }) => ({
    id,
    depth: String(depth),
    taper: String(taper),
    ...(diameter === undefined ? { out: String(out ?? "") } : { diameter: String(diameter) }),
  }));

/** Nothing, or 0, is the same as leaving it out. */
const isNone = (typed: string) => !typed.trim() || toSize(typed) === 0;

function widthFor({ id, depth, out, diameter, taper }: TypedWidth): Width {
  return {
    id,
    ...(depth.trim() && { depth: toSize(depth) }),
    ...(diameter !== undefined
      ? { diameter: toSize(diameter) }
      : out?.trim() && { out: toSize(out) }),
    ...(!isNone(taper) && { taper: toSize(taper) }),
  };
}

/** What the file gets. It leaves out what makes no difference. */
export function shapeFor({ taper, widths }: Draft): Pick<Extrude, "taper" | "widths"> {
  const [first, ...others] = widths.map(widthFor);
  return {
    ...(!isNone(taper) && { taper: toSize(taper) }),
    ...(first && { widths: [first, ...others] }),
  };
}

// What is wrong with what was typed. Formulas are for the engine to check.

const sizeProblem = (typed: string) => {
  const size = toSize(typed);
  return typeof size === "number" && size <= 0 ? "It has to be more than 0." : undefined;
};

export const taperProblem = (typed: string) =>
  Math.abs(Number(typed)) > STEEPEST ? `It can be ${STEEPEST} at most.` : undefined;

export function problemsOf({ depth, diameter, taper }: TypedWidth) {
  return {
    depth: depth.trim()
      ? sizeProblem(depth)
      : isNone(taper)
        ? "Type how deep it is, or give it a taper."
        : undefined,
    diameter:
      diameter === undefined
        ? undefined
        : diameter.trim()
          ? sizeProblem(diameter)
          : "Type a number or a formula.",
    taper: taperProblem(taper),
  };
}

/** The first thing that is wrong. */
export const whyNotWidths = ({ taper, widths }: Draft) =>
  [taperProblem(taper), ...widths.flatMap((width) => Object.values(problemsOf(width)))].find(
    Boolean,
  );

// How deep what is as drawn gets, after the widths.

/** The sizes that this depends on. */
export const sizesOf = ({ distance, widths }: Draft) => [
  distance,
  ...widths.flatMap(({ depth, out = "", diameter = "", taper }) => [depth, out, diameter, taper]),
];

/**
 * What the widths leave of the distance, which is less than 0 if they are too deep. Nothing while
 * nobody knows. `worth` says what a size comes to. The engine works it out in the same way, in
 * `tapering.py`.
 */
export function depthLeft(
  { distance, widths }: Draft,
  worth: (typed: string) => number | undefined,
): number | undefined {
  const across = roundness();
  /** How far out a width starts. What is as drawn comes after the last one. */
  const startOf = (width: TypedWidth | undefined) => {
    if (!width) return 0;
    if (width.diameter === undefined) return width.out?.trim() ? worth(width.out) : 0;
    const wide = worth(width.diameter);
    // For circles that aren't the same size, it isn't the same for all of them.
    if (wide === undefined || !across || across.widest - across.narrowest > 1e-6) return undefined;
    return (wide - across.widest) / 2;
  };
  let left = worth(distance);
  widths.forEach((width, index) => {
    let deep = width.depth.trim() ? worth(width.depth) : undefined;
    if (!width.depth.trim()) {
      // It goes on until its taper gets it to the next one.
      const [start, end] = [startOf(width), startOf(widths[index + 1])];
      const taper = worth(width.taper);
      if (start !== undefined && end !== undefined && taper && Math.abs(taper) <= STEEPEST)
        deep = (start - end) / Math.tan((taper * Math.PI) / 180);
    }
    left = left === undefined || deep === undefined || deep <= 0 ? undefined : left - deep;
  });
  return left;
}
