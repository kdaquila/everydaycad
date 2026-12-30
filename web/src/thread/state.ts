import { create } from "zustand";

import type { Thread, ThreadSize } from "@/format";

/** The thread that is being made or changed. */
export interface Draft {
  /** The step, if it is there already. */
  id?: string;
  /** What that step was the last time this looked, to notice when something else changes it. */
  before?: Thread;
  /** The document it goes in. */
  documentId: string;
  part?: string;
  /** The round face, by its name. One that is lost stays until it is replaced. */
  face?: string;
  /** Without one, it has a pitch of its own. */
  size?: ThreadSize;
  /** As it was typed. It can be a formula. */
  pitch: string;
  isWhole: boolean;
  /** The face where it starts, if it doesn't go along all of the round one. */
  start?: string;
  /** How far it goes from there, as it was typed. */
  distance: string;
  isLeft: boolean;
  /** Whether the next click is for another round face, as this one is lost. */
  isReplacing: boolean;
  /** Whether anything was chosen or typed here. */
  isTouched: boolean;
}

interface ThreadState {
  draft?: Draft;
}

export const useThread = create<ThreadState>(() => ({}));

export const isThreading = () => useThread.getState().draft !== undefined;

/** Why another tool can't start, as that would throw away what was chosen. */
export const whyNotBesideThread = () => (isThreading() ? "Finish the thread first." : undefined);
