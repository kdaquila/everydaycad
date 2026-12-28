import numbers from "../../../engine/src/everydaycad/screws.json";
import type { Draft, Fit, Kind, Sizes } from "./state";

/* Sizes for screws. `screws.py` reads the same numbers, and says which standards they are from. */

interface Screw extends Record<Fit, number> {
  /** How wide and how deep. Only where the published numbers agree. */
  counterbore?: number[];
  /** How wide, at 90 degrees. */
  countersink: number;
}

const SCREWS: Record<string, Screw> = numbers;

/** The screws that there are sizes for. */
export const screwsFor = (kind: Kind) =>
  Object.keys(SCREWS).filter((name) => kind !== "counterbore" || SCREWS[name]?.counterbore);

/** The sizes for a screw, as ordinary numbers. Nothing if there are none for this kind. */
export function sizesFor({
  kind,
  screw,
  fit,
}: Pick<Draft, "kind" | "screw" | "fit">): Partial<Sizes> | undefined {
  const found = SCREWS[screw];
  if (!found) return undefined;
  const diameter = String(found[fit]);
  if (kind === "plain") return { diameter };
  if (kind === "countersink")
    return { diameter, headWidth: String(found.countersink), angle: "90" };
  const [width, depth] = found.counterbore ?? [];
  return width === undefined || depth === undefined
    ? undefined
    : { diameter, headWidth: String(width), headDepth: String(depth) };
}
