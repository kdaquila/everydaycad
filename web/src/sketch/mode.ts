import { Box2, MathUtils, Vector2, Vector3 } from "three";

import { partsAtEnd } from "@/model/open";
import { partsAround } from "@/section/shown";
import { hover, isOnlyCounted, type Picked, select, useSelection } from "@/model/selection";
import { drawnPlanes, madePlanes } from "@/plane/bases";
import type { Solid } from "@/server/shapes";
import { type ServerState, useServer } from "@/server/store";
import type { Position, Sketch } from "@/format";
import { newIdOf, oldDocumentId } from "@/state/edits";
import { addPanel, mustWait } from "@/saving/panels";
import * as files from "@/state/file";
import { say, useWindow } from "@/state/window";
import { axes, lookFrom, type Pose, rollTo, widened } from "@/view/orbit";
import { flyTo, heading, useView } from "@/view/view";

import { afterAdding, isAdding } from "./adding";
import { finishBringing } from "./bringing/bringing";
import { BRING, cornersOf, isBringing, useBringing } from "./bringing/state";
import { type Place, placeOf, solvedIn, useBuilt } from "./built";
import { escapeBox, keepBox, useSizing } from "./dimensions/sizing";
import { linesOf } from "./lines";
import { ORIGIN_PLANES, type Plane, planeOf, toSketch, toSpace } from "./plane";
import { holdsOthers, isUsed } from "./shown";
import { isSketching, openSketch, type Start, useSketch } from "./state";
import { toolCalled } from "./tools";

/* Starting a sketch, drawing in it, and leaving it. */

const { getState: get, setState: set } = useSketch;

// Starting

/** Whether an imported drawing waits for a plane, to go in the sketch that starts there. */
let isForDrawing = false;

export const PICK_ONE = "Pick a plane or a flat face.";

const round = (value: number) => Math.round(value * 1e4) / 1e4 + 0;

/**
 * What is around a face, from the lines it is drawn with. That will do until the engine has built the
 * sketch and sends the real outline. Those lines are rounded, so this is too.
 */
function drawnOutline({ edges }: Solid, face: number, plane: Plane) {
  return edges
    .filter(({ faces }) => faces.includes(face))
    .map(({ line }) => ({
      points: Array.from({ length: line.length / 3 }, (_, index) => {
        const [x, y] = toSketch(plane, new Vector3().fromArray(line, index * 3));
        return [round(x), round(y)] satisfies Position;
      }),
    }));
}

/** The face as something to start on, or why it can't be. A sketch goes where the part was drawn. */
export function startOn(
  thing: Picked,
  solids = partsAtEnd().map(({ drawn }) => drawn),
): Start | string {
  const solid = solids.find(({ id }) => id === thing.part);
  const index = solid?.faces.findIndex(({ name }) => name === thing.name) ?? -1;
  const face = solid?.faces[index];
  if (thing.kind !== "face" || !solid || !face) return PICK_ONE;
  if (!face.plane) return "That face is round. Pick a flat one.";
  if (isOnlyCounted(face.name))
    return "Another face looks just like this one, so a sketch couldn't tell them apart. Pick another.";
  const plane = planeOf(face.plane);
  return {
    on: face.name,
    part: thing.part,
    place: { plane, outline: drawnOutline(solid, index, plane) },
  };
}

export const whyNotStart = files.whyNoDocument;

/**
 * Starts on the plane or face that is selected, or else asks for one. An imported drawing can go in
 * it right away.
 */
export function startSketch(withDrawing = false) {
  // A drawing that waits for a plane already goes in the sketch that this starts.
  if (get().isPicking && isForDrawing && !withDrawing) return;
  if (mustWait(() => startSketch(withDrawing))) return;
  isForDrawing = withDrawing;
  const { selected } = useSelection.getState();
  const made = madePlanes().find(({ id }) => id === selectedStep());
  if (made) {
    startOnPlane(made.on);
    return;
  }
  const [only, ...others] = selected;
  if (only?.kind === "origin" && ORIGIN_PLANES[only.name] && !others.length) {
    startOnPlane(only.name);
    return;
  }
  const start = only && !others.length ? startOn(only) : undefined;
  if (typeof start === "object") {
    sketchOn(start);
    return;
  }
  select(null);
  hover(null);
  set({ isPicking: true, aimed: undefined });
}

export function stopPicking() {
  isForDrawing = false;
  set({ isPicking: false, aimed: undefined });
  useWindow.setState({ hovered: "" });
}

/** Starts on a plane of the origin, or one that a step made. */
export const startOnPlane = (on: string) => {
  const made = drawnPlanes().find((each) => each.on === on);
  const plane = ORIGIN_PLANES[on] ?? made?.plane;
  if (plane) sketchOn({ on, part: made?.part, place: { plane, outline: [] } });
};

export function sketchOn({ on, part, place }: Start) {
  const withDrawing = isForDrawing;
  stopPicking();
  const id = files.addSketch(on, part);
  if (!id) return;
  enter({ id, place, isNew: true });
  if (withDrawing) startTool(BRING);
}

/** Why a sketch that is already there can't be opened, or nothing. */
export function whyNotOpen(id: string | undefined) {
  const problem = whyNotStart();
  if (problem) return problem;
  const sketch = files.sketchIn(files.currentDocument(), id);
  if (!sketch) return "Select a sketch in the list first.";
  return placeOf(sketch) ? undefined : "What this sketch is on can't be found.";
}

export function editSketch(id: string | undefined) {
  if (id !== undefined && id === get().open?.id) return;
  if (mustWait(() => editSketch(id))) return;
  const problem = whyNotOpen(id);
  const before = files.sketchIn(files.currentDocument(), id);
  const place = before && placeOf(before);
  if (problem || !before || !place) {
    say(problem ?? "");
    return;
  }
  stopPicking();
  enter({ id: before.id, place });
}

/** The step that is selected in the list. */
export function selectedStep() {
  const { selected } = useSelection.getState();
  const [only] = selected;
  return selected.length === 1 && only?.kind === "step" ? only.name : undefined;
}

function enter(sketch: { id: string; place: Place; isNew?: boolean }) {
  const { pose, facing } = heading();
  select(null);
  hover(null);
  set({ open: { ...sketch, view: { pose, facing } }, tool: undefined, mark: undefined });
  backToSketch();
}

// The view

const SMALLEST_VIEW = 110; // millimeters away
const TIGHTNESS = 2.1; // times the size of what has to fit
const ROOM_FOR_PANEL = 0.085;

/** Around all that belongs in the view, in the sketch's x and y. */
function boxOf(place: Place) {
  const box = new Box2();
  const add = ([x, y]: Position) => box.expandByPoint(new Vector2(x, y));
  const sketch = openSketch();
  for (const edge of place.outline) edge.points.forEach(add);
  if (sketch) {
    for (const line of linesOf(sketch)) line.points.forEach(add);
    for (const at of solvedIn(sketch).points.values()) add(at);
  }
  const { draft } = useBringing.getState();
  if (draft) cornersOf(draft).forEach(add);
  if (!box.isEmpty()) return box;
  // Nothing of its own yet, so show the parts it will have to fit.
  add([0, 0]);
  const point = new Vector3();
  for (const { solid } of partsAround()) {
    for (let i = 0; i < solid.positions.length; i += 3)
      add(toSketch(place.plane, point.fromArray(solid.positions, i)));
  }
  return box;
}

/** This view, turned to look straight at a plane, with the plane's x to the right. */
function straightAt({ x, out }: Plane, pose: Pose): Pose {
  // A face that points straight up can be off by a rounding error, which would spin the view.
  const isLevel = Math.hypot(out.x, out.y) < 1e-6;
  const facing = isLevel ? lookFrom(pose, 0, 0, out.z) : lookFrom(pose, out.x, out.y, out.z);
  return rollTo(facing, x);
}

/** Looks straight at the sketch, with everything in it in view. */
function poseFor(place: Place): Pose {
  const { aspect } = useView.getState();
  const box = boxOf(place);
  const middle = box.getCenter(new Vector2());
  const size = box.getSize(new Vector2());
  const needed = Math.max(size.y, size.x / Math.min(aspect, 1)) * TIGHTNESS;
  const smallest = place.outline.length ? 2 : SMALLEST_VIEW;
  const distance = MathUtils.clamp(needed, smallest, 20_000);
  const aside = aspect > 1 ? distance * ROOM_FOR_PANEL : 0;
  const target = toSpace(place.plane, [middle.x + aside, middle.y]);
  return { ...straightAt(place.plane, widened(heading().pose, 1)), target, distance };
}

export const whyNotBack = () => (get().open ? undefined : "Open a sketch first.");

export function backToSketch() {
  const { open } = get();
  if (open) flyTo(poseFor(open.place), true);
}

/** Whether the view has turned away from the sketch. Zooming and sliding don't count. */
export function hasTurnedAway() {
  const { open } = get();
  if (!open) return false;
  const { pose } = heading();
  const [now, straight] = [axes(pose), axes(straightAt(open.place.plane, pose))];
  return now.back.dot(straight.back) < 0.9999 || now.right.dot(straight.right) < 0.9999;
}

// Drawing

/** Starts a tool in the open sketch. */
export function startTool(id: string) {
  stopTool();
  toolCalled(get().tool)?.leave?.();
  set({ tool: id });
}

/** Puts the tool away that is in use. What it has drawn stays. */
export function putToolAway() {
  if (!get().tool) return;
  stopTool();
  toolCalled(get().tool)?.leave?.();
  set({ tool: undefined });
}

/** Saves what was finished already but still waits for the engine, so that undo takes that back. */
export const settleTool = () => toolCalled(get().tool)?.settle?.();

export const stopTool = () => toolCalled(get().tool)?.stop?.() ?? false;

// Leaving

const isEmpty = (sketch: Sketch | undefined) => !sketch?.points.length && !sketch?.shapes.length;

function leave() {
  const { open, tool } = get();
  if (!open) return;
  toolCalled(tool)?.leave?.();
  set({ open: undefined, tool: undefined, mark: undefined });
  flyTo(open.view.pose, open.view.facing);
}

/** Closes the sketch. All that was drawn stays, except for a new sketch with nothing in it. */
function close() {
  stopPicking();
  const { open } = get();
  const sketch = openSketch();
  if (!open) return;
  stopTool();
  const { box } = useSizing.getState();
  leave();
  if (box?.problem) say(`The last size wasn't kept. ${box.problem}`);
  if (!sketch) return;
  const isNeeded = [isUsed, holdsOthers].some((check) => check(sketch.id, files.currentDocument()));
  if (open.isNew && isEmpty(sketch) && !isNeeded) files.removeStep(sketch.id);
  else select({ kind: "step", part: sketch.part ?? "", name: sketch.id });
}

/** Whether something that was drawn or typed is still with the engine. Then this is done after that. */
function waitsFor(then: () => void) {
  if (!get().open) return false;
  stopTool();
  const { box } = useSizing.getState();
  if (box && !box.problem) void keepBox();
  if (!isAdding()) return false;
  afterAdding(then);
  return true;
}

export function closeSketch() {
  if (!waitsFor(closeSketch)) close();
}

addPanel({
  isOpen: isSketching,
  close,
  waitsFor,
  enter: () => onEnter(),
  escape: () => onEscape(),
  hasRoom: true,
});

/** Enter: stops what is being drawn, and otherwise leaves. */
function onEnter() {
  if (isBringing()) finishBringing();
  else if (get().isPicking) say(PICK_ONE);
  else if (!stopTool()) closeSketch();
}

/** Esc: goes back one thing at a time, and never loses anything that was drawn. */
function onEscape() {
  const { isPicking, open, tool } = get();
  if (isPicking) {
    stopPicking();
  } else if (open && useSizing.getState().box) {
    escapeBox();
  } else if (open && !toolCalled(tool)?.escape?.() && !stopTool()) {
    if (tool) {
      toolCalled(tool)?.leave?.();
      set({ tool: undefined });
    } else {
      closeSketch();
    }
  }
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or opening another document can take the sketch away. */
function follow() {
  if (useServer.getState().newIds !== followed) return; // The sketch gets its new id first.
  if (get().open && !openSketch()) leave();
  if (get().isPicking && !files.currentDocument()) stopPicking();
}
files.useFile.subscribe(follow);

/** Something else can have used the same id meanwhile. */
function followId(was: ServerState, now: ServerState) {
  const { open } = get();
  if (!open || !was.file || !now.newIds || now.newIds === was.newIds) return;
  const old = oldDocumentId(now.newIds, files.useFile.getState().currentId);
  set({ open: { ...open, id: newIdOf(now.newIds, "documents", old, "steps", open.id) } });
}

useServer.subscribe((now, was) => {
  // Another file can have a sketch with the same id. Only the name changes when a copy is kept.
  if (now.name !== was.name && now.file !== was.file) {
    leave();
    stopPicking();
  }
  followed = now.newIds;
  followId(was, now);
  follow();
});

/** The engine says exactly where the sketch lies, and what its face looks like. */
useBuilt.subscribe(() => {
  const { open } = get();
  const sketch = openSketch();
  const place = sketch && placeOf(sketch);
  if (open && place) set({ open: { ...open, place } });
});
