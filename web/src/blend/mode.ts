import type { Chamfer, EcadFile, Fillet } from "@/format";
import { isSame } from "@/isSame";
import { hasParts } from "@/model/open";
import { cancelPickAgain } from "@/model/pickAgain";
import { hover, isOnlyCounted, type Picked, select, useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { type NewId, newIdOf, renamedVariables, renameInFormulas, withNewIds } from "@/state/edits";
import { baseDocument } from "@/saving/made";
import { mustWait } from "@/saving/panels";
import { makeSaver } from "@/saving/saver";
import * as files from "@/state/file";
import { say, useWindow } from "@/state/window";
import { lengthsNow } from "@/units/now";

import { groupsOf, PICK_EDGES, usedGroups, whyNotKind, whyNotReady } from "./choices";
import { aimAt, light } from "./lit";
import { edgeCalled, saving } from "./look";
import { type Draft, type Group, isBlending, type Kind, useBlend } from "./state";

/* Making a fillet or a chamfer, and changing one. What is chosen is saved right away. */

const { getState: get, setState: set } = useBlend;

const usualSize = () => lengthsNow().usual(2);

// Starting

export const whyNotBlend = () =>
  files.whyNoDocument() ?? (hasParts() ? undefined : "There's no part with edges yet.");

/** Starts with the edges that are selected, and rounds them unless that is switched. */
export function startBlend() {
  if (mustWait(() => startBlend())) return;
  const { selected } = useSelection.getState();
  begin({
    kind: "fillet",
    documentId: baseDocument()?.id ?? "",
    groups: [{ edges: [], size: usualSize() }],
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
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ draft });
}

export const whyNotEditBlend = (id: string | undefined) =>
  files.whyNoDocument() ??
  (files.roundsIn(baseDocument(), id)
    ? undefined
    : "Select a fillet or a chamfer in the list first.");

/** Opens a fillet or a chamfer. If an edge of it is lost, it asks for another one. */
export function editBlend(id: string | undefined) {
  if (mustWait(() => editBlend(id))) return;
  const problem = whyNotEditBlend(id);
  const document = baseDocument();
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
  const groups = [...draft.groups, { edges: [], size: draft.groups.at(-1)?.size ?? usualSize() }];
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

/** Takes edges out of a size, by their places in it. */
export function removeEdges(group: number, places: number[]) {
  const { draft } = get();
  const edges = draft?.groups[group]?.edges.filter((_, at) => !places.includes(at));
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
    const own = baseDocument()?.parts.find(({ id }) => id === draft.part)?.name;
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

function clear() {
  if (!isBlending()) return;
  set({ draft: undefined });
  hover(null);
  light();
  aimAt(undefined);
  useWindow.setState({ hovered: "" });
}

const { close } = makeSaver({
  useDraft: useBlend,
  ...saving,
  whyNotReady: (draft) => whyNotReady(draft),
  clear,
  settle(id) {
    const { draft } = get();
    const step = files.roundsIn(baseDocument(), id);
    if (draft && step) set({ draft: draftOf(step, draft.documentId) });
  },
});

/** Closes the panel. All that was done stays. */
export const closeBlend = () => close();

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = baseDocument();
  const step = files.roundsIn(document, draft.id);
  const isGone = draft.id && step?.kind !== draft.kind;
  if (document?.id !== draft.documentId || isGone) {
    clear();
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
  if (now.name !== before.name && now.file !== before.file) clear();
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
