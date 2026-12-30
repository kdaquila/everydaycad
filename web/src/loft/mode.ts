import { useAreas } from "@/area/state";
import { areasOf, keyOf } from "@/area/areas";
import { isBlending, useBlend, whyNotBesideBlend } from "@/blend/state";
import { whyNotBesideCombine } from "@/combining/state";
import { whyNotBesideDeleting } from "@/deleting/state";
import { madeBefore, whyNotOperation } from "@/extrude/choices";
import { holdPreview } from "@/extrude/look";
import { TOO_LATE } from "@/extrude/mode";
import { isExtruding, useExtrude, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadFile, Loft, LoftMatch, OutlinePlace } from "@/format";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isSame } from "@/isSame";
import { whyNotBesideJoint } from "@/joint/state";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, select, useSelection } from "@/model/selection";
import { isAfter, isInFile } from "@/plane/bases";
import { type Base, isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideSection } from "@/section/state";
import type { AreaShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { whyNotBesideArray } from "@/array/state";
import { whyNotBesideMirror } from "@/mirror/state";
import { whyNotBesideShell } from "@/shell/state";
import { whyNotBesideThread } from "@/thread/state";
import { isSketching, useSketch } from "@/sketch/state";
import { wholeOf } from "@/state/combining";
import {
  type LoftSection,
  type NewId,
  newIdOf,
  newWidthId,
  outlinesOf,
  toAreas,
  withNewDrawn,
  withNewIds,
} from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { areasIn, fileWith, isSamePlace, whyNotReady } from "./choices";
import { meetingIn, problemNow } from "./look";
import { type Active, type Draft, isLofting, useLoft, whyNotBesideLoft } from "./state";

/* Going from one outline to the next, and changing that. Nothing is in the file until OK. */

const { getState: get, setState: set } = useLoft;

/** As in the schema. */
export const MOST_SECTIONS = 50;

// Starting

function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (hasDraft()) return "Finish the new variable first.";
  if (isExtruding()) return whyNotBesideExtrude();
  if (isDrilling()) return whyNotBesideHole();
  if (isQuick()) return whyNotBesideQuick();
  return (
    whyNotBesideJoint() ??
    whyNotBesideCombine() ??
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

export const whyNotLoft = () =>
  whyNotNow() ??
  (files.currentDocument()?.steps.some(({ kind }) => kind === "sketch")
    ? undefined
    : "Draw two outlines first, each in a sketch of its own.");

/** Starts with the sketches that are selected, in the order that they were. */
export function startLoft() {
  const { selected } = useSelection.getState();
  const document = files.currentDocument();
  begin({
    kind: "loft",
    documentId: document?.id ?? "",
    operation: "new",
    part: madeBefore(document).at(-1)?.id,
    sections: [],
    smooth: false,
    matches: [],
    keepsLines: false,
    active: "outlines",
    isTouched: false,
  });
  for (const { kind, name } of selected)
    if (kind === "step" && areasOf(files.sketchIn(document, name)?.id).length) addOutline(name);
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: false } });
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

export const whyNotEditLoft = (id: string | undefined) =>
  whyNotNow() ??
  (files.loftIn(files.currentDocument(), id) ? undefined : "Select a loft in the list first.");

/** Opens a loft. If the point that it ends in is lost, it asks for another one. */
export function editLoft(id: string | undefined) {
  const problem = whyNotEditLoft(id);
  const document = files.currentDocument();
  const step = files.loftIn(document, id);
  if (problem || !step || !document) {
    say(problem ?? "");
    return;
  }
  const at = `documents/${document.id}/steps/${step.id}/sections/`;
  const problems = useServer.getState().solids?.problems ?? [];
  const lost = step.sections.find(
    (each) =>
      each.kind === "point" && problems.some(({ where }) => where === `${at}${each.id}/at/on`),
  );
  begin({
    ...draftOf(step, document.id),
    ...(lost && { active: "point", replacing: lost.id }),
  });
}

/** What the panel shows for a step that is in the file. */
const draftOf = (step: Loft, documentId: string): Draft => ({
  kind: "loft",
  id: step.id,
  before: step,
  documentId,
  operation: step.operation,
  part: step.part,
  sections: step.sections,
  smooth: step.smooth === true,
  matches: step.matches ?? [],
  keepsLines: step.keep_lines === true,
  active: "outlines",
  isTouched: false,
});

// Choosing

/** Changes something in the panel. */
export function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: true, ...chosen } });
}

/** Lets the next clicks be for this. That alone changes nothing. */
export function pickFor(active: Active, replacing?: string) {
  const { draft } = get();
  hover(null);
  if (draft) set({ draft: { ...draft, active, replacing, first: undefined } });
}

export function chooseOperation(operation: Loft["operation"]) {
  const { draft } = get();
  const problem = draft && whyNotOperation(operation, draft, files.currentDocument());
  if (problem) say(problem);
  else choose({ operation });
}

/** What was in the loft before gets the id that it had, as the names of its faces have that. */
function idFor({ before, sections }: Draft, isIt: (section: LoftSection) => boolean) {
  const was = before?.sections.find(isIt)?.id;
  if (was !== undefined && !sections.some(({ id }) => id === was)) return was;
  const [file, document] = [files.openFile(), files.currentDocument()];
  const taken = [...sections, ...(before?.sections ?? [])].map(({ id }) => id);
  return file && document ? newWidthId(file, document, taken, "s") : "s1";
}

const outlineOf = ({ sections }: Draft, sketch: string) =>
  outlinesOf({ sections }).find((each) => each.sketch === sketch);

/** Goes on to another sketch: all of it, or only one area. A point at the end stays the end. */
export function addOutline(sketch: string, around?: string[]) {
  const { draft } = get();
  const document = files.currentDocument();
  const drawn = files.sketchIn(document, sketch);
  if (!draft || !drawn || outlineOf(draft, sketch)) return;
  if (isAfter({ on: `${sketch}/` }, draft.id)) {
    say(TOO_LATE);
    return;
  }
  if (draft.sections.length >= MOST_SECTIONS) {
    say(`A loft can go through ${MOST_SECTIONS} outlines at most.`);
    return;
  }
  const { sections } = draft;
  const id = idFor(draft, (each) => each.kind === "outline" && each.sketch === sketch);
  const areas = around && toAreas([around]);
  const added: LoftSection = { id, kind: "outline", sketch, ...(areas && { areas }) };
  const last = sections.at(-1);
  // One point alone can as well be the start.
  const end = last?.kind === "point" && sections.length > 1 ? sections.length - 1 : sections.length;
  const isFirst = !draft.id && !outlinesOf(draft).length;
  choose({
    sections: sections.toSpliced(end, 0, added),
    active: "outlines",
    replacing: undefined,
    first: undefined,
    ...(isFirst && usualFor(drawn.part)),
  });
}

/** What it most likely does: a sketch that isn't on a part yet is for the next one. */
function usualFor(part: string | undefined): Partial<Draft> {
  const document = files.currentDocument();
  const made = madeBefore(document);
  const home = part && document ? wholeOf(document, part) : undefined;
  const own = made.find(({ id }) => id === home);
  return { operation: own ? "add" : "new", part: (own ?? made.at(-1))?.id };
}

/** An area that was clicked: another outline, another area for one, or one to take out again. */
export function chooseArea(sketch: string, area: AreaShape) {
  const { draft } = get();
  if (!draft) return;
  // The only one there is stays the whole sketch, whatever is drawn in it later.
  const isAll = area.is_in_whole && areasOf(sketch).filter((each) => each.is_in_whole).length === 1;
  const around = isAll ? undefined : area.around;
  const outline = outlineOf(draft, sketch);
  if (!outline) addOutline(sketch, around);
  else if (
    areasIn(outline).every((each) => keyOf(each.around) === keyOf(area.around)) &&
    areasIn(outline).length
  )
    removeSection(outline.id);
  else {
    const { areas: _, ...rest } = outline;
    const areas = around && toAreas([around]);
    const next: LoftSection = { ...rest, ...(areas && { areas }) };
    choose({
      sections: draft.sections.map((each) => (each.id === outline.id ? next : each)),
      // They were for the lines of the other one.
      matches: without(draft.matches, outline.id),
      first: undefined,
    });
  }
}

const without = (matches: LoftMatch[], section: string) =>
  matches.filter(({ places }) => places.every((place) => place.section !== section));

export function removeSection(id: string) {
  const { draft } = get();
  if (!draft) return;
  choose({
    sections: draft.sections.filter((each) => each.id !== id),
    matches: without(draft.matches, id),
    active: "outlines",
    replacing: undefined,
    first: undefined,
  });
  hover(null);
}

/** Where a row would go with a step up or down, or nothing if it can't. A point goes to the other end. */
export function placeAfter({ sections }: Pick<Draft, "sections">, from: number, by: 1 | -1) {
  const to = from + by;
  const last = sections.length - 1;
  if (to < 0 || to > last) return undefined;
  if (sections[from]?.kind === "point") return by > 0 ? last : 0;
  return sections[to]?.kind === "point" ? undefined : to;
}

export function moveSection(from: number, by: 1 | -1) {
  const { draft } = get();
  const to = draft && placeAfter(draft, from, by);
  if (!draft || to === undefined) return;
  const { sections } = draft;
  const [moved, other] = [sections[from]!, sections[to]!];
  // With a point at both ends, they change places.
  const next =
    moved.kind === "point" && other.kind === "point"
      ? sections.with(from, other).with(to, moved)
      : sections.toSpliced(from, 1).toSpliced(to, 0, moved);
  choose({ sections: next, first: undefined });
}

// A point to end in

/** Why it can't end in this. */
export function whyNotPoint(base: Base) {
  const { draft } = get();
  if (isAfter(base, draft?.id)) return TOO_LATE;
  // The preview has corners of the loft itself.
  return base.on === "origin" || isInFile(base) ? undefined : TOO_LATE;
}

export function choosePoint({ on, at = "point" }: Base) {
  const { draft } = get();
  if (!draft) return;
  const { sections, replacing } = draft;
  const ref = { kind: at, on } as const;
  const last = sections.at(-1);
  // There is only room for one at each end.
  const old =
    sections.find(({ id }) => id === replacing) ??
    (last?.kind === "point" && sections.length > 1 ? last : undefined);
  const id =
    old?.id ??
    idFor(draft, (each) => each.kind === "point" && each.at.on === on && each.at.kind === at);
  const point: LoftSection = { id, kind: "point", at: ref };
  hover(null);
  choose({
    sections: old ? sections.map((each) => (each === old ? point : each)) : [...sections, point],
    active: "outlines",
    replacing: undefined,
  });
}

// Which corners meet

/** The matches between these two, with another one in place of those that it goes against. */
function matched(draft: Draft, places: LoftMatch["places"], isOnly = false): LoftMatch[] {
  const pair = places.map(({ section }) => section);
  const kept = draft.matches.filter((match) => {
    const isPair = match.places.every(({ section }) => pair.includes(section));
    const isAgainst = match.places.some((one) => places.some((other) => isSamePlace(one, other)));
    return !(isPair && (isOnly || isAgainst));
  });
  const taken = new Set(draft.matches.map(({ id }) => id));
  let number = 1;
  while (taken.has(`m${number}`)) number++;
  return [...kept, { id: `m${number}`, places }];
}

/** One of two places that are to meet. The second one makes a match. */
export function choosePlace(place: OutlinePlace) {
  const { draft } = get();
  if (!draft) return;
  const { first, sections } = draft;
  if (!first || first.section === place.section) {
    const isBack = first && isSamePlace(first, place);
    set({ draft: { ...draft, active: "corners", first: isBack ? undefined : place } });
    return;
  }
  const [a, b] = [first, place].map(({ section }) =>
    sections.findIndex(({ id }) => id === section),
  );
  if (Math.abs(a! - b!) !== 1) {
    say("Those two outlines aren't next to each other. Click one before or after the first.");
    return;
  }
  const matches = matched(draft, a! < b! ? [first, place] : [place, first]);
  choose({ matches, first: undefined });
}

export function removeMatch(id: string) {
  const { draft } = get();
  if (draft)
    choose({ matches: draft.matches.filter((match) => match.id !== id), first: undefined });
}

/** Leaves it all to the engine again. */
export const matchAll = () => choose({ matches: [], first: undefined });

/** How far a turn goes where there are no corners, as with two circles. */
const EIGHTH = 0.125;
const turned = (along: number, by: number) =>
  (Math.round((((along + by) % 1) + 1) * 1e6) / 1e6) % 1;

/** What a turn between two outlines would make meet, or nothing if there is nothing to turn. */
function turnOf(
  draft: Draft,
  from: string,
  to: string,
  by: 1 | -1,
): LoftMatch["places"] | undefined {
  const lines = meetingIn(draft).filter(
    ({ places: [one, other] }) => one.section === from && other.section === to,
  );
  // The engine can still be busy with the last turn.
  const pin = draft.matches.find(({ places }) =>
    [from, to].every((id) => places.some(({ section }) => section === id)),
  );
  const line = lines.find(({ places: [one] }) => one.along === undefined) ?? lines[0];
  if (!line) return undefined;
  const [one, other] = pin
    ? [from, to].map((id) => pin.places.find(({ section }) => section === id)!)
    : line.places;
  if (!one || !other) return undefined;
  const others = lines
    .map(({ places }) => places[1])
    .filter((place, index, all) => all.findIndex((each) => isSamePlace(each, place)) === index);
  if (others.length > 1) {
    const at = others.findIndex((place) => isSamePlace(place, other));
    return [one, others.at((at + by) % others.length)!];
  }
  if (other.along !== undefined)
    return [one, { ...other, along: turned(other.along, by * EIGHTH) }];
  return one.along === undefined
    ? undefined
    : [{ ...one, along: turned(one.along, -by * EIGHTH) }, other];
}

export const canTurn = (draft: Draft, from: string, to: string) =>
  turnOf(draft, from, to, 1) !== undefined;

/** Lets every corner meet the next one on the second outline, to undo a twist. */
export function turnBy(from: string, to: string, by: 1 | -1) {
  const { draft } = get();
  const places = draft && turnOf(draft, from, to, by);
  if (places) choose({ matches: matched(draft, places, true), first: undefined });
}

// Leaving

export function cancelLoft() {
  if (!isLofting()) return;
  set({ draft: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
}

/** Why it can't be done yet. What the engine hasn't looked at yet doesn't hold it up. */
export const whyNotDone = (draft: Draft) =>
  whyNotReady(draft, files.currentDocument()) ?? problemNow();

export function finishLoft() {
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
  cancelLoft(); // First, or it would follow its own change.
  files.saveExtrude(() => next);
  const step = files.loftIn(files.currentDocument(), done.step);
  if (step) select({ kind: "step", part: step.part, name: step.id });
}

/** Esc first lets go of what is being picked. Then it keeps what was done, like in every other tool. */
export function escapeLoft() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.active !== "outlines") pickFor("outlines");
  else if (draft.isTouched && draft.sections.length) finishLoft();
  else cancelLoft();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = files.loftIn(document, draft.id);
  if (!document || document.id !== draft.documentId || (draft.id && !step)) {
    cancelLoft();
    return;
  }
  if (step) {
    if (!isSame(step, draft.before)) set({ draft: takeOver(draft, step) });
    return;
  }
  let next = draft;
  const isThere = (each: LoftSection) =>
    each.kind === "outline"
      ? files.sketchIn(document, each.sketch) !== undefined
      : each.at.on === "origin" || isInFile(each.at);
  for (const { id } of draft.sections.filter((each) => !isThere(each)))
    next = {
      ...next,
      sections: next.sections.filter((each) => each.id !== id),
      matches: without(next.matches, id),
      first: undefined,
    };
  const made = madeBefore(document);
  if (!made.some(({ id }) => id === next.part)) {
    const part = made.at(-1)?.id;
    const operation = part ? next.operation : "new";
    if (part !== next.part || operation !== next.operation) next = { ...next, part, operation };
  }
  if (next !== draft) set({ draft: next });
}

/** Takes over what something else changed, except for what was changed here as well. */
function takeOver(draft: Draft, step: Loft): Draft {
  const was = draftOf(draft.before ?? step, draft.documentId);
  const now = draftOf(step, draft.documentId);
  const pick = <Name extends keyof Draft>(name: Name) =>
    isSame(draft[name], was[name]) ? now[name] : draft[name];
  const sections = pick("sections");
  const ids = new Set(sections.map(({ id }) => id));
  return {
    ...draft,
    before: step,
    operation: pick("operation"),
    part: pick("part"),
    sections,
    smooth: pick("smooth"),
    matches: pick("matches").filter(({ places }) => places.every((it) => ids.has(it.section))),
    keepsLines: pick("keepsLines"),
    first: undefined,
  };
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { id, part, before, sections, matches } = draft;
  const documentId = newIdOf(ids, "documents", home.id);
  const stepId = id && newIdOf(ids, "documents", home.id, "steps", id);
  const now = useServer.getState().file?.documents.find((each) => each.id === documentId);
  const drawn = withNewDrawn({ sections, matches }, home.id, ids);
  set({
    draft: {
      ...draft,
      documentId,
      id: stepId,
      part: part && newIdOf(ids, "documents", home.id, "parts", part),
      sections: withNewIds(drawn.sections, home, ids),
      matches: drawn.matches,
      first: undefined,
      // Only ids are different.
      before: before && (files.loftIn(now, stepId) ?? before),
    },
  });
}

useServer.subscribe((now, before) => {
  // Another file can have a step with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelLoft();
  else {
    if (now.newIds && now.newIds !== before.newIds) followIds(before.file, now.newIds);
    followed = now.newIds;
    if (now.file !== before.file) follow();
  }
});
files.useFile.subscribe(follow);

// One tool at a time. They ask first, but nothing may be left half open.
const stopFor = (isBusy: () => boolean) => () => {
  if (isBusy()) cancelLoft();
};
useWindow.subscribe(stopFor(() => useWindow.getState().draft !== undefined));
useSketch.subscribe(stopFor(isSketching));
usePlane.subscribe(stopFor(isPlacing));
useAreas.subscribe(stopFor(() => useAreas.getState().picking !== undefined));
usePickAgain.subscribe(stopFor(() => usePickAgain.getState().where !== undefined));
useBlend.subscribe(stopFor(isBlending));
useExtrude.subscribe(stopFor(isExtruding));
