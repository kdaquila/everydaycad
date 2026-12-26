import { create } from "zustand";

import type { Thing } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useFile } from "@/state/file";

import { openDocument, shownParts } from "./open";

/** Something you can select. Its name is the engine's, or the id of a step. */
export type Picked = Thing | { kind: "step"; part: string; name: string };

interface Selection {
  selected: Picked[];
  /** What the mouse is over in the view. */
  hovered: Picked | null;
}

export const useSelection = create<Selection>(() => ({ selected: [], hovered: null }));
const { getState: get, setState: set } = useSelection;

export const isSame = (a: Picked | null, b: Picked | null) =>
  a?.kind === b?.kind && a?.part === b?.part && a?.name === b?.name;

export const isIn = (list: Picked[], thing: Picked) => list.some((each) => isSame(each, thing));

/** Selects one thing, or nothing. Adding switches the thing on or off, and keeps the others. */
export function select(thing: Picked | null, adding = false) {
  const { selected } = get();
  if (!adding) set({ selected: thing ? [thing] : [] });
  else if (thing && isIn(selected, thing))
    set({ selected: selected.filter((each) => !isSame(each, thing)) });
  else if (thing) set({ selected: [...selected, thing] });
}

export function hover(thing: Picked | null) {
  if (!isSame(thing, get().hovered)) set({ hovered: thing });
}

/** Pieces that nothing tells apart are only counted, so the next rebuild may count differently. */
const isOnlyCounted = (name: string) => /\(\d+ of \d+\)$/.test(name);

/** The same thing in a rebuilt part, or nothing if its name no longer fits exactly one. */
function findAgain(thing: Picked, solid: Solid | undefined): Picked[] {
  if (!solid || isOnlyCounted(thing.name)) return [];
  if (thing.kind === "part") return [thing];
  const list = { face: solid.faces, edge: solid.edges, corner: solid.corners, step: [] }[
    thing.kind
  ];
  if (list.some(({ name }) => name === thing.name)) return [thing];
  // A face that was joined to another one goes by the older name of the two.
  const joined = solid.faces.filter(({ names }) => names.includes(thing.name));
  if (thing.kind !== "face" || joined.length !== 1 || !joined[0]) return [];
  return [{ ...thing, name: joined[0].name }];
}

/** Keeps what is still there after the file or its solids changed. */
function refresh() {
  const { selected, hovered } = get();
  if (!selected.length && !hovered) return;
  const solids = new Map(shownParts().map(({ solid }) => [solid.id, solid]));
  const steps = new Set(openDocument()?.steps.map(({ id }) => id));
  const keep = (thing: Picked) =>
    thing.kind === "step"
      ? steps.has(thing.name)
        ? [thing]
        : []
      : findAgain(thing, solids.get(thing.part));
  set({ selected: selected.flatMap(keep), hovered: hovered && (keep(hovered)[0] ?? null) });
}

useServer.subscribe((now, before) => {
  if (now.solids !== before.solids || now.file !== before.file) refresh();
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) refresh();
});
