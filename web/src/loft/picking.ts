import { notHidden } from "@/hiding/look";
import { Vector3 } from "three";
import { create } from "zustand";

import { areaSeenAt } from "@/area/drawn";
import type { OutlinePlace, OutlineSection, Position } from "@/format";
import { hover } from "@/model/selection";
import { isAfter, nameOf, pickOf } from "@/plane/bases";
import { baseUnder, closest, offLine, pixelOf } from "@/plane/pickBase";
import { spotIn } from "@/plane/reading";
import type { AreaShape } from "@/server/messages";
import { solvedIn, useBuilt } from "@/sketch/built";
import { eyeOn } from "@/sketch/eye";
import { finely } from "@/sketch/fine";
import { type DrawnLine, linesOf } from "@/sketch/lines";
import { meet, planeOf, toSpace } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { outlinesOf } from "@/state/edits";
import { baseDocument } from "@/saving/made";
import { sketchIn } from "@/state/file";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { CORNER_REACH, EDGE_REACH, type Lens, rayAt } from "@/view/pick";

import { areasIn, nameOfPlace, PICK_POINT } from "./choices";
import { meetingIn } from "./look";
import { chooseArea, choosePlace, choosePoint, whyNotPoint } from "./mode";
import { type Draft, useLoft } from "./state";

/* The mouse in the 3D view, while a loft is made or changed. */

export interface Spot {
  place: OutlinePlace;
  at: [number, number, number];
}
interface Aimed {
  /** The area that a click would take, or take out. */
  area?: { sketch: string; area: AreaShape };
  /** The place on an outline that a click would take. */
  spot?: Spot;
  /** The match that the mouse is on in the panel. */
  match?: string;
}

export const useAimed = create<Aimed>(() => ({}));

const aimAt = (aimed: Aimed, name = "") => {
  useAimed.setState(aimed, true);
  useWindow.setState({ hovered: name });
};

useLoft.subscribe(({ draft }, was) => {
  if (draft?.active !== was.draft?.active) useAimed.setState({}, true);
});

export const showMatch = (match: string | undefined) => useAimed.setState({ match });

type Mouse = { x: number; y: number; ctrlKey?: boolean };

/** The area under the mouse, of any sketch that this can go through. */
function areaUnder(draft: Draft, element: HTMLElement, mouse: Mouse) {
  const { x, y } = pixelIn(element, mouse);
  const ray = rayAt(lensOf(element), x, y);
  const { sketches } = useBuilt.getState();
  const found = notHidden(baseDocument()?.steps ?? []).flatMap((step) => {
    const shape = step.kind === "sketch" ? sketches.get(step.id) : undefined;
    if (!shape || isAfter({ on: `${step.id}/` }, draft.id)) return [];
    const plane = planeOf(shape.plane);
    const spot = meet(plane, ray);
    const area = spot && areaSeenAt(step.id, spot.at, eyeOn(plane));
    return area && !area.problem ? [{ sketch: step.id, area, distance: spot.distance }] : [];
  });
  // The sketches are all drawn over the parts, so the closest one is the one to take. Of those in one
  // plane it is the smallest, as the others can be clicked beside that.
  const least = Math.min(...found.map(({ distance }) => distance));
  return found
    .filter(({ distance }) => distance - least < 1e-6 * least)
    .toSorted((a, b) => a.area.size - b.area.size)[0];
}

// Places on outlines

/** The lines around an outline, and where they are. */
function drawnAround(section: OutlineSection) {
  const sketch = sketchIn(baseDocument(), section.sketch);
  const shape = useBuilt.getState().sketches.get(section.sketch);
  if (!sketch || !shape) return undefined;
  const ids = new Set(
    areasIn(section).flatMap(({ around }) => around.map((name) => name.replace(/^-/, ""))),
  );
  const plane = planeOf(shape.plane);
  return {
    sketch,
    plane,
    shapes: sketch.shapes.filter(({ id }) => ids.has(id)),
    lines: finely(linesOf(sketch), eyeOn(plane)).filter(({ id }) => ids.has(id)),
  };
}

const spotOf = (place: OutlinePlace, at: Vector3): Spot => ({ place, at: [at.x, at.y, at.z] });

/** The ends of the lines around an outline. */
function cornersOf(section: OutlineSection): { spot: Spot; at: Vector3 }[] {
  const drawn = drawnAround(section);
  if (!drawn) return [];
  const { points } = solvedIn(drawn.sketch);
  const ids = new Set(
    drawn.shapes.flatMap((each) => ("start" in each ? [each.start, each.end] : [])),
  );
  return [...ids].flatMap((item) => {
    const spot = points.get(item);
    const at = spot && toSpace(drawn.plane, spot);
    return at ? [{ spot: spotOf({ section: section.id, item }, at), at }] : [];
  });
}

/** Where a place on one of the outlines is, also if nothing meets it yet. */
export function spotAt(place: OutlinePlace): Spot | undefined {
  const { draft } = useLoft.getState();
  const section = draft && outlinesOf(draft).find(({ id }) => id === place.section);
  if (!section) return undefined;
  if (place.along === undefined)
    return cornersOf(section).find(({ spot }) => spot.place.item === place.item)?.spot;
  const drawn = drawnAround(section);
  const line = drawn?.lines.find(({ id }) => id === place.item);
  return line && spotOf(place, toSpace(drawn!.plane, placeAlong(line, place.along)));
}

/** A fortieth, so that it can be halfway, at a quarter, and at the corners of a square. */
const STEPS = 40;

const sum = (some: number[]) => some.reduce((a, b) => a + b, 0);

/** Where on a line a click is, as a part of its length, and that place. */
export function alongAt({ points }: Pick<DrawnLine, "points">, index: number, part: number) {
  const lengths = points
    .slice(1)
    .map(([x, y], at) => Math.hypot(x - points[at]![0], y - points[at]![1]));
  return (sum(lengths.slice(0, index)) + part * (lengths[index] ?? 0)) / sum(lengths);
}

/** The place at a part of the length of a line. */
export function placeAlong({ points }: Pick<DrawnLine, "points">, along: number): Position {
  const lengths = points
    .slice(1)
    .map(([x, y], at) => Math.hypot(x - points[at]![0], y - points[at]![1]));
  let left = along * lengths.reduce((a, b) => a + b, 0);
  const last = lengths.length - 1;
  for (const [at, length] of lengths.entries()) {
    if (left <= length || at === last) {
      const part = length ? Math.min(left / length, 1) : 0;
      const [a, b] = [points[at]!, points[at + 1]!];
      return [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part];
    }
    left -= length;
  }
  return points[0] ?? [0, 0];
}

/** How far between two pixels the place is that is closest to the mouse. */
function partOf(x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const along = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1);
  return Math.min(Math.max(along, 0), 1);
}

function lineUnder(sections: OutlineSection[], lens: Lens, x: number, y: number, isFree: boolean) {
  const all = sections.flatMap((section) => {
    const drawn = drawnAround(section);
    return (drawn?.lines ?? []).flatMap((line) => {
      const pixels = line.points.map((at) => pixelOf(toSpace(drawn!.plane, at), lens));
      return pixels.slice(1).map((pixel, index) => ({
        thing: { section, drawn: drawn!, line, index, ends: [pixels[index]!, pixel] as const },
        off: offLine(x, y, pixels[index]!, pixel),
      }));
    });
  });
  const found = closest(all, EDGE_REACH);
  if (!found) return undefined;
  const { section, drawn, line, index, ends } = found;
  const exact = alongAt(line, index, partOf(x, y, ...ends));
  const steps = isFree ? 1000 : STEPS;
  const along = Math.round(exact * steps) / steps;
  const at = toSpace(drawn.plane, placeAlong(line, along));
  const shape = drawn.shapes.find(({ id }) => id === line.id);
  // At its ends, a line has points that go by a name of their own. A circle ends where it starts.
  const isRound = !shape || !("start" in shape);
  const end = isRound ? undefined : along === 0 ? shape.start : along === 1 ? shape.end : undefined;
  if (end) return spotOf({ section: section.id, item: end }, at);
  return spotOf({ section: section.id, item: line.id, along: isRound ? along % 1 : along }, at);
}

/** The place on an outline under the mouse. `isOnlyDot` leaves out what no line goes to yet. */
function spotUnder(draft: Draft, element: HTMLElement, mouse: Mouse, isOnlyDot: boolean) {
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  const off = (at: Vector3) => {
    const pixel = pixelOf(at, lens);
    return Math.hypot(pixel.x - x, pixel.y - y);
  };
  const outlines = outlinesOf(draft);
  const corners = outlines
    .flatMap(cornersOf)
    .map(({ spot, at }) => ({ thing: spot, off: off(at) }));
  const met = meetingIn(draft).flatMap(({ places, at }) =>
    places.map((place, side) => {
      const spot = spotOf(place, new Vector3().fromArray(at[side]!));
      return { thing: spot, off: off(new Vector3(...spot.at)) };
    }),
  );
  const dot = closest(isOnlyDot ? met : [...corners, ...met], CORNER_REACH);
  if (dot || isOnlyDot) return dot;
  const isFree = useSketch.getState().isSnapping === Boolean(mouse.ctrlKey);
  return lineUnder(outlines, lens, x, y, isFree);
}

// A point to end in

function pointUnder(element: HTMLElement, mouse: Mouse) {
  const found = baseUnder({ kind: "point", picks: [] }, element, mouse);
  const isThing = found && "kind" in found ? found : undefined;
  const taken = found && "kind" in found ? pickOf("point", found) : found;
  if (typeof taken === "string") return { isThing, why: taken };
  const base = spotIn(taken ?? undefined);
  return { isThing, base, why: base ? whyNotPoint(base) : PICK_POINT };
}

// The mouse

/** Lights up what a click would take. */
export function aimLoft(element: HTMLElement, mouse: Mouse | undefined) {
  const { draft } = useLoft.getState();
  if (!draft) return;
  const document = baseDocument();
  if (draft.active === "point") {
    const { isThing, base, why } = mouse ? pointUnder(element, mouse) : {};
    const isFit = base && !why;
    aimAt({}, isFit && !isThing ? nameOf(base, document) : "");
    hover(isFit && isThing ? isThing : null);
    return;
  }
  hover(null);
  const spot = mouse && spotUnder(draft, element, mouse, draft.active === "outlines");
  if (spot) {
    aimAt({ spot }, nameOfPlace(spot.place, draft, document));
    return;
  }
  const found = mouse && draft.active === "outlines" ? areaUnder(draft, element, mouse) : undefined;
  const name = found && `Area of ${sketchIn(document, found.sketch)?.name}`;
  aimAt(found ? { area: found } : {}, name);
}

export function clickLoft(element: HTMLElement, mouse: Mouse) {
  const { draft } = useLoft.getState();
  if (!draft) return;
  if (draft.active === "point") {
    const { base, why } = pointUnder(element, mouse);
    if (base && !why) choosePoint(base);
    else say(why ?? PICK_POINT);
    return;
  }
  const spot = spotUnder(draft, element, mouse, draft.active === "outlines");
  if (spot) choosePlace(spot.place);
  else if (draft.active === "corners") say("Click a corner or a line of one of its outlines.");
  else {
    const found = areaUnder(draft, element, mouse);
    if (found) chooseArea(found.sketch, found.area);
  }
}
