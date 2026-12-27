import type { EcadDocument } from "@/format";
import { isFromSketch, isMarker } from "@/state/edits";

import type { Picked } from "./selection";

/** The steps that a face, edge or corner is named after: base and hole in `hole/o1 & base/top`. */
export const stepsIn = (name: string) =>
  [...name.matchAll(/([a-z\d]+(?:-[a-z\d]+)*)\//g)].map((match) => match[1]);

/** What to call something, such as "Top of Base plate". */
export function describe({ kind, part, name }: Picked, document: EcadDocument | undefined) {
  const partName = document?.parts.find(({ id }) => id === part)?.name ?? part;
  if (kind === "part") return partName;
  if (kind === "edge") return `Edge of ${partName}`;
  if (kind === "corner") return `Corner of ${partName}`;
  const [stepId, side] = name.replace(/\[.*| \(\d+ of \d+\)$/, "").split("/");
  const step = document?.steps.find(({ id }) => id === stepId);
  if (kind === "step" || isMarker(step)) return step?.name ?? name;
  const made = isFromSketch(step) ? step : undefined;
  const isCut = made?.operation === "cut";
  const ends: Record<string, string> =
    made?.kind === "revolve" ? { start: "Start", end: "End" } : {};
  const where = ends[side ?? ""]
    ? ends[side ?? ""]
    : side?.startsWith("top")
      ? "Top"
      : side?.startsWith("bottom")
        ? isCut
          ? "Floor"
          : "Bottom"
        : isCut
          ? "Wall"
          : "Side";
  const sketch = document?.steps.find(({ id }) => id === made?.sketch);
  const line = sketch?.kind === "sketch" ? sketch.shapes.find(({ id }) => id === side) : undefined;
  if (line?.name) return `${line.name} of ${step?.name ?? partName}`;
  return `${where} of ${step?.name ?? partName}`;
}
