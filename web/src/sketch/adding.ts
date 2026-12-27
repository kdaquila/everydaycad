import type { EcadFile, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { changeSketch, openFile } from "@/state/file";
import { say } from "@/state/window";

import { rulesInWords, rulesOf } from "./rules";
import { isSameSketch } from "./sameSketch";
import { aboutSketch, useSolving } from "./solving";
import { openSketch } from "./state";
import { itemsOf, tiedTo, writeDown } from "./tools/editing/reshape";

/* Adding constraints and dimensions on purpose. The engine tries them first, so nothing breaks. */

type Edit = (sketch: Sketch, file: EcadFile) => Sketch;

/** How often to try again when someone else changes the sketch in the meantime. */
const TRIES = 3;

let line: Promise<unknown> = Promise.resolve();

/**
 * Adds constraints or dimensions to the open sketch, as one step to undo. If they clash with others,
 * those light up, and nothing changes. The same goes if they say nothing new, unless `keepRepeats`
 * is on. Gives back whether they were added. One at a time, in the order they were asked for.
 */
export function tryAdding(edit: Edit, { keepRepeats = false } = {}): Promise<boolean> {
  const { newIds, name } = useServer.getState();
  const isStale = () => {
    const now = useServer.getState();
    return now.newIds !== newIds || now.name !== name;
  };
  const mine = line.then(() => tryNow(edit, keepRepeats, isStale));
  line = mine.catch(() => {});
  return mine;
}

/** `isStale` says whether ids may mean something else by now than when this was asked for. */
async function tryNow(edit: Edit, keepRepeats: boolean, isStale: () => boolean): Promise<boolean> {
  for (let count = 0; count < TRIES; count++) {
    if (isStale()) break;
    const file = openFile();
    const sketch = openSketch();
    if (!file || !sketch) return false;
    const next = edit(sketch, file);
    const had = new Set(rulesOf(sketch).map(({ id }) => id));
    const added = rulesOf(next).filter(({ id }) => !had.has(id));
    if (!added.length) return false;
    const ids = added.map(({ id }) => id);
    const looked = await useServer.getState().askSketch("look", { ...aboutSketch(next), new: ids });
    if (typeof looked === "string") {
      say(looked);
      return false;
    }
    if (isStale()) break;
    const now = openSketch();
    if (!now || now.id !== sketch.id) return false;
    if (!isSameSketch(now, sketch)) continue;
    if (!looked.place) {
      const others = looked.clashing.filter((id) => !ids.includes(id));
      useSolving.setState({ holding: others });
      // What it says about the new ones is with ids that nobody has seen.
      say(whyNot(sketch, others, looked.clashing.length ? "" : looked.problem));
      return false;
    }
    if (looked.adds_nothing && !keepRepeats) {
      say("The sketch holds that already.");
      return false;
    }
    const { points, radii } = looked.place;
    const solved = {
      points: new Map(Object.entries(points)),
      radii: new Map(Object.entries(radii)),
    };
    const items = added.flatMap(itemsOf);
    useSolving.setState({ holding: [] });
    changeSketch(sketch.id, () => writeDown(next, solved, tiedTo(next, items)));
    return true;
  }
  say("The sketch was changed meanwhile. Try that again.");
  return false;
}

function whyNot(sketch: Sketch, others: string[], problem = "") {
  // It was wrong before this already.
  if (useSolving.getState().problem) return "This sketch has a clash already. Fix that first.";
  return others.length
    ? `That would clash with ${rulesInWords(sketch, others)}. Nothing was changed.`
    : `${problem || "These can't be held that way."} Nothing was changed.`;
}
