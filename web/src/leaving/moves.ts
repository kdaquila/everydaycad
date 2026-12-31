import type { EcadDocument, EcadFile } from "@/format";
import { isDraft } from "@/server/drafts";
import { type OutsideNews, useServer } from "@/server/store";
import {
  currentDocument,
  duplicateDocument,
  emptyDraft,
  hasUnsavedDraft,
  newDocument,
  leaveFile,
  openAnother,
  openDocument,
  openDraft,
  openFile,
  shortName,
  undoNews,
} from "@/state/file";
import { isPanelOpen } from "@/saving/panels";
import { addressOf } from "@/state/address";
import { removeDocument, say } from "@/state/window";

import { browser } from "./folders";
import { leaveFor, whenFinished } from "./leaving";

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
  if (isDraft(name) && !hasUnsavedDraft() && !isPanelOpen()) {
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

/**
 * People can go on in this file until the other one is there. If a panel is open by
 * then, this saves what is in it first. Gives back whether it did that.
 */
export function holdFile(name: string, stay: () => void) {
  if (!isPanelOpen()) return false;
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

/** Takes back what someone else changed. That can have been in another document, or be this one. */
export function takeBackNews(news: OutsideNews) {
  const go = () => say(undoNews(news));
  const isThere = news.before.documents.some(({ id }) => id === currentDocument()?.id);
  if (isThere) go();
  else leaveFor({ doing: "Undoing that", go });
}
