import type { EcadDocument, EcadFile } from "@/format";
import { useServer } from "@/server/store";
import {
  createFile,
  currentDocument,
  duplicateDocument,
  newDocument,
  openAnother,
  openDocument,
  openFile,
  redoShows,
  shortName,
  undoShows,
} from "@/state/file";
import { removeDocument } from "@/state/window";

import { leaveFor, unfinished, whenFinished } from "./leaving";

/* Every way to another document or file. Go through these, so that nothing unfinished is lost. */

export function showDocument({ id, name }: Pick<EcadDocument, "id" | "name">) {
  if (id !== currentDocument()?.id)
    leaveFor({ doing: `Opening ${name}`, go: () => openDocument(id) });
}

export const makeDocument = () => leaveFor({ doing: "Making a new document", go: newDocument });

const nameOf = (id: string) => openFile()?.documents.find((each) => each.id === id)?.name ?? "";

export const copyDocument = (id: string) =>
  leaveFor({ doing: `Duplicating ${nameOf(id)}`, go: () => duplicateDocument(id) });

/** Only deleting the one that is shown goes to another. */
export function dropDocument(id: string) {
  if (id !== currentDocument()?.id) removeDocument(id);
  else leaveFor({ doing: `Deleting ${nameOf(id)}`, go: () => removeDocument(id) });
}

export function showFile(name: string, stay?: () => void) {
  if (name === useServer.getState().name) return;
  const doing = `Opening ${shortName(name)}`;
  leaveFor({ doing, go: () => openAnother(name), stay, isOtherFile: true });
}

export const makeFile = (name: string) =>
  leaveFor({ doing: "Making a new file", go: () => createFile(name), isOtherFile: true });

/** An old version may not have the document, or the step that a panel is about. */
export function showVersion(file: EcadFile, go: () => void) {
  const move = { doing: "Going back to that version", go };
  const isThere = file.documents.some(({ id }) => id === currentDocument()?.id);
  if (isThere) whenFinished(move);
  else leaveFor(move);
}

/** Finishing something first would be what Undo takes back, so these two wait instead. */
function whyNotStep(shows: string | undefined, doing: string) {
  const lost = shows !== undefined && shows !== currentDocument()?.id && unfinished();
  return lost
    ? `${doing} this goes to another document. Finish the ${lost.what} first.`
    : undefined;
}
export const whyNotUndoYet = () => whyNotStep(undoShows(), "Undoing");
export const whyNotRedoYet = () => whyNotStep(redoShows(), "Redoing");
