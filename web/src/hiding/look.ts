import { useMemo } from "react";

import type { EcadDocument } from "@/format";
import { atWork, partsNeeded, useAtWork } from "@/model/twins";
import { type Belonging, belongingIn } from "@/state/belonging";
import { usedUp, wholeOf } from "@/state/combining";

import { earlierNow, seenDocument, useEarlierNow, useSeenDocument } from "./leftOut";
import { type Eye, type Kind, useHiding } from "./state";
import { kindOf } from "./steps";

/*
 * What to leave out of the view right now. A part that the open tool or sketch works on always
 * shows, or you couldn't see what you do. It is hidden again once that is finished.
 */

/** The parts that this work needs, and what they are pieces of. */
const worked = (document: EcadDocument, work: string) =>
  [...partsNeeded(document, work)].flatMap((id) => [id, wholeOf(document, id)]);

/** The parts that the open tool or sketch works on. */
export function partsAtWork() {
  const document = seenDocument();
  return new Set(document ? worked(document, atWork()) : []);
}

/** What a combine used up is a piece of another part, so it is hidden when that one is. */
export function withPieces(
  hidden: ReadonlySet<string>,
  document: EcadDocument | undefined,
): ReadonlySet<string> {
  const used = document && usedUp(document);
  if (!document || !hidden.size || !used?.size) return hidden;
  const wholes = [...hidden].filter((id) => !used.has(id));
  const pieces = [...used.keys()].filter((id) => hidden.has(wholeOf(document, id)));
  return new Set([...wholes, ...pieces]);
}

function without(
  chosen: ReadonlySet<string>,
  document: EcadDocument | undefined,
  work: string,
): ReadonlySet<string> {
  const hidden = withPieces(chosen, document);
  if (!hidden.size || !document) return hidden;
  const shown = worked(document, work).filter((id) => hidden.has(id));
  return shown.length ? new Set([...hidden].filter((id) => !shown.includes(id))) : hidden;
}

/** The same, also with all parts switched off. */
const bodiesWithout = (
  chosen: ReadonlySet<string>,
  areOff: boolean,
  document: EcadDocument | undefined,
  work: string,
) => without(areOff ? new Set(document?.parts.map(({ id }) => id)) : chosen, document, work);

/** The parts that someone hid with an eye. What is in them goes along, unlike with the switch. */
export function hiddenByEye() {
  const { hidden } = useHiding.getState();
  return hidden.size ? without(hidden, seenDocument(), atWork()) : hidden;
}

export function useHiddenByEye() {
  const hidden = useHiding((state) => state.hidden);
  const document = useSeenDocument();
  const work = useAtWork();
  return useMemo(() => without(hidden, document, work), [hidden, document, work]);
}

/** The parts whose shape is out of the view, by an eye or by the switch. */
export function hiddenNow() {
  const { hidden, off } = useHiding.getState();
  const areOff = off.has("bodies");
  return hidden.size || areOff ? bodiesWithout(hidden, areOff, seenDocument(), atWork()) : hidden;
}

export function useHidden() {
  const hidden = useHiding((state) => state.hidden);
  const areOff = useHiding(({ off }) => off.has("bodies"));
  const document = useSeenDocument();
  const work = useAtWork();
  return useMemo(
    () => bodiesWithout(hidden, areOff, document, work),
    [hidden, areOff, document, work],
  );
}

/** What is hidden or shown besides the shapes of parts, in the open document. */
export interface HidingNow {
  /** The ids of the steps after the marker. */
  leftOut: ReadonlySet<string>;
  /** The parts that someone hid with an eye. */
  hidden: ReadonlySet<string>;
  /** What else someone hid or showed, by the id of the step, or the name of something of the origin. */
  eyes: ReadonlyMap<string, Eye>;
  /** The ids of the steps whose whole kind is switched off. */
  switched: ReadonlySet<string>;
  /** The sketches that go along with a part without being in it. */
  belonging: Belonging;
}

const NO_STEPS: ReadonlySet<string> = new Set();

function switchedIn(off: ReadonlySet<Kind>, document: EcadDocument | undefined) {
  if (!document || !(off.has("sketches") || off.has("reference"))) return NO_STEPS;
  const gone = document.steps.filter((step) => {
    const kind = kindOf(step);
    return kind !== "bodies" && off.has(kind);
  });
  return new Set(gone.map(({ id }) => id));
}

const NONE: ReadonlyMap<string, Eye> = new Map();
const NO_SKETCHES: Belonging = new Map();
const goingAlong = (document: EcadDocument | undefined) =>
  document ? belongingIn(document) : NO_SKETCHES;

/** Those of this document and of the origin. */
export function eyesIn(eyes: ReadonlyMap<string, Eye>, documentId: string | undefined) {
  if (!eyes.size) return NONE;
  return new Map(
    [...eyes].flatMap(([key, eye]) => {
      const [document, step] = key.split("/");
      if (step === undefined) return [[key, eye] as const];
      return document === documentId ? [[step, eye] as const] : [];
    }),
  );
}

export function hidingNow(): HidingNow {
  const [{ eyes, off }, document] = [useHiding.getState(), seenDocument()];
  return {
    leftOut: earlierNow()?.leftOut ?? NO_STEPS,
    hidden: hiddenByEye(),
    eyes: eyesIn(eyes, document?.id),
    switched: switchedIn(off, document),
    belonging: goingAlong(document),
  };
}

export function useHidingNow(): HidingNow {
  const hidden = useHiddenByEye();
  const all = useHiding((state) => state.eyes);
  const off = useHiding((state) => state.off);
  const document = useSeenDocument();
  const leftOut = useEarlierNow()?.leftOut ?? NO_STEPS;
  return useMemo(
    () => ({
      leftOut,
      hidden,
      eyes: eyesIn(all, document?.id),
      switched: switchedIn(off, document),
      belonging: goingAlong(document),
    }),
    [hidden, all, off, document, leftOut],
  );
}

/**
 * Without what someone hid, by its own eye, that of its part or the switch of its kind, and without what
 * is made after the marker. What just isn't there at first, such as a sketch that something was made from, stays.
 */
export const notHidden = <Thing extends { id: string; part?: string }>(
  things: Thing[],
  { hidden, eyes, switched, belonging, leftOut } = hidingNow(),
): Thing[] =>
  hidden.size || eyes.size || switched.size || leftOut.size
    ? things.filter(({ id, part }) => {
        const eye = eyes.get(id);
        if (switched.has(id) || leftOut.has(id)) return false;
        if (eye === "hidden") return false;
        const home = part ?? belonging.get(id);
        return eye === "alone" || home === undefined || !hidden.has(home);
      })
    : things;
