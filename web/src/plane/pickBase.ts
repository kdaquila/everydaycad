import type { Vector3 } from "three";

import { keptByArray, useArray } from "@/array/state";
import { keptSketches, useExtrude } from "@/extrude/state";
import { keptForPipe, useQuick } from "@/quick/state";
import type { Position } from "@/format";
import { isSame } from "@/isSame";
import { keptByLoft, useLoft } from "@/loft/state";
import { hover, type Picked, useSelection } from "@/model/selection";
import { shownOrigin } from "@/hiding/eyes";
import { hidingNow, notHidden } from "@/hiding/look";
import { PLANE_NAMES } from "@/model/origin";
import { visibleSolids } from "@/section/shown";
import { useWindow } from "@/state/window";
import { solvedIn } from "@/sketch/built";
import { eyeOn } from "@/sketch/eye";
import { finely } from "@/sketch/fine";
import { linesOf } from "@/sketch/lines";
import { squareAt } from "@/sketch/originPlanes";
import { meet, toSpace } from "@/sketch/plane";
import { isShown } from "@/sketch/shown";
import { baseDocument } from "@/saving/made";
import { useSketch } from "@/sketch/state";
import { homeOf } from "@/state/belonging";
import { currentDocument } from "@/state/file";
import { lensOf, pixelIn } from "@/view/lens";
import { canSee, CORNER_REACH, EDGE_REACH, type Lens, pick, pickFace, rayAt } from "@/view/pick";
import { useView } from "@/view/view";
import { lengthsNow } from "@/units/now";

import {
  frameOf,
  madeAxes,
  madePlanes,
  madePoints,
  nameOf,
  pickInSketch,
  pickMade,
  pickOf,
  pickOrigin,
  shownPlane,
} from "./bases";
import { ends } from "./looks";
import { choose, ownId } from "./mode";
import { type Draft, type Taken, usePlane } from "./state";

/* The mouse in the 3D view, while a plane, axis, point or UCS is being placed. */

/** How far a point is from the piece between two others, in pixels. */
export function offLine(
  x: number,
  y: number,
  a: { x: number; y: number },
  b: { x: number; y: number },
) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const along = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1);
  const part = Math.min(Math.max(along, 0), 1);
  return Math.hypot(a.x + dx * part - x, a.y + dy * part - y);
}

export const pixelOf = (place: Vector3, { camera, width, height }: Lens) => {
  const { x, y } = place.clone().project(camera);
  return { x: ((x + 1) / 2) * width, y: ((1 - y) / 2) * height };
};

/** The closest of these that is within reach. */
export function closest<Thing>(things: { thing: Thing; off: number }[], reach: number) {
  const [first] = things.toSorted((a, b) => a.off - b.off);
  return first && first.off < reach ? first.thing : undefined;
}

/** What has to be known of who is looking for something. */
type Seeker = Pick<Draft, "id" | "kind" | "picks">;

/** The sketches in the view, with where they lie. */
export function shownSketches() {
  const document = baseDocument();
  const { selected } = useSelection.getState();
  const open = useSketch.getState().open?.id;
  const kept =
    keptSketches(useExtrude.getState()) ??
    keptByLoft(useLoft.getState()) ??
    keptByArray(useArray.getState()) ??
    keptForPipe(useQuick.getState());
  const hiding = hidingNow();
  return (document?.steps ?? []).flatMap((step) => {
    const plane =
      step.kind === "sketch" &&
      step.id !== open &&
      isShown(step, document!, selected, kept, hiding, open)
        ? shownPlane(step)
        : undefined;
    return step.kind === "sketch" && plane ? [{ sketch: step, plane }] : [];
  });
}

/** The point under the mouse that isn't the corner of a part. Those are drawn over the parts. */
function dotUnder(
  { id: own, kind, picks }: Seeker,
  lens: Lens,
  x: number,
  y: number,
  hasOrigin: boolean,
) {
  const off = (place: Vector3) => {
    const pixel = pixelOf(place, lens);
    return Math.hypot(pixel.x - x, pixel.y - y);
  };
  const made = notHidden(madePoints())
    .filter(({ id }) => id !== own)
    .map(({ on, part, at }) => ({ thing: pickMade(kind, on, part), off: off(at) }));
  const drawn = shownSketches().flatMap(({ sketch, plane }) =>
    [...solvedIn(sketch).points].flatMap(([id, at]) => {
      const thing = pickInSketch(kind, `${sketch.id}/${id}`, homeOf(sketch, baseDocument()));
      return thing ? [{ thing, off: off(toSpace(plane, at)) }] : [];
    }),
  );
  const origin = pickOrigin(kind, "origin");
  const middle = frameOf({ as: "flat", on: "XY" })!.at;
  // The squares of the origin have a dot over everything. Later it can be behind a part.
  const solids = visibleSolids();
  const isOriginShown =
    hasOrigin &&
    (!picks.some(Boolean) || shownOrigin().includes("origin") || canSee(solids, lens, middle));
  return closest(
    [...made, ...drawn, ...(isOriginShown ? [{ thing: origin, off: off(middle) }] : [])],
    CORNER_REACH,
  );
}

/**
 * The sketch line, circle or axis under the mouse. Those are drawn over the parts too. What doesn't fit
 * is not in the way of what does.
 */
export function lineUnder(
  { id: own, kind }: Pick<Draft, "id" | "kind">,
  lens: Lens,
  x: number,
  y: number,
  fits: (on: string) => boolean = () => true,
) {
  const drawn = shownSketches().flatMap(({ sketch, plane }) =>
    finely(linesOf(sketch), eyeOn(plane)).flatMap(({ id, points }) => {
      const on = `${sketch.id}/${id}`;
      const thing = fits(on) ? pickInSketch(kind, on, homeOf(sketch, baseDocument())) : undefined;
      if (!thing) return [];
      const pixels = points.map((at) => pixelOf(toSpace(plane, at), lens));
      return pixels
        .slice(1)
        .map((pixel, index) => ({ thing, off: offLine(x, y, pixels[index]!, pixel) }));
    }),
  );
  const { distance } = useView.getState().pose;
  const made = notHidden(madeAxes())
    .filter(({ id, on }) => id !== own && fits(on))
    .map(({ on, part, line }) => {
      const [a, b] = ends(line, distance).map((place) => pixelOf(place, lens));
      return { thing: pickMade(kind, on, part), off: offLine(x, y, a!, b!) };
    });
  return closest([...drawn, ...made], EDGE_REACH);
}

/** What is under the mouse: something to pick, or part of a solid. The origin can be left out. */
export function baseUnder(
  draft: Seeker,
  element: HTMLElement,
  mouse: { x: number; y: number },
  hasOrigin = true,
): Taken | Picked | null {
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  const drawn = dotUnder(draft, lens, x, y, hasOrigin) ?? lineUnder(draft, lens, x, y);
  if (drawn) return drawn;
  const { pose, xray, shading } = useView.getState();
  const solids = visibleSolids();
  const thing = pick(solids, lens, x, y, xray || shading === "wireframe");
  if (thing && thing.kind !== "face") return thing;
  const planes = notHidden(madePlanes()).filter(({ id }) => id !== ownId(draft));
  // All of the origin shows until something is picked, and then what someone wants to see of it.
  const ofOrigin = draft.picks.some(Boolean)
    ? shownOrigin().filter((name) => PLANE_NAMES.includes(name))
    : PLANE_NAMES;
  const on = squareAt(pose, rayAt(lens, x, y), planes, hasOrigin ? ofOrigin : []);
  if (!on) return thing;
  const made = planes.find((each) => each.on === on);
  return made ? pickMade(draft.kind, on, made.part) : pickOrigin(draft.kind, on);
}

function under(element: HTMLElement, mouse: { x: number; y: number }) {
  const { draft } = usePlane.getState();
  return draft ? baseUnder(draft, element, mouse) : null;
}

/** Lights up what a click would measure from. */
export function aimBase(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  const { draft, aimed } = usePlane.getState();
  const found = mouse ? under(element, mouse) : null;
  const isThing = found && "kind" in found;
  const taken = draft && isThing ? pickOf(draft.kind, found) : found;
  const next = taken && typeof taken === "object" && "as" in taken ? taken : undefined;
  if (!isSame(aimed, next)) usePlane.setState({ aimed: next });
  useWindow.setState({ hovered: next && !isThing ? nameOf(next, currentDocument()) : "" });
  hover(isThing && next ? found : null);
}

/** A tenth of a millimeter is as well as a mouse can place anything. */
function rounded(size: number) {
  const lengths = lengthsNow();
  return lengths.isInches ? lengths.dragged(size, false) : Math.round(size * 10) / 10 || 0;
}

export function clickBase(element: HTMLElement, mouse: { x: number; y: number }) {
  const { draft } = usePlane.getState();
  const found = under(element, mouse);
  if (!found || !draft) return;
  const taken = "kind" in found ? pickOf(draft.kind, found) : found;
  if (typeof taken === "string") {
    choose(taken);
    return;
  }
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  const frame = taken.as === "flat" ? frameOf(taken) : undefined;
  const at: Position | undefined = frame && meet(frame, rayAt(lens, x, y))?.at;
  // An edge has two sides, and the one the mouse is on is the likely one.
  const solids = visibleSolids();
  const side = taken.faces && pickFace(solids, lens, x, y)?.name;
  choose(
    side && taken.faces?.includes(side) ? { ...taken, face: side } : taken,
    at && [rounded(at[0]), rounded(at[1])],
  );
}
