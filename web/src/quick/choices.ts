import { isEmptyPart, NAMES, PICK_PATH } from "@/extrude/choices";
import type { AlongPath, EcadDocument, EcadFile, PlanePlace, Position, Sketch } from "@/format";
import { placeOn } from "@/hole/look";
import { lengthProblem, valueOf } from "@/model/worth";
import { drawnPlanes } from "@/plane/bases";
import { baseDocument } from "@/saving/made";
import { ORIGIN_PLANES, type Plane } from "@/sketch/plane";
import { tidy } from "@/sketch/snap";
import { Draft as Drawing } from "@/sketch/tools/shapes/draft";
import { addCircle, addRectangle } from "@/sketch/tools/shapes/shapes";
import {
  addExtrude,
  addMarker,
  addSketch,
  changeSketch,
  extrudePart,
  itemIds,
  newId,
  type Push,
  toSize,
} from "@/state/edits";
import { nextName, sketchIn } from "@/state/file";
import { plainSize } from "@/units/formula";
import { lengthsNow } from "@/units/now";

import { type NewItem, pinned, withGuide } from "./guide";
import { runOf, startOfPath } from "./pipe";
import { type Base, type Draft, SIZES, type Sizes } from "./state";

/* What the choices in the panel come to, and what the file would be with them. */

export const PICK_START = "Click a plane or a flat face.";
export const PICK_PLACE = "Click where it goes.";
export const LOST = "That is gone. Click another plane or face.";

/** Where a plane or a face is, unless it is gone. */
export const planeOn = ({ on, home }: Base): Plane | undefined =>
  ORIGIN_PLANES[on] ??
  drawnPlanes().find((each) => each.on === on)?.plane ??
  placeOn({ on, part: home })?.place.plane;

/** What the next click is for, or nothing once it stands somewhere. A pipe has its path for that. */
export function askFor({ kind, base, spot, isChoosingBase }: Draft) {
  if (kind === "pipe") return undefined;
  if (base) return planeOn(base) ? PICK_PLACE : LOST;
  if (isChoosingBase || !spot) return PICK_START;
  return planeOn(spot) ? undefined : LOST;
}

/** Whether the next click chooses the plane or the face, and not yet the place on it. */
export function asksForBase(draft: Draft | undefined) {
  const ask = draft && askFor(draft);
  return ask !== undefined && ask !== PICK_PLACE;
}

/** Whether this didn't make it itself, such as the plane of a coil. */
export const isFromBefore = ({ on }: Base) =>
  on in ORIGIN_PLANES || Boolean(baseDocument()?.steps.some(({ id }) => id === on.split("/")[0]));

/** The planes to choose from. */
export const planesBefore = () => drawnPlanes().filter(isFromBefore);

/** The lines around a face, on its plane. */
export const linesAround = ({ on, home }: Base) =>
  placeOn({ on, part: home })?.place.outline.map(({ points }) => points) ?? [];

const number = (size: number) => {
  const lengths = lengthsNow();
  return lengths.isInches ? lengths.size(size) : String(Number(size.toPrecision(6)));
};

/** What the engine takes to be apart, in millimeters. */
const CLEAR = 1e-3;
const MOST_TURNS = 200;

/**
 * Whether a pipe has no wall at all, and so is a rod. A formula always stays a wall, as it would be
 * lost in a sketch without one.
 */
export const isRod = ({ wall }: Pick<Draft, "wall">) => !wall.trim() || plainSize(wall) === 0;

/** What is wrong with a size beside the others. A formula counts once it is known what it comes to. */
function wrongBeside(draft: Draft, name: keyof Sizes) {
  const [diameter, wall, wire, pitch, turns] = [
    valueOf(draft.diameter),
    valueOf(draft.wall),
    valueOf(draft.wire),
    valueOf(draft.pitch),
    valueOf(draft.turns),
  ];
  if (
    name === "wall" &&
    diameter !== undefined &&
    wall !== undefined &&
    wall > diameter / 2 - CLEAR
  )
    return `It has to be less than half the diameter, which is ${number(diameter / 2)}. For a solid rod, make it 0.`;
  if (
    name === "wire" &&
    diameter !== undefined &&
    wire !== undefined &&
    wire > diameter - 2 * CLEAR
  )
    return `It has to be thinner than the diameter of the coil, which is ${number(diameter)}.`;
  if (name === "turns" && turns !== undefined && turns > MOST_TURNS)
    return `It can be ${MOST_TURNS} at most.`;
  const isOver = turns === undefined || turns >= 1;
  if (
    name === "pitch" &&
    isOver &&
    wire !== undefined &&
    pitch !== undefined &&
    pitch < wire + CLEAR
  )
    return `The turns would run into each other. It has to be more than the wire, which is ${number(wire)}.`;
  return undefined;
}

function problemIn(draft: Draft, name: keyof Sizes) {
  if (name !== "wall") return lengthProblem(draft[name]) ?? wrongBeside(draft, name);
  if (isRod(draft)) return undefined;
  const wall = valueOf(draft.wall) ?? 1;
  const zero = "This formula comes to 0. For a solid rod, type 0 instead.";
  const own = wall < 0 ? "It can't be less than 0." : wall === 0 ? zero : undefined;
  // What is wrong with the diameter is said there.
  return own ?? (lengthProblem(draft.diameter) ? undefined : wrongBeside(draft, name));
}

/** What is wrong with each field, or nothing. */
export const problemsIn = (draft: Draft): Partial<Record<keyof Sizes, string>> =>
  Object.fromEntries(SIZES[draft.kind].map((name) => [name, problemIn(draft, name)]));

/** What is wrong with where it goes, or nothing. */
function whyNotThere(draft: Draft) {
  const { kind, path, spot } = draft;
  if (kind === "pipe") {
    const start = path.length ? startOfPath(path) : PICK_PATH;
    return typeof start === "string" ? start : undefined;
  }
  return spot && planeOn(spot) ? undefined : askFor(draft);
}

/** What still has to be chosen, or nothing when that is all of it. */
export function whyNotReady(draft: Draft) {
  return whyNotThere(draft) ?? Object.values(problemsIn(draft)).find(Boolean);
}

/** A size as a number, or about what it will be. The engine works out the real one. */
export const about = (typed: string, otherwise = 10) => {
  const size = valueOf(typed);
  return size !== undefined && size > 0 ? size : otherwise;
};

/** Half a circle, closed by a line through its middle to turn it around. */
function halfCircle(drawing: Drawing, [x, y]: Position, draft: Draft, newItem: NewItem) {
  const { sketch } = drawing;
  const radius = about(draft.diameter) / 2;
  const [middle, start, end] = ([0, -radius, radius] as const).map((off) =>
    drawing.point({ at: [x + off, y] }),
  );
  const line = drawing.line(start!, end!);
  const arc = drawing.arc(middle!, end!, start!);
  drawing.level("horizontal", line);
  // Its ends are as far from the middle already, so on the line is enough.
  drawing.tie("coincident", middle!, line);
  const value = toSize(draft.diameter);
  sketch.dimensions.push({ id: newItem("d"), kind: "diameter", items: [arc], value });
  return pinned(sketch, middle!, [x, y], newItem);
}

/**
 * The ring that a pipe is made of, around the 0, 0 of its plane. A construction line across the wall
 * holds how thick that is.
 */
function ring(drawing: Drawing, draft: Draft, newItem: NewItem) {
  const { sketch } = drawing;
  const radius = about(draft.diameter) / 2;
  const middle = drawing.point({ at: [0, 0] });
  const outside = drawing.circle(middle, radius);
  const value = toSize(draft.diameter);
  sketch.dimensions.push({ id: newItem("d"), kind: "diameter", items: [outside], value });
  drawing.tie("coincident", middle, "origin");
  if (isRod(draft)) return sketch;
  const inner = radius - Math.min(about(draft.wall, radius / 5), radius * 0.9);
  const inside = drawing.circle(middle, inner);
  const [near, far] = [inner, radius].map((off) => drawing.point({ at: [off, 0] }));
  const line = drawing.line(near!, far!);
  sketch.shapes.splice(-1, 1, {
    id: line,
    kind: "line",
    start: near!,
    end: far!,
    construction: true,
  });
  drawing.tie("coincident", near!, inside);
  drawing.tie("coincident", far!, outside);
  drawing.level("horizontal", line);
  sketch.constraints.push({ id: newItem("c"), kind: "horizontal", items: ["origin", far!] });
  sketch.dimensions.push({
    id: newItem("d"),
    kind: "horizontal",
    items: [near!, far!],
    value: toSize(draft.wall),
  });
  return sketch;
}

/**
 * The wire of a coil, beside a construction line that goes straight up from where the coil stands. One
 * as long goes from there to the wire, so nothing here can move and no length is made up.
 */
function wireRound(drawing: Drawing, draft: Draft, newItem: NewItem) {
  const { sketch } = drawing;
  const radius = about(draft.diameter) / 2;
  const [foot, top, middle] = (
    [
      [0, 0],
      [0, radius],
      [radius, 0],
    ] as Position[]
  ).map((at) => drawing.point({ at }));
  const axis = drawing.line(foot!, top!);
  const arm = drawing.line(foot!, middle!);
  sketch.shapes = sketch.shapes.map((shape) => ({ ...shape, construction: true }));
  const circle = drawing.circle(middle!, about(draft.wire) / 2);
  drawing.tie("coincident", foot!, "origin");
  drawing.level("vertical", axis);
  drawing.level("horizontal", arm);
  drawing.tie("equal", axis, arm);
  sketch.dimensions.push(
    // Around the axis, so it is all of the diameter.
    { id: newItem("d"), kind: "diameter", items: [middle!, axis], value: toSize(draft.diameter) },
    { id: newItem("d"), kind: "diameter", items: [circle], value: toSize(draft.wire) },
  );
  return sketch;
}

/**
 * The outline, with a dimension for each size, and its middle held where it was clicked. The middle of
 * a rectangle is on a construction line between two corners, so it grows the same way on all sides.
 */
function drawnIn(empty: Sketch, draft: Draft, [x, y]: Position, newItem: NewItem) {
  const drawing = new Drawing({ ...empty, dimensions: [] }, newItem);
  const { sketch } = drawing;
  if (draft.kind === "sphere") return halfCircle(drawing, [x, y], draft, newItem);
  if (draft.kind === "pipe") return ring(drawing, draft, newItem);
  if (draft.kind === "coil") return wireRound(drawing, draft, newItem);
  if (draft.kind === "cylinder") {
    const radius = about(draft.diameter) / 2;
    addCircle(drawing, [{ at: [x, y] }, { at: [x + radius, y] }]);
    const [circle] = sketch.shapes;
    if (circle?.kind !== "circle") return empty;
    const value = toSize(draft.diameter);
    sketch.dimensions.push({ id: newItem("d"), kind: "diameter", items: [circle.id], value });
    return pinned(sketch, circle.center, [x, y], newItem);
  }
  const [across, up] = [about(draft.width) / 2, about(draft.depth) / 2];
  addRectangle(drawing, [{ at: [x - across, y - up] }, { at: [x + across, y + up] }]);
  const [bottom, right] = sketch.shapes;
  const [corner, , opposite] = sketch.points;
  if (!bottom || !right || !corner || !opposite) return empty;
  const id = newItem("l");
  sketch.shapes.push({ id, kind: "line", start: corner.id, end: opposite.id, construction: true });
  const middle = drawing.point({ at: [x, y] });
  drawing.tie("midpoint", middle, id);
  for (const [line, typed] of [
    [bottom, draft.width],
    [right, draft.depth],
  ] as const) {
    const value = toSize(typed);
    sketch.dimensions.push({ id: newItem("d"), kind: "distance", items: [line.id], value });
  }
  return pinned(sketch, middle, [x, y], newItem);
}

/** What each is made with. */
const STEPS = {
  box: "extrude",
  cylinder: "extrude",
  sphere: "revolve",
  pipe: "sweep",
  coil: "sweep",
} as const;

/** The part that the first piece of a path belongs to. */
const homeOf = ([first]: Draft["path"]) => first && runOf(first.on)?.home;

/** The part that it is on, if any. */
export const homeIn = ({ kind, path, spot }: Pick<Draft, "kind" | "path" | "spot">) =>
  kind === "pipe" ? homeOf(path) : spot?.home;

/**
 * What a pipe or a coil needs a plane for: an outline that isn't in what was clicked. A pipe can need
 * a line for that plane as well, which is in the file then.
 */
function standsOn(
  { kind, path, spot }: Draft,
  file: EcadFile,
  document: EcadDocument,
): { file: EcadFile; place?: PlanePlace } {
  if (kind === "pipe") {
    const start = startOfPath(path);
    if (typeof start === "string") return { file };
    const { by } = start;
    return "place" in by ? { file, ...by } : withGuide(file, document, by.guide);
  }
  if (kind !== "coil" || !spot) return { file };
  const at: Position = [tidy(spot.at[0]), tidy(spot.at[1])];
  // Its y goes straight up from there.
  return {
    file,
    place: { kind: "lean", on: spot.on, ...(at.some(Boolean) && { at }), toward_y: -90 },
  };
}

function pathOf({ path, corners }: Draft): AlongPath | undefined {
  const [first, ...others] = path.map(({ id, on }) => ({ id, on }));
  if (!first) return undefined;
  // Without a turn it makes no difference.
  const isRound = corners === "round" && others.length > 0;
  return { kind: "along", items: [first, ...others], ...(isRound && { corners }) };
}

/** How it is made of its sketch. */
function pushOf(draft: Draft, sketch: Sketch): Made | undefined {
  const { kind, reverse } = draft;
  const axis = `${sketch.id}/${sketch.shapes.find((shape) => shape.kind === "line")?.id}`;
  if (kind === "sphere") return { axis, extent: { kind: "full" }, reverse: false };
  if (kind === "pipe") {
    const path = pathOf(draft);
    return path && { path };
  }
  if (kind === "coil") {
    const [pitch, turns] = [toSize(draft.pitch), toSize(draft.turns)];
    return { path: { kind: "helix", axis, pitch, turns, ...(reverse && { reverse }) } };
  }
  return { extent: { kind: "distance", distance: toSize(draft.height) }, reverse };
}

/** `Omit` for each kind on its own. */
type Without<Each, Name extends string> = Each extends unknown ? Omit<Each, Name> : never;
type Made = Without<Push, "part" | "operation">;

/** What the file would be with this, and its new steps. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  const { spot, operation } = draft;
  if (whyNotReady(draft)) return undefined;
  const home = homeIn(draft);
  // As with Extrude, a new part goes in the empty one that its plane is in.
  const part = operation !== "new" ? draft.part : home && isEmptyPart(document, home) ? home : "";
  if (part === undefined) return undefined;
  const partName = nextName(document, "Part");
  const { file: guided, place } = standsOn(draft, file, document);
  const planeName = nextName(document, "Plane");
  const plane = place && newId(guided, "step", planeName);
  const based = place
    ? addMarker(guided, document.id, { name: planeName, part: home, kind: "plane", place })
    : guided;
  const on = plane ? `${plane}/plane` : (spot?.on ?? "");
  // The line can have a sketch of its own.
  const sketchName = nextName(documentIn(guided, document.id) ?? document, "Sketch");
  const sketch = newId(based, "step", sketchName);
  const added = addSketch(based, document.id, { name: sketchName, on, part: home });
  const at: Position = plane || !spot ? [0, 0] : [tidy(spot.at[0]), tidy(spot.at[1])];
  const drawn = changeSketch(added, sketch, (empty) =>
    drawnIn(empty, draft, at, itemIds(added, empty)),
  );
  const outline = sketchIn(documentIn(drawn, document.id), sketch);
  const pushed = outline && pushOf(draft, outline);
  if (!pushed) return undefined;
  const push = { ...pushed, name: nextName(document, NAMES[STEPS[draft.kind]]), sketch };
  const next = part
    ? addExtrude(drawn, document.id, { ...push, part, operation })
    : inItsPart(extrudePart(drawn, document.id, { ...push, partName }), plane, sketch);
  const step = documentIn(next, document.id)?.steps.at(-1)?.id;
  return step ? { file: next, plane, sketch, step } : undefined;
}

/** Puts the sketch that was drawn for a new part in that, unless it is on another one, and its plane too. */
const inItsPart = (file: EcadFile, plane: string | undefined, sketch: string): EcadFile => ({
  ...file,
  documents: file.documents.map((document) => {
    const own = sketchIn(document, sketch);
    const part = own && (own.part ?? document.steps.at(-1)?.part);
    if (!part) return document;
    const steps = document.steps.map((step) =>
      (step.id === plane && step.kind === "plane") || step.id === sketch ? { ...step, part } : step,
    );
    return { ...document, steps };
  }),
});

const documentIn = ({ documents }: EcadFile, id: string) =>
  documents.find((document) => document.id === id);
