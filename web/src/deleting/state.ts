import { create } from "zustand";

import type { Effects } from "@/model/effects";
import type { ElsewhereRemoval, Removal } from "@/state/removing";

/** Steps, parts, joints, rigid groups and motion links that are about to be deleted. */
export interface Deletion {
  documentId: string;
  /** What was asked for. The rest is worked out from this again if the file changes. */
  asked: { steps: string[]; parts: string[]; joints: string[]; groups: string[]; links: string[] };
  removal: Removal;
  /** The copies of those parts, in other documents. They go or stay with what needs the rest. */
  copies: ElsewhereRemoval[];
  /** Whether the steps that need them go too. Otherwise they stay, with a problem to fix. */
  withDependents: boolean;
  /** What else it changes, once the engine has tried it. */
  effects?: Effects;
  /** Why the engine can't say, if it can't. */
  unknown?: string;
  /** Whether there is something to tell first. Without that, it is over before anyone sees it. */
  isShown: boolean;
}

interface DeletingState {
  deletion?: Deletion;
  /** The steps that go, and those that need them. They light up in the list and in the view. */
  doomed: ReadonlySet<string>;
}

export const useDeleting = create<DeletingState>(() => ({ doomed: new Set() }));

export const isDeleting = () => useDeleting.getState().deletion !== undefined;

/** Why nothing else can start meanwhile. */
export const whyNotBesideDeleting = () =>
  isDeleting() ? "Finish deleting first, or press Esc to keep everything." : undefined;
