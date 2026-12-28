import { create } from "zustand";

import type { NoteSpot } from "@/format";
import type { Place } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import type { Spotted } from "@/view/pick";

/** The note that is being written or changed. */
export interface Draft {
  /** The note, if it is in the file already. */
  id?: string;
  /** What it said and where it was then. Only what is different from this gets changed. */
  before?: { text: string; spot: NoteSpot };
  /** Whether only its words are being typed, beside its pin. A click elsewhere then finishes it. */
  isAtPin?: boolean;
  /** The document it goes in. */
  documentId: string;
  text: string;
  /** What something else made it say meanwhile, if it was changed here too. */
  theirs?: string;
  /** Where it goes. Nothing until something is clicked. It can be gone by now. */
  spot?: NoteSpot;
  /** Where that is on the part as it was drawn, if it was picked just now. */
  at?: Place;
}

interface NotesState {
  draft?: Draft;
  /** The note that is lit up in the list and in the view. */
  selected?: string;
  /** Where a note was just put, in the same way, until the engine has found it there too. */
  placed?: { id: string; at: Place };
  /** The last thing that was clicked, as long as its part stays the same. This goes by it as drawn. */
  clicked?: { spotted: Spotted; solid: Solid };
}

export const useNotes = create<NotesState>(() => ({}));

/** Whether the mouse is needed to pick a spot. */
export const isNoting = () => useNotes.getState().draft !== undefined;
