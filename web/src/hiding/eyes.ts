import { useMemo } from "react";

import type { EcadDocument, Step } from "@/format";
import { AXIS_NAMES, ORIGIN_NAMES } from "@/model/origin";
import type { Picked } from "@/model/selection";
import { baseDocument, useBaseDocument } from "@/saving/made";
import { useSketch } from "@/sketch/state";
import { hiddenAtFirst } from "@/sketch/shown";
import { currentDocument, useCurrentDocument } from "@/state/file";

import { eyesIn, kindOf, withPieces } from "./look";
import { type Eye, type Kind, useHiding } from "./state";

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
  /** The kinds that are switched off in the view options. */
  off: ReadonlySet<Kind>;
}

const NONE: ReadonlySet<string> = new Set();

function read(
  { hidden, eyes, off }: ReturnType<typeof useHiding.getState>,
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
    off,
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
  step !== undefined && kindOf(step) !== "bodies";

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

const KINDS: Record<Kind, string> = {
  bodies: "Bodies",
  sketches: "Sketches",
  reference: "Reference geometry",
};

const known = new WeakMap<EcadDocument, Map<string, Step>>();
/** Every row of the list asks, so this doesn't go through all steps each time. */
function stepIn(document: EcadDocument, id: string) {
  const steps = known.get(document) ?? new Map(document.steps.map((step) => [step.id, step]));
  known.set(document, steps);
  return steps.get(id);
}

/** The switch that hides something, if one does, whatever its own eye says. */
export function switchOf({ kind, name }: Picked, { off, open, document }: Eyes): Kind | undefined {
  if (!off.size || (kind === "step" && name === open)) return undefined;
  const own =
    kind === "origin"
      ? "reference"
      : kindOf(kind === "step" && document ? stepIn(document, name) : undefined);
  return off.has(own) ? own : undefined;
}

/** What to do about a switch that hides something. */
export const turnOn = (kind: Kind | undefined) =>
  kind && `Turn on ${KINDS[kind]} in View options first.`;

/** Whether something is out of the view, by its own eye or by a switch. */
export const isGone = (thing: Picked, now: Eyes) =>
  switchOf(thing, now) !== undefined || isOff(thing, now);

/** What of the origin shows, by its name. */
const shownIn = ({ eyes, off }: Pick<Eyes, "eyes" | "off">) =>
  off.has("reference") ? [] : ORIGIN_NAMES.filter((name) => showsOrigin(name, eyes));

export const shownOrigin = () => shownIn(useHiding.getState());

export function useShownOrigin() {
  const eyes = useHiding((state) => state.eyes);
  const off = useHiding((state) => state.off);
  return useMemo(() => shownIn({ eyes, off }), [eyes, off]);
}
