import { create } from "zustand";

import { useServer } from "@/server/store";
import { type NewId, newIdOf, oldDocumentId } from "@/state/edits";
import { useFile } from "@/state/file";

import { type Filter, groupKey, partFilter } from "@/steps/rows";

import { jointKey, partKey, rigidGroupKey, stepKey } from "./rows";

/* What the Outline and the Steps panel look like. None of this is in the file. Rows go by their keys. */

/** The two lists. A sketch or plane is in both, with the same key. */
export type ListName = "outline" | "steps";

interface ListState {
  /** The one that was used last. `renaming` and `menu` are about that one. */
  list: ListName;
  folded: ReadonlySet<string>;
  /** Which steps the Steps panel shows. */
  filter: Filter;
  /** The row whose name and description can be typed. */
  renaming?: string;
  /** Whether that starts in the description. */
  isDescribing?: boolean;
  /** The row that was used last, where the arrow keys go on from. */
  cursor?: string;
  /** The row whose menu is open, and where. */
  menu?: { key: string; x: number; y: number };
}

export const useList = create<ListState>(() => ({
  list: "outline",
  folded: new Set(["origin"]),
  filter: "all",
}));
const { getState: get, setState: set } = useList;

export function setFolded(keys: string[], isFolded: boolean) {
  const folded = new Set(get().folded);
  for (const key of keys) {
    if (isFolded) folded.add(key);
    else folded.delete(key);
  }
  set({ folded });
}

/** The key of the same row, once something else has its id. */
function newKey(key: string, ids: NewId[]) {
  const old = oldDocumentId(ids, useFile.getState().currentId);
  const [kind, id = ""] = key.split(" ");
  if (kind === "step") return stepKey(newIdOf(ids, "documents", old, "steps", id));
  if (kind === "joint") return jointKey(newIdOf(ids, "documents", old, "joints", id));
  if (kind === "rigid_group")
    return rigidGroupKey(newIdOf(ids, "documents", old, "rigid_groups", id));
  if (kind === "part") return partKey(newIdOf(ids, "documents", old, "parts", id));
  if (kind === "group") return groupKey(newIdOf(ids, "documents", old, "steps", id));
  // The other rows are the same in every document.
  return key;
}

function followIds(ids: NewId[]) {
  const { folded, renaming, cursor, menu, filter } = get();
  const old = oldDocumentId(ids, useFile.getState().currentId);
  const follow = (key: string | undefined) => key && newKey(key, ids);
  set({
    folded: new Set([...folded].map((key) => newKey(key, ids))),
    renaming: follow(renaming),
    cursor: follow(cursor),
    menu: menu && { ...menu, key: newKey(menu.key, ids) },
    filter: filter.startsWith("part ")
      ? partFilter(newIdOf(ids, "documents", old, "parts", filter.slice("part ".length)))
      : filter,
  });
}

useServer.subscribe((now, was) => {
  if (now.newIds && now.newIds !== was.newIds) followIds(now.newIds);
  if (now.name !== was.name && now.file !== was.file) set(useList.getInitialState(), true);
});
