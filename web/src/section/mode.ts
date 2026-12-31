import { Vector3 } from "three";

import type { EcadFile } from "@/format";
import { hasParts, onAsDrawn, shownParts } from "@/model/open";
import { usePreview } from "@/model/preview";
import { hover, isOnlyCounted, type Picked, useSelection } from "@/model/selection";
import { useMove } from "@/move/state";
import { frameOf, madePlanes } from "@/plane/bases";
import { useServer } from "@/server/store";
import { ORIGIN_PLANES, type Plane } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import {
  type NewId,
  newIdOf,
  renamedVariables,
  renameInFormulas,
  valueProblem,
  withNewIds,
} from "@/state/edits";
import { addPanel, mustWait } from "@/saving/panels";
import * as files from "@/state/file";
import { say, useWindow } from "@/state/window";
import { quantityOf } from "@/state/workOut";
import { axes } from "@/view/orbit";
import { boxOfParts, useView } from "@/view/view";
import { plainSize } from "@/units/formula";
import { lengthsNow } from "@/units/now";

import { isSectioning, type Section, useSection } from "./state";

/* Cutting the view open to look inside. Nothing here ever changes the file. */

const { getState: get, setState: set } = useSection;

export const PICK = "Pick a plane or a flat face.";
const TWINS =
  "Another face looks just like this one, so a section couldn't tell them apart. Pick another.";

// On and off

/** Why its panel can't open. */
const whyNotOpen = () =>
  files.whyNoDocument() ?? (hasParts() ? undefined : "There's no part to cut open yet.");

/** Turning it off is always possible, and so is going back to the last one. */
export function whyNotSection() {
  const { isOn, section } = get();
  return isOn || (section && hasParts()) ? undefined : whyNotOpen();
}

/** Turns it off, or on where it was. The first time, a panel asks where. */
export function switchSection() {
  const { isOn, section } = get();
  if (isOn) {
    closeSection();
    set({ isOn: false });
  } else if (section) set({ isOn: true });
  else openSection();
}

const whyNotOn = () => (get().isOn ? undefined : "Turn on Section view first.");
export const whyNotFlip = whyNotOn;
export const whyNotEditSection = () => whyNotOn() ?? whyNotOpen();

/** Opens the panel, with the section that there is or a new one. */
export function openSection() {
  if (isSectioning() || mustWait(openSection)) return;
  const problem = whyNotOpen();
  if (problem) {
    say(problem);
    return;
  }
  const { section } = get();
  const [selected, ...others] = useSelection.getState().selected;
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ isOpen: true, isOn: true });
  const picked = others.length || !selected ? undefined : nameOfFlat(selected);
  if (section) return;
  if (picked === undefined || !chooseBase(picked)) chooseBase(facingPlane());
}

/** Closes the panel. The cut stays, at the last distance that could be worked out. */
export function closeSection() {
  if (!isSectioning()) return;
  const { section } = get();
  if (section?.problem) change({ distance: section.kept, problem: undefined });
  set({ isOpen: false, aimed: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
  if (section?.problem) say(`The section stays where it was. ${section.problem}`);
}

// Choosing

/** The one of XY, XZ and YZ that is seen most squarely. */
function facingPlane() {
  const { back } = axes(useView.getState().pose);
  const seen = Object.entries(ORIGIN_PLANES).map(([on, { out }]) => ({
    on,
    square: Math.abs(out.dot(back)),
  }));
  return seen.toSorted((a, b) => b.square - a.square)[0]!.on;
}

/** What the file calls a flat face, or the plane or UCS of a step. */
function nameOfFlat({ kind, part, name }: Picked) {
  if (kind === "step") return madePlanes().find(({ id }) => id === name)?.on;
  if (kind !== "face" || isOnlyCounted(name)) return undefined;
  const solid = shownParts().find((shown) => shown.solid.id === part)?.solid;
  return solid?.faces.find((face) => face.name === name)?.plane && name;
}

/** The middle of all parts. */
export const middleOfParts = () => boxOfParts().getCenter(new Vector3());

/** The planes of the origin are often outside the parts, so those start halfway through them. */
function startOf(on: string, { at, out }: Plane) {
  if (!ORIGIN_PLANES[on]) return 0;
  const halfway = middleOfParts().sub(at).dot(out);
  const lengths = lengthsNow();
  return lengths.isInches ? lengths.dragged(halfway, true) : Math.round(halfway * 10) / 10 + 0;
}

/** Cuts along something flat, and takes away the side that you look from. */
export function chooseBase(on: string) {
  const base = frameOf({ as: "flat", on });
  if (!base) {
    say(PICK);
    return false;
  }
  const length = startOf(on, base);
  const { back } = axes(useView.getState().pose);
  set({
    section: {
      documentId: files.currentDocument()?.id ?? "",
      on,
      base,
      isGone: false,
      distance: String(length),
      kept: String(length),
      length,
      isFlipped: base.out.dot(back) < -1e-6,
    },
  });
  return true;
}

/** Takes what was clicked, or says why that can't be. */
export function chooseThing(thing: Picked | null) {
  if (!thing) return;
  const on = nameOfFlat(thing);
  if (on !== undefined) chooseBase(on);
  else if (isOnlyCounted(thing.name)) say(TWINS);
  else say(thing.kind === "face" ? "That face is round. Pick a flat one." : PICK);
}

/** Takes a plane that was clicked in the list. Gives back whether it was for this. */
export function chooseListed(thing: Picked) {
  const on = isSectioning() && thing.kind === "step" ? nameOfFlat(thing) : undefined;
  return on !== undefined && chooseBase(on);
}

const change = (changed: Partial<Section>) => {
  const { section } = get();
  if (section) set({ section: { ...section, ...changed } });
};

export const flipSection = () => change({ isFlipped: !get().section?.isFlipped });

/** Moves it to where this comes to. The cut stays where it is until that is known. */
export function typeDistance(distance: string) {
  const size = plainSize(distance);
  if (size !== undefined) {
    change({ distance, kept: distance, length: size, problem: undefined });
    return;
  }
  change({ distance, problem: valueProblem(distance) });
  void workOut();
}

const variablesNow = () => JSON.stringify(files.openFile()?.variables ?? []);

/** Asks the engine what a formula comes to, now and whenever a variable changes. */
async function workOut() {
  const { section } = get();
  if (!section || plainSize(section.distance) !== undefined || !section.distance.trim()) return;
  const { distance } = section;
  const asked = variablesNow();
  const found = await quantityOf(distance.trim());
  if (get().section?.distance !== distance || variablesNow() !== asked) return; // That is old.
  if (typeof found === "string") {
    // There is no engine. It is asked again as soon as there is.
    if (isSectioning()) change({ problem: found });
    return;
  }
  const { value, length = 0, angle = 0, problem = "That isn't a length." } = found ?? {};
  // A plain number, such as 2 * 3, is fine too.
  const isLength = !angle && (length === 0 || length === 1);
  if (value !== undefined && isLength) {
    change({ kept: distance, length: value, problem: undefined });
    return;
  }
  change({ problem });
  // The panel can be closed before the answer is there.
  if (!isSectioning() && get().isOn) say(`The section stays where it was. ${problem}`);
}

addPanel({ isOpen: isSectioning, close: closeSection });

// Keeping up with the file

/** Finds what it lies along again. If that is gone, the cut stays where it was. */
function refresh() {
  const { section } = get();
  if (!section || !useServer.getState().solids) return;
  const base = frameOf({ as: "flat", on: section.on });
  const isThere =
    base &&
    base.at.equals(section.base.at) &&
    base.x.equals(section.base.x) &&
    base.y.equals(section.base.y);
  if (base && !isThere) change({ base, isGone: false });
  else if (section.isGone === Boolean(base)) change({ isGone: !base });
}

const forget = () => {
  closeSection();
  set({ section: undefined, isOn: false });
};

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { section } = get();
  const follow = (old: Section | undefined) => {
    const home = old && was?.documents.find(({ id }) => id === old.documentId);
    if (!home) return old;
    const documentId = newIdOf(ids, "documents", home.id);
    return { ...old, documentId, ...withNewIds({ on: old.on }, home, ids) };
  };
  set({ section: follow(section) });
}

let followed = useServer.getState().newIds;

useServer.subscribe((now, before) => {
  const areNew = now.newIds !== followed;
  followed = now.newIds;
  if (!get().section) return;
  // Another file can have a face with the same name.
  if (now.name !== before.name && now.file !== before.file) {
    forget();
    return;
  }
  if (areNew && now.newIds) followIds(before.file, now.newIds);
  // The document can also be gone, by someone else or by going back to an old version.
  if (now.file && files.currentDocument()?.id !== get().section?.documentId) {
    forget();
    return;
  }
  if (now.file !== before.file && before.file && now.file) {
    for (const [old, name] of renamedVariables(before.file, now.file, files.isMadeHere())) {
      const { section } = get();
      if (section) {
        const { distance, kept } = section;
        change(renameInFormulas({ distance, kept }, old, name));
      }
    }
    if (now.file.variables !== before.file.variables) void workOut();
  }
  if (now.connection !== before.connection && now.connection !== "lost") void workOut();
  if (now.solids !== before.solids || now.file !== before.file) refresh();
});
usePreview.subscribe(refresh);
// It goes along with a part that is moved, and to where that was drawn.
useMove.subscribe((now, before) => {
  if (now.moving !== before.moving) refresh();
});
onAsDrawn(refresh);
files.useFile.subscribe((now, before) => {
  // A document that only gets another id is still the same one.
  if (now.currentId !== before.currentId && useServer.getState().newIds === followed) forget();
});
