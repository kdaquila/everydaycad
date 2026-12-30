import { isBlending, whyNotBesideBlend } from "@/blend/state";
import { isLofting, whyNotBesideLoft } from "@/loft/state";
import { isArraying, whyNotBesideArray } from "@/array/state";
import { isMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, whyNotBesideShell } from "@/shell/state";
import { isThreading, whyNotBesideThread } from "@/thread/state";
import { whyResting } from "@/state/resting";
import { whyNotBesideCombine } from "@/combining/state";
import { isDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadFile, Joint } from "@/format";
import { listed } from "@/deleting/words";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { isSame } from "@/isSame";
import { cancelPickAgain } from "@/model/pickAgain";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { isInFile, isLine, pickOf } from "@/plane/bases";
import { afterEnter } from "@/pieces/refusal";
import { isPlacing, whyNotBesidePlacing } from "@/plane/state";
import type { Taken } from "@/plane/state";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import {
  type NewId,
  newIdOf,
  renamedVariables,
  renameInFormulas,
  valueProblem,
  withNewIds,
} from "@/state/edits";
import { groupsWith } from "@/state/bodies";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import {
  choiceOf,
  type Field,
  FIELDS,
  ENDS,
  FRESH,
  hasTurn,
  holdsNothing,
  isAmong,
  isChanged,
  isNamed,
  isOnSame,
  NEAREST,
  switchesOf,
  waysOf,
  withFree,
  withoutPlace,
  withPick,
} from "./choice";
import { FREE, type Free, freeIn, needsX, wayRound } from "./freeing";
import { askWhen, isLooked, jointNow } from "./look";
import {
  askForRelated,
  hasOffset,
  isRelated,
  isRelationship,
  withoutPick,
  withRelatedKind,
} from "./relating";
import { isSliding } from "./slide";
import {
  type Choice,
  type Draft,
  isJointing,
  joinedPlaces,
  type Kind,
  type Look,
  type Side,
  useJoint,
  type Way,
  whyNotBesideJoint,
} from "./state";

/*
 * Making a joint between two parts, and changing one. The view shows where the parts go, and nothing
 * is in the file until OK.
 */

const { getState: get, setState: set } = useJoint;

// Starting

function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (isJointing()) return "Finish this joint first.";
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  if (isPlacing()) return whyNotBesidePlacing();
  if (hasDraft()) return "Finish the new variable first.";
  if (isExtruding()) return whyNotBesideExtrude();
  if (isBlending()) return whyNotBesideBlend();
  if (isLofting()) return whyNotBesideLoft();
  if (isShelling()) return whyNotBesideShell();
  if (isThreading()) return whyNotBesideThread();
  if (isArraying()) return whyNotBesideArray();
  if (isMirroring()) return whyNotBesideMirror();
  if (whyNotBesideCombine()) return whyNotBesideCombine();
  if (isDrilling()) return whyNotBesideHole();
  if (isQuick()) return whyNotBesideQuick();
  if (isDeleting()) return whyNotBesideDeleting();
  return useSketch.getState().open ? "Finish the sketch first." : whyNotBesideSection();
}

export const whyNotJoint = () =>
  whyNotNow() ??
  ((files.currentDocument()?.parts.length ?? 0) < 2
    ? "A joint is between two parts, so make another part first."
    : undefined);

function begin(choice: Choice, more: Partial<Draft> = {}) {
  // Only one thing at a time can be picked for.
  cancelPickAgain();
  select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  useSketch.setState({ isPicking: false, aimed: undefined });
  const documentId = files.currentDocument()?.id ?? "";
  set({
    draft: { ...choice, slot: 0, documentId, ...more, start: choice },
    aimed: undefined,
    look: undefined,
    slid: undefined,
    isFinishing: false,
  });
}

/** What was selected by itself after it was made or changed here. */
let made: Picked | undefined;

/** Starts a new one, on what is selected if that can be. */
export function startJoint() {
  const { selected } = useSelection.getState();
  begin(FRESH);
  for (const thing of selected) {
    if (thing === made || thing.kind === "part" || thing.kind === "joint") continue;
    const pick = pickOf("ucs", thing);
    const { draft } = get();
    const next = draft && typeof pick === "object" ? withPick(draft, pick) : "";
    if (typeof next === "object") change(next);
  }
}

/** The fields of one place among these, by what they are called here. */
const lostAt = (fields: string[], place: 1 | 2) =>
  fields.flatMap((field) => {
    const [, own] = field.split(`places/item ${place}/`);
    const [, related] = field.split(`sides/item ${place}/`);
    const name = own ?? related;
    if (name === undefined) return [];
    if (name === "between/item 2") return ["other"];
    return related !== undefined || name.startsWith("between") ? ["at"] : [name];
  });

/** Opens one. `lost` are the fields that name something the engine couldn't find, to pick again. */
export function editJoint(id: string | undefined, lost: string[] = []) {
  const joint = files.jointIn(files.currentDocument(), id);
  const problem = whyNotNow() ?? (joint ? whyResting(joint) : "Select a joint in the list first.");
  if (problem || !joint) {
    say(problem ?? "");
    return;
  }
  const choice = choiceOf(joint, isLine, [lostAt(lost, 1), lostAt(lost, 2)]);
  const { sides } = choice;
  // The next click is for what is gone.
  const gone = sides.findIndex(
    (side) => side && lostIn(side).some((name) => name !== "x" || side === sides[1]),
  );
  const isSlotGone = sides[0] !== undefined && lostIn(sides[0]).includes("x");
  const isOtherGone = gone >= 0 && lostIn(sides[gone]!).every((name) => name === "other");
  const place = gone === 1 ? 1 : 0;
  begin(choice, {
    id: joint.id,
    before: joint,
    slot: isOtherGone ? (place === 1 ? 3 : 2) : gone >= 0 ? place : isSlotGone ? "x" : 0,
  });
}

// Choosing

const waysOfIt = ({ kind, slides, turns, stays }: Draft) => [kind, slides, turns, stays];

export function change(chosen: Partial<Draft>) {
  const { draft } = get();
  if (!draft) return;
  const next = { ...draft, ...chosen };
  // How far it was slid says nothing about another kind, or somewhere else.
  const isOther = !isSame(waysOfIt(next), waysOfIt(draft));
  if (isOther || !isOnSame({ ...next, start: draft })) next.to = chosen.to;
  set({ draft: next, isFinishing: false });
}

export function choose(pick: Taken | string) {
  const { draft } = get();
  if (!draft) return;
  const next = typeof pick === "string" ? pick : withPick(draft, pick);
  say(typeof next === "string" ? next : "");
  if (typeof next === "object") change(next);
}

/** For parts that stay, the second one only has to be known. */
export function choosePart(part: string) {
  const { draft } = get();
  const [one] = draft?.sides ?? [];
  if (!draft?.stays || !one?.at || one.part === part) return false;
  change({ sides: [one, { part }], slot: 1 });
  return true;
}

/** Holds and frees other things. What that makes it follows from it. */
export function setFree(free: Free) {
  const { draft } = get();
  if (draft) change(withFree(draft, free));
}

/** Switches one of the three directions to slide in, or what it turns around. */
export function switchFree(chosen: Partial<Free>) {
  const { draft } = get();
  const now = draft && switchesOf(draft);
  if (now) setFree({ ...now, ...chosen });
}

/** What the list of kinds has beside those of joints. The last one is an align in the file. */
export type Special = "angle" | "tangent" | "on-face";

export function chooseKind(kind: Kind | Special) {
  const { draft } = get();
  if (!draft) return;
  const onFace = kind === "on-face";
  const related = onFace ? "align" : kind;
  if (isNamed(related)) {
    setFree(FREE[related]);
    return;
  }
  if (related === "custom" || !isRelated(related)) return;
  if (draft.kind === related && draft.onFace === onFace) return;
  // A gap isn't how far a place is moved, and the other way around.
  const isGap = related === "tangent" || draft.kind === "tangent";
  change({
    ...withRelatedKind(draft, related, onFace),
    stays: false,
    plain: undefined,
    ...(isGap && { offset: "0" }),
  });
}

export function chooseStays(stays: boolean) {
  const { draft } = get();
  if (!draft || draft.stays === stays) return;
  const needsPlace = !stays && !draft.sides[1]?.at;
  // For parts that stayed, nobody has said yet which way round they go.
  const isUnsaid = needsPlace || draft.start.stays;
  change({
    stays,
    ...(isUnsaid && NEAREST),
    ...(needsPlace && { slot: draft.sides[0]?.at ? 1 : 0 }),
  });
}

/** Which way round it is now. That can be up to the engine. */
export const isFlipped = ({ flip, isNearest }: Draft) =>
  isNearest ? (get().look?.flips ?? false) : flip;

export function flipOver() {
  const { draft } = get();
  if (!draft) return;
  const isHalf = draft.isNearest ? (get().look?.halves ?? false) : draft.isHalf;
  change({ flip: !isFlipped(draft), isHalf, isNearest: false });
}

/** Takes out what was picked. The next click is for that. */
export function unpick(slot: Draft["slot"]) {
  const { draft } = get();
  if (!draft) return;
  const { sides, kind } = draft;
  const next = isRelated(kind) ? withoutPick(sides, slot) : withoutPlace(sides, slot);
  // The red line can be out of the panel now.
  const isXOver = slot === "x" && !isRelated(kind) && !needsX(draft);
  change({ sides: next, slot: isXOver ? 0 : slot, ...(slot !== "x" && NEAREST) });
}

// What is wrong

const NAMES = ["at", "z", "x", "other"] as const;
const PLACED = ["offset", "turn", "x", "y"] as const;

/** Whether something that was picked is gone. It comes back if that does. */
export const isLost = (pick: Taken) => pick.isGone === true || !isInFile(pick);

/** Which of its picks are gone. */
export const lostIn = (side: Side) =>
  NAMES.filter((name) => {
    const pick = side[name];
    return pick !== undefined && isLost(pick);
  });

export function problemsIn(draft: Draft): Partial<Record<Field, string>> {
  if (isRelated(draft.kind))
    return {
      ...(draft.kind === "angle" && { angle: valueProblem(draft.angle) }),
      ...(hasOffset(draft) && { offset: valueProblem(draft.offset) }),
    };
  const shown = PLACED.filter((name) => name !== "turn" || hasTurn(draft));
  const placed = shown.map((name) => [name, valueProblem(draft[name])]);
  const ends = waysOf(draft.kind).map((way) => [ENDS[way][1], limitsProblem(draft, way)]);
  return Object.fromEntries([...placed, ...ends]);
}

/** What is wrong with where it stops, as far as that shows without working out formulas. */
function limitsProblem(draft: Draft, way: Way) {
  const [least, most] = ENDS[way].map((field) => draft[field].trim());
  if (way === "angle" && !least !== !most)
    return "Give both. A turn that only stops one way comes round to the other side.";
  if (least && most && Number(least) > Number(most)) return "The lowest one comes first.";
  return undefined;
}

const NOTHING_HELD = "With everything free, a joint does nothing. Hold at least one way to move.";

const PICK_OPPOSITE = "Pick the face opposite, or click another row to leave it out.";
/** Center was pressed, and the other face isn't there yet. */
const isHalfwayOpen = ({ slot, sides: [one, two] }: Draft) => {
  const side = slot === 2 ? one : slot === 3 ? two : undefined;
  return side?.at !== undefined && !side.other;
};

/** What is still to be picked, in a few words. */
export function askFor(draft: Draft) {
  const { sides, stays, plain, kind } = draft;
  const [one, two] = sides;
  if (sides.some((side) => side && lostIn(side).length)) return "Pick again what is gone.";
  if (isRelated(kind))
    return draft.onFace && isHalfwayOpen(draft) ? PICK_OPPOSITE : askForRelated(draft);
  if (holdsNothing(draft)) return NOTHING_HELD;
  if (isHalfwayOpen(draft)) return PICK_OPPOSITE;
  if (plain && kind === "revolute" && stays && !one?.at) return undefined;
  if (!one?.at) return "Pick a place on the first part: a face, an edge, a hole or a corner.";
  if (!two) return stays ? "Pick the second part." : "Pick a place on the second part.";
  return two.at || stays ? undefined : "Pick a place on the second part.";
}

const typedProblem = (draft: Draft) => Object.values(problemsIn(draft)).find(Boolean);

askWhen((draft) => !askFor(draft) && !heldTogether(draft) && !typedProblem(draft));

/** Why the engine can't say where the parts go. */
function whyNotAsked() {
  const { connection, engine } = useServer.getState();
  if (connection !== "connected") return "There's no connection to EverydayCAD right now.";
  return engine === "failed" ? "The engine isn't running, so it can't place the parts." : undefined;
}

/**
 * Nothing between parts that rigid groups hold together can move, so a new joint there does nothing.
 * One that was between them already can still be changed, or its limits could never be mended.
 */
export function heldTogether({ sides: [one, two], before }: Draft) {
  const document = files.currentDocument();
  if (!document || !one || !two) return undefined;
  if (before && [one, two].every(({ part }) => before.parts.includes(part))) return undefined;
  const groups = groupsWith(document, [one.part, two.part]).map(({ name }) => name);
  if (!groups.length) return undefined;
  return `${listed(groups)} ${groups.length > 1 ? "hold" : "holds"} these parts together, so a joint between them would do nothing. Take one of them out of the group first.`;
}

/** What the engine hasn't looked at yet doesn't hold it up. */
export function whyNotDone(draft: Draft) {
  const { look } = get();
  return (
    askFor(draft) ??
    heldTogether(draft) ??
    typedProblem(draft) ??
    whyNotAsked() ??
    (isLooked(look) ? look?.problem : undefined)
  );
}

/** Why going somewhere else can't finish it right now. By itself, OK waits for the engine. */
export const whyNotYet = (draft: Draft) =>
  whyNotDone(draft) ??
  ((isLooked(get().look) && !isSliding()) || (draft.id && !isChanged(draft))
    ? undefined
    : "The engine is still working out where the parts go. Try again in a moment.");

// Leaving

export function cancelJoint() {
  if (!isJointing()) return;
  set({
    draft: undefined,
    aimed: undefined,
    look: undefined,
    slid: undefined,
    isFinishing: false,
  });
  hover(null);
  useWindow.setState({ hovered: "" });
}

/** Leaves the panel, with the joint selected. */
function leaveOn(id: string) {
  cancelJoint();
  if (!files.jointIn(files.currentDocument(), id)) return;
  made = { kind: "joint", part: "", name: id };
  select(made);
}

/** What says in the file which way round the engine put a joint. */
function roundIn(joint: Joint, { flips = false, halves = false }: Look): Partial<Joint> {
  if (isRelationship(joint)) return flips ? { reverse: true } : {};
  const [first, second] = joint.places ?? [];
  if (!first || !second) return {};
  return { places: [first, wayRound(second, freeIn(joint).turns, flips, halves)] };
}

/** If the engine is still at it, it is done as soon as that has an answer. */
export function finishJoint() {
  const { draft, look } = get();
  const file = files.openFile();
  if (!draft || !file) return;
  // Whatever was wrong with it before is still in the file, and leaving changes nothing about that.
  if (draft.id && !isChanged(draft) && !draft.sides.some((side) => side && lostIn(side).length)) {
    leaveOn(draft.id);
    return;
  }
  const problem = whyNotDone(draft);
  if (problem) {
    set({ isFinishing: false });
    say(problem);
    return;
  }
  const joint = jointNow(draft, file);
  if (!joint || !look || !isLooked(look) || isSliding()) {
    set({ isFinishing: true });
    return;
  }
  const [first, second] = look.sits ?? [];
  const sits = first && { places: second ? [first, second] : [first] };
  const flipped = draft.isNearest && (look.flips || look.halves) && roundIn(joint, look);
  const places = joinedPlaces(get()) ?? {};
  cancelJoint(); // First, or it would follow its own change.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Every kind can have places.
  files.putJoint({ ...joint, ...sits, ...flipped } as Joint, places);
  leaveOn(joint.id);
  say(look.warnings.join(" "));
}

/**
 * Esc keeps what was done, like in every other tool. While there is something left to pick, it only
 * closes what has nothing filled in. Gives back whether it was for this.
 */
export function escapeJoint() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (askFor(draft) && !isChanged(draft)) cancelJoint();
  else finishJoint();
  return true;
}

useJoint.subscribe(({ look, slid, isFinishing }, before) => {
  const isNew = look !== before.look || slid !== before.slid;
  if (!isFinishing || !isNew || !isLooked(look) || isSliding()) return;
  finishJoint();
  afterEnter();
});

// Keeping up with the file

/** What was gone can be back after an undo, and is as good as before then. */
function findAgain() {
  const { draft } = get();
  const { solids } = useServer.getState();
  if (!draft?.id || !solids || !draft.sides.some((side) => side && lostIn(side).length)) return;
  const path = `documents/${draft.documentId}/joints/${draft.id}/`;
  const lost = solids.problems.flatMap(({ where }) =>
    where.startsWith(path) ? [where.slice(path.length)] : [],
  );
  const found = ([one, two]: Choice["sides"]): Choice["sides"] => [
    one && back(one, lostAt(lost, 1)),
    two && back(two, lostAt(lost, 2)),
  ];
  const sides = found(draft.sides);
  if (!isSame(sides, draft.sides))
    change({ sides, start: { ...draft.start, sides: found(draft.start.sides) } });
}

/** A place without the marks on what isn't among these any more. */
function back(side: Side, lost: string[]): Side {
  const next = { ...side };
  for (const name of NAMES) {
    const pick = next[name];
    if (!pick?.isGone || isAmong(lost, name)) continue;
    const { isGone: _, ...found } = pick;
    next[name] = found;
  }
  return next;
}

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take it away, or one of its parts. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const joint = files.jointIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id && !joint)) {
    cancelJoint();
    return;
  }
  if (joint && !isSame(joint, draft.before)) {
    const start = choiceOf(joint, isLine);
    // What was changed here stays, and the rest is as it is in the file now.
    const now = isChanged(draft) ? {} : start;
    change({ ...now, before: joint, start });
    return;
  }
  const isThere = (side: Side | undefined) => document.parts.some(({ id }) => id === side?.part);
  const [one, two] = draft.sides;
  if ((one && !isThere(one)) || (two && !isThere(two)))
    change({ sides: [isThere(one) ? one : undefined, isThere(two) ? two : undefined] });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { id, before, start, sides, documentId: _, ...rest } = draft;
  const ownId = id && newIdOf(ids, "documents", home.id, "joints", id);
  const next = withNewIds({ sides, start }, home, ids);
  set({
    draft: {
      ...rest,
      ...next,
      id: ownId,
      before: before && ownId ? { ...withNewIds(before, home, ids), id: ownId } : undefined,
      documentId: newIdOf(ids, "documents", home.id),
    },
    aimed: undefined,
  });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now || !isJointing()) return;
  for (const [old, name] of renamedVariables(was, now, files.isMadeHere())) {
    const renamed = <Typed extends Pick<Choice, Field>>(typed: Typed): Typed => ({
      ...typed,
      ...Object.fromEntries(
        FIELDS.map((field) => [field, renameInFormulas({ value: typed[field] }, old, name).value]),
      ),
    });
    const { draft } = get();
    if (!draft) return;
    const before = draft.before && renameInFormulas(draft.before, old, name);
    set({ draft: { ...renamed(draft), start: renamed(draft.start), before } });
  }
}

useServer.subscribe((now, before) => {
  // Another file can have a joint with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelJoint();
  else {
    if (now.newIds && now.newIds !== before.newIds) followIds(before.file, now.newIds);
    followed = now.newIds;
    if (now.file !== before.file) {
      followNames(before.file, now.file);
      follow();
    }
    if (now.solids !== before.solids) findAgain();
  }
});
files.useFile.subscribe((now, before) => {
  // A document that only gets another id is still the same one.
  if (now.currentId !== before.currentId && useServer.getState().newIds === followed) cancelJoint();
});
