import { create } from "zustand";

import { solidsToPick } from "@/array/look";
import { choose as chooseInArray } from "@/array/mode";
import { type Draft as ArrayDraft, useArray } from "@/array/state";
import { choose as chooseInSweep, TOO_LATE, TWINS } from "@/extrude/mode";
import { type Draft, useExtrude } from "@/extrude/state";
import type { Sketch } from "@/format";
import { isSame } from "@/isSame";
import { fits } from "@/model/fits";
import { shownParts } from "@/model/open";
import { hover, isOnlyCounted, type Picked } from "@/model/selection";
import { isAfter, itemIn, nameOf, shownPlane } from "@/plane/bases";
import { closest, offLine, pixelOf, shownSketches } from "@/plane/pickBase";
import { choosePath } from "@/quick/mode";
import { pipeOf, useQuick } from "@/quick/state";
import { openedUp } from "@/section/shown";
import type { Solid } from "@/server/shapes";
import { solvedIn } from "@/sketch/built";
import { eyeOn } from "@/sketch/eye";
import { finely, finer } from "@/sketch/fine";
import { linesOf } from "@/sketch/lines";
import { toSpace } from "@/sketch/plane";
import { newWidthId } from "@/state/edits";
import { baseDocument, baseFile } from "@/saving/made";
import { solidsBefore as savedBefore } from "@/saving/solidsBefore";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { EDGE_REACH, type Lens, pick } from "@/view/pick";
import { useView } from "@/view/view";

/*
 * Picking what a sweep, a quick pipe or an array goes along, in the 3D view: shapes of sketches, and
 * edges of parts.
 */

/** What is needed of the tool that it is for. A pipe is always new, and has no outline yet. */
export type PathDraft = Pick<Draft, "path" | "isPickingPath"> &
  Partial<Pick<Draft, "id" | "sketch" | "replacing">> & {
    /** What the step goes along in the file. */
    known?: Draft["path"];
    /** The solids to pick from, if the tool knows better than this does. */
    solids?: () => Solid[];
  };

const sweepAs = ({ before, ...draft }: Draft): PathDraft => ({
  ...draft,
  known: before?.kind === "sweep" && before.path.kind === "along" ? before.path.items : [],
});

/** An array as far as its path goes. */
export const arrayAs = ({ id, before, path, picking }: ArrayDraft): PathDraft => ({
  id,
  path,
  isPickingPath: picking === "path",
  known: before?.shape.kind === "curve" ? before.shape.path : [],
  solids: solidsToPick,
});

function draftNow(): PathDraft | undefined {
  const { draft: array } = useArray.getState();
  if (array) return arrayAs(array);
  const { draft } = useExtrude.getState();
  return pipeOf(useQuick.getState()) ?? (draft && sweepAs(draft));
}

function choose(chosen: Partial<Pick<Draft, "path" | "isPickingPath" | "replacing">>) {
  if (useArray.getState().draft)
    chooseInArray({ ...(chosen.path && { path: chosen.path }), picking: "path" });
  else if (pipeOf(useQuick.getState())) choosePath(chosen);
  else chooseInSweep(chosen);
}

/** What a click would take, by name. A shape of a sketch brings along what it is joined to. */
export const useAimedPath = create<{ aimed: string[] }>(() => ({ aimed: [] }));

function aimAt(aimed: string[]) {
  if (!isSame(aimed, useAimedPath.getState().aimed)) useAimedPath.setState({ aimed });
}

// It can also be over, or be picked in the panel, while one is lit up.
const stopAiming = () => {
  if (!draftNow()?.isPickingPath) aimAt([]);
};
useExtrude.subscribe(stopAiming);
useQuick.subscribe(stopAiming);
useArray.subscribe(stopAiming);

/**
 * The solids to pick edges from. The preview of a new sweep has it in the part already, so those from
 * before that are used. A step that is there already shows what was before it while this is picked.
 */
function solidsBefore({ id, solids }: PathDraft): Solid[] {
  if (solids) return solids();
  if (id) return shownParts().map(({ solid }) => solid);
  return savedBefore();
}

/** The edge that a name is for, unless it is gone or there are more of them by now. */
function edgeCalled(name: string, solids: Solid[]) {
  const [edge, ...others] = solids.flatMap((solid) =>
    solid.edges.filter((each) => fits(name, each, solid.faces)),
  );
  return others.length ? undefined : edge;
}

/** Where a piece of a path is in the view, to draw it. Nothing if it is gone. */
export function lineOf(on: string, draft: PathDraft): number[] | Float32Array | undefined {
  const { sketch, shape } = itemIn(on) ?? {};
  if (!sketch || !shape) return edgeCalled(on, solidsBefore(draft))?.line;
  const plane = shownPlane(sketch);
  const line = linesOf(sketch).find(({ id }) => id === shape.id);
  if (!plane || !line) return undefined;
  return finer(line.points, eyeOn(plane)).flatMap((at) => toSpace(plane, at).toArray());
}

const CLOSE = 1e-6;

/** A shape of a sketch, and all that goes on from it until it ends or splits. */
export function chainFrom(sketch: Sketch, id: string): string[] {
  const { points } = solvedIn(sketch);
  const start = sketch.shapes.find((shape) => shape.id === id);
  if (!start || start.kind === "circle" || start.construction) return [id];
  const lines = sketch.shapes.flatMap((shape) => {
    if (shape.kind === "circle" || shape.construction) return [];
    const [from, to] = [points.get(shape.start), points.get(shape.end)];
    return from && to ? [{ id: shape.id, ends: [from, to] as const }] : [];
  });
  const found = [id];
  for (const side of [1, 0] as const) {
    let place = lines.find((line) => line.id === id)?.ends[side];
    let last = id;
    while (place) {
      const at = place;
      const isHere = ([x, y]: readonly [number, number]) =>
        Math.hypot(x - at[0], y - at[1]) < CLOSE;
      const [next, ...others] = lines.filter((line) => line.id !== last && line.ends.some(isHere));
      if (!next || others.length || found.includes(next.id)) break;
      if (side) found.push(next.id);
      else found.unshift(next.id);
      last = next.id;
      place = isHere(next.ends[0]) ? next.ends[1] : next.ends[0];
    }
  }
  return found;
}

/** The shape of a sketch under the mouse. Those are drawn over the parts. */
function shapeUnder({ id: own, sketch: outline }: PathDraft, lens: Lens, x: number, y: number) {
  const drawn = shownSketches()
    .filter(({ sketch }) => sketch.id !== outline && !isAfter({ on: `${sketch.id}/` }, own))
    .flatMap(({ sketch, plane }) =>
      finely(linesOf(sketch), eyeOn(plane)).flatMap(({ id, points }) => {
        const pixels = points.map((at) => pixelOf(toSpace(plane, at), lens));
        return pixels
          .slice(1)
          .map((pixel, at) => ({ thing: { sketch, id }, off: offLine(x, y, pixels[at]!, pixel) }));
      }),
    );
  return closest(drawn, EDGE_REACH);
}

function under(draft: PathDraft, element: HTMLElement, mouse: { x: number; y: number }) {
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  const drawn = shapeUnder(draft, lens, x, y);
  if (drawn) return drawn;
  const { xray, shading } = useView.getState();
  const seesThrough = xray || shading === "wireframe";
  return pick(openedUp(solidsBefore(draft)), lens, x, y, seesThrough, false);
}

/** The piece that is this already. The file may call an edge something else. */
function placeIn(draft: PathDraft, on: string) {
  const solids = solidsBefore(draft);
  const edge = itemIn(on) ? undefined : edgeCalled(on, solids);
  return draft.path.findIndex(
    (piece) => piece.on === on || (edge && edgeCalled(piece.on, solids) === edge),
  );
}

/** What a click on this would take, or put away. */
function namesFor(draft: PathDraft, found: ReturnType<typeof under>): string[] {
  if (!found) return [];
  if ("kind" in found) return found.kind === "edge" ? [found.name] : [];
  const { sketch, id } = found;
  const isOne = draft.replacing !== undefined || placeIn(draft, `${sketch.id}/${id}`) >= 0;
  return (isOne ? [id] : chainFrom(sketch, id)).map((each) => `${sketch.id}/${each}`);
}

/** Lights up what a click would take. */
export function aimPath(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  const draft = draftNow();
  if (!draft) return;
  const found = mouse ? under(draft, element, mouse) : null;
  const names = namesFor(draft, found);
  aimAt(names);
  const isEdge = found !== null && "kind" in found && found.kind === "edge";
  const first = found && "sketch" in found ? `${found.sketch.id}/${found.id}` : undefined;
  useWindow.setState({ hovered: first ? nameOf({ on: first }, baseDocument()) : "" });
  hover(isEdge ? found : null);
}

export function clickPath(element: HTMLElement, mouse: { x: number; y: number }) {
  const draft = draftNow();
  const found = draft && under(draft, element, mouse);
  if (!draft || !found) return;
  if ("kind" in found) chooseEdge(found);
  else takePieces(namesFor(draft, found));
}

/** The edge that was clicked, or why it can't be that one. */
export function chooseEdge({ kind, name }: Picked) {
  const draft = draftNow();
  if (!draft) return;
  if (kind !== "edge") say("Pick a line or a curve of a sketch, or an edge.");
  else if (isOnlyCounted(name)) say(TWINS);
  else if (isAfter({ on: name }, draft.id)) say(TOO_LATE);
  else takePieces([name]);
}

/** Adds these to the path, takes one out that is in it, or puts one in place of another. */
function takePieces(names: string[]) {
  const draft = draftNow();
  const [first] = names;
  if (!draft || first === undefined) return;
  const { path, replacing } = draft;
  aimAt([]);
  hover(null);
  useWindow.setState({ hovered: "" });
  const place = placeIn(draft, first);
  if (replacing !== undefined) {
    const next = path
      .filter(({ id }, at) => id === replacing || at !== place)
      .map((piece) => (piece.id === replacing ? { ...piece, on: first } : piece));
    choose({ path: next, replacing: undefined, isPickingPath: draft.id === undefined });
  } else if (names.length === 1 && place >= 0) removePiece(path[place]!.id);
  else {
    const next = [...path];
    for (const on of names)
      if (placeIn({ ...draft, path: next }, on) < 0) next.push({ id: idFor(draft, next, on), on });
    choose({ path: next });
  }
}

/** The faces along a piece are named after its id, so what was in the path before gets the same one. */
function idFor({ known = [] }: PathDraft, path: PathDraft["path"], on: string) {
  const was = known.find((piece) => piece.on === on)?.id;
  const taken = [...path, ...known].map(({ id }) => id);
  if (was !== undefined && !path.some(({ id }) => id === was)) return was;
  const [file, document] = [baseFile(), baseDocument()];
  return file && document ? newWidthId(file, document, taken, "s") : "s1";
}

export function removePiece(id: string) {
  const draft = draftNow();
  if (!draft) return;
  choose({ path: draft.path.filter((piece) => piece.id !== id), replacing: undefined });
  aimAt([]);
}

/** Takes all of it out, so that another path can be picked. */
export function clearPath() {
  choose({ path: [], replacing: undefined, isPickingPath: true });
  aimAt([]);
}

/** Lights up a piece from the panel. */
export const showPiece = (on: string | undefined) => aimAt(on === undefined ? [] : [on]);
