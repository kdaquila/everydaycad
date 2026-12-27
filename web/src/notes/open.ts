import type { EcadDocument, Note } from "@/format";
import { useCurrentDocument } from "@/state/file";

/** A note, with its number in the list and in the view. One that is done has none. */
export interface Numbered {
  note: Note;
  number?: number;
}

function numbered(document: EcadDocument | undefined): Numbered[] {
  const notes = document?.notes ?? [];
  const open = notes.filter(({ done }) => !done);
  const done = notes.filter((note) => note.done);
  return [
    ...open.map((note, index) => ({ note, number: index + 1 })),
    ...done.map((note) => ({ note })),
  ];
}

/** The notes of the open document, with those that are done at the end. */
export const useNumbered = () => numbered(useCurrentDocument());
