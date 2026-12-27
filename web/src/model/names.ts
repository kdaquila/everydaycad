import type { EcadDocument } from "@/format";
import { isMarker } from "@/state/edits";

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
  const round = document?.steps.find(({ id }) => id === name.split("/")[0]);
  if (kind === "face" && (round?.kind === "fillet" || round?.kind === "chamfer"))
    return `Face of ${round.name}`;
  const [stepId, side] = name.replace(/\[.*| \(\d+ of \d+\)$/, "").split("/");
  const step = document?.steps.find(({ id }) => id === stepId);
  if (kind === "step" || isMarker(step)) return step?.name ?? name;
  const isCut = step?.kind === "extrude" && step.operation === "cut";
  const where = side?.startsWith("top")
    ? "Top"
    : side?.startsWith("bottom")
      ? isCut
        ? "Floor"
        : "Bottom"
      : isCut
        ? "Wall"
        : "Side";
  const sketch = document?.steps.find(({ id }) => step?.kind === "extrude" && id === step.sketch);
  const line = sketch?.kind === "sketch" ? sketch.shapes.find(({ id }) => id === side) : undefined;
  if (line?.name) return `${line.name} of ${step?.name ?? partName}`;
  return `${where} of ${step?.name ?? partName}`;
}

/** What to call an edge, such as "Top of Base" for one around the top, or "Corner of Base". */
export function describeEdge(name: string, document: EcadDocument | undefined) {
  const base = name.replace(/\[near .+\]$/, "");
  const nameOf = (id: string | undefined) =>
    document?.steps.find((step) => step.id === id)?.name ?? id ?? name;
  const sides = base.split(" & ");
  const [first, second] = sides.map((side) => side.split("/")[0]);
  if (second === undefined) return `Corner of ${nameOf(first)}`;
  if (first !== second) return `Between ${nameOf(first)} and ${nameOf(second)}`;
  const end = sides.map((side) => /\/(top|bottom)$/.exec(side)?.[1]).find(Boolean);
  const place = end === "top" ? "Top" : end === "bottom" ? "Bottom" : "Edge";
  return `${place} of ${nameOf(first)}`;
}
