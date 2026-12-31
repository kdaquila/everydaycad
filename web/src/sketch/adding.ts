import type { EcadFile, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { isSame } from "@/isSame";
import { changeSketch, openFile } from "@/state/file";
import { say } from "@/state/window";

import { rulesInWords, rulesOf } from "./rules";
import { isSameSketch } from "./sameSketch";
import { aboutSketch, useSolving } from "./solving";
import { openSketch } from "./state";
import { withSides } from "./whichSide";
import { itemsOf, tiedTo, writeDown } from "./tools/editing/reshape";

/* Adding and changing constraints and dimensions on purpose. The engine tries them first, so nothing breaks. */

type Edit = (sketch: Sketch, file: EcadFile) => Sketch;

interface Options {
  keepRepeats?: boolean;
  /** A last touch once it is solved, that moves nothing, such as where a label goes. */
  finish?: (solved: Sketch, before: Sketch) => Sketch;
}

/** How often to try again when someone else changes the sketch in the meantime. */
const TRIES = 3;

let line: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** Whether something is still being tried, and so isn't in the sketch yet. */
export const isAdding = () => waiting > 0;

/** Does this once nothing is being tried any more, which is right away if nothing is. */
export function afterAdding(then: () => void) {
  if (waiting) void line.then(() => afterAdding(then));
  else then();
}

/**
 * Does something that has to ask the engine first, after whatever else is still being tried. Undo
 * and closing the sketch wait for it.
 */
export function inLine<Result>(work: () => Promise<Result>): Promise<Result> {
  const mine = line.then(work);
  waiting++;
  line = mine.catch(() => {}).then(() => waiting--);
  return mine;
}

/** Undo and closing wait for this too, and so does what is asked for next. It doesn't wait itself. */
export function waitFor(work: Promise<unknown>) {
  waiting++;
  line = Promise.allSettled([line, work]).then(() => waiting--);
}

/** Remembers which ids there are now, to tell later whether they may mean something else by then. */
export function watchIds() {
  const { newIds, name, file } = useServer.getState();
  return () => {
    const now = useServer.getState();
    // With only another name, it is the same file.
    return now.newIds !== newIds || (now.name !== name && now.file !== file);
  };
}

/** Why it wasn't done, or nothing if it was. Empty if there was nothing to do. */
type Refusal = string | undefined;

/** Does the same as `tryRules`, and says why not. Gives back whether it was done. */
export async function tryAdding(edit: Edit, options?: Options) {
  const problem = await tryRules(edit, options);
  if (problem) say(problem);
  return problem === undefined;
}

/**
 * Adds or changes constraints or dimensions in the open sketch, as one step to undo. If they clash
 * with others, those light up, and nothing changes. The same goes if new ones say nothing new,
 * unless `keepRepeats` is on. Gives back why not. One at a time, in the order they were asked for.
 */
export function tryRules(edit: Edit, options: Options = {}): Promise<Refusal> {
  const isStale = watchIds();
  return inLine(() => tryNow(edit, options, isStale));
}

/** `isStale` says whether ids may mean something else by now than when this was asked for. */
async function tryNow(
  edit: Edit,
  { keepRepeats = false, finish = (solved) => solved }: Options,
  isStale: () => boolean,
): Promise<Refusal> {
  for (let count = 0; count < TRIES; count++) {
    if (isStale()) break;
    const file = openFile();
    const sketch = openSketch();
    if (!file || !sketch) return "";
    const next = edit(sketch, file);
    const had = new Map(rulesOf(sketch).map((rule) => [rule.id, rule]));
    const added = rulesOf(next).filter((rule) => !isSame(rule, had.get(rule.id)));
    if (!added.length) return "";
    const isNew = added.some(({ id }) => !had.has(id));
    const ids = added.map(({ id }) => id);
    const looked = await useServer.getState().askSketch("look", { ...aboutSketch(next), new: ids });
    if (typeof looked === "string") return looked;
    if (isStale()) break;
    const now = openSketch();
    if (!now || now.id !== sketch.id) return "";
    if (!isSameSketch(now, sketch)) continue;
    if (!looked.place && !isNew && useSolving.getState().problem) {
      // It was wrong already, and can take more than one change to put right.
      changeSketch(sketch.id, () => next);
      return undefined;
    }
    if (!looked.place) {
      const others = looked.clashing.filter((id) => !ids.includes(id));
      useSolving.setState({ holding: others });
      // What it says about the new ones is with ids that nobody has seen.
      return whyNot(sketch, others, looked.clashing.length ? "" : looked.problem);
    }
    if (looked.adds_nothing && isNew && !keepRepeats) return "The sketch holds that already.";
    const { points, radii, rhos } = looked.place;
    const solved = {
      points: new Map(Object.entries(points)),
      radii: new Map(Object.entries(radii)),
      ...(rhos && { rhos: new Map(Object.entries(rhos)) }),
    };
    const items = added.flatMap(itemsOf);
    useSolving.setState({ holding: [] });
    const written = writeDown(next, solved, tiedTo(next, items));
    changeSketch(sketch.id, () => finish(withSides(written, solved), sketch));
    return undefined;
  }
  return "The sketch was changed meanwhile. Try that again.";
}

export function whyNot(sketch: Sketch, others: string[], problem = "") {
  // It was wrong before this already.
  if (useSolving.getState().problem) return "This sketch has a clash already. Fix that first.";
  return others.length
    ? `That would clash with ${rulesInWords(sketch, others)}. Nothing was changed.`
    : `${problem || "These can't be held that way."} Nothing was changed.`;
}
