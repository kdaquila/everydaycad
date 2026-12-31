import { create } from "zustand";

import type { RigidGroup } from "@/format";

/** The rigid group that is being made or changed. Its parts are the ones that are selected. */
export interface Draft {
  /** The group, if it is there already. */
  id?: string;
  /** That group the last time this looked, to notice when something else changes it. */
  before?: RigidGroup;
  documentId: string;
  /** In the order of the document. */
  parts: string[];
  /** Whether something was changed here that isn't saved yet. */
  isTouched: boolean;
  /** How it started, to see whether anything was changed. */
  start: string[];
}

export const useGrouping = create<{ draft?: Draft }>(() => ({}));

export const isGrouping = () => useGrouping.getState().draft !== undefined;

export const isGroupChanged = ({ parts, start }: Draft) =>
  parts.length !== start.length || parts.some((id) => !start.includes(id));
