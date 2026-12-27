import { Vector3 } from "three";
import { create } from "zustand";

import { chooseTarget, TOO_LATE } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import { isSame } from "@/isSame";
import { shownParts } from "@/model/open";
import { hover, type Picked } from "@/model/selection";
import { isAfter, nameOf, ORIGIN_AXES, pickOf, pickOrigin, straightAt } from "@/plane/bases";
import { closest, lineUnder, offLine, pixelOf } from "@/plane/pickBase";
import type { Taken } from "@/plane/state";
import { placeOf } from "@/sketch/built";
import { currentDocument, sketchIn } from "@/state/file";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { EDGE_REACH, type Lens, pick } from "@/view/pick";
import { AXIS_SIZE, useView } from "@/view/view";

/* Picking what a revolve turns around, in the 3D view. */

/** What a click would take. Edges and round faces are lit up by `hover` too. */
export const useAimedAxis = create<{ aimed?: Taken }>(() => ({}));

export function aimAt(aimed: Taken | undefined) {
  if (!isSame(aimed, useAimedAxis.getState().aimed)) useAimedAxis.setState({ aimed });
}

// It can also be over, or be picked in the panel, while one is lit up.
useExtrude.subscribe(({ draft }) => {
  if (draft?.kind !== "revolve") aimAt(undefined);
});

/** What the engine takes to be in a plane is closer. This only has to be good enough to look. */
const CLOSE = 1e-3;

/** Whether something straight lies in the plane of the sketch, as far as the view knows. */
export function isInPlane(on: string) {
  const sketch = sketchIn(currentDocument(), useExtrude.getState().draft?.sketch);
  const plane = sketch && placeOf(sketch)?.plane;
  const line = straightAt(on);
  if (!plane || !line) return true;
  const off = line.at.clone().sub(plane.at).dot(plane.out);
  return Math.abs(line.way.dot(plane.out)) < CLOSE && Math.abs(off) < CLOSE;
}

/** The axes of the origin are in the view even when nothing else is. */
function originUnder(lens: Lens, x: number, y: number) {
  if (!useWindow.getState().showOrigin) return undefined;
  const start = pixelOf(new Vector3(), lens);
  const axes = Object.entries(ORIGIN_AXES).map(([on, { way }]) => {
    const end = pixelOf(way.clone().multiplyScalar(AXIS_SIZE), lens);
    return { thing: pickOrigin("axis", on), off: offLine(x, y, start, end) };
  });
  return closest(axes, EDGE_REACH);
}

function under(element: HTMLElement, mouse: { x: number; y: number }): Taken | Picked | null {
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  const own = `${useExtrude.getState().draft?.sketch}/`;
  const drawn =
    // Another sketch can have a line in the very same place.
    lineUnder({ kind: "axis" }, lens, x, y, (on) => on.startsWith(own) && isInPlane(on)) ??
    lineUnder({ kind: "axis" }, lens, x, y, isInPlane) ??
    originUnder(lens, x, y);
  if (drawn) return drawn;
  const { xray, shading } = useView.getState();
  const solids = shownParts().map(({ solid }) => solid);
  return pick(solids, lens, x, y, xray || shading === "wireframe");
}

const NOT_STRAIGHT = "Pick a line, an edge, an axis or something round to turn around.";

/** What it means as an axis, or why it can't be one. */
function axisOf(found: Taken | Picked): Taken | string {
  if ("kind" in found && found.kind === "corner") return NOT_STRAIGHT;
  const taken = "kind" in found ? pickOf("axis", found) : found;
  if (typeof taken === "string") return taken;
  if (taken.as === "flat" || taken.as === "spot") return NOT_STRAIGHT;
  if (isAfter(taken, useExtrude.getState().draft?.id)) return TOO_LATE;
  return isInPlane(taken.on)
    ? taken
    : "That doesn't lie in the plane of the sketch. Pick a line that does.";
}

/** Lights up what a click would take. */
export function aimAxis(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  const found = mouse ? under(element, mouse) : null;
  const taken = found ? axisOf(found) : undefined;
  const isThing = found !== null && "kind" in found;
  const next = typeof taken === "object" ? taken : undefined;
  aimAt(next);
  useWindow.setState({ hovered: next && !isThing ? nameOf(next, currentDocument()) : "" });
  hover(isThing && next ? found : null);
}

export function clickAxis(element: HTMLElement, mouse: { x: number; y: number }) {
  const found = under(element, mouse);
  const taken = found && axisOf(found);
  if (typeof taken === "string") say(taken);
  else if (taken) {
    aimAt(undefined);
    useWindow.setState({ hovered: "" });
    chooseTarget(taken.on);
  }
}
