import { useMemo } from "react";

import type { EcadDocument } from "@/format";
import { fits } from "@/model/fits";
import { describe, stepsIn } from "@/model/names";
import { shownParts } from "@/model/open";
import { isOnlyCounted, type Picked } from "@/model/selection";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { placeOf, solvedIn } from "@/sketch/built";
import { ORIGIN_PLANES, type Plane, planeOf } from "@/sketch/plane";
import { currentDocument, sketchIn, useCurrentDocument } from "@/state/file";

import { edgePlane, endsOf, linePlane } from "./lean";
import type { Base } from "./state";

/* What a plane can be measured from, and where that is. */

/** A plane that a step made. */
export interface MadePlane {
  /** What the file calls it, such as pin-plane/plane. */
  on: string;
  id: string;
  name: string;
  part?: string;
  plane: Plane;
}

/** Every plane in the document that the engine could place. */
export function madePlanes(
  document: EcadDocument | undefined = currentDocument(),
  solids: Solids | null = useServer.getState().solids,
): MadePlane[] {
  const places = new Map(solids?.planes?.map(({ id, plane }) => [id, plane]));
  return (document?.steps ?? []).flatMap((step) => {
    const plane = step.kind === "plane" ? places.get(step.id) : undefined;
    if (!plane) return [];
    const { id, name, part } = step;
    return [{ on: `${id}/plane`, id, name, part, plane: planeOf(plane) }];
  });
}

export function useMadePlanes() {
  const document = useCurrentDocument();
  const solids = useServer((state) => state.solids);
  return useMemo(() => madePlanes(document, solids), [document, solids]);
}

/** The line of a sketch in a name such as row/l1. */
function lineIn(on: string, document = currentDocument()) {
  const [id, item] = on.split("/");
  const sketch = sketchIn(document, id);
  const line = sketch?.shapes.find((shape) => shape.id === item);
  return sketch && line?.kind === "line" ? { sketch, line } : undefined;
}

/** Where a line such as row/l1 is: the plane of its sketch, and its ends in there. */
export function lineAt(on: string) {
  const found = lineIn(on);
  const place = found && placeOf(found.sketch);
  if (!place) return undefined;
  const { points } = solvedIn(found.sketch);
  const [start, end] = [points.get(found.line.start), points.get(found.line.end)];
  return start && end ? { plane: place.plane, start, end } : undefined;
}

/** The only thing that a name fits, with its place in the list. */
function only<Thing extends { names: string[] }>(
  name: string,
  things: Thing[],
  { faces }: Solid,
  sides: (thing: Thing) => { faces?: number[]; beside: number[] },
) {
  const found = things.flatMap((thing, index) =>
    fits(name, { names: thing.names, ...sides(thing) }, faces) ? [index] : [],
  );
  return found.length === 1 ? found[0] : undefined;
}

const faceCalled = (name: string, solid: Solid) => only(name, solid.faces, solid, (face) => face);

/** Where something is that a plane can be measured from, unless it is gone or not built yet. */
export function frameOf({ on, face }: Base): Plane | undefined {
  if (ORIGIN_PLANES[on]) return ORIGIN_PLANES[on];
  const made = madePlanes().find((each) => each.on === on);
  if (made) return made.plane;
  const line = lineAt(on);
  if (line) return linePlane(line.plane, line.start, line.end);
  for (const { solid } of shownParts()) {
    const side = faceCalled(face ?? on, solid);
    if (side === undefined) continue;
    if (!face) {
      const { plane } = solid.faces[side]!;
      if (plane) return planeOf(plane);
      continue;
    }
    const edge = only(on, solid.edges, solid, (each) => each);
    const plane = edge === undefined ? undefined : edgePlane(solid, edge, side);
    if (plane) return plane;
  }
  return undefined;
}

/** The flat faces beside an edge that have a name of their own. */
function flatSides(solid: Solid, edge: Solid["edges"][number]) {
  return edge.faces
    .map((index) => solid.faces[index])
    .filter((face) => face?.plane && !isOnlyCounted(face.name))
    .map((face) => face!.name);
}

/** A face or edge that was picked, as something to measure from, or why it can't be. */
export function baseOf({ kind, part, name }: Picked): Base | string {
  if (kind === "step") {
    const made = madePlanes().find(({ id }) => id === name);
    return made ? { on: made.on, part: made.part } : PICK_BASE;
  }
  const solid = shownParts().find((shown) => shown.solid.id === part)?.solid;
  if (kind === "face") {
    const face = solid?.faces.find((each) => each.name === name);
    if (!face) return PICK_BASE;
    if (!face.plane) return "That face is round. Pick a flat one.";
    return isOnlyCounted(name) ? TWINS : { on: name, part };
  }
  const edge = kind === "edge" ? solid?.edges.find((each) => each.name === name) : undefined;
  if (!solid || !edge) return PICK_BASE;
  if (!endsOf(edge)) return "That edge is round. Pick a straight one.";
  if (isOnlyCounted(name)) return TWINS;
  const faces = flatSides(solid, edge);
  if (!faces[0]) return "Neither side of that edge is flat. Pick another.";
  return { on: name, part, face: faces[0], faces };
}

export const PICK_BASE = "Pick what to measure from: a plane, a flat face, a line or an edge.";
const TWINS =
  "Something else looks just like this, so a plane couldn't tell them apart. Pick another.";

/** The faces to choose from for an edge that is in the file already. */
export function sidesOf({ on, face }: Base) {
  if (!face) return undefined;
  for (const { solid } of shownParts()) {
    const edge = only(on, solid.edges, solid, (each) => each);
    const own = faceCalled(face, solid);
    if (edge === undefined || own === undefined) continue;
    // The name in the file still means this one, so it stays as it is.
    return flatSides(solid, solid.edges[edge]!).map((name) =>
      name === solid.faces[own]!.name ? face : name,
    );
  }
  return [face];
}

/** Whether the steps that it names are still there, and the line if it is one. */
export function isInFile({ on, face = "" }: Base, document = currentDocument()) {
  const ids = new Set(document?.steps.map(({ id }) => id));
  if (!stepsIn(`${on} ${face}`).every((id) => ids.has(id ?? ""))) return false;
  const isOnSketch = sketchIn(document, on.split("/")[0]) !== undefined;
  return !isOnSketch || lineIn(on, document) !== undefined;
}

/** Whether something was made by this step or a later one, so that the step can't be based on it. */
export function isAfter({ on, face = "" }: Base, id: string | undefined) {
  const steps = currentDocument()?.steps ?? [];
  const own = steps.findIndex((step) => step.id === id);
  if (own < 0) return false;
  return stepsIn(`${on} ${face}`).some(
    (name) => steps.findIndex((step) => step.id === name) >= own,
  );
}

/** What to call it, such as "Top of Base" or "Line of Row". */
export function nameOf({ on, face, part = "" }: Base, document: EcadDocument | undefined) {
  if (ORIGIN_PLANES[on]) return `${on} plane`;
  const found = lineIn(on, document);
  if (found) return `${found.line.name ?? "Line"} of ${found.sketch.name}`;
  return describe({ kind: face ? "edge" : "face", part, name: on }, document);
}
