import { create } from "zustand";

import type { FoundSolid } from "@/state/edits";

/** What the server found in a file, once it keeps that. */
export interface Found {
  /** What it is called in the folder `imports`. */
  name: string;
  solids: FoundSolid[];
  /** What was left out of it, or is broken in it. */
  warnings: string[];
}

export interface Draft {
  /** What someone picked, as it is called on their computer. Empty while it is the file that is in use. */
  called: string;
  /** Set while the server is at it. */
  isReading: boolean;
  /** Why it can't be used. */
  problem?: string;
  found?: Found;
  /** The file in use that this is a newer version of. Without one, everything in it is new. */
  replaces?: string;
  /** What was in that one. Nothing if that isn't known. */
  known?: string[];
  /** Set if the older file can't be read any more. */
  isOldLost?: boolean;
  /** Which names would mean another face after this, for what was asked. */
  compared?: { asked: string; names: Record<string, string>; problem?: string };
  /** For steps whose solid isn't in the file, which one to use. */
  picks: Record<string, string>;
  /** The step that it was opened for. */
  step?: string;
}

export const useImport = create<{ draft?: Draft }>(() => ({}));

export const isImporting = () => useImport.getState().draft !== undefined;
