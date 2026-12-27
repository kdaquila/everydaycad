import { create } from "zustand";

import type { EcadFile, Position, Sketch } from "@/format";
import type { AreaPicks, TrimCut } from "@/server/messages";
import { useServer } from "@/server/store";
import { inLine } from "@/sketch/adding";
import { useBuilt } from "@/sketch/built";
import { isOutside, outsideOf } from "@/sketch/outside";
import { aboutSketch } from "@/sketch/solving";
import { openSketch } from "@/sketch/state";
import { itemIds } from "@/state/edits";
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
  /** The names of planes that move along, as they are measured from where the line starts. */
  moves?: string[];
}

export const usePiece = create<{ piece?: Piece }>(() => ({}));
const now = () => usePiece.getState().piece;
/** Every click has its own `at`, while the line can get another id. */
const isOf = (piece: Piece) => now()?.at === piece.at;

/** What came of a question. With "whole", nothing crosses the line. */
type Outcome = "piece" | "whole" | "nothing";
/** The question under way, or the last one. */
let asking: Promise<Outcome> = Promise.resolve("nothing");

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
  asking = ask(piece);
}

const shapeIn = (sketch: Sketch, id: string) => sketch.shapes.find((shape) => shape.id === id);

/** The areas that extrudes take of a sketch, as those can go by other names without the piece. */
const picksOf = (sketch: Sketch): AreaPicks =>
  Object.fromEntries(
    currentDocument()?.steps.flatMap((step) =>
      step.kind === "extrude" && step.sketch === sketch.id && step.areas
        ? [[step.id, step.areas.map(({ around }) => around)]]
        : [],
    ) ?? [],
  );

const planesOn = (sketch: Sketch, id: string) =>
  currentDocument()?.steps.filter(
    (step) => step.kind === "plane" && step.place.on === `${sketch.id}/${id}`,
  ) ?? [];

const startOf = (sketch: Sketch, id: string) => {
  const shape = shapeIn(sketch, id);
  return shape?.kind === "line" ? shape.start : undefined;
};

/** Asks what the piece is, again and again if the file changes meanwhile. */
async function ask(piece: Piece): Promise<Outcome> {
  const file = openFile();
  const sketch = openSketch();
  const shape = sketch && shapeIn(sketch, piece.id);
  if (!file || !shape) return "nothing";
  const planes = planesOn(sketch, piece.id);
  const newId = itemIds(file, sketch);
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
    keep_start: planes.length > 0,
  });
  const still = now();
  if (!still || !isOf(piece)) return "nothing";
  if (openFile() !== file) return ask(still);
  if (typeof reply === "string") {
    losePiece(piece);
    say(reply);
    return "nothing";
  }
  if (!reply.cut) {
    losePiece(piece);
    say(`Nothing crosses this ${NAMES[shape.kind]}, so it's all one piece.`);
    return "whole";
  }
  const hasMoved = startOf(sketch, piece.id) !== startOf(reply.cut.sketch, piece.id);
  const moves = hasMoved ? planes.map(({ name }) => name) : [];
  usePiece.setState({ piece: { ...piece, cut: reply.cut, file, moves } });
  useEditing.setState({ doomed: goingIn(sketch, reply.cut.sketch) });
  return "piece";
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
});

/** The piece stays picked when something changes, but it may not be the same any more. */
function askAgain() {
  const piece = now();
  if (piece) asking = ask(piece);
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
  if (piece.file === openFile()) put(piece);
  else void inLine(() => finish(piece));
  return true;
}

async function finish(piece: Piece) {
  let outcome: Outcome = "nothing";
  // Another question can have been asked while waiting for this one.
  for (let last; last !== asking;) {
    last = asking;
    outcome = await last;
  }
  const found = now();
  if (found && isOf(piece)) put(found);
  // Someone who was quick meant all of it. But not once they have seen a piece.
  else if (outcome === "whole" && !piece.cut && isSelected(piece.id))
    deleteItems([piece.id], false);
}

function put({ id, cut, moves }: Piece) {
  const sketch = openSketch();
  const shape = sketch && shapeIn(sketch, id);
  if (!cut || !shape) return;
  const lost = lostWords(sketch, cut.sketch);
  selectItems([]);
  putTrimmed(cut.sketch, cut.picks);
  const what = `a piece of the ${NAMES[shape.kind]}${lost ? `, with ${lost}` : ""}`;
  const free = cut.not_held
    ? " Where it met the curve, the new end is loose, as nothing can be held to a curve yet."
    : "";
  const along = moves?.length ? ` ${moves.join(", ")} moved along.` : "";
  say(`Deleted ${what}. Ctrl+Z brings it back.${along}${free}`);
}
