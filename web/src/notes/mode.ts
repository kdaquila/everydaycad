import { isBlending, whyNotBesideBlend } from "@/blend/state";
import { isLofting, whyNotBesideLoft } from "@/loft/state";
import { isShelling, whyNotBesideShell } from "@/shell/state";
import { whyNotBesideCombine } from "@/combining/state";
import { isDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import type { Note, NoteSpot } from "@/format";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideJoint } from "@/joint/state";
import { isSame as isSameData } from "@/isSame";
import { shownParts } from "@/model/open";
import { hover, isSame, select, useSelection } from "@/model/selection";
import { placingOf, pointIn, undone } from "@/move/placing";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { isPlacing, whyNotBesidePlacing } from "@/plane/state";
import { newIdOf, oldDocumentId, withNewIds } from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, showPanel, useWindow } from "@/state/window";
import type { Spotted } from "@/view/pick";

import { makeSpot, PICK_SPOT, thingAt } from "./spots";
import { type Draft, isNoting, useNotes } from "./state";

/* Writing a note, changing one, and picking its spot. Nothing is in the file until OK. */

const { getState: get, setState: set } = useNotes;

export function whyNotNote() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (isNoting()) return "Finish the note first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (isExtruding()) return whyNotBesideExtrude();
  if (isBlending()) return whyNotBesideBlend();
  if (isLofting()) return whyNotBesideLoft();
  if (isShelling()) return whyNotBesideShell();
  if (whyNotBesideCombine()) return whyNotBesideCombine();
  if (isDrilling()) return whyNotBesideHole();
  if (isQuick()) return whyNotBesideQuick();
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  if (whyNotBesideSection()) return whyNotBesideSection();
  if (isDeleting()) return whyNotBesideDeleting();
  if (hasDraft()) return "Finish the new variable first.";
  if (useSketch.getState().open) return "Finish the sketch first.";
  return shownParts().length ? undefined : "There's no part to pin a note to yet.";
}

const shownPart = (part: string) => shownParts().find(({ solid }) => solid.id === part);

/** Notes go by the part as it was drawn, wherever that part is now. */
const solidOf = (part: string) => shownPart(part)?.drawn;

/** What was clicked, on the part as it was drawn. */
const asDrawn = (spotted: Spotted): Spotted => ({
  ...spotted,
  place: pointIn(undone(placingOf(shownPart(spotted.thing.part)?.place)), spotted.place),
});

/** Remembers where something was clicked, so that a note can go right there. */
export function rememberClick(spotted: Spotted | null) {
  const solid = spotted ? solidOf(spotted.thing.part) : undefined;
  // An open note closes, also if the click was on the same face.
  const clicked = spotted && solid ? { spotted: asDrawn(spotted), solid } : undefined;
  set({ clicked, selected: undefined });
}

/** Starts a new note, on what was clicked last if that is still selected. */
export function startNote() {
  const { selected } = useSelection.getState();
  const { clicked } = get();
  const isStill =
    clicked &&
    selected.length === 1 &&
    isSame(selected[0]!, clicked.spotted.thing) &&
    solidOf(clicked.spotted.thing.part) === clicked.solid;
  begin({ documentId: files.currentDocument()?.id ?? "", text: "" });
  if (isStill) pinAt(clicked.spotted);
}

function begin(draft: Draft) {
  select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  // Only one thing at a time can be picked for.
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ draft, selected: draft.id });
}

/** Opens a note, to change what it says or click another spot for it. */
export function editNote(id: string, isAtPin = false) {
  const document = files.currentDocument();
  const note = files.noteIn(document, id);
  const problem = whyNotNote();
  if (problem || !document || !note) {
    say(problem ?? "");
    return;
  }
  const { text, spot } = note;
  begin({ id, before: { text, spot }, documentId: document.id, text, spot, isAtPin });
  // The panel shows what it is on, as a click can change that.
  if (!isAtPin && placeOf(id)) select(thingAt(spot, solidOf(spot.part)));
}

/** Lets someone type the words right beside the pin. */
export const typeAtPin = (id: string) => editNote(id, true);

/** Asks for another spot in the panel. What was typed beside the pin comes along. */
export function moveNote(id: string) {
  const { draft } = get();
  if (draft?.id !== id) {
    editNote(id);
    return;
  }
  const { spot } = draft;
  set({ draft: { ...draft, isAtPin: false } });
  if (spot && placeOf(id)) select(thingAt(spot, solidOf(spot.part)));
}

/** Where a note is on its part as that was drawn, unless its spot is gone. */
export function placeOf(id: string) {
  const { placed } = get();
  if (placed?.id === id) return placed.at;
  return useServer.getState().solids?.notes?.find((note) => note.id === id)?.at;
}

export function type(text: string) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, text } });
}

/** Puts the note where something was clicked, or says why it can't go there. */
export function pinOn(spotted: Spotted | null) {
  if (spotted) pinAt(asDrawn(spotted));
}

function pinAt(spotted: Spotted) {
  const { draft } = get();
  const solid = solidOf(spotted.thing.part);
  if (!draft || draft.isAtPin || !solid) return;
  const spot = makeSpot(spotted, solid);
  if (typeof spot === "string") {
    say(spot);
    return;
  }
  const { x, y, z } = spotted.place;
  set({ draft: { ...draft, spot, at: [x, y, z] } });
  select(spotted.thing);
}

const isTyped = ({ text, before }: Draft) => text.trim() !== (before?.text ?? "").trim();
const isMoved = ({ spot, before }: Draft) => !isSameData(spot, before?.spot);

/** Whether there is nothing any more where it is pinned. */
export function isSpotGone(draft: Draft) {
  const { id, documentId, spot } = draft;
  if (!spot) return false;
  if (isMoved(draft)) return !thingAt(spot, solidOf(spot.part));
  const where = `documents/${documentId}/notes/${id}/spot`;
  const problems = useServer.getState().solids?.problems;
  return Boolean(problems?.some((problem) => problem.where === where));
}

export function whyNotFinish(draft: Draft) {
  if (!draft.spot) return PICK_SPOT;
  if (!draft.text.trim()) return "Type what to say.";
  // The words of a note that lost its spot can still be changed.
  const isOnlyText = !isMoved(draft) && isTyped(draft);
  return isSpotGone(draft) && !isOnlyText ? PICK_SPOT : undefined;
}

export function cancelNote() {
  const { draft } = get();
  if (!draft) return;
  // From here on it is about the note again, and not about what it is on.
  if (draft.id) select(null);
  set({ draft: undefined });
  hover(null);
}

export function finishNote() {
  const { draft } = get();
  if (!draft) return;
  const { id, spot, at } = draft;
  const text = draft.text.trim();
  const problem = whyNotFinish(draft);
  if (problem || !spot) {
    say(problem ?? PICK_SPOT);
    return;
  }
  cancelNote(); // First, or it would follow its own change.
  if (id) {
    files.changeNote(id, {
      ...(isTyped(draft) && { text }),
      ...(isMoved(draft) && { spot }),
    });
    set({ selected: id, ...(at && { placed: { id, at } }) });
    return;
  }
  const added = files.addNote(text, spot);
  select(null);
  set({ selected: added, placed: added && at ? { id: added, at } : undefined });
  showPanel("notes");
}

/** Whether it says something new, or is a note that goes somewhere else now. */
export function hasNewInNote() {
  const { draft } = get();
  return Boolean(draft && (isTyped(draft) || (draft.id && isMoved(draft))));
}

/**
 * Esc keeps what was done, like in every other tool. It only closes what has nothing new in it. Gives
 * back whether it was for this.
 */
export function escapeNote() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (hasNewInNote()) finishNote();
  else cancelNote();
  return true;
}

/**
 * Going on with something else keeps what was typed beside a pin, as leaving any field does. Gives
 * back whether the mouse is free for that. It isn't with a panel, or with words that can't be used.
 * If something else changed them too, only ✓, Enter or Esc may put these there instead.
 */
export function leaveNote() {
  const { draft } = get();
  if (draft?.isAtPin) {
    if (!hasNewInNote()) cancelNote();
    else if (draft.theirs === undefined) finishNote();
    else say(CHOOSE);
  }
  return !isNoting();
}

const CHOOSE =
  "Something else changed this note too. Choose ✓ for your words, or ✗ for the others.";

/**
 * Puts the words that are typed beside a pin in the file, and goes on typing. For saving. Gives back
 * why that can't be done.
 */
export function saveWords() {
  const { draft } = get();
  if (!draft?.isAtPin || !draft.id || !isTyped(draft)) return undefined;
  const problem = draft.theirs === undefined ? whyNotFinish(draft) : CHOOSE;
  if (!problem) files.changeNote(draft.id, { text: draft.text.trim() });
  return problem;
}

/** Closes the open note, but not one that is being changed. */
export function closeNote() {
  if (!isNoting()) set({ selected: undefined });
}

// The list

/** Opens a note. What it is on is a thing of its own, so that isn't selected with it. */
export function selectNote(id: string | undefined) {
  if (id) select(null);
  set({ selected: id });
}

export function removeNote(id: string) {
  files.removeNote(id);
  say("Deleted the note. Ctrl+Z brings it back.");
}

// Keeping up

let followed = useServer.getState().newIds;

/** Undo, another program or another document can change the note, or take it away. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const note = files.noteIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id && !note)) cancelNote();
  else if (note && draft.before) takeOver(draft, draft.before, note);
}

/** Takes over what something else changed, except for what was changed here as well. */
function takeOver(draft: Draft, before: { text: string; spot: NoteSpot }, { text, spot }: Note) {
  if (text === before.text && isSameData(spot, before.spot)) return;
  const isSaved = draft.text.trim() === text.trim();
  const isMine = isTyped(draft) && !isSaved;
  const isTheirs = text !== before.text;
  set({
    draft: {
      ...draft,
      before: { text, spot },
      // After saving, a space at the end is still being typed on from.
      text: isMine || isSaved ? draft.text : text,
      theirs: isMine ? (isTheirs ? text : draft.theirs) : undefined,
      ...(!isMoved(draft) && { spot, at: undefined }),
    },
  });
}

useServer.subscribe((now, before) => {
  // Another file can have a note with the same id.
  if (now.name !== before.name && now.file !== before.file) {
    cancelNote();
    set({ selected: undefined, clicked: undefined, placed: undefined });
    return;
  }
  if (now.newIds && now.newIds !== before.newIds) {
    const ids = now.newIds;
    const { draft, selected } = get();
    // The engine still has it under its old id, and the pin that is typed beside has to stay.
    const typedAt = draft?.isAtPin && draft.id ? placeOf(draft.id) : undefined;
    const placed = draft?.id && typedAt ? { id: draft.id, at: typedAt } : get().placed;
    const old = draft?.documentId ?? oldDocumentId(ids, files.useFile.getState().currentId);
    const home = before.file?.documents.find(({ id }) => id === old);
    const noteId = (id: string | undefined) => id && newIdOf(ids, "documents", old, "notes", id);
    const change = <Data>(data: Data) => (home ? withNewIds(data, home, ids) : data);
    set({
      selected: noteId(selected),
      placed: placed && { ...placed, id: noteId(placed.id) ?? placed.id },
      ...(draft && {
        draft: {
          ...draft,
          id: noteId(draft.id),
          documentId: newIdOf(ids, "documents", old),
          spot: change<NoteSpot | undefined>(draft.spot),
          before: change(draft.before),
        },
      }),
    });
  }
  followed = now.newIds;
  if (now.solids !== before.solids) set({ placed: undefined });
  const { draft } = get();
  // What it was picked on may be somewhere else now.
  if (draft?.at && now.solids !== before.solids) set({ draft: { ...draft, at: undefined } });
  follow();
});
files.useFile.subscribe((now, before) => {
  // A document that only gets another id is still the same one.
  if (now.currentId !== before.currentId && useServer.getState().newIds === followed) cancelNote();
  else follow();
});
/** Selecting something is about that, and not about a note any more. */
useSelection.subscribe(({ selected }, before) => {
  if (selected === before.selected) return;
  if (selected.length && get().selected && !isNoting()) set({ selected: undefined });
});
/** One tool at a time. */
useSketch.subscribe(({ open }) => {
  if (open) cancelNote();
});
