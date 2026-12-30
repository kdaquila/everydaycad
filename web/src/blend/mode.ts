import { useAreas } from "@/area/state";
import { whyNotBesideCombine } from "@/combining/state";
import { whyNotBesideDeleting } from "@/deleting/state";
import { holdPreview } from "@/extrude/look";
import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import type { Chamfer, EcadFile, Fillet } from "@/format";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideJoint } from "@/joint/state";
import { isSame } from "@/isSame";
import { shownParts } from "@/model/open";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, isOnlyCounted, type Picked, select, useSelection } from "@/model/selection";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { isLofting, useLoft, whyNotBesideLoft } from "@/loft/state";
import { isArraying, useArray, whyNotBesideArray } from "@/array/state";
import { isMirroring, useMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, useShell, whyNotBesideShell } from "@/shell/state";
import { isThreading, useThread, whyNotBesideThread } from "@/thread/state";
import { isSketching, useSketch } from "@/sketch/state";
import { type NewId, newIdOf, renamedVariables, renameInFormulas, withNewIds } from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { fileWith, groupsOf, PICK_EDGES, usedGroups, whyNotKind, whyNotReady } from "./choices";
import { edgeCalled, problemNow } from "./look";
import {
  type Draft,
  type Group,
  isBlending,
  type Kind,
  useBlend,
  whyNotBesideBlend,
} from "./state";

/* Making a fillet or a chamfer, and changing one. Nothing is in the file until OK. */

const { getState: get, setState: set } = useBlend;

const SIZE = "2";

// Starting

function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (hasDraft()) return "Finish the new variable first.";
  if (isExtruding()) return whyNotBesideExtrude();
  if (whyNotBesideCombine()) return whyNotBesideCombine();
  if (isDrilling()) return whyNotBesideHole();
  if (isQuick()) return whyNotBesideQuick();
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  return (
    whyNotBesideBlend() ??
    whyNotBesideShell() ??
    whyNotBesideThread() ??
    whyNotBesideArray() ??
    whyNotBesideMirror() ??
    whyNotBesideLoft() ??
    whyNotBesideDeleting() ??
    whyNotBesideSection()
  );
}

export const whyNotBlend = () =>
  whyNotNow() ?? (shownParts().length ? undefined : "There's no part with edges yet.");

/** Starts with the edges that are selected, and rounds them unless that is switched. */
export function startBlend() {
  const { selected } = useSelection.getState();
  begin({
    kind: "fillet",
    documentId: files.currentDocument()?.id ?? "",
    groups: [{ edges: [], size: SIZE }],
    active: 0,
    isTouched: false,
  });
  for (const thing of selected) if (thing.kind === "edge") chooseEdge(thing);
}

function begin(draft: Draft) {
  // Only one thing at a time can be picked for.
  cancelPickAgain();
  select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ draft });
}

export const whyNotEditBlend = (id: string | undefined) =>
  whyNotNow() ??
  (files.roundsIn(files.currentDocument(), id)
    ? undefined
    : "Select a fillet or a chamfer in the list first.");

/** Opens a fillet or a chamfer. If an edge of it is lost, it asks for another one. */
export function editBlend(id: string | undefined) {
  const problem = whyNotEditBlend(id);
  const document = files.currentDocument();
  const step = files.roundsIn(document, id);
  if (problem || !step || !document) {
    say(problem ?? "");
    return;
  }
  const at = `documents/${document.id}/steps/${step.id}/groups/item `;
  const lost = useServer
    .getState()
    .solids?.problems.find(({ where, choices }) => where.startsWith(at) && choices?.length);
  const [, group, edge] =
    /^(\d+)\/edges\/item (\d+)$/.exec(lost?.where.slice(at.length) ?? "") ?? [];
  begin({
    ...draftOf(step, document.id),
    ...(group && edge && { replacing: { group: Number(group) - 1, edge: Number(edge) - 1 } }),
  });
}

/** What the panel shows for a step that is in the file. */
const draftOf = (step: Fillet | Chamfer, documentId: string): Draft => ({
  kind: step.kind,
  id: step.id,
  before: step,
  documentId,
  part: step.part,
  groups: groupsOf(step),
  active: 0,
  isTouched: false,
});

// Choosing

/** Changes something in the panel. */
function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: true, ...chosen } });
}

const withGroup = ({ groups }: Draft, place: number, change: Partial<Group>) =>
  groups.map((group, at) => (at === place ? { ...group, ...change } : group));

/** Rounds or bevels. The edges stay, and so do the sizes, as both take about the same room. */
export function chooseKind(kind: Kind) {
  const { draft } = get();
  if (!draft || draft.kind === kind) return;
  // What was said may be about the other kind.
  say(whyNotKind(draft, kind) ?? "");
  // That alone is nothing to keep, so it doesn't count as touched.
  if (!whyNotKind(draft, kind)) set({ draft: { ...draft, kind } });
}

export function chooseSize(place: number, size: string) {
  const { draft } = get();
  if (draft) choose({ groups: withGroup(draft, place, { size }) });
}

/** Lets the next clicks add edges to this size. That alone changes nothing. */
export function pickFor(active: number) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, active, replacing: undefined } });
}

export function addSize() {
  const { draft } = get();
  if (!draft) return;
  // One that is still empty will do.
  const empty = draft.groups.findIndex(({ edges }) => !edges.length);
  if (empty >= 0) {
    pickFor(empty);
    return;
  }
  const groups = [...draft.groups, { edges: [], size: draft.groups.at(-1)?.size ?? SIZE }];
  set({ draft: { ...draft, groups, active: groups.length - 1, replacing: undefined } });
}

export function removeSize(place: number) {
  const { draft } = get();
  if (!draft || draft.groups.length < 2) return;
  const groups = draft.groups.filter((_, at) => at !== place);
  const active = Math.min(
    draft.active > place ? draft.active - 1 : draft.active,
    groups.length - 1,
  );
  choose({ groups, active, replacing: undefined });
  hover(null);
}

export function removeEdge(group: number, edge: number) {
  const { draft } = get();
  const edges = draft?.groups[group]?.edges.filter((_, at) => at !== edge);
  if (!draft || !edges) return;
  choose({ groups: withGroup(draft, group, { edges }), active: group, replacing: undefined });
  hover(null);
}

/** Asks for another edge instead of one that is lost, or no longer. */
export function pickAgain(group: number, edge: number) {
  const { draft } = get();
  if (!draft) return;
  const isSameOne = draft.replacing?.group === group && draft.replacing.edge === edge;
  set({ draft: { ...draft, replacing: isSameOne ? undefined : { group, edge } } });
}

const TWINS =
  "Something else looks just like this, so the file couldn't tell them apart. Pick another.";

/** The edge that was clicked, or why it can't be that one. Clicking it again leaves it out. */
export function chooseEdge(thing: Picked | null) {
  const { draft } = get();
  if (!thing || !draft) return;
  const { kind, name, part } = thing;
  const isEmpty = !usedGroups(draft).length;
  if (kind !== "edge") say(PICK_EDGES[draft.kind]);
  else if (isOnlyCounted(name)) say(TWINS);
  else if (part !== draft.part && (draft.id || !isEmpty)) {
    const own = files.currentDocument()?.parts.find(({ id }) => id === draft.part)?.name;
    say(`That is an edge of another part. This ${draft.kind} is for ${own ?? "one part"}.`);
  } else takeEdge({ ...draft, part }, name);
}

function takeEdge(draft: Draft, name: string) {
  const { active, replacing, part, groups } = draft;
  const edge = edgeCalled(name, part);
  // The file may call it something else.
  const isIt = (other: string) => other === name || (edge && edgeCalled(other, part) === edge);
  hover(null);
  if (replacing) {
    const next = groups.map((group, at) => ({
      ...group,
      edges: group.edges
        .map((each, place) =>
          at === replacing.group && place === replacing.edge
            ? { name, isNew: true }
            : { name: each },
        )
        .filter((each) => "isNew" in each || !isIt(each.name))
        .map((each) => each.name),
    }));
    choose({ part, groups: next, replacing: undefined });
    return;
  }
  const wasHere = groups[active]?.edges.some(isIt);
  const next = groups.map((group, at) => {
    const others = group.edges.filter((each) => !isIt(each));
    return { ...group, edges: at === active && !wasHere ? [...others, name] : others };
  });
  choose({ part, groups: next });
}

// Leaving

export function cancelBlend() {
  if (!isBlending()) return;
  set({ draft: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
}

/** Why it can't be done yet. What the engine hasn't looked at yet doesn't hold it up. */
export const whyNotDone = (draft: Draft) => whyNotReady(draft) ?? problemNow();

export function finishBlend() {
  const { draft } = get();
  const [file, document] = [files.openFile(), files.currentDocument()];
  if (!draft || !file || !document) return;
  const problem = whyNotDone(draft);
  const done = problem ? undefined : fileWith(draft, file, document);
  if (!done) {
    say(problem ?? "");
    return;
  }
  const next = holdPreview(done.file);
  cancelBlend(); // First, or it would follow its own change.
  files.saveExtrude(() => next);
  const step = files.roundsIn(files.currentDocument(), done.step);
  if (step) select({ kind: "step", part: step.part, name: step.id });
}

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapeBlend() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.isTouched && (draft.id || usedGroups(draft).length)) finishBlend();
  else cancelBlend();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = files.roundsIn(document, draft.id);
  const isGone = draft.id && step?.kind !== draft.kind;
  if (document?.id !== draft.documentId || isGone) {
    cancelBlend();
    return;
  }
  if (step && !isSame(step, draft.before)) {
    // What was changed here as well stays.
    const isKept = draft.before && !isSame(draft.groups, groupsOf(draft.before));
    const { groups, part } = draftOf(step, draft.documentId);
    const next = isKept ? {} : { groups, active: 0, replacing: undefined };
    set({ draft: { ...draft, before: step, part, ...next } });
  } else if (!step && draft.part && !document.parts.some(({ id }) => id === draft.part)) {
    const groups = draft.groups.map((group) => ({ ...group, edges: [] }));
    set({ draft: { ...draft, part: undefined, groups, replacing: undefined } });
  }
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { id, part, before } = draft;
  const documentId = newIdOf(ids, "documents", home.id);
  const stepId = id && newIdOf(ids, "documents", home.id, "steps", id);
  const now = useServer.getState().file?.documents.find((each) => each.id === documentId);
  set({
    draft: {
      ...draft,
      documentId,
      id: stepId,
      part: part && newIdOf(ids, "documents", home.id, "parts", part),
      groups: withNewIds(draft.groups, home, ids),
      // Only ids are different.
      before: before && (files.roundsIn(now, stepId) ?? before),
    },
  });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now) return;
  for (const [old, name] of renamedVariables(was, now, files.isMadeHere())) {
    const { draft } = get();
    if (!draft) return;
    const groups = draft.groups.map(({ edges, size }) => ({
      edges,
      size: renameInFormulas({ distance: size }, old, name).distance,
    }));
    const before = draft.before && renameInFormulas(draft.before, old, name);
    set({ draft: { ...draft, before, groups } });
  }
}

useServer.subscribe((now, before) => {
  // Another file can have a step with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelBlend();
  else {
    if (now.newIds && now.newIds !== before.newIds) followIds(before.file, now.newIds);
    followed = now.newIds;
    if (now.file !== before.file) {
      followNames(before.file, now.file);
      follow();
    }
  }
});
files.useFile.subscribe(follow);

// One tool at a time. They ask first, but nothing may be left half open.
useWindow.subscribe(({ draft }) => {
  if (draft) cancelBlend();
});
useSketch.subscribe(() => {
  if (isSketching()) cancelBlend();
});
usePlane.subscribe(() => {
  if (isPlacing()) cancelBlend();
});
useAreas.subscribe(({ picking }) => {
  if (picking) cancelBlend();
});
useLoft.subscribe(() => {
  if (isLofting()) cancelBlend();
});
useShell.subscribe(() => {
  if (isShelling()) cancelBlend();
});
useThread.subscribe(() => {
  if (isThreading()) cancelBlend();
});
useArray.subscribe(() => {
  if (isArraying()) cancelBlend();
});
useMirroring.subscribe(() => {
  if (isMirroring()) cancelBlend();
});
usePickAgain.subscribe(({ where }) => {
  if (where) cancelBlend();
});
