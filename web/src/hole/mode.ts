import { solidsBefore } from "@/saving/solidsBefore";
import type { EcadFile, Position } from "@/format";
import { isSame } from "@/isSame";
import { hasParts } from "@/model/open";
import { cancelPickAgain } from "@/model/pickAgain";
import { hover, select, useSelection } from "@/model/selection";
import { useLastClick } from "@/model/lastClick";
import { useServer } from "@/server/store";
import { toSketch } from "@/sketch/plane";
import { tidy } from "@/sketch/snap";
import { useSketch } from "@/sketch/state";
import { type NewId, newIdOf, renamedVariables, renameInFormulas, withNewIds } from "@/state/edits";
import { baseDocument } from "@/saving/made";
import { mustWait } from "@/saving/panels";
import { makeSaver } from "@/saving/saver";
import * as files from "@/state/file";
import { say, useWindow } from "@/state/window";
import { halfHeight } from "@/view/orbit";
import { useView } from "@/view/view";
import { plainSize } from "@/units/formula";
import { lengthsNow } from "@/units/now";

import { whyNotReady } from "./choices";
import { landOn } from "./landing";
import { placeOn, saving } from "./look";
import { screwsFor, sizesFor } from "./sizes";
import {
  type Aimed,
  type Draft,
  type Fit,
  isDrilling,
  type Kind,
  type Sizes,
  useHole,
} from "./state";

/*
 * Making holes. It is only a quick way to a sketch with circles and a cut, which open in their own
 * panels afterwards. What is chosen is saved right away.
 */

const { getState: get, setState: set } = useHole;

const START = { kind: "plain", screw: "M6", fit: "normal" } as const;

// Starting

export const whyNotHole = () =>
  files.whyNoDocument() ?? (hasParts() ? undefined : "There's no part to make a hole in yet.");

/** The spot that was clicked last, if its face is still selected. */
export function spotClicked(): Aimed | undefined {
  const { selected } = useSelection.getState();
  const { clicked } = useLastClick.getState();
  const [thing, ...others] = selected;
  if (!thing || others.length || !clicked || !isSame(thing, clicked.spotted.thing))
    return undefined;
  const { part, name: on } = thing;
  const start = solidsBefore().includes(clicked.solid) ? placeOn({ on, part }) : undefined;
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
  if (mustWait(startHole)) return;
  const first = spotClicked();
  // Only one thing at a time can be picked for.
  cancelPickAgain();
  select(null);
  hover(null);
  useSketch.setState({ isPicking: false, aimed: undefined });
  const draft: Draft = {
    ...START,
    diameter: "",
    headWidth: "",
    headDepth: "",
    angle: "90",
    ...sizesFor(START),
    documentId: baseDocument()?.id ?? "",
    spots: [],
    goes: "all",
    distance: lengthsNow().usual(10),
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
  const number = plainSize(diameter);
  if (number !== undefined)
    return {
      headWidth: String(tidy(Math.abs(number) * 2)),
      headDepth: String(tidy(Math.abs(number))),
    };
  const size = diameter.trim();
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
    say("All holes go into one face. Start Quick hole again for this one.");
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

function clear() {
  if (!isDrilling()) return;
  set({ draft: undefined, aimed: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
}

const { close } = makeSaver({
  useDraft: useHole,
  ...saving,
  whyNotReady,
  clear,
});

/** Closes the panel. All that was done stays. */
export const closeHole = () => close();

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = baseDocument();
  if (document?.id !== draft.documentId) clear();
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
