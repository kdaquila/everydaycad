import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";

import { useBuilt } from "@/sketch/built";
import { openFile } from "@/state/file";

import { baseDocument, madeNow } from "./made";

/*
 * The solids from before the open panel made anything. What is being made is in the way of what it is
 * made on, such as a hole that takes its own spot out of the face. So clicks go by these.
 */

let before: Solids | null = null;

function note() {
  if (!madeNow()) before = useServer.getState().solids;
}
note();
useServer.subscribe(note);

/** All that the engine said about the file then. */
export function builtBefore() {
  note();
  return before;
}

/** Whether that is about the file as it is now, so that it says where the joints have the parts. */
export const isBaseBuilt = () => madeNow() !== undefined || useBuilt.getState().file === openFile();

export function solidsBefore(): Solid[] {
  note();
  const ids = new Set(baseDocument()?.parts.map(({ id }) => id));
  return before?.parts.filter(({ id }) => ids.has(id)) ?? [];
}
