import { create } from "zustand";

/** What the Insert part panel asks for. */
export interface Draft {
  /** The document that the copies go into. */
  documentId: string;
  /** The step that it was opened for, to make that a copy of another part. */
  step?: string;
  /** The part to copy. */
  original?: string;
  /** How many copies, as it was typed. */
  many: string;
  /** Whether something was chosen, that would be lost without OK. */
  isTouched: boolean;
}

export const useInsert = create<{ draft?: Draft }>(() => ({}));

export const isInserting = () => useInsert.getState().draft !== undefined;
