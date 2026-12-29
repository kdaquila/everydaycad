import type { Position, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { isAxis } from "@/sketch/axes";
import { solvedIn } from "@/sketch/built";
import { inLine, waitFor, watchIds } from "@/sketch/adding";
import { stopRattle } from "@/sketch/rattle";
import { isRho } from "@/sketch/conic";
import { asShown } from "@/sketch/mirroring";
import { isSameSketch } from "@/sketch/sameSketch";
import { aboutSketch, dim, useSolving } from "@/sketch/solving";
import { openSketch } from "@/sketch/state";
import { useEditing } from "@/sketch/tools/editing/editing";
import {
  asSolved,
  bringAlong,
  withAllPlaces,
  withPlaces,
  withRho,
} from "@/sketch/tools/editing/move";
import { dropPiece } from "@/sketch/tools/editing/piece";
import { rulesInWords, rulesOf } from "@/sketch/rules";
import { changeSketch } from "@/state/file";
import { quantityOf } from "@/state/workOut";
import { say } from "@/state/window";

import { turnAlong, withFix, withPoints } from "./pieces";
import { type Held, useMoving } from "./store";

export { type Held, useMoving } from "./store";

/* Moving and turning what is selected by an exact amount, and turning it with the round handle. */

const { getState: get, setState: set } = useMoving;

export function aimAtMiddle(aimed: string[] | undefined) {
  if (get().aimed?.join() !== aimed?.join()) set({ aimed });
}

const NO_RHO = "Rho has to be a number from 0.01 to 0.99. 0.5 is a parabola.";

/** What gives a conic the rho that was typed, a number or a formula. Says so if it can't be that. */
export async function rhoChange(id: string, typed: string): Promise<Edit | undefined> {
  const number = Number(typed);
  const found = Number.isNaN(number) ? await quantityOf(typed) : { value: number };
  if (typeof found === "string" || found?.problem) {
    say(typeof found === "string" ? found : found.problem!);
    return undefined;
  }
  if (found?.value === undefined || found.length || found.angle || !isRho(found.value)) {
    say(NO_RHO);
    return undefined;
  }
  return (now) => withRho(now, id, Number.isNaN(number) ? typed : number);
}

const CANT_BEND = "What is tied to this curve can't follow that. Nothing was changed.";

function bend(sketch: Sketch, edit: Edit) {
  const before = asSolved(sketch);
  return bringAlong(before, edit(before));
}

/**
 * Does this to the open sketch, along with all that is tied to the curves it changes. Says whether it
 * did. If those can't follow it isn't done, or with `anyway`, the curves move too.
 */
export function bendBy({ id }: Sketch, edit: Edit, anyway = false) {
  const isStale = watchIds();
  return inLine(async () => {
    const sketch = openSketch();
    if (!sketch || sketch.id !== id || isStale()) return false;
    const found = await bend(sketch, edit);
    if (typeof found === "string" && !anyway) {
      say(CANT_BEND);
      return false;
    }
    if (!isStill(sketch)) {
      say(CHANGED);
      return false;
    }
    changeSketch(id, () =>
      typeof found !== "string" && found.moves.length
        ? withAllPlaces(found.sketch, found.moves)
        : edit(sketch),
    );
    return true;
  });
}

type Edit = (sketch: Sketch) => Sketch;

/** Whether turning these makes a difference. A circle by itself looks the same. */
export const canShowTurn = (sketch: Sketch, items: string[]) => {
  const points = new Set(sketch.points.map(({ id }) => id));
  return [...withPoints(sketch, items)].filter((id) => points.has(id)).length > 1;
};

let asked = 0;

/** Asks the engine whether these can turn, and gets it ready for that. */
export async function askToTurn(sketch: Sketch, items: string[]) {
  const mine = ++asked;
  set({ held: undefined });
  // The engine only knows one thing to turn, and may not be done with the last one.
  if (landing) await work;
  if (mine !== asked) return;
  const answer = await useServer
    .getState()
    .askSketch("hold_turn", { ...aboutSketch(sketch), items });
  if (mine === asked && typeof answer !== "string") set({ held: { sketch, items, answer } });
}

export function forgetTurn() {
  asked++;
  landTurn();
  if (!landing) stopTurning();
  stopOffering();
  if (get().held) set({ held: undefined });
}

const isStill = (sketch: Sketch) => {
  const now = openSketch();
  return now !== undefined && isSameSketch(now, sketch);
};

const heldWords = (sketch: Sketch, by: string[]) =>
  by.length
    ? `It is held by ${rulesInWords(sketch, by)}.`
    : "Something it hangs together with is in the way.";

// By an exact amount

/** What was typed. Empty is nothing. */
export interface Typed {
  x: string;
  y: string;
  turn: string;
}

/** Moves and turns these by what was typed, as one step to undo with `also`. Says whether it did. */
export function shiftBy({ id }: Sketch, items: string[], typed: Typed, also?: Edit) {
  stopRattle();
  const isStale = watchIds();
  return inLine(async () => {
    // Something else that was asked for just before this can have changed it.
    const sketch = openSketch();
    if (!sketch) return false;
    if (sketch.id === id && !isStale()) return shiftNow(sketch, items, typed, also);
    say(CHANGED);
    return false;
  });
}

const CHANGED = "The sketch was changed meanwhile. Try that again.";

async function shiftNow(sketch: Sketch, items: string[], { x, y, turn }: Typed, also?: Edit) {
  const isMoved = Boolean(x || y);
  const bent = also && (await bend(sketch, also));
  if (typeof bent === "string") {
    say(CANT_BEND);
    return false;
  }
  const from = bent?.sketch ?? sketch;
  const shifted = await useServer.getState().askSketch("shift", {
    ...aboutSketch(from),
    items,
    ...(isMoved && { by: [x || 0, y || 0] as [string | number, string | number] }),
    ...(turn && { turn }),
  });
  if (!openSketch()) return false;
  if (typeof shifted === "string") {
    say(shifted);
    return false;
  }
  if (!isStill(sketch)) {
    say(CHANGED);
    return false;
  }
  if (!shifted.place) {
    useSolving.setState({ holding: shifted.held_by });
    const { held } = get();
    // Only the turn can be helped.
    if (!isMoved && held?.answer.fix && isSameSketch(held.sketch, sketch)) offer();
    say(`This can't ${isMoved ? "move" : "turn"} that far. ${heldWords(sketch, shifted.held_by)}`);
    return false;
  }
  dim();
  const { points, radii } = shifted.place;
  const next = withPlaces(
    turnAlong(bent?.sketch ?? asShown(sketch), items, shifted.angle ?? 0),
    shifted.place,
    items,
  );
  const moves = [...Object.keys(points), ...Object.keys(radii), ...(bent?.moves ?? [])];
  dropPiece();
  if (moves.length || also)
    changeSketch(sketch.id, () => (moves.length ? withAllPlaces(next, moves) : next));
  return true;
}

// With the round handle

let wanted: number | undefined;
let work: Promise<void> = Promise.resolve();
let isWorking = false;

async function follow(held: Held) {
  while (wanted !== undefined && get().turning?.held === held) {
    const angle = wanted;
    wanted = undefined;
    const turned = await useServer.getState().askSketch("turn", { angle });
    if (get().turning?.held !== held) return;
    if (typeof turned === "string") {
      stopTurning();
      say(turned);
      return;
    }
    const { sketch, items } = held;
    const { points, radii } = turned.place;
    const moves = [...Object.keys(points), ...Object.keys(radii)];
    const moving = withPlaces(turnAlong(asShown(sketch), items, turned.angle), turned.place, items);
    useEditing.setState({ moving, moves });
    set({ turning: { held, angle: turned.angle } });
  }
}

/** Takes hold of the round handle. Nothing is saved until `letGoOfTurn`. */
export function startTurning(held: Held) {
  stopRattle();
  dim();
  set({ turning: { held, angle: 0 } });
}

/** Turns it to this angle, in degrees from where it started. */
export function turnTo(angle: number) {
  const held = get().turning?.held;
  if (!held) return;
  wanted = angle;
  if (isWorking) return;
  isWorking = true;
  work = follow(held).finally(() => {
    isWorking = false;
  });
}

/** What was let go of, while the last answer about it is on its way. */
let landing: Held | undefined;

/** Saves it as it is turned now, once the engine has caught up. */
export function letGoOfTurn() {
  const held = get().turning?.held;
  landing = held;
  const landed = work.then(() => {
    if (landing === held) saveTurn();
  });
  waitFor(landed);
  return landed;
}

/** Whether something that was let go of isn't saved yet. */
export const isTurnLanding = () => landing !== undefined;

/** Saves what was let go of right away, as it is shown. If nothing is yet, it is saved once it is. */
export function landTurn() {
  if (useEditing.getState().moving) saveTurn();
}

function saveTurn() {
  const held = landing;
  landing = undefined;
  if (!held || get().turning?.held !== held) return;
  const { moving, moves } = useEditing.getState();
  stopTurning();
  dropPiece();
  if (moving && moves.length && isStill(held.sketch))
    changeSketch(held.sketch.id, () => withAllPlaces(moving, moves));
}

/** Puts back what was being turned. Says whether there was anything. */
export function stopTurning() {
  if (!get().turning) return false;
  wanted = undefined;
  landing = undefined;
  set({ turning: undefined });
  useEditing.setState({ moving: undefined, moves: [] });
  return true;
}

/** If someone else changes the sketch meanwhile, theirs stays, and this goes back. */
useServer.subscribe((now, before) => {
  const held = get().turning?.held;
  if (!held || (now.file === before.file && now.connection === before.connection)) return;
  const isLost = now.connection !== before.connection;
  const isSameSize = now.file?.variables === before.file?.variables;
  if (!isLost && isSameSize && isStill(held.sketch)) return;
  stopTurning();
  say(
    isLost
      ? "The connection was lost, so what you turned went back."
      : "The sketch was changed meanwhile, so what you turned went back.",
  );
});

// When it can't turn

/** Lights up what holds it, and offers to change that. */
export function offer() {
  const { held } = get();
  if (!held) return;
  set({ isOffering: true });
  useSolving.setState({ holding: held.answer.held_by });
}

export function stopOffering() {
  if (!get().isOffering) return;
  set({ isOffering: false });
  dim();
}

/** Why it can't turn, what helps, and what that costs. */
export function offerWords({ sketch, items, answer: { held_by: by, fix } }: Held) {
  const why = heldWords(sketch, by);
  if (!fix) return { why, help: "" };
  const mine = withPoints(sketch, items);
  const isLine = (ends: string[]) =>
    ends.length === 1 ||
    sketch.shapes.some(
      (shape) => shape.kind === "line" && ends.includes(shape.start) && ends.includes(shape.end),
    );
  /** Whether its own lines say the same afterwards. */
  const isSwapped = (rule: Sketch["constraints"][number]) =>
    ((rule.kind === "parallel" || rule.kind === "perpendicular") &&
      rule.items.some(isAxis) &&
      rule.items.some((id) => mine.has(id))) ||
    ((rule.kind === "horizontal" || rule.kind === "vertical") &&
      rule.items.every((id) => mine.has(id)) &&
      (isLine(rule.items) ||
        fix.add.some(
          (tie) => tie.kind === "coincident" && tie.items.some((id) => rule.items.includes(id)),
        )));
  const lost = rulesOf(sketch).filter(
    (rule) => fix.remove.includes(rule.id) && ("value" in rule || !isSwapped(rule)),
  );
  const loses = lost.length
    ? `This takes away ${rulesInWords(
        sketch,
        lost.map(({ id }) => id),
      )}.`
    : "";
  const keeps = fix.add.length ? "Its lines stay parallel and square to each other." : "";
  return { why, help: [keeps, loses].filter(Boolean).join(" ") };
}

/** Takes the offer, as one step to undo. */
export function letItTurn() {
  const { held } = get();
  const fix = held?.answer.fix;
  if (!held || !fix) return;
  stopOffering();
  if (!isStill(held.sketch)) return;
  changeSketch(held.sketch.id, (sketch, file) => withFix(file, sketch, fix));
  say("It can turn now. Ctrl+Z takes that back.");
}

/** How far what is being dragged has moved, if all of it moved by the same. */
export function movedBy(sketch: Sketch, moving: Sketch, items: string[]): Position | undefined {
  const [before, after] = [solvedIn(sketch).points, solvedIn(moving).points];
  let by: Position | undefined;
  for (const id of withPoints(sketch, items)) {
    const [from, to] = [before.get(id), after.get(id)];
    if (!from || !to) continue;
    const off: Position = [to[0] - from[0], to[1] - from[1]];
    if (by && Math.hypot(off[0] - by[0], off[1] - by[1]) > 1e-4) return undefined;
    by ??= off;
  }
  return by;
}
