import { create } from "zustand";

import { seenDocument } from "@/hiding/leftOut";
import type { Thing } from "@/server/messages";
import type { Face, Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { newIdOf, oldDocumentId, withNewIds } from "@/state/edits";
import { currentDocument, useFile } from "@/state/file";

import { fits } from "./fits";
import { shownParts } from "./open";

/**
 * Something you can select. Its name is the engine's, or the id of a step, joint or rigid group. What
 * every document has at its origin goes by the names in `origin.ts`.
 */
export type Picked =
  | Thing
  | { kind: "step"; part: string; name: string }
  | { kind: "joint"; part: string; name: string }
  | { kind: "rigid_group"; part: string; name: string }
  | { kind: "origin"; part: string; name: string };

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

/** Whether a face, or a piece of it, is what a step made. */
export const isMadeBy = (step: string, { names }: Face) =>
  names.some((name) => name.startsWith(`${step}/`));

/** Whether a step put a thread on a face. */
export const isThreadedBy = (step: string, { threads }: Face) => threads?.includes(step) === true;

/** Pieces that nothing tells apart are only counted, so the next rebuild may count differently. */
export const isOnlyCounted = (name: string) => /\(\d+ of \d+\)$/.test(name);

/** Whether a mesh still has a point right there. It can be of another file or in another unit now. */
function isStillThere({ mesh }: Solid, name: string) {
  const drawn = mesh?.drawn ?? [];
  const [x = 0, y = 0, z = 0] = name.split(" ").map(Number);
  // It was rounded for its name, and has about seven digits itself.
  const slack = 1e-3 + 1e-6 * Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  for (let i = 0; i < drawn.length; i += 3)
    if (
      Math.abs(drawn[i]! - x) < slack &&
      Math.abs(drawn[i + 1]! - y) < slack &&
      Math.abs(drawn[i + 2]! - z) < slack
    )
      return true;
  return false;
}

/**
 * The same thing in a rebuilt part, or nothing if its name no longer fits exactly one. It may go by
 * another name now, such as when faces were joined.
 */
export function findAgain(thing: Picked, solid: Solid | undefined): Picked[] {
  if (!solid || isOnlyCounted(thing.name)) return [];
  if (thing.kind === "spot") return isStillThere(solid, thing.name) ? [thing] : [];
  const { faces, edges, corners } = solid;
  const list = {
    face: faces,
    edge: edges,
    corner: corners,
    part: [],
    step: [],
    joint: [],
    rigid_group: [],
    origin: [],
  }[thing.kind];
  const [found, ...others] = list.filter((each) => fits(thing.name, each, faces));
  return found && !others.length ? [{ ...thing, name: found.name }] : [];
}

/** Keeps what is still there after the file, its solids or what shows of them changed. */
export function refreshSelection() {
  const { selected, hovered } = get();
  if (!selected.length && !hovered) return;
  const solids = new Map(shownParts().map(({ solid }) => [solid.id, solid]));
  // Parts and steps are also in the list when they have no shape yet. All steps are, unlike parts.
  const document = currentDocument();
  const { steps = [], joints = [], rigid_groups = [] } = document ?? {};
  const parts = seenDocument()?.parts ?? [];
  const keep = (thing: Picked) => {
    if (thing.kind === "origin") return document ? [thing] : [];
    if (thing.kind === "step") return steps.some(({ id }) => id === thing.name) ? [thing] : [];
    if (thing.kind === "joint") return joints.some(({ id }) => id === thing.name) ? [thing] : [];
    if (thing.kind === "rigid_group")
      return rigid_groups.some(({ id }) => id === thing.name) ? [thing] : [];
    if (thing.kind === "part") return parts.some(({ id }) => id === thing.part) ? [thing] : [];
    return findAgain(thing, solids.get(thing.part));
  };
  set({ selected: selected.flatMap(keep), hovered: hovered && (keep(hovered)[0] ?? null) });
}

let followed = useServer.getState().newIds;

useServer.subscribe((now, before) => {
  followed = now.newIds;
  if (now.newIds && now.newIds !== before.newIds) {
    const ids = now.newIds;
    const old = oldDocumentId(ids, useFile.getState().currentId);
    const document = before.file?.documents.find((each) => each.id === old);
    if (!document) return;
    const follow = (thing: Picked) => ({
      ...withNewIds({ part: thing.part }, document, ids),
      name:
        thing.kind === "step" || thing.kind === "joint" || thing.kind === "rigid_group"
          ? newIdOf(ids, "documents", old, `${thing.kind}s`, thing.name)
          : withNewIds({ on: thing.name }, document, ids).on,
    });
    const { selected, hovered } = get();
    set({
      selected: selected.map((thing) => ({ ...thing, ...follow(thing) })),
      hovered: hovered && { ...hovered, ...follow(hovered) },
    });
  }
  if (now.solids !== before.solids || now.file !== before.file) refreshSelection();
});
useFile.subscribe((now, before) => {
  // With new ids, what is selected gets those first, right after this.
  if (now.currentId !== before.currentId && useServer.getState().newIds === followed)
    refreshSelection();
});
