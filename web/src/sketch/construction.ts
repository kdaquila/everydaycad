import type { Sketch } from "@/format";

import { afterAdding } from "./adding";
import { settleTool } from "./mode";
import { openSketch, useSketch } from "./state";
import { useEditing } from "./tools/editing/editing";
import { change } from "./tools/editing/changes";
import { dropPiece } from "./tools/editing/piece";
import { switchConstruction } from "./tools/editing/reshape";

/*
 * The tool Construction. It switches what is selected, or else whether new lines are construction
 * lines. The tools that draw ask `isConstruction` in `state.ts` for that.
 */

/** What is selected, unless a tool is in use. What that has picked is for the tool. */
function selectedNow() {
  const { open, tool } = useSketch.getState();
  return open && !tool ? useEditing.getState().selected : [];
}

const shapesIn = (sketch: Sketch | undefined, ids: string[]) =>
  sketch?.shapes.filter(({ id }) => ids.includes(id)).map(({ id }) => id) ?? [];

export function whyNotConstruction() {
  const { open, isConstruction } = useSketch.getState();
  if (!open) return "Open a sketch first.";
  const selected = selectedNow();
  if (!selected.length || shapesIn(openSketch(), selected).length) return undefined;
  const others = isConstruction ? "stop drawing new ones that way" : "draw new ones that way";
  return `Only lines and curves can be construction lines. To ${others}, click beside everything first.`;
}

export function runConstruction() {
  if (!selectedNow().length) {
    useSketch.setState(({ isConstruction }) => ({ isConstruction: !isConstruction }));
    return;
  }
  // A drag that was only just let go of comes first, or it would be lost.
  settleTool();
  // Something else can be selected by the time that nothing is being tried any more.
  const selected = selectedNow();
  // It is about the whole line, also after a second click on a piece of it.
  dropPiece();
  afterAdding(() => {
    const ids = shapesIn(openSketch(), selected);
    if (ids.length) change((now) => switchConstruction(now, ids));
  });
}

/** It goes off with the sketch, whichever way that closes. */
useSketch.subscribe(({ open, isConstruction }) => {
  if (!open && isConstruction) useSketch.setState({ isConstruction: false });
});
