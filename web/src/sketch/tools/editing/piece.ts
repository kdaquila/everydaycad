import { create } from "zustand";

import type { EcadFile, Position, Sketch } from "@/format";
import type { AreaPicks, TrimCut } from "@/server/messages";
import { useServer } from "@/server/store";
import { inLine } from "@/sketch/adding";
import { useBuilt } from "@/sketch/built";
import { isOutside, outsideOf } from "@/sketch/outside";
import { sayWhatLost } from "@/sketch/shown";
import { aboutSketch } from "@/sketch/solving";
import { openSketch, useSketch } from "@/sketch/state";
import { goesByMiddle, isFromSketch, itemIds, leansOn } from "@/state/edits";
import { currentDocument, openFile, putTrimmed } from "@/state/file";
import { say } from "@/state/window";

import { aheadOfSelection, selectItems, useEditing } from "./editing";
import { deleteItems, goingIn, lostWords, NAMES } from "./Menus";

/*
 * A piece of the line that is selected, between the nearest crossings, picked with a second click.
 * The engine finds it, and says what the sketch is without it. Nothing changes until Delete.
 */

export interface Piece {
  /** The line, arc, circle or curve. That stays selected. */
  id: string;
  /** Where it was clicked. */
  at: Position;
  /** What the engine said, and the file that was about. After a change, this is asked again. */
  cut?: TrimCut;
  file?: EcadFile;
  /** The names of planes and such that move along, as they count from its start or middle. */
  moves?: string[];
  /** What to say about the ones that use a point which goes with the piece. */
  lost?: string;
}

export const usePiece = create<{ piece?: Piece }>(() => ({}));
const now = () => usePiece.getState().piece;
/** Every click has its own `at`, while the line can get another id. */
const isOf = (piece: Piece) => now()?.at === piece.at;

/** The pieces that Delete was pressed for, while the engine still has to say what they are. */
const leaving = new Set<Piece>();

/** Goes back to the whole line. Says whether there was a piece. */
export function dropPiece() {
  if (!now()) return false;
  usePiece.setState({ piece: undefined });
  useEditing.setState({ doomed: [] });
  return true;
}

/** Without a piece to show any more. The next Delete mustn't take the whole line instead. */
function losePiece(piece: Piece) {
  dropPiece();
  if (piece.cut) selectItems([]);
}

/** Picks the piece of this shape that was clicked. The shape is the one thing that is selected. */
export function pickPiece(id: string, at: Position) {
  dropPiece();
  const piece = { id, at };
  usePiece.setState({ piece });
  void ask(piece);
}

const shapeIn = (sketch: Sketch, id: string) => sketch.shapes.find((shape) => shape.id === id);

/** The areas that other steps take of a sketch, as those can go by other names without the piece. */
const picksOf = (sketch: Sketch): AreaPicks =>
  Object.fromEntries(
    currentDocument()?.steps.flatMap((step) =>
      isFromSketch(step) && step.sketch === sketch.id && step.areas
        ? [[step.id, step.areas.map(({ around }) => around)]]
        : [],
    ) ?? [],
  );

/** What moves along with the start of a line, and what does with its middle. */
function measuredFrom(sketch: Sketch, id: string) {
  const [steps, line] = [currentDocument()?.steps ?? [], `${sketch.id}/${id}`];
  return {
    leaning: steps.filter((step) => leansOn(step, line)),
    halfway: steps.filter((step) => goesByMiddle(step, line)),
  };
}

/** What can't work any more once the sketch is like this. */
function lostBy(sketch: Sketch, after: Sketch) {
  const document = currentDocument();
  const steps = document?.steps.map((step) => (step.id === sketch.id ? after : step)) ?? [];
  return document && sayWhatLost(sketch, { ...document, steps });
}

const startOf = (sketch: Sketch, id: string) => {
  const shape = shapeIn(sketch, id);
  return shape?.kind === "line" ? shape.start : undefined;
};

type Found = Pick<Piece, "cut" | "file" | "moves" | "lost"> | { why: string; isWhole?: boolean };

/**
 * Asks what the piece is, again and again if the file changes meanwhile. `current` is the piece with
 * the id that its line has by then, or nothing if nobody wants to know any more.
 */
async function find(current: () => Piece | undefined): Promise<Found | undefined> {
  for (;;) {
    const piece = current();
    const file = openFile();
    const sketch = openSketch();
    const shape = piece && sketch && shapeIn(sketch, piece.id);
    if (!file || !shape) return undefined;
    const { leaning, halfway } = measuredFrom(sketch, piece.id);
    const newId = itemIds(file, sketch);
    // oxlint-disable-next-line no-await-in-loop -- Every try needs the file as it is by then.
    const reply = await useServer.getState().askSketch("trim", {
      ...aboutSketch(sketch),
      item: piece.id,
      at: piece.at,
      new_ids: {
        points: [newId("p"), newId("p")],
        shape: newId({ line: "l", arc: "a", circle: "a", curve: "s" }[shape.kind]),
        constraints: [newId("c"), newId("c")],
      },
      picks: picksOf(sketch),
      keep_start: leaning.length > 0,
    });
    if (!current()) return undefined;
    if (openFile() !== file) continue;
    if (typeof reply === "string") return { why: reply };
    if (!reply.cut)
      return {
        why: `Nothing crosses this ${NAMES[shape.kind]}, so it's all one piece.`,
        isWhole: true,
      };
    const hasMoved = startOf(sketch, piece.id) !== startOf(reply.cut.sketch, piece.id);
    const moving = hasMoved ? [...leaning, ...halfway] : halfway;
    return {
      cut: reply.cut,
      file,
      moves: moving.map(({ name }) => name),
      lost: lostBy(sketch, reply.cut.sketch),
    };
  }
}

/** Finds out what the piece is, and shows it. */
async function ask(piece: Piece) {
  const found = await find(() => (isOf(piece) ? now() : undefined));
  const still = now();
  if (!found || !still) return;
  if ("why" in found) {
    losePiece(piece);
    say(found.why);
    return;
  }
  usePiece.setState({ piece: { ...still, ...found } });
  const sketch = openSketch();
  if (sketch && found.cut) useEditing.setState({ doomed: goingIn(sketch, found.cut.sketch) });
}

const isSelected = (id: string) => {
  const { selected } = useEditing.getState();
  return selected.length === 1 && selected[0] === id;
};
useEditing.subscribe((state, before) => {
  const piece = now();
  if (piece && state.selected !== before.selected && !isSelected(piece.id)) dropPiece();
});

aheadOfSelection.push((follow) => {
  const piece = now();
  if (piece) usePiece.setState({ piece: { ...piece, id: follow(piece.id) } });
  for (const each of leaving) each.id = follow(each.id);
});

/** The piece stays picked when something changes, but it may not be the same any more. */
function askAgain() {
  const piece = now();
  if (piece) void ask(piece);
}
useServer.subscribe((state, before) => {
  if (state.file !== before.file) askAgain();
});
useBuilt.subscribe((state, before) => {
  // An edge that the sketch is tied to can be somewhere else now.
  const sketch = state.sketches === before.sketches ? undefined : openSketch();
  if (sketch && Object.keys(outsideOf(sketch)).some(isOutside)) askAgain();
});

/** Deletes the piece, once the engine has said what that is. Says whether there is one. */
export function deletePiece() {
  const piece = now();
  if (!piece) return false;
  if (piece.file === openFile()) {
    put(piece);
    return true;
  }
  // From here on it doesn't matter what is selected, and another Delete isn't about this.
  const mine = { ...piece };
  leaving.add(mine);
  selectItems([]);
  void inLine(() => finish(mine));
  return true;
}

async function finish(piece: Piece) {
  const found = await find(() => (leaving.has(piece) ? piece : undefined));
  leaving.delete(piece);
  if (!found) return;
  if (!("why" in found)) put({ ...piece, ...found });
  // Someone who was quick meant all of it. But not once they have seen a piece.
  else if (found.isWhole && !piece.cut) deleteItems([piece.id], false);
  else say(found.why);
}

/** In another sketch, the same id is something else. */
useSketch.subscribe((state) => {
  if (!state.open) leaving.clear();
});

function put({ id, cut, moves, lost: needs }: Piece) {
  const sketch = openSketch();
  const shape = sketch && shapeIn(sketch, id);
  if (!cut || !shape) return;
  const lost = lostWords(sketch, cut.sketch);
  if (isSelected(id)) selectItems([]);
  putTrimmed(cut.sketch, cut.picks);
  const what = `a piece of the ${NAMES[shape.kind]}${lost ? `, with ${lost}` : ""}`;
  const free = cut.not_held
    ? " Where it met the curve, the new end is loose, as nothing can be held to a curve yet."
    : "";
  const along = moves?.length ? ` ${moves.join(", ")} moved along.` : "";
  say(`Deleted ${what}. Ctrl+Z brings it back.${along}${needs ? ` ${needs}` : ""}${free}`);
}
