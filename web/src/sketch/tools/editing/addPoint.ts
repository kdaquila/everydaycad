import { create } from "zustand";

import { areasOf } from "@/area/areas";
import type { Position, Sketch } from "@/format";
import { solvedIn } from "@/sketch/built";
import { linesOf, partOfFirst } from "@/sketch/lines";
import { asShown } from "@/sketch/mirroring";
import { openSketch } from "@/sketch/state";
import { say } from "@/state/window";

import { aroundSplit } from "./aroundSplit";
import { change } from "./changes";
import { type Aim, aheadOfSelection, placeOn, selectItems, useEditing } from "./editing";
import { dropPiece } from "./piece";
import { split, whyNotSplit } from "./reshape";

/* Add a point, from the panel of the selection. It waits for a click on the line that is selected. */

interface AddingPoint {
  /** The line that gets it. */
  id?: string;
  /** Where the mouse is on it, and a click would add the point. */
  at?: Position;
}
export const useAddPoint = create<AddingPoint>(() => ({}));
const { getState: get, setState: set } = useAddPoint;

/** Says whether it was waiting. */
export function stopAddingPoint() {
  if (get().id === undefined) return false;
  set({ id: undefined, at: undefined });
  return true;
}

export function startAddingPoint(id: string) {
  dropPiece();
  set({ id, at: undefined });
}

/** Shows where the point would go. Says whether it is waiting for a click. */
export function aimPoint(sketch: Sketch, spot: Aim) {
  const { id, at: before } = get();
  if (id === undefined) return false;
  const at = placeOn(sketch, id, spot)?.at;
  if (at?.join() !== before?.join()) set({ at });
  return true;
}

/** A click while it waits. Beside the line it goes on waiting, as a thin line is easily missed. */
export function addPointAt(sketch: Sketch, spot: Aim) {
  const { id } = get();
  if (id === undefined) return false;
  const place = placeOn(sketch, id, spot);
  const whyNot = whyNotSplit(sketch, id);
  if (!place) say("Click on the line itself, where the point should go. Esc stops.");
  else if (place.along <= 0 || place.along >= 1)
    say("The line has a point there already. Click further along it.");
  else {
    stopAddingPoint();
    if (whyNot) say(whyNot);
    else addPoint(id, place.along);
  }
  return true;
}

function addPoint(id: string, along: number) {
  const sketch = openSketch();
  if (!sketch) return;
  const [areas, lines] = [areasOf(sketch.id), linesOf(sketch)];
  let halves: ReturnType<typeof split>;
  change(
    (now, file) => {
      const { points, rhos } = solvedIn(now);
      halves = split(file, asShown(now), points, id, along, rhos);
      return halves?.sketch ?? now;
    },
    (around) => (halves ? aroundSplit(id, halves.second, along, areas, lines)(around) : around),
    () => {
      if (!halves) return undefined;
      const { sketch: next, point, second } = halves;
      return { split: [id, second], cut: { point, part: partOfFirst(next, id, second) } };
    },
  );
  if (halves) selectItems([halves.point]);
}

aheadOfSelection.push((follow) => {
  const { id } = get();
  if (id !== undefined) set({ id: follow(id) });
});
/** Anything else that is selected ends it, and so does leaving the sketch. */
useEditing.subscribe(({ selected }, before) => {
  if (selected !== before.selected && selected.join() !== get().id) stopAddingPoint();
});
