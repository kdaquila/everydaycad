import { create } from "zustand";

/** What the Insert part panel asks for. */
export interface Draft {
  /** The document that the copies go into. */
  documentId: string;
  /** The step that it was opened for, to make that a copy of another part. */
  id?: string;
  /** The part to copy. */
  original?: string;
  /** The part that it was a copy of when the panel opened. */
  was?: string;
  /** How many copies, as it was typed. */
  many: string;
  /** Whether something was changed here that isn't saved yet. */
  isTouched: boolean;
}

export const useInsert = create<{ draft?: Draft }>(() => ({}));

export const isInserting = () => useInsert.getState().draft !== undefined;
