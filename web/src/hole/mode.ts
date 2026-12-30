import { useAreas } from "@/area/state";
import { whyNotBesideCombine } from "@/combining/state";
import { isBlending, whyNotBesideBlend } from "@/blend/state";
import { isLofting, whyNotBesideLoft } from "@/loft/state";
import { isArraying, whyNotBesideArray } from "@/array/state";
import { isMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, whyNotBesideShell } from "@/shell/state";
import { isThreading, whyNotBesideThread } from "@/thread/state";
import { whyNotBesideDeleting } from "@/deleting/state";
import { holdPreview } from "@/extrude/look";
import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadFile, Position } from "@/format";
import { isSame } from "@/isSame";
import { whyNotBesideJoint } from "@/joint/state";
import { shownParts } from "@/model/open";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, select, useSelection } from "@/model/selection";
import { useLastClick } from "@/model/lastClick";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { whyNotBesideSection } from "@/section/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { useServer } from "@/server/store";
import { toSketch } from "@/sketch/plane";
import { tidy } from "@/sketch/snap";
import { isSketching, useSketch } from "@/sketch/state";
import {
  type NewId,
  newIdOf,
  renamedVariables,
  renameInFormulas,
  toSize,
  withNewIds,
} from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";
import { halfHeight } from "@/view/orbit";
import { useView } from "@/view/view";

import { fileWith, whyNotReady } from "./choices";
import { landOn } from "./landing";
import { placeOn, problemNow, savedSolids } from "./look";
import { screwsFor, sizesFor } from "./sizes";
import {
  type Aimed,
  type Draft,
  type Fit,
  isDrilling,
  type Kind,
  type Sizes,
  useHole,
  whyNotBesideHole,
} from "./state";

/*
 * Making holes. It is only a quick way to a sketch with circles and a cut, which open in their own
 * panels afterwards. Nothing is in the file until OK.
 */

const { getState: get, setState: set } = useHole;

const START = { kind: "plain", screw: "M6", fit: "normal" } as const;

// Starting

export function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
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
  if (isQuick()) return whyNotBesideQuick();
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  return whyNotBesideHole() ?? whyNotBesideDeleting() ?? whyNotBesideSection();
}

export const whyNotHole = () =>
  whyNotNow() ?? (shownParts().length ? undefined : "There's no part to make a hole in yet.");

/** The spot that was clicked last, if its face is still selected. */
export function spotClicked(): Aimed | undefined {
  const { selected } = useSelection.getState();
  const { clicked } = useLastClick.getState();
  const [thing, ...others] = selected;
  if (!thing || others.length || !clicked || !isSame(thing, clicked.spotted.thing))
    return undefined;
  const { part, name: on } = thing;
  const start = savedSolids().includes(clicked.solid) ? placeOn({ on, part }) : undefined;
  if (thing.kind !== "face" || !start) return undefined;
  // About how much a pixel is, as the view fills most of the window.
  const pixel = (2 * halfHeight(useView.getState().pose)) / window.innerHeight;
  const { at } = landOn(
    { solid: clicked.solid, face: on, plane: start.place.plane },
    toSketch(start.place.plane, clicked.spotted.place),
    {
      isOn: useSketch.getState().isSnapping,
      toPixel: ([x, y]) => ({ x: x / pixel, y: y / pixel }),
    },
  );
  return { on, part, at };
}

/** Starts with the spot that was just clicked, if there is one. */
export function startHole() {
  const first = spotClicked();
  // Only one thing at a time can be picked for.
  cancelPickAgain();
  select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  useSketch.setState({ isPicking: false, aimed: undefined });
  const draft: Draft = {
    ...START,
    diameter: "",
    headWidth: "",
    headDepth: "",
    angle: "90",
    ...sizesFor(START),
    documentId: files.currentDocument()?.id ?? "",
    spots: [],
    goes: "all",
    distance: "10",
    isTouched: false,
  };
  set({ draft, aimed: undefined });
  if (first) addSpot(first);
}

// Choosing

/** Changes something in the panel. */
export function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: true, ...chosen } });
}

/** The head for a hole that isn't for a screw, so that there is something to see and to change. */
function guessHead(diameter: string): Pick<Sizes, "headWidth" | "headDepth"> {
  const size = toSize(diameter);
  if (typeof size === "number")
    return { headWidth: String(tidy(Math.abs(size) * 2)), headDepth: String(Math.abs(size)) };
  const isName = /^\w*$/.test(size);
  return { headWidth: size && `${isName ? size : `(${size})`} * 2`, headDepth: size };
}

export function chooseKind(kind: Kind) {
  const { draft } = get();
  if (!draft || draft.kind === kind) return;
  const sizes = sizesFor({ ...draft, kind });
  if (sizes || kind === "plain") choose({ kind, ...sizes });
  else {
    const { headWidth, headDepth, screw } = draft;
    const guess = guessHead(draft.diameter);
    // What was typed stays.
    choose({
      kind,
      screw: "",
      headWidth: (!screw && headWidth) || guess.headWidth,
      headDepth: (!screw && headDepth) || guess.headDepth,
    });
  }
}

/** Fills in the sizes for a screw. After that they are numbers like any other. */
export function chooseScrew(screw: string) {
  const { draft } = get();
  if (draft) choose({ screw, ...sizesFor({ ...draft, screw }) });
}

export function chooseFit(fit: Fit) {
  const { draft } = get();
  if (draft) choose({ fit, ...sizesFor({ ...draft, fit }) });
}

/** A size that is typed is no longer the one for the screw. */
export const chooseSize = (name: keyof Sizes, typed: string) =>
  choose({ screw: "", [name]: typed });

export const screwOptions = ({ kind }: Draft): [string, string][] => [
  ["", "My own size"],
  ...screwsFor(kind).map((name): [string, string] => [name, name]),
];

export const isSameSpot = ([ax, ay]: Position, [bx, by]: Position) =>
  Math.hypot(ax - bx, ay - by) < 1e-6;

export function addSpot({ on, part, at }: Aimed) {
  const { draft } = get();
  if (!draft) return;
  // Without its face, there is nowhere to add to.
  const isOther = on !== draft.on || part !== draft.part;
  if (isOther && draft.spots.length && placeOn(draft)) {
    say("All holes go into one face. Press OK, and start again for this one.");
    return;
  }
  const before = isOther ? [] : draft.spots;
  if (before.some((spot) => isSameSpot(spot, at))) return;
  choose({ on, part, spots: [...before, at] });
}

export function removeSpot(place: number) {
  const { draft } = get();
  if (draft) choose({ spots: draft.spots.filter((_, at) => at !== place) });
}

// Leaving

export function cancelHole() {
  if (!isDrilling()) return;
  set({ draft: undefined, aimed: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
}

/** Why it can't be done yet. What the engine hasn't looked at yet doesn't hold it up. */
export const whyNotDone = (draft: Draft) => whyNotReady(draft) ?? problemNow();

export function finishHole() {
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
  cancelHole(); // First, or it would follow its own change.
  files.saveExtrude(() => next);
  select({ kind: "step", part: draft.part ?? "", name: done.step });
}

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapeHole() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.spots.length) finishHole();
  else cancelHole();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  if (document?.id !== draft.documentId) cancelHole();
  else if (draft.part && !document.parts.some(({ id }) => id === draft.part))
    set({ draft: { ...draft, on: undefined, part: undefined, spots: [] }, aimed: undefined });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const { on, part } = draft;
  const documentId = newIdOf(ids, "documents", home.id);
  set({
    draft: { ...draft, documentId, ...(on && part && withNewIds({ on, part }, home, ids)) },
    aimed: undefined,
  });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now) return;
  for (const [old, name] of renamedVariables(was, now, files.isMadeHere())) {
    const { draft } = get();
    if (!draft) return;
    const renamed = (typed: string) => renameInFormulas({ distance: typed }, old, name).distance;
    const next = {
      diameter: renamed(draft.diameter),
      headWidth: renamed(draft.headWidth),
      headDepth: renamed(draft.headDepth),
      angle: renamed(draft.angle),
      distance: renamed(draft.distance),
    };
    set({ draft: { ...draft, ...next } });
  }
}

useServer.subscribe((now, before) => {
  // Another file can have a part with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelHole();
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
  if (draft) cancelHole();
});
useSketch.subscribe(() => {
  if (isSketching()) cancelHole();
});
usePlane.subscribe(() => {
  if (isPlacing()) cancelHole();
});
useAreas.subscribe(({ picking }) => {
  if (picking) cancelHole();
});
usePickAgain.subscribe(({ where }) => {
  if (where) cancelHole();
});
