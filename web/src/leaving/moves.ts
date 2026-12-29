import type { EcadDocument, EcadFile } from "@/format";
import { isDraft } from "@/server/drafts";
import { type OutsideNews, useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import {
  currentDocument,
  duplicateDocument,
  emptyDraft,
  hasUnsavedDraft,
  isLastChange,
  newDocument,
  leaveFile,
  openAnother,
  openDocument,
  openDraft,
  openFile,
  redoShows,
  shortName,
  undoNews,
  undoShows,
} from "@/state/file";
import { addressOf } from "@/state/address";
import { removeDocument, say } from "@/state/window";

import { browser } from "./folders";
import { leaveFor, unfinished, unfinishedInFile, whenFinished } from "./leaving";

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
  const { folder } = useServer.getState();
  const go = () => {
    // A draft that was saved first can have taken the page to another folder.
    if (useServer.getState().folder === folder) openAnother(name);
    else leaveFile(name, () => browser.load(addressOf(folder, name)));
  };
  leaveFor({ doing: `Opening ${shortName(name)}`, go, stay, isOtherFile: true });
}

/** Starts with an empty draft. If one with work in it is still there, it shows that instead. */
export function startDraft() {
  const { name } = useServer.getState();
  if (isDraft(name) && !hasUnsavedDraft() && !isUnfinished()) {
    say("This draft is still empty.");
    return;
  }
  leaveFor({ doing: "Starting a new draft", go: goToDraft, isOtherFile: true });
}

function goToDraft() {
  if (isDraft(useServer.getState().name)) {
    emptyDraft();
    return;
  }
  openDraft();
  const stop = useServer.subscribe((now, before) => {
    // Right before it is there, nothing is on its way for a moment. Another file means it was called off.
    const isCalledOff = now.opening !== null && !isDraft(now.opening);
    if (isCalledOff || now.name !== before.name) stop();
    if (now.name !== before.name && hasUnsavedDraft(now))
      say("This draft was still open. Save it or throw it away to start an empty one.");
  });
}

/** Whether something here isn't in the file yet, or a sketch is open. */
export const isUnfinished = () =>
  useSketch.getState().open !== undefined || unfinishedInFile() !== undefined;

/**
 * People can go on in this file until the other one is there. If they started something since, that
 * one has to wait, and opens once this is settled. Gives back whether it waits.
 */
export function holdFile(name: string, stay: () => void) {
  if (!isUnfinished()) return false;
  showFile(name, stay);
  return true;
}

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

/** Takes back what someone else changed. That can have been in another document, or be this one. */
export function takeBackNews(news: OutsideNews) {
  const go = () => say(undoNews(news));
  const whyNot = isLastChange(news) && whyNotUndoYet();
  const isThere = news.before.documents.some(({ id }) => id === currentDocument()?.id);
  if (whyNot) say(whyNot);
  else if (isThere) go();
  else leaveFor({ doing: "Undoing that", go });
}
