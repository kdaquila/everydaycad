import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { currentDocument, openFile } from "@/state/file";

/** Whether the engine is done with the file as it is now, so that it says where the joints have the parts. */
export const isSavedBuilt = () => useBuilt.getState().file === openFile();

/**
 * The solids without what is being made. That is in the way of what it is made on, such as a hole that
 * takes its own spot out of the face. So clicks go by these.
 */
export function savedSolids(): Solid[] {
  const ids = new Set(currentDocument()?.parts.map(({ id }) => id));
  return useServer.getState().solids?.parts.filter(({ id }) => ids.has(id)) ?? [];
}
