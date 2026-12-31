import { useMemo } from "react";

import type { EcadDocument, Step } from "@/format";
import { AXIS_NAMES, ORIGIN_NAMES } from "@/model/origin";
import type { Picked } from "@/model/selection";
import { baseDocument, useBaseDocument } from "@/saving/made";
import { useSketch } from "@/sketch/state";
import { hiddenAtFirst } from "@/sketch/shown";
import { isMarker } from "@/state/edits";
import { currentDocument, useCurrentDocument } from "@/state/file";

import { eyesIn, withPieces } from "./look";
import { type Eye, useHiding } from "./state";

/*
 * What the eyes in the list say, and what they do. That is what someone chose, while `look.ts` also has
 * what the open tool needs to show.
 */

export interface Eyes {
  document: EcadDocument | undefined;
  /** The parts that someone hid. */
  hidden: ReadonlySet<string>;
  eyes: ReadonlyMap<string, Eye>;
  /** The steps that don't show at first. */
  atFirst: ReadonlySet<string>;
  /** The open sketch, which always shows. */
  open: string | undefined;
}

const NONE: ReadonlySet<string> = new Set();

function read(
  { hidden, eyes }: ReturnType<typeof useHiding.getState>,
  document: EcadDocument | undefined,
  base: EcadDocument | undefined,
  open: string | undefined,
): Eyes {
  return {
    document,
    hidden: withPieces(hidden, document),
    eyes: eyesIn(eyes, document?.id),
    atFirst: base ? hiddenAtFirst(base, open) : NONE,
    open,
  };
}

export const eyesNow = () =>
  read(useHiding.getState(), currentDocument(), baseDocument(), useSketch.getState().open?.id);

export function useEyes() {
  const hiding = useHiding();
  const document = useCurrentDocument();
  // What the open tool is making doesn't use anything yet.
  const base = useBaseDocument();
  const open = useSketch((state) => state.open?.id);
  return useMemo(() => read(hiding, document, base, open), [hiding, document, base, open]);
}

/** Whether a step has an eye of its own. What makes a part goes by that of the part. */
export const hasEye = (step: Step | undefined): boolean =>
  step !== undefined && (step.kind === "sketch" || isMarker(step));

const isHomeHidden = ({ hidden }: Eyes, part: string) => part !== "" && hidden.has(part);

/** At first there are only the axes. The planes and the point would be in the way. */
function showsOrigin(name: string, eyes: ReadonlyMap<string, Eye>) {
  const eye = eyes.get(name);
  return eye === undefined ? AXIS_NAMES.includes(name) : eye !== "hidden";
}

/** Whether the eye of something is closed: of a part, a sketch, or a plane, axis, point or UCS. */
export function isOff({ kind, part, name }: Picked, now: Eyes) {
  if (kind === "part") return now.hidden.has(part);
  const eye = now.eyes.get(name);
  if (kind === "origin") return !showsOrigin(name, now.eyes);
  if (name === now.open) return false;
  if (eye === "alone") return false;
  if (eye === "hidden" || isHomeHidden(now, part)) return true;
  return eye === undefined && now.atFirst.has(name);
}

/** What of the origin shows, by its name. */
const shownIn = (eyes: ReadonlyMap<string, Eye>) =>
  ORIGIN_NAMES.filter((name) => showsOrigin(name, eyes));

export const shownOrigin = () => shownIn(useHiding.getState().eyes);

export function useShownOrigin() {
  const eyes = useHiding((state) => state.eyes);
  return useMemo(() => shownIn(eyes), [eyes]);
}
