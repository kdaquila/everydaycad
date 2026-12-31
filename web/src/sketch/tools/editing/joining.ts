import type { EcadFile, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { inLine, watchIds, whyNot } from "@/sketch/adding";
import { isSameSketch } from "@/sketch/sameSketch";
import { aboutSketch, useSolving } from "@/sketch/solving";
import { openSketch } from "@/sketch/state";
import { withOldSides } from "@/sketch/whichSide";
import { itemIds, usesPoint } from "@/state/edits";
import { changeSketch, currentDocument, openFile, putJoined } from "@/state/file";
import { say } from "@/state/window";

import { lostWords } from "./changes";
import { selectItems, useEditing } from "./editing";

/*
 * One point in place of two ends, and an end for each line in place of one point. The engine says what
 * the sketch is then, so that the Python API does the same.
 */

const FIELDS = ["start", "end", "center", "corner"];

const usesIn = (shape: Sketch["shapes"][number], point: string) =>
  Object.entries(shape).filter(([field, id]) => id === point && FIELDS.includes(field));

/** How many lines, arcs, circles and curves are drawn with a point. One that closes there counts twice. */
export const sharing = (sketch: Sketch, point: string) =>
  sketch.shapes.flatMap((shape) => usesIn(shape, point)).length;

/** Why a point can't be taken apart. A drawing that is one piece would hold every new end where it is. */
export function whyNotSeparate(sketch: Sketch, point: string) {
  const drawings = sketch.shapes
    .filter(({ drawing }) => drawing !== undefined)
    .flatMap((shape) => usesIn(shape, point).map(() => shape.drawing));
  return new Set(drawings).size < drawings.length
    ? "This is in a drawing that is held as one piece. Let go of it first."
    : undefined;
}

/** How often to try again when someone else changes the sketch in the meantime. */
const TRIES = 3;

/**
 * Asks the engine, and puts in what it says. Again if the sketch or what was made from it changed
 * meanwhile. `ask` gives back what to do then, or why it can't be.
 */
function carryOut(ask: (sketch: Sketch, file: EcadFile) => Promise<string | (() => void)>) {
  const isStale = watchIds();
  return inLine(async () => {
    for (let count = 0; count < TRIES && !isStale(); count++) {
      const file = openFile();
      const sketch = openSketch();
      if (!file || !sketch) return;
      // oxlint-disable-next-line no-await-in-loop -- Every try needs the file as it is by then.
      const found = await ask(sketch, file);
      const now = openSketch();
      if (now?.id !== sketch.id) return;
      if (isStale()) break;
      if (openFile() !== file && !(typeof found === "string" && isSameSketch(now, sketch)))
        continue;
      if (typeof found !== "string") found();
      else if (found) say(found);
      return;
    }
    say("The sketch was changed meanwhile. Try that again.");
  });
}

/** Makes one point of two ends. It is the first of them, unless later steps only go by the other. */
export const joinEnds = (a: string, b: string) =>
  carryOut(async (sketch, file) => {
    const document = currentDocument();
    if (!document) return "";
    const isUsed = (id: string) => usesPoint(file, document, sketch.id, id);
    const [kept, gone] = isUsed(b) && !isUsed(a) ? [b, a] : [a, b];
    const reply = await useServer
      .getState()
      // A distance can be to another point after this, so it says its side first.
      .askSketch("join", { ...aboutSketch(withOldSides(sketch, sketch)), kept, gone });
    if (typeof reply === "string") return reply;
    const { sketch: next, clashing, problem } = reply;
    if (!next) {
      useSolving.setState({ holding: clashing });
      return whyNot(sketch, clashing, problem);
    }
    return () => {
      useSolving.setState({ holding: [] });
      const { selected } = useEditing.getState();
      putJoined(next, gone, kept);
      if (selected.includes(gone)) selectItems([kept]);
      const lost = lostWords(sketch, next);
      const why = lost && ` That took ${lost} with it, as the one point says the same.`;
      say(`The two ends are one point now.${why} Ctrl+Z brings back two.`);
    };
  });

/** Gives every line at a point an end of its own. The one drawn first keeps what holds the point. */
export const separate = (point: string) =>
  carryOut(async (sketch, file) => {
    const many = sharing(sketch, point);
    if (many < 2) return "";
    const newId = itemIds(file, sketch);
    const reply = await useServer.getState().askSketch("separate", {
      ...aboutSketch(sketch),
      point,
      new_ids: Array.from({ length: many - 1 }, () => newId("p")),
    });
    if (typeof reply === "string") return reply;
    return () => {
      changeSketch(sketch.id, () => reply.sketch);
      const lost = lostWords(sketch, reply.sketch);
      say(
        `There are ${many} ends here now, so each can be dragged away.${lost ? ` That took ${lost} with it.` : ""} Ctrl+Z makes them one again.`,
      );
    };
  });
