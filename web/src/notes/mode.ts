import type { NoteSpot } from "@/format";
import { isSame as isSameData } from "@/isSame";
import { shownParts } from "@/model/open";
import { hover, isSame, select, useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { isPlacing } from "@/plane/state";
import { newIdOf, oldDocumentId, withNewIds } from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, showNotes } from "@/state/window";
import type { Spotted } from "@/view/pick";

import { makeSpot, PICK_SPOT, thingAt } from "./spots";
import { type Draft, isNoting, useNotes } from "./state";

/* Writing a note, changing one, and picking its spot. Nothing is in the file until OK. */

const { getState: get, setState: set } = useNotes;

export function whyNotNote() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (isNoting()) return "Finish the note first.";
  if (isPlacing()) return "Finish the plane first.";
  if (hasDraft()) return "Finish the new variable first.";
  if (useSketch.getState().open) return "Finish the sketch first.";
  return shownParts().length ? undefined : "There's no part to pin a note to yet.";
}

const solidOf = (part: string) => shownParts().find(({ solid }) => solid.id === part)?.solid;

/** Remembers where something was clicked, so that a note can go right there. */
export function rememberClick(spotted: Spotted | null) {
  const solid = spotted ? solidOf(spotted.thing.part) : undefined;
  set({ clicked: spotted && solid ? { spotted, solid } : undefined });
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
  if (isStill) pinOn(clicked.spotted);
}

function begin(draft: Draft) {
  select(null);
  hover(null);
  // Only one thing at a time can be picked for.
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ draft, selected: draft.id });
}

/** Opens a note, to change what it says or click another spot for it. */
export function editNote(id: string) {
  const document = files.currentDocument();
  const note = files.noteIn(document, id);
  const problem = whyNotNote();
  if (problem || !document || !note) {
    say(problem ?? "");
    return;
  }
  const { text, spot } = note;
  const isLost = !placeOf(id);
  begin({
    id,
    before: { text, spot },
    documentId: document.id,
    text,
    spot: isLost ? undefined : spot,
  });
  if (!isLost) select(thingAt(spot, solidOf(spot.part)));
}

/** Where a note is in the view, unless its spot is gone. */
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
  const { draft } = get();
  const solid = spotted ? solidOf(spotted.thing.part) : undefined;
  if (!draft || !spotted || !solid) return;
  const spot = makeSpot(spotted, solid);
  if (typeof spot === "string") {
    say(spot);
    return;
  }
  const { x, y, z } = spotted.place;
  set({ draft: { ...draft, spot, at: [x, y, z] } });
  select(spotted.thing);
}

export const whyNotFinish = ({ text, spot }: Draft) =>
  spot ? (text.trim() ? undefined : "Type what to say.") : PICK_SPOT;

export function cancelNote() {
  if (!isNoting()) return;
  set({ draft: undefined });
  hover(null);
}

export function finishNote() {
  const { draft } = get();
  if (!draft) return;
  const { id, before, spot, at } = draft;
  const text = draft.text.trim();
  const problem = whyNotFinish(draft);
  if (problem || !spot) {
    say(problem ?? PICK_SPOT);
    return;
  }
  cancelNote(); // First, or it would follow its own change.
  if (id) {
    files.changeNote(id, {
      ...(text !== before?.text && { text }),
      ...(!isSameData(spot, before?.spot) && { spot }),
    });
    set({ selected: id, ...(at && { placed: { id, at } }) });
    return;
  }
  const added = files.addNote(text, spot);
  set({ selected: added, placed: added && at ? { id: added, at } : undefined });
  showNotes();
}

/** Whether something in the panel would be lost. */
export function isNoteTyped() {
  const { draft } = get();
  return Boolean(draft && draft.text.trim() !== (draft.before?.text ?? ""));
}

/**
 * Esc keeps what was done, like in every other tool. It only closes what has nothing new in it. Gives
 * back whether it was for this.
 */
export function escapeNote() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  const isMoved = draft.before && draft.spot && !isSameData(draft.spot, draft.before.spot);
  if (isNoteTyped() || isMoved) finishNote();
  else cancelNote();
  return true;
}

// The list

/** Lights up a note, and what it is on. */
export function selectNote(id: string | undefined) {
  const spot = files.noteIn(files.currentDocument(), id)?.spot;
  if (id) select(spot && placeOf(id) ? thingAt(spot, solidOf(spot.part)) : null);
  set({ selected: id });
}

export function removeNote(id: string) {
  files.removeNote(id);
  say("Deleted the note. Ctrl+Z brings it back.");
}

// Keeping up

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take the note away. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const isGone = draft.id && !files.noteIn(document, draft.id);
  if (document?.id !== draft.documentId || isGone) cancelNote();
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
    const { draft, selected, placed } = get();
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
  // What it was picked on may be somewhere else now, or gone.
  if (draft?.spot && now.solids !== before.solids && now.solids) {
    const isThere = thingAt(draft.spot, solidOf(draft.spot.part));
    set({ draft: { ...draft, at: undefined, ...(!isThere && { spot: undefined }) } });
  }
  follow();
});
files.useFile.subscribe((now, before) => {
  // A document that only gets another id is still the same one.
  if (now.currentId !== before.currentId && useServer.getState().newIds === followed) cancelNote();
  else follow();
});
/** Selecting something else is about that, and not about a note any more. */
useSelection.subscribe(({ selected }, before) => {
  const { selected: id } = get();
  if (!id || isNoting() || !selected.length || isSameData(selected, before.selected)) return;
  const spot = files.noteIn(files.currentDocument(), id)?.spot;
  const thing = spot && thingAt(spot, solidOf(spot.part));
  if (selected.length > 1 || !thing || !isSame(selected[0]!, thing)) set({ selected: undefined });
});
/** One tool at a time. */
useSketch.subscribe(({ open }) => {
  if (open) cancelNote();
});
