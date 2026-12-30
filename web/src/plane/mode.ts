import { isBlending, whyNotBesideBlend } from "@/blend/state";
import { isLofting, whyNotBesideLoft } from "@/loft/state";
import { isArraying, whyNotBesideArray } from "@/array/state";
import { isMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, whyNotBesideShell } from "@/shell/state";
import { isThreading, whyNotBesideThread } from "@/thread/state";
import { whyNotBesideCombine } from "@/combining/state";
import { isDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadFile, Position, Size } from "@/format";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideJoint } from "@/joint/state";
import { isSame } from "@/isSame";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import type { Plane } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import {
  type Marker,
  type NewId,
  newIdOf,
  renamedVariables,
  renameInFormulas,
  toSize,
  valueProblem,
  withNewIds,
} from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";
import type { Vector3 } from "three";

import {
  cylinderAt,
  directionAt,
  frameOf,
  isAfter,
  isInFile,
  isLine,
  PICK,
  pickOf,
  sidesOf,
  spotOf,
  straightAt,
} from "./bases";
import { leaning, leanProblem } from "./lean";
import * as maths from "./maths";
import {
  directionOf,
  EMPTY,
  isSamePicks,
  picksIn,
  pickNext,
  placingOf,
  read,
  typedIn,
  type Way,
} from "./reading";
import {
  type Base,
  CALLED,
  type Draft,
  isPlacing,
  type Kind,
  type Taken,
  type Typed,
  usePlane,
  whyNotBesidePlacing,
} from "./state";

/* Making a plane, axis, point or UCS, and changing one. Nothing is in the file until OK. */

const { getState: get, setState: set } = usePlane;

const FIELDS = ["towardX", "towardY", "x", "y", "offset", "angle", "turn"] as const;

export function whyNotPlace() {
  if (files.whyNoDocument()) return files.whyNoDocument();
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
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  if (isDeleting()) return whyNotBesideDeleting();
  return useSketch.getState().open ? "Finish the sketch first." : whyNotBesideSection();
}

/** What was selected by itself after it was made or changed here. */
let made: Picked | undefined;

/** Starts a new one, measured from what someone selected if that can be. */
export function startPlacing(kind: Kind) {
  const selected = useSelection.getState().selected.filter((thing) => thing !== made);
  begin({ ...EMPTY, kind, documentId: files.currentDocument()?.id ?? "", picks: [], slot: 0 });
  for (const thing of selected) {
    const pick = pickOf(kind, thing);
    // A sketch that is selected isn't something to pick, but its lines are.
    if (typeof pick === "object") choose(pick);
  }
}

/** The lines of a sketch that is selected stay in the view, to pick from. */
function begin(draft: Draft) {
  const [only] = useSelection.getState().selected;
  const isSketch = Boolean(only && files.sketchIn(files.currentDocument(), only.name));
  if (only?.kind !== "step" || !isSketch) select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  // Only one thing at a time can be picked for.
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ draft, aimed: undefined });
}

export const whyNotEditPlaced = (id: string | undefined) =>
  whyNotPlace() ??
  (files.markerIn(files.currentDocument(), id)
    ? undefined
    : "Select a plane, axis, point or UCS in the list first.");

/** Opens one. `lost` are the fields that name something the engine couldn't find, to pick again. */
export function editPlaced(id: string | undefined, lost: string[] = []) {
  const problem = whyNotEditPlaced(id);
  const step = files.markerIn(files.currentDocument(), id);
  if (problem || !step) {
    say(problem ?? "");
    return;
  }
  begin({
    kind: step.kind,
    id: step.id,
    before: step.place,
    documentId: files.currentDocument()?.id ?? "",
    ...typedIn(step.place),
    ...picksOf(step, lost),
  });
}

/** What a step is measured from, as if it had been clicked. */
function picksOf({ kind, part, place }: Marker, lost: string[] = []) {
  const found = picksIn(kind, place, isLine).map(({ field, pick }) => {
    const isGone = lost.some((name) => !field || `${name}/`.startsWith(`${field}/`));
    const faces = sidesOf(pick);
    const whole: Taken = {
      ...pick,
      ...(faces && { faces }),
      ...(part !== undefined && { part }),
      ...(isGone && { isGone }),
    };
    return { field, pick: whole };
  });
  const gone = found.findIndex(({ pick }) => pick.isGone);
  if (kind !== "ucs") return { picks: found.map(({ pick }) => pick), slot: 0 };
  const names = ["at", "z", "x"];
  const picks = names.map((name) => found.find(({ field }) => field === name)?.pick);
  return { picks, slot: gone < 0 ? 0 : names.indexOf(found[gone]!.field) };
}

export const type = (typed: Partial<Draft>) => {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...typed } });
};

/** Whether something that was picked is gone. It comes back if that does. */
export const isLost = (pick: Taken) => pick.isGone === true || !isInFile(pick);

/**
 * Measures from something that was picked, or says why that can't be. A point on something flat goes
 * where the click was, given in the x and y of that.
 */
export function choose(pick: Taken | string, at?: Position) {
  const { draft } = get();
  if (!draft) return;
  if (typeof pick === "string") {
    say(pick);
    return;
  }
  if (isAfter(pick, draft.id)) {
    say(`That was made after this ${CALLED[draft.kind].word}. Pick something from before.`);
    return;
  }
  say("");
  const isOnFlat = draft.kind === "point" && pick.as === "flat" && at;
  const typed = isOnFlat ? { x: String(at[0]), y: String(at[1]) } : {};
  // Another click on the same face moves the point there.
  const isMoved = isOnFlat && draft.picks.length === 1 && draft.picks[0]?.on === pick.on;
  if (isMoved && !isLost(pick)) type({ ...typed, picks: [pick] });
  else type({ ...typed, ...pickNext(draft, pick, isLost) });
}

/** Measures from the other side of an edge. */
export function chooseSide(face: string) {
  const { draft } = get();
  const [pick] = draft?.picks ?? [];
  if (pick) type({ picks: [{ ...pick, face }] });
}

/** Takes something that was picked out again. */
export function unpick(index: number) {
  const { draft } = get();
  if (!draft) return;
  const { kind, picks } = draft;
  if (kind === "ucs") type({ picks: picks.with(index, undefined), slot: index });
  else type({ picks: picks.toSpliced(index, 1) });
}

// What was typed

const isNumber = (size: Size): size is number => typeof size === "number";

/** The fields that each way of placing something has. */
const USED: Record<Way, (keyof Typed)[]> = {
  lean: ["offset", "towardX", "towardY", "x", "y"],
  touching: ["angle"],
  middle: [],
  square: [],
  through: [],
  along: [],
  meeting: [],
  measured: ["x", "y", "offset"],
  spot: [],
  ucs: ["turn", "x", "y", "offset"],
};

/** How it would be placed by what is picked and not lost. */
export function wayOf({ kind, picks }: Draft): Way | undefined {
  return picks.some((pick) => pick && isLost(pick)) ? undefined : read(kind, picks)?.way;
}

/** The fields to show. Before anything is picked, a plane has those of the likeliest one. */
export function fieldsOf(draft: Draft): (keyof Typed)[] {
  const way = read(draft.kind, draft.picks)?.way;
  if (way) return USED[way];
  return draft.kind === "plane" && !draft.picks.length ? USED.lean : [];
}

/** What is wrong with each field, or nothing. Formulas are for the engine to check. */
export function problemsIn(draft: Draft): Partial<Record<keyof Typed, string>> {
  const [a, b] = [toSize(draft.towardX), toSize(draft.towardY)];
  // A formula could be anything, so only a limit that holds by itself counts beside it.
  const [byX, byY] = [isNumber(a) ? a : 0, isNumber(b) ? b : 0];
  const problem = leanProblem(byX, byY);
  const isX = Math.abs(byX) >= Math.abs(byY);
  const own: Partial<Record<keyof Typed, string>> = isX
    ? { towardX: problem }
    : { towardY: problem };
  return Object.fromEntries(
    fieldsOf(draft).map((name) => [name, valueProblem(draft[name]) ?? own[name]]),
  );
}

/** What is still to be picked, in a few words. */
export function askFor(draft: Draft) {
  const { kind, picks } = draft;
  if (picks.some((pick) => pick && isLost(pick))) return "Pick again what is gone.";
  if (wayOf(draft)) return undefined;
  const [first] = picks;
  if (!first || kind === "ucs") return PICK[kind];
  if (kind === "point") return "Pick what it goes through: something flat, or another line.";
  if (kind === "axis")
    return first.as === "spot"
      ? "Pick another point, or something flat."
      : "Pick a point on it, or something else that is flat.";
  if (first.as !== "spot") return "Pick a point that it goes through.";
  return picks.length > 1
    ? "Pick a third point, or an edge that it is square to."
    : "Pick two more points, or an edge that it is square to.";
}

export function whyNotPlaced(draft: Draft) {
  const problem = askFor(draft) ?? Object.values(problemsIn(draft)).find(Boolean);
  return problem ?? previewOf(draft)?.problem;
}

/** Whether all of it is plain numbers, so that it can be drawn before the engine has seen it. */
export const isPlain = (draft: Draft) =>
  fieldsOf(draft).every((name) => isNumber(toSize(draft[name])));

export interface Preview {
  /** What a plane leans from, or a point is measured from. */
  base?: Plane;
  /** The plane, or the x and y of the UCS. */
  plane?: Plane;
  line?: maths.Line;
  spot?: Vector3;
  /** Why these don't give anything. */
  problem?: string;
}

/** Where it would lie, as far as the view can tell. */
export function previewOf(draft: Draft): Preview | undefined {
  if (!wayOf(draft)) return undefined;
  const reading = read(draft.kind, draft.picks);
  const base = reading?.bases[0];
  const from =
    base && (reading.way === "lean" || reading.way === "measured") ? frameOf(base) : undefined;
  if (!isPlain(draft) || Object.values(problemsIn(draft)).some(Boolean)) return { base: from };
  try {
    return { base: from, ...placed(draft, reading?.way, reading?.bases ?? []) };
  } catch (error) {
    if (error instanceof maths.NoPlace) return { base: from, problem: error.message };
    throw error;
  }
}

/** Everything is there, or nothing is. */
function all<Thing>(things: (Thing | undefined)[]): Thing[] | undefined {
  const found = things.filter((thing) => thing !== undefined);
  return found.length === things.length ? found : undefined;
}

function placed(draft: Draft, way: Way | undefined, bases: Base[]): Preview | undefined {
  const at: Position = [Number(draft.x), Number(draft.y)];
  const offset = Number(draft.offset);
  const [a, b] = bases;
  if (!a) return undefined;
  const lineOf = (line: maths.Line | undefined): Preview | undefined =>
    line && {
      line: draft.reverse ? { at: line.at, way: line.way.clone().negate() } : line,
    };
  switch (way) {
    case "lean": {
      const base = frameOf(a);
      const [x, y] = [Number(draft.towardX), Number(draft.towardY)];
      return base && { plane: leaning(base, at, x, y, offset) };
    }
    case "measured": {
      const base = frameOf(a);
      return base && { spot: maths.lifted(base, at, offset) };
    }
    case "touching": {
      const round = cylinderAt(a.on);
      return round && { plane: maths.touchingPlane(round.line, round.radius, Number(draft.angle)) };
    }
    case "middle": {
      const [first, second] = all(bases.map(frameOf)) ?? [];
      return first && second && { plane: maths.middlePlane(first, second) };
    }
    case "square": {
      const spot = b && spotOf(b);
      if (draft.kind === "axis") {
        const base = frameOf(a);
        return base && spot && lineOf({ at: spot, way: base.out });
      }
      const line = straightAt(a.on);
      return line && spot && { plane: maths.squarePlane(line, spot) };
    }
    case "through": {
      const [first, second, third] = all(bases.map(spotOf)) ?? [];
      if (!first || !second) return undefined;
      return third
        ? { plane: maths.planeThrough(first, second, third) }
        : lineOf(maths.lineThrough(first, second));
    }
    case "along":
      return lineOf(straightAt(a.on));
    case "meeting": {
      if (draft.kind === "axis") {
        const [first, second] = all(bases.map(frameOf)) ?? [];
        return first && second && lineOf(maths.meeting(first, second));
      }
      const [line, other] = [straightAt(a.on), b && directionAt(b)];
      return line && other && { spot: maths.crossing(line, other) };
    }
    case "ucs": {
      const spot = spotOf(a);
      const [z, x] = [directionOf(draft.picks[1]), directionOf(draft.picks[2])];
      const ways = { z: z && directionAt(z), x: x && directionAt(x) };
      if (!spot || (z && !ways.z) || (x && !ways.x)) return undefined;
      const moved = [...at, offset];
      const turn = Number(draft.turn);
      return { plane: maths.coordinateSystem(spot, ways, draft.reverse, turn, moved) };
    }
    case "spot":
      return { spot: spotOf(a) };
    default:
      return undefined;
  }
}

/** Whether anything in the panel is different from the file, or was filled in for a new one. */
export function isChanged(draft: Draft) {
  const { kind, before, picks, reverse } = draft;
  const typed = before ? typedIn(before) : EMPTY;
  return (
    !isSamePicks(kind, picks, before ? picksInFile(kind, before) : []) ||
    reverse !== typed.reverse ||
    FIELDS.some((name) => draft[name].trim() !== typed[name].trim())
  );
}

const picksInFile = (kind: Kind, place: Marker["place"]) => {
  const found = picksIn(kind, place, isLine);
  return kind === "ucs"
    ? ["at", "z", "x"].map((name) => found.find(({ field }) => field === name)?.pick)
    : found.map(({ pick }) => pick);
};

// Leaving

export function cancelPlacing() {
  if (!isPlacing()) return;
  set({ draft: undefined, aimed: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
}

export function finishPlacing() {
  const { draft } = get();
  if (!draft) return;
  // Whatever was wrong with it before is still in the file, and leaving changes nothing about that.
  if (draft.id && !isChanged(draft) && !draft.picks.some((pick) => pick && isLost(pick))) {
    leaveOn(draft.id);
    return;
  }
  const problem = whyNotPlaced(draft);
  const placing = placingOf(draft);
  if (problem || !placing) {
    say(problem ?? PICK[draft.kind]);
    return;
  }
  cancelPlacing(); // First, or it would follow its own change.
  if (draft.id) files.changeMarker(draft.id, placing.place);
  const part = draft.picks.find((pick) => pick?.part !== undefined)?.part;
  leaveOn(draft.id ?? files.addMarker(placing, CALLED[draft.kind].name, part));
}

/** Leaves the panel, with what was made selected. */
function leaveOn(id: string | undefined) {
  cancelPlacing();
  const step = files.markerIn(files.currentDocument(), id);
  if (!step) return;
  made = { kind: "step", part: step.part ?? "", name: step.id };
  select(made);
}

/**
 * Esc keeps what was done, like in every other tool. While there is something left to pick, it only
 * closes what has nothing filled in. Gives back whether it was for this.
 */
export function escapePlacing() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (askFor(draft) && !isChanged(draft)) cancelPlacing();
  else finishPlacing();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take it away. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = files.markerIn(document, draft.id);
  const isOther = step && step.kind !== draft.kind;
  if (document?.id !== draft.documentId || (draft.id && !step) || isOther) {
    cancelPlacing();
    return;
  }
  if (step && !isSame(step.place, draft.before)) set({ draft: takeOver(draft, step) });
}

/** Takes over what something else changed, except for what was changed here as well. */
function takeOver(draft: Draft, step: Marker): Draft {
  const { kind, before = step.place, picks } = draft;
  const [was, now] = [typedIn(before), typedIn(step.place)];
  const isMine = !isSamePicks(kind, picks, picksInFile(kind, before));
  const isPicked = !isSame(picksInFile(kind, before), picksInFile(kind, step.place));
  const typed = FIELDS.map((name) => [name, draft[name] === was[name] ? now[name] : draft[name]]);
  return {
    ...draft,
    before: step.place,
    ...(isPicked && !isMine && picksOf(step)),
    ...Object.fromEntries(typed),
    reverse: draft.reverse === was.reverse ? now.reverse : draft.reverse,
  };
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const change = <Data>(data: Data) => withNewIds(data, home, ids);
  // Each of its sides is the name of a face, like `face`.
  const changePick = (pick: Taken | undefined) =>
    pick && {
      ...change(pick),
      ...(pick.faces && { faces: pick.faces.map((face) => change({ face }).face) }),
    };
  const { id, before, picks } = draft;
  set({
    draft: {
      ...draft,
      id: id && newIdOf(ids, "documents", home.id, "steps", id),
      before: change(before),
      documentId: newIdOf(ids, "documents", home.id),
      picks: picks.map(changePick),
    },
  });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now || !isPlacing()) return;
  for (const names of renamedVariables(was, now, files.isMadeHere())) followName(...names);
}

function followName(old: string, name: string) {
  const { draft } = get();
  if (!draft) return;
  // Any field that can hold a formula in the file will do.
  const typed = FIELDS.map((field) => [
    field,
    renameInFormulas({ value: draft[field] }, old, name).value,
  ]);
  const before = draft.before && renameInFormulas(draft.before, old, name);
  set({ draft: { ...draft, before, ...Object.fromEntries(typed) } });
}

useServer.subscribe((now, before) => {
  // Another file can have a step with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelPlacing();
  else {
    if (now.newIds && now.newIds !== before.newIds) followIds(before.file, now.newIds);
    followed = now.newIds;
    followNames(before.file, now.file);
    follow();
  }
});
files.useFile.subscribe((now, before) => {
  // A document that only gets another id is still the same one.
  if (now.currentId !== before.currentId && useServer.getState().newIds === followed)
    cancelPlacing();
  else follow();
});
