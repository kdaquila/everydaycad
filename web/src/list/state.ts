import { create } from "zustand";

import { useServer } from "@/server/store";

/* What the list of parts looks like. None of this is in the file. Rows go by the keys in `rows.ts`. */

interface ListState {
  folded: ReadonlySet<string>;
  renaming?: string;
  /** The row that was used last, where the arrow keys go on from. */
  cursor?: string;
  /** The row whose menu is open, and where. */
  menu?: { key: string; x: number; y: number };
}

export const useList = create<ListState>(() => ({ folded: new Set() }));
const { getState: get, setState: set } = useList;

export function setFolded(keys: string[], isFolded: boolean) {
  const folded = new Set(get().folded);
  for (const key of keys) {
    if (isFolded) folded.add(key);
    else folded.delete(key);
  }
  set({ folded });
}

useServer.subscribe((now, was) => {
  if (now.name !== was.name && now.file !== was.file) set(useList.getInitialState(), true);
});
