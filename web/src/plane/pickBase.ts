import { shownParts } from "@/model/open";
import { hover, type Picked, useSelection } from "@/model/selection";
import { placeOf } from "@/sketch/built";
import { linesOf } from "@/sketch/lines";
import { squareAt } from "@/sketch/originPlanes";
import { toPixel } from "@/sketch/plane";
import { isShown } from "@/sketch/shown";
import { currentDocument } from "@/state/file";
import { useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { EDGE_REACH, type Lens, pick, pickFace, rayAt } from "@/view/pick";
import { useView } from "@/view/view";

import { baseOf, madePlanes, nameOf } from "./bases";
import { chooseBase } from "./mode";
import { type Base, usePlane } from "./state";

/* The mouse in the 3D view, while a plane is being placed. */

/** How far a point is from the piece between two others, in pixels. */
function off(x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const along = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1);
  const part = Math.min(Math.max(along, 0), 1);
  return Math.hypot(a.x + dx * part - x, a.y + dy * part - y);
}

/** The straight sketch line under the mouse. Those are drawn over the parts. */
function lineUnder(lens: Lens, x: number, y: number): Base | undefined {
  const document = currentDocument();
  const { selected } = useSelection.getState();
  const found = (document?.steps ?? []).flatMap((step) => {
    const place =
      step.kind === "sketch" && isShown(step, document!, selected) ? placeOf(step) : undefined;
    if (step.kind !== "sketch" || !place) return [];
    const straight = new Set(step.shapes.flatMap(({ id, kind }) => (kind === "line" ? [id] : [])));
    return linesOf(step).flatMap(({ id, points: [start, end] }) => {
      if (!straight.has(id) || !start || !end) return [];
      const [a, b] = [toPixel(place.plane, start, lens), toPixel(place.plane, end, lens)];
      return [{ base: { on: `${step.id}/${id}`, part: step.part }, off: off(x, y, a, b) }];
    });
  });
  const [closest] = found.toSorted((a, b) => a.off - b.off);
  return closest && closest.off < EDGE_REACH ? closest.base : undefined;
}

/** What is under the mouse: something flat or straight by its name, or part of a solid. */
function under(element: HTMLElement, mouse: { x: number; y: number }): Base | Picked | null {
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  const line = lineUnder(lens, x, y);
  if (line) return line;
  const { pose, xray, shading } = useView.getState();
  const solids = shownParts().map(({ solid }) => solid);
  const seeThrough = xray || shading === "wireframe";
  const thing = pick(solids, lens, x, y, seeThrough, false);
  if (thing?.kind === "edge") return thing;
  const { draft } = usePlane.getState();
  const planes = madePlanes().filter(({ id }) => id !== draft?.id);
  const on = squareAt(pose, rayAt(lens, x, y), planes, !draft?.base);
  return on ? { on, part: planes.find((each) => each.on === on)?.part } : thing;
}

/** Lights up what a click would measure from. */
export function aimBase(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  const found = mouse ? under(element, mouse) : null;
  const isThing = found && "kind" in found;
  const aimed = found && !isThing ? found : undefined;
  // Without a mouse here, the keyboard may be on a button in the panel.
  if (usePlane.getState().aimed !== aimed?.on) usePlane.setState({ aimed: aimed?.on });
  useWindow.setState({ hovered: aimed ? nameOf(aimed, currentDocument()) : "" });
  hover(isThing && typeof baseOf(found) === "object" ? found : null);
}

export function clickBase(element: HTMLElement, mouse: { x: number; y: number }) {
  const found = under(element, mouse);
  if (!found) return;
  const base = "kind" in found ? baseOf(found) : found;
  if (typeof base === "string" || !base.faces) {
    chooseBase(base);
    return;
  }
  // An edge has two sides, and the one the mouse is on is the likely one.
  const { x, y } = pixelIn(element, mouse);
  const solids = shownParts().map(({ solid }) => solid);
  const side = pickFace(solids, lensOf(element), x, y)?.name;
  chooseBase(side && base.faces.includes(side) ? { ...base, face: side } : base);
}
