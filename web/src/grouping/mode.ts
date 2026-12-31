import type { RigidGroup } from "@/format";
import { awake, usedUp } from "@/state/combining";
import { isSame } from "@/isSame";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { partsWith } from "@/move/mode";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { type NewId, newId, newIdOf, putRigidGroup } from "@/state/edits";
import { baseDocument, baseFile, withMade } from "@/saving/made";
import { mustWait } from "@/saving/panels";
import { makeSaver } from "@/saving/saver";
import { builtBefore } from "@/saving/solidsBefore";
import { useBuilt } from "@/sketch/built";
import { settled } from "@/state/removing";
import * as files from "@/state/file";
import { say } from "@/state/window";

import { isUnbuilt, whyNotPlaced } from "./placed";
import { type Draft, isGrouping, useGrouping } from "./state";

/*
 * Holding parts together as one, and changing which ones. The selected parts are the ones in it, so
 * they can be picked in the view and in the list. What is picked is saved right away.
 */

const { getState: get, setState: set } = useGrouping;

// Starting

/** Without those that a combine used up, as they hold nothing now. */
const partsNow = () => {
  const document = files.currentDocument();
  return document ? awake(document).parts : [];
};

export const whyNotRigidGroup = () =>
  files.whyNoDocument() ??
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
  stopPicking();
  hover(null);
  const documentId = files.currentDocument()?.id ?? "";
  set({ draft: { documentId, parts, start: parts, isTouched: false, ...more } });
  useSelection.setState({ selected: partThings(parts) });
}

/** Starts a new one, with the parts that are selected. */
export function startRigidGroup() {
  if (mustWait(startRigidGroup)) return;
  const problem = whyNotRigidGroup();
  if (problem) say(problem);
  else begin(inOrder(partsWith(useSelection.getState().selected)), { start: [], isTouched: true });
}

export function editRigidGroup(id: string | undefined) {
  if (mustWait(() => editRigidGroup(id))) return;
  const group = files.rigidGroupIn(files.currentDocument(), id);
  const problem =
    files.whyNoDocument() ?? (group ? undefined : "Select a rigid group in the list first.");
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
  const same = baseDocument()?.rigid_groups?.find(
    (group) => group.id !== id && isSame(inOrder(group.parts), parts),
  );
  return same ? `${same.name} holds these together already.` : whyNotPlaced();
}

/** The first of "Rigid group 1", "Rigid group 2" and so on that isn't there yet. */
function nextName(groups: RigidGroup[] = []) {
  let number = 1;
  while (groups.some(({ name }) => name === `Rigid group ${number}`)) number++;
  return `Rigid group ${number}`;
}

/** The file with it. What is held together goes by where the parts are, so that is written down too. */
function want() {
  const { draft } = get();
  const [file, document] = [baseFile(), baseDocument()];
  if (!draft || !file || document?.id !== draft.documentId) return undefined;
  if (whyNotDone(draft) || isUnbuilt()) return undefined;
  const group = files.rigidGroupIn(document, draft.id);
  const name = group?.name ?? nextName(document.rigid_groups);
  const id = group?.id ?? newId(file, "rigid_group", name);
  // Those that a combine used up are out of it for now, but come back into it.
  const resting = group?.parts.filter((part) => usedUp(document).has(part)) ?? [];
  const placed = settled(file, document.id, builtBefore()?.placed ?? []);
  const next = { ...group, id, name, parts: [...draft.parts, ...resting] };
  return withMade({ file: putRigidGroup(placed, document.id, next), step: id });
}

const { close } = makeSaver({
  useDraft: useGrouping,
  want,
  isChecked: () => true,
  problem: () => undefined,
  whyNotReady: whyNotDone,
  isWaiting() {
    const { draft } = get();
    return Boolean(draft?.isTouched && !whyNotDone(draft) && isUnbuilt());
  },
  watch: (check) => void useBuilt.subscribe(check),
  clear,
  settle(id) {
    const group = files.rigidGroupIn(files.currentDocument(), id);
    if (group) begin(inOrder(group.parts), { id, before: group });
  },
  pick: (id) => select({ kind: "rigid_group", part: "", name: id }),
});

/** Closes the panel. All that was done stays. */
export const closeRigidGroup = () => close();

function clear() {
  if (!isGrouping()) return;
  set({ draft: undefined });
  hover(null);
  select(null); // Its parts were only selected to show them, not for the next tool.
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
  set({ draft: { ...draft, parts, isTouched: true } });
});

/** Undo, another program or another document can take it away, or one of its parts. */
function keepUp() {
  const { draft } = get();
  if (!draft) return;
  const document = files.currentDocument();
  const group = files.rigidGroupIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id && !group)) {
    clear();
    return;
  }
  // Its own changes are in the file as well.
  const isElse = group !== undefined && !isSame(group, draft.before);
  const start = isElse ? inOrder(group.parts) : inOrder(draft.start);
  // What was changed here stays, and the rest is as it is in the file now.
  const parts = isElse && !draft.isTouched ? start : inOrder(draft.parts);
  if (isElse || !isSame([start, parts], [draft.start, draft.parts]))
    set({ draft: { ...draft, start, parts, before: group } });
  // An undo brings back the parts of then.
  if (!isSame(parts, inOrder(partsWith(useSelection.getState().selected))))
    useSelection.setState({ selected: partThings(parts) });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(ids: NewId[]) {
  const { draft } = get();
  if (!draft) return;
  const { documentId, id, before, parts, start, isTouched } = draft;
  const at = (list: string, old: string) => newIdOf(ids, "documents", documentId, list, old);
  const all = (old: string[]) => old.map((each) => at("parts", each));
  const own = id && at("rigid_groups", id);
  set({
    draft: {
      documentId: newIdOf(ids, "documents", documentId),
      parts: all(parts),
      start: all(start),
      isTouched,
      ...(own && before && { id: own, before: { ...before, id: own, parts: all(before.parts) } }),
    },
  });
}

useServer.subscribe((now, was) => {
  if (now.newIds && now.newIds !== followed) followIds(now.newIds);
  followed = now.newIds;
  // Another file can have a group with the same id.
  if (now.name !== was.name && now.file !== was.file) clear();
  else if (now.file !== was.file) keepUp();
});
files.useFile.subscribe((now, was) => {
  // With new ids, it gets those first.
  if (now.currentId !== was.currentId && useServer.getState().newIds === followed) keepUp();
});
