import type { RigidGroup } from "@/format";
import { awake, usedUp } from "@/state/combining";
import { whyNotNow } from "@/inserting/mode";
import { isSame } from "@/isSame";
import { cancelPickAgain } from "@/model/pickAgain";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { partsWith } from "@/move/mode";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { type NewId, newId, newIdOf } from "@/state/edits";
import * as files from "@/state/file";
import { say, useWindow } from "@/state/window";

import { whyNotPlaced } from "./placed";
import { type Draft, isGroupChanged, isGrouping, useGrouping } from "./state";

/*
 * Holding parts together as one, and changing which ones. The selected parts are the ones in it, so
 * they can be picked in the view and in the list. Nothing is in the file until OK.
 */

const { getState: get, setState: set } = useGrouping;

// Starting

/** Without those that a combine used up, as they hold nothing now. */
const partsNow = () => {
  const document = files.currentDocument();
  return document ? awake(document).parts : [];
};

export const whyNotRigidGroup = () =>
  whyNotNow() ??
  (partsNow().length < 2
    ? "A rigid group holds parts together, so make another part first."
    : undefined);

const inOrder = (ids: Iterable<string>) => {
  const chosen = new Set(ids);
  return partsNow().flatMap(({ id }) => (chosen.has(id) ? [id] : []));
};
const partThings = (parts: string[]): Picked[] =>
  parts.map((part) => ({ kind: "part", part, name: "" }));

function begin(parts: string[], more: Partial<Draft> = {}) {
  cancelPickAgain();
  stopPicking();
  hover(null);
  useWindow.setState({ draft: undefined });
  const documentId = files.currentDocument()?.id ?? "";
  set({ draft: { documentId, parts, start: parts, ...more } });
  useSelection.setState({ selected: partThings(parts) });
}

/** Starts a new one, with the parts that are selected. */
export function startRigidGroup() {
  const problem = whyNotRigidGroup();
  if (problem) say(problem);
  // What was selected already isn't kept anywhere yet, so it counts as chosen here.
  else begin(inOrder(partsWith(useSelection.getState().selected)), { start: [] });
}

export function editRigidGroup(id: string | undefined) {
  const group = files.rigidGroupIn(files.currentDocument(), id);
  const problem = whyNotNow() ?? (group ? undefined : "Select a rigid group in the list first.");
  if (problem || !group) say(problem ?? "");
  else begin(inOrder(group.parts), { id: group.id, before: group });
}

// Choosing

/** Adds a part that is clicked in the view, or takes it out. */
export function togglePart(id: string | undefined) {
  const { draft } = get();
  if (!draft || id === undefined) return;
  const parts = draft.parts.includes(id)
    ? draft.parts.filter((part) => part !== id)
    : [...draft.parts, id];
  useSelection.setState({ selected: partThings(inOrder(parts)) });
}

// What is wrong

export function whyNotDone({ id, parts }: Draft) {
  if (parts.length < 2) return "Pick at least two parts.";
  const same = files
    .currentDocument()
    ?.rigid_groups?.find((group) => group.id !== id && isSame(inOrder(group.parts), parts));
  return same ? `${same.name} holds these together already.` : whyNotPlaced();
}

// Leaving

export function cancelRigidGroup() {
  if (!isGrouping()) return;
  set({ draft: undefined });
  hover(null);
}

const leaveOn = (id: string) => {
  cancelRigidGroup();
  if (files.rigidGroupIn(files.currentDocument(), id))
    select({ kind: "rigid_group", part: "", name: id });
};

/** The first of "Rigid group 1", "Rigid group 2" and so on that isn't there yet. */
function nextName(groups: RigidGroup[] = []) {
  let number = 1;
  while (groups.some(({ name }) => name === `Rigid group ${number}`)) number++;
  return `Rigid group ${number}`;
}

export function finishRigidGroup() {
  const { draft } = get();
  const file = files.openFile();
  if (!draft || !file) return;
  // What was wrong with it before is still in the file, and leaving changes nothing about that.
  if (draft.id && !isGroupChanged(draft)) {
    leaveOn(draft.id);
    return;
  }
  const problem = whyNotDone(draft);
  if (problem) {
    say(problem);
    return;
  }
  const { parts, before } = draft;
  const name = before?.name ?? nextName(files.currentDocument()?.rigid_groups);
  const id = before?.id ?? newId(file, "rigid_group", name);
  cancelRigidGroup(); // First, or it would follow its own change.
  // Those that a combine used up are out of it for now, but come back into it.
  const document = files.currentDocument();
  const resting = document && before?.parts.filter((part) => usedUp(document).has(part));
  files.putRigidGroup({ ...before, id, name, parts: [...parts, ...(resting ?? [])] });
  leaveOn(id);
}

/** Esc keeps what was done, and closes what can't be kept. Gives back whether it was for this. */
export function escapeRigidGroup() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.parts.length < 2 && !draft.id) {
    cancelRigidGroup();
    select(null);
  } else finishRigidGroup();
  return true;
}

// Keeping up

let followed = useServer.getState().newIds;

/** While this is open, the selected parts are the ones in the group. */
useSelection.subscribe(({ selected }, was) => {
  const { draft } = get();
  if (!draft || selected === was.selected) return;
  if (useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const parts = inOrder(partsWith(selected));
  // A joint in the list is no part, so it changes nothing.
  if ((selected.length && !parts.length) || isSame(parts, draft.parts)) return;
  set({ draft: { ...draft, parts } });
});

/** Undo, another program or another document can take it away, or one of its parts. */
function keepUp() {
  const { draft } = get();
  if (!draft) return;
  const document = files.currentDocument();
  const group = files.rigidGroupIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id && !group)) {
    cancelRigidGroup();
    return;
  }
  const isElse = group !== undefined && !isSame(group, draft.before);
  const start = isElse ? inOrder(group.parts) : inOrder(draft.start);
  // What was changed here stays, and the rest is as it is in the file now.
  const parts = isElse && !isGroupChanged(draft) ? start : inOrder(draft.parts);
  if (!isElse && isSame([start, parts], [draft.start, draft.parts])) return;
  set({ draft: { ...draft, start, parts, before: group } });
  useSelection.setState({ selected: partThings(parts) });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(ids: NewId[]) {
  const { draft } = get();
  if (!draft) return;
  const { documentId, id, before, parts, start } = draft;
  const at = (list: string, old: string) => newIdOf(ids, "documents", documentId, list, old);
  const all = (old: string[]) => old.map((each) => at("parts", each));
  const own = id && at("rigid_groups", id);
  set({
    draft: {
      documentId: newIdOf(ids, "documents", documentId),
      parts: all(parts),
      start: all(start),
      ...(own && before && { id: own, before: { ...before, id: own, parts: all(before.parts) } }),
    },
  });
}

useServer.subscribe((now, was) => {
  if (now.newIds && now.newIds !== followed) followIds(now.newIds);
  followed = now.newIds;
  // Another file can have a group with the same id.
  if (now.name !== was.name && now.file !== was.file) cancelRigidGroup();
  else if (now.file !== was.file) keepUp();
});
files.useFile.subscribe((now, was) => {
  // With new ids, it gets those first.
  if (now.currentId !== was.currentId && useServer.getState().newIds === followed) keepUp();
});
