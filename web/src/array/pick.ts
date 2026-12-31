import type { Vector3 } from "three";
import { Vector3 as Place } from "three";
import { create } from "zustand";

import type { EcadDocument } from "@/format";
import { isSame } from "@/isSame";
import { usePreview } from "@/model/preview";
import { hover, type Picked } from "@/model/selection";
import { placingOf, pointIn } from "@/move/placing";
import { isAfter, nameOf, pickOf, shownPlane } from "@/plane/bases";
import { closest, lineUnder, pixelOf, shownSketches } from "@/plane/pickBase";
import type { Taken } from "@/plane/state";
import { originUnder } from "@/revolve/pickAxis";
import { openedUp, visibleSolids } from "@/section/shown";
import { solvedIn } from "@/sketch/built";
import { toSpace } from "@/sketch/plane";
import { baseDocument } from "@/saving/made";
import { sketchIn } from "@/state/file";
import { type CopyNumber, isArrayCopy, loosePoints, toCopyNumber } from "@/state/repeating";
import { say, useWindow } from "@/state/window";
import { aimPath, clickPath } from "@/sweep/pickPath";
import { lensOf, pixelIn } from "@/view/lens";
import { CORNER_REACH, type Lens, pick, pickFace } from "@/view/pick";
import { useView } from "@/view/view";

import { solidsToPick, useLook } from "./look";
import { chooseAxis, choosePoint, chooseWhat, toggleCopy } from "./mode";
import { useArray } from "./state";

/*
 * The mouse in the 3D view, while something is repeated. Originals, axes and lines are picked from what
 * there is without the array, and copies from the preview.
 */

type Mouse = { x: number; y: number };

export interface Aimed {
  axis?: Taken;
  /** A point of a sketch, such as spots/p2. */
  point?: string;
  copy?: CopyNumber;
}

/** What a click would take. */
export const useAimed = create<{ aimed: Aimed }>(() => ({ aimed: {} }));

export function aimAt(aimed: Aimed) {
  if (!isSame(aimed, useAimed.getState().aimed)) useAimed.setState({ aimed });
}
useArray.subscribe(({ draft }) => {
  if (!draft) aimAt({});
});

// Copies

/** More dots than this only hide what there is to see. */
const MOST_DOTS = 200;

/** Where each copy is, and whether it is left out. */
export function copiesNow() {
  const { draft } = useArray.getState();
  const step = useLook.getState().wanted?.step;
  const found = usePreview.getState().preview?.solids.arrays?.find(({ id }) => id === step);
  if (!draft || !found) return [];
  const all = found.copies.map(({ id, place }) => {
    const copy = toCopyNumber(id);
    const at = pointIn(placingOf(place), new Place(...found.middle));
    return { copy, at, isSkipped: draft.skip.includes(copy) };
  });
  return all.length > MOST_DOTS ? all.filter(({ isSkipped }) => isSkipped) : all;
}

const offBy = (at: Vector3, lens: Lens, x: number, y: number) => {
  const pixel = pixelOf(at, lens);
  return Math.hypot(pixel.x - x, pixel.y - y);
};

/** The copy of this array that a face of the preview is on. */
export function copyOf(
  thing: Picked | null,
  step: string | undefined,
  document: EcadDocument | undefined,
): CopyNumber | undefined {
  if (!thing || step === undefined) return undefined;
  const own = document?.steps.filter(isArrayCopy).find(({ part }) => part === thing.part);
  if (own?.array === step) return own.number;
  // What a fillet put on a copy says so further in.
  const on = new RegExp(`(?:^|[(+& ])${step}/([0-9]+|[a-z]+[0-9]+)\\(`).exec(thing.name);
  return on ? toCopyNumber(on[1]!) : undefined;
}

function copyUnder(lens: Lens, x: number, y: number) {
  const dots = copiesNow().map(({ copy, at }) => ({ thing: copy, off: offBy(at, lens, x, y) }));
  const dot = closest(dots, CORNER_REACH);
  if (dot !== undefined) return dot;
  const { preview } = usePreview.getState();
  const home = preview?.file.documents.find(({ id }) => id === baseDocument()?.id);
  return copyOf(pickFace(visibleSolids(), lens, x, y), preview?.step, home);
}

// Points of a sketch

/** Every point that a copy can go to, in the sketches in the view, or only in this one. */
export const spotsIn = (only?: string) =>
  shownSketches().flatMap(({ sketch }) => {
    const plane = shownPlane(sketch);
    if (!plane || (only !== undefined && sketch.id !== only)) return [];
    const { points } = solvedIn(sketch);
    return loosePoints(sketch).flatMap((id) => {
      const at = points.get(id);
      return at ? [{ on: `${sketch.id}/${id}`, at: toSpace(plane, at) }] : [];
    });
  });

const pointUnder = (lens: Lens, x: number, y: number) =>
  closest(
    spotsIn().map(({ on, at }) => ({ thing: on, off: offBy(at, lens, x, y) })),
    CORNER_REACH,
  );

// Axes

const NOT_STRAIGHT = {
  line: "Pick a line, an edge, an axis or something round to go along.",
  other: "Pick a line, an edge, an axis or something round to go around.",
};

function axisUnder(lens: Lens, x: number, y: number): Taken | Picked | null {
  const id = useArray.getState().draft?.id;
  const drawn = lineUnder({ id, kind: "axis" }, lens, x, y, (on) => !isAfter({ on }, id));
  if (drawn) return drawn;
  const { xray, shading } = useView.getState();
  const thing = pick(openedUp(solidsToPick()), lens, x, y, xray || shading === "wireframe", false);
  // An axis of the origin is often right inside something round, and hidden by it.
  const isGood = thing !== null && typeof axisOf(thing) === "object";
  return isGood ? thing : (originUnder(lens, x, y) ?? thing);
}

/** What it means as an axis, or why it can't be one. */
export function axisOf(found: Taken | Picked): Taken | string {
  const taken = "kind" in found ? pickOf("axis", found) : found;
  if (typeof taken === "string") return taken;
  const why = NOT_STRAIGHT[useArray.getState().draft?.kind === "line" ? "line" : "other"];
  return taken.as === "flat" || taken.as === "spot" ? why : taken;
}

// The mouse

const tell = (hovered: string) => {
  if (useWindow.getState().hovered !== hovered) useWindow.setState({ hovered });
};

export function aimArray(element: HTMLElement, mouse: Mouse | undefined) {
  const { draft } = useArray.getState();
  if (!draft) return;
  const { picking } = draft;
  if (picking === "path") {
    aimAt({});
    aimPath(element, mouse);
    return;
  }
  if (!mouse) {
    aimAt({});
    tell("");
    hover(null);
    return;
  }
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  if (picking === "axis") {
    const found = axisUnder(lens, x, y);
    const taken = found ? axisOf(found) : undefined;
    const axis = typeof taken === "object" ? taken : undefined;
    const isThing = found !== null && "kind" in found;
    aimAt(axis ? { axis } : {});
    tell(axis && !isThing ? nameOf(axis, baseDocument()) : "");
    hover(isThing && axis ? found : null);
    return;
  }
  if (picking === "point") {
    const point = pointUnder(lens, x, y);
    aimAt(point === undefined ? {} : { point });
    const sketch = sketchIn(baseDocument(), point?.split("/")[0]);
    tell(sketch ? `Point in ${sketch.name}` : "");
    hover(null);
    return;
  }
  const copy = copyUnder(lens, x, y);
  aimAt(copy === undefined ? {} : { copy });
  if (copy !== undefined) {
    const isSkipped = draft.skip.includes(copy);
    tell(`Copy ${copy}. Click to ${isSkipped ? "bring it back" : "skip it"}.`);
    hover(null);
    return;
  }
  tell("");
  const face = picking === "what" ? pickFace(openedUp(solidsToPick()), lens, x, y) : null;
  hover(face && draft.of === "parts" ? { kind: "part", part: face.part, name: "" } : face);
}

export function clickArray(element: HTMLElement, mouse: Mouse) {
  const { draft } = useArray.getState();
  if (!draft) return;
  const { picking } = draft;
  if (picking === "path") {
    clickPath(element, mouse);
    return;
  }
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  aimAt({});
  tell("");
  hover(null);
  if (picking === "axis") {
    const found = axisUnder(lens, x, y);
    const taken = found && axisOf(found);
    if (typeof taken === "string") say(taken);
    else if (taken) chooseAxis(taken.on);
  } else if (picking === "point") {
    const [sketch, first] = pointUnder(lens, x, y)?.split("/") ?? [];
    if (sketch !== undefined && first !== undefined) choosePoint(sketch, first);
    else say("Click a point of a sketch that no line or circle is drawn with.");
  } else {
    const copy = copyUnder(lens, x, y);
    if (copy !== undefined) toggleCopy(copy);
    else if (picking === "what") chooseWhat(pickFace(openedUp(solidsToPick()), lens, x, y));
  }
}
