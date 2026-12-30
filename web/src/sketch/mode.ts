import { whyNotBesideDeleting } from "@/deleting/state";
import { whyNotBesideCombine } from "@/combining/state";
import { Box2, MathUtils, Vector2, Vector3 } from "three";

import { whyNotBesideBlend } from "@/blend/state";
import { whyNotBesideLoft } from "@/loft/state";
import { whyNotBesideArray } from "@/array/state";
import { whyNotBesideMirror } from "@/mirror/state";
import { whyNotBesideShell } from "@/shell/state";
import { whyNotBesideThread } from "@/thread/state";
import { whyNotBesideExtrude } from "@/extrude/state";
import { whyNotBesideHole } from "@/hole/state";
import { whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideJoint } from "@/joint/state";
import { shownParts } from "@/model/open";
import { wholeParts } from "@/section/shown";
import { isSame } from "@/isSame";
import { hover, isOnlyCounted, type Picked, select, useSelection } from "@/model/selection";
import { drawnPlanes, madePlanes } from "@/plane/bases";
import { whyNotBesidePlacing } from "@/plane/state";
import { whyNotBesideSection } from "@/section/state";
import type { Solid } from "@/server/shapes";
import { type OpenClash, type ServerState, useServer } from "@/server/store";
import type { EcadFile, Position, Sketch, Variable } from "@/format";
import {
  changeIds,
  newIdOf,
  oldDocumentId,
  renameInFormulas,
  withNewIds,
  withNewItems,
} from "@/state/edits";
import * as files from "@/state/file";
import { someone, whoMade } from "@/state/who";
import { say, useWindow } from "@/state/window";
import { axes, lookFrom, type Pose, rollTo } from "@/view/orbit";
import { flyTo, heading, useView } from "@/view/view";

import { afterAdding } from "./adding";
import { BRING, cornersOf, useBringing } from "./bringing/state";
import { type Place, placeOf, solvedIn, useBuilt } from "./built";
import { escapeBox, keepBox, useSizing } from "./dimensions/sizing";
import { linesOf } from "./lines";
import { ORIGIN_PLANES, type Plane, planeOf, toSketch, toSpace } from "./plane";
import { isSameSketch } from "./sameSketch";
import { holdsOthers, isUsed, sayWhatLost } from "./shown";
import { type Open, openSketch, type Start, useSketch } from "./state";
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
  solids = shownParts().map(({ drawn }) => drawn),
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

export const whyNotStart = () =>
  files.whyNoDocument() ??
  (get().open ? "Finish the sketch first." : undefined) ??
  whyNotBesidePlacing() ??
  whyNotBesideExtrude() ??
  whyNotBesideBlend() ??
  whyNotBesideShell() ??
  whyNotBesideThread() ??
  whyNotBesideArray() ??
  whyNotBesideMirror() ??
  whyNotBesideLoft() ??
  whyNotBesideCombine() ??
  whyNotBesideHole() ??
  whyNotBesideQuick() ??
  whyNotBesideJoint() ??
  whyNotBesideDeleting() ??
  whyNotBesideSection();

/**
 * Starts on the plane or face that is selected, or else asks for one. An imported drawing can go in
 * it right away.
 */
export function startSketch(withDrawing = false) {
  // A drawing that waits for a plane already goes in the sketch that this starts.
  if (get().isPicking && isForDrawing && !withDrawing) return;
  isForDrawing = withDrawing;
  const { selected } = useSelection.getState();
  const made = madePlanes().find(({ id }) => id === selectedStep());
  if (made) {
    startOnPlane(made.on);
    return;
  }
  const start = selected.length === 1 && selected[0] ? startOn(selected[0]) : undefined;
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
  enter({ id, place });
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
  const problem = whyNotOpen(id);
  const before = files.sketchIn(files.currentDocument(), id);
  const place = before && placeOf(before);
  if (problem || !before || !place) {
    say(problem ?? "");
    return;
  }
  stopPicking();
  enter({ id: before.id, place, before });
}

/** The step that is selected in the list. */
export function selectedStep() {
  const { selected } = useSelection.getState();
  const [only] = selected;
  return selected.length === 1 && only?.kind === "step" ? only.name : undefined;
}

function enter(sketch: { id: string; place: Place; before?: Sketch }) {
  const { pose, facing } = heading();
  select(null);
  hover(null);
  const nobody = { earlier: [], others: [] };
  crossed = [];
  set({ open: { ...sketch, ...nobody, view: { pose, facing } }, tool: undefined, mark: undefined });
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
  for (const { solid } of wholeParts()) {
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
  return { ...straightAt(place.plane, heading().pose), target, distance };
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

/** The check mark. Everything is saved already, or about to be, so this only closes the sketch. */
export function finishSketch() {
  stopTool();
  void keepBox();
  const { open } = get();
  afterAdding(() => {
    const sketch = openSketch();
    // What was typed can't be used, and the box says why.
    if (useSizing.getState().box || !open || get().open?.id !== open.id) return;
    leave();
    if (sketch) select({ kind: "step", part: sketch.part ?? "", name: sketch.id });
  });
}

const stepIn = (file: EcadFile, id: string) =>
  file.documents.flatMap(({ steps }) => steps).find((step) => step.id === id);

interface Outcome {
  /** The sketch it is about. Something else can clash in the same save. */
  sketch: string;
  /** What to say until it is known how it went. */
  meanwhile: string;
  /** What to say when all of it worked, or some of it clashed with what they did. */
  done: () => string;
  clashed: (who: string) => string;
  /** What to say when it couldn't be saved, if the page doesn't show it as done either. */
  failed?: string;
}

/** Says how it went once the server has answered, unless there is something newer to read by then. */
function sayWhenSaved({ sketch, meanwhile, done, clashed, failed }: Outcome) {
  const { clashes: known, notice: old } = useServer.getState();
  let said = meanwhile;
  const isAbout = ({ file, base }: OpenClash) => {
    const [mine, theirs] = [file, base].map((each) => stepIn(each, sketch));
    return !isSame(mine, theirs);
  };
  const change = (text: string) => {
    said = text;
    say(text);
  };
  say(meanwhile);
  const stop = useServer.subscribe((now, was) => {
    const isOther = now.name !== was.name && now.file !== was.file;
    if (isOther || useWindow.getState().notice !== said) {
      stop();
      if (isOther && said === meanwhile && failed) say("");
      return;
    }
    const problem = now.notice?.kind === "failed" && now.notice !== old ? now.notice : undefined;
    if (problem && failed) change(failed);
    if (problem && !problem.isRetried) stop();
    if (problem || !now.saved) return;
    stop();
    const clashes = now.clashes.filter((clash) => !known.includes(clash) && isAbout(clash));
    change(clashes.length ? clashed(whoMade(clashes.flatMap((clash) => clash.by))) : done());
  });
}

/**
 * Puts everything back to how it was before the sketch was opened. Undo brings it back. What someone
 * else changed in it meanwhile stays.
 */
export function cancelSketch() {
  settleTool();
  const { open } = get();
  const sketch = openSketch();
  leave();
  if (!open || !sketch) return;
  const { before, earlier, others } = open;
  const who = whoMade(others);
  if (before) {
    if (isSame(sketch, before) && !earlier.length) return;
    files.changeSketch(sketch.id, () => before);
    files.takeBackInSketch(sketch.id, earlier, others);
    const undid = others.length
      ? `Undid your changes to ${sketch.name}, and nothing that ${who} did.`
      : `Undid the changes to ${sketch.name}. Ctrl+Z brings them back.`;
    const withLost = (text: string) =>
      [text, sayWhatLost(sketch, files.currentDocument())].filter(Boolean).join(" ");
    // Only the server can take back what was drawn before someone else's change.
    const waits = earlier.length > 0 && {
      meanwhile: `Undoing your changes to ${sketch.name}…`,
      failed: `Couldn't undo all of your changes to ${sketch.name}.`,
    };
    sayWhenSaved({
      sketch: sketch.id,
      meanwhile: withLost(undid),
      done: () => withLost(undid),
      clashed: (them) =>
        withLost(
          `Undid your changes to ${sketch.name}, except where ${them} changed the same thing. Choose above which to keep.`,
        ),
      ...waits,
    });
  } else if (others.length) {
    say(`Kept ${sketch.name}, because ${who} changed it too.`);
  } else if ([isUsed, holdsOthers].some((check) => check(sketch.id, files.currentDocument()))) {
    say(`Kept ${sketch.name}, because another step uses it.`);
  } else {
    files.removeStep(sketch.id);
    if (isEmpty(sketch)) return;
    const deleted = `Deleted ${sketch.name}. Ctrl+Z brings it back.`;
    sayWhenSaved({
      sketch: sketch.id,
      meanwhile: deleted,
      done: () => deleted,
      clashed: (them) =>
        `${sketch.name} is still there, because ${them} changed it too. Choose above which to keep.`,
    });
  }
}

/** Enter: stops what is being drawn, and otherwise leaves. Gives back whether it was for this. */
export function onEnter() {
  const { isPicking, open } = get();
  if (isPicking) say(PICK_ONE);
  else if (open && !stopTool()) finishSketch();
  return isPicking || Boolean(open);
}

/** Esc: goes back one thing at a time, and never loses anything that was drawn. */
export function onEscape() {
  const { isPicking, open, tool } = get();
  if (isPicking) {
    stopPicking();
  } else if (open && useSizing.getState().box) {
    escapeBox();
  } else if (open && !toolCalled(tool)?.escape?.() && !stopTool()) {
    if (tool) {
      toolCalled(tool)?.leave?.();
      set({ tool: undefined });
    } else if (!open.before && isEmpty(openSketch())) {
      cancelSketch();
    } else {
      say("Press Enter or ✓ to leave the sketch.");
    }
  }
  return isPicking || Boolean(open);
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

type Drawn = Pick<Open, "before" | "earlier" | "others">;

/** The changes by others in the open sketch, with what ✗ had to go back to before and after each. */
let crossed: { from: EcadFile; to: EcadFile; before: Drawn; after: Drawn }[] = [];

/** What someone else changes in the open sketch isn't for ✗ to undo. */
function followOthers(was: ServerState, now: ServerState) {
  const { open } = get();
  if (!open || !was.file || !now.file || now.file === was.file) return;
  if (files.isMadeHere()) {
    // Undoing what someone else did counts as well. Then ✗ doesn't bring it back.
    const undone = crossed.find(({ from, to }) => from === now.file && to === was.file);
    const redone = crossed.find(({ from, to }) => from === was.file && to === now.file);
    const drawn = undone?.before ?? redone?.after;
    if (drawn) set({ open: { ...open, ...drawn } });
    return;
  }
  if (now.newIds && now.newIds !== was.newIds) {
    const ids = now.newIds;
    const old = oldDocumentId(ids, files.useFile.getState().currentId);
    const document = was.file.documents.find((each) => each.id === old);
    if (!document) return;
    const id = newIdOf(ids, "documents", old, "steps", open.id);
    const change = (sketch: Sketch) => ({
      ...withNewIds(withNewItems(sketch, old, ids), document, ids),
      id,
    });
    const changeAll = (drawn: Drawn): Drawn => ({
      others: drawn.others,
      before: drawn.before && change(drawn.before),
      earlier: drawn.earlier.map(({ before, after }) => ({
        before: change(before),
        after: change(after),
      })),
    });
    crossed = crossed.map(({ from, to, before, after }) => ({
      from: changeIds(from, ids),
      to: changeIds(to, ids),
      before: changeAll(before),
      after: changeAll(after),
    }));
    set({ open: { ...open, id, ...changeAll(open) } });
    return;
  }
  const mine = stepIn(was.file, open.id);
  const both = stepIn(now.file, open.id);
  if (mine?.kind !== "sketch" || both?.kind !== "sketch" || isSameSketch(mine, both)) return;
  const by = now.notice?.kind === "news" && now.notice !== was.notice ? someone(now.notice.by) : [];
  const clashes = now.clashes.filter((clash) => !was.clashes.includes(clash));
  // Without news, this is something that was asked for here, such as "Use mine".
  const others = [...open.others, ...by, ...clashes.flatMap((clash) => someone(clash.by))];
  const { before } = open;
  const drawn = before && !isSame(before, mine) ? [{ before, after: mine }] : [];
  const after = { others, earlier: [...open.earlier, ...drawn], before: before && both };
  const { others: othersBefore, earlier } = open;
  crossed.push({
    from: was.file,
    to: now.file,
    before: { others: othersBefore, earlier, before },
    after,
  });
  set({ open: { ...open, ...after } });
}

/** What ✗ goes back to has to use the names that the variables have by now. */
function followNames(was: Variable[], now: Variable[]) {
  if (was === now || was.length !== now.length) return;
  const names = new Set(now.map(({ name }) => name));
  was.forEach(({ name: old }, index) => {
    const { open } = get();
    const { name } = now[index]!;
    if (!open?.before || name === old || old === "pi" || names.has(old)) return;
    const { before, earlier } = renameInFormulas(open, old, name);
    set({ open: { ...open, before, earlier } });
  });
}

useServer.subscribe((now, was) => {
  // Another file can have a sketch with the same id. Only the name changes when a copy is kept.
  if (now.name !== was.name && now.file !== was.file) {
    leave();
    stopPicking();
  }
  followed = now.newIds;
  followOthers(was, now);
  followNames(was.file?.variables ?? [], now.file?.variables ?? []);
  follow();
});

/** The engine says exactly where the sketch lies, and what its face looks like. */
useBuilt.subscribe(() => {
  const { open } = get();
  const sketch = openSketch();
  const place = sketch && placeOf(sketch);
  if (open && place) set({ open: { ...open, place } });
});
