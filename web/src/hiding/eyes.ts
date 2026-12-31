import { useMemo } from "react";

import type { EcadDocument, Step } from "@/format";
import { AXIS_NAMES, ORIGIN_NAMES } from "@/model/origin";
import type { Picked } from "@/model/selection";
import { baseDocument, useBaseDocument } from "@/saving/made";
import { useSketch } from "@/sketch/state";
import { hiddenAtFirst } from "@/sketch/shown";
import { type Belonging, belongingIn } from "@/state/belonging";
import { usedUp, wholeOf } from "@/state/combining";
import { currentDocument, useCurrentDocument } from "@/state/file";

import { eyesIn, withPieces } from "./look";
import { type Eye, type Kind, useHiding } from "./state";
import { isShaping, kindOf, leftOutIn } from "./steps";

/*
 * What the eyes in the list say, and what they do. That is what someone chose, while `look.ts` also has
 * what the open tool needs to show.
 */

export interface Eyes {
  document: EcadDocument | undefined;
  /** The parts that someone hid. */
  hidden: ReadonlySet<string>;
  eyes: ReadonlyMap<string, Eye>;
  /** The sketches that go along with a part without being in it. */
  belonging: ReadonlyMap<string, Belonging>;
  /** The steps that don't show at first. */
  atFirst: ReadonlySet<string>;
  /** The open sketch, which always shows. */
  open: string | undefined;
  /** The kinds that are switched off in the view options. */
  off: ReadonlySet<Kind>;
  /** The steps that parts show without. */
  leftOut: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();
const NO_SKETCHES: ReadonlyMap<string, Belonging> = new Map();

function read(
  { hidden, eyes, off, until }: ReturnType<typeof useHiding.getState>,
  document: EcadDocument | undefined,
  base: EcadDocument | undefined,
  open: string | undefined,
): Eyes {
  return {
    document,
    hidden: withPieces(hidden, document),
    eyes: eyesIn(eyes, document?.id),
    belonging: document ? belongingIn(document) : NO_SKETCHES,
    atFirst: base ? hiddenAtFirst(base, open) : NONE,
    open,
    off,
    leftOut: leftOutIn(document, until),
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

/** Whether a step can be hidden alone. One that shapes a part takes the later ones along. */
export const hidesAlone = (step: Step | undefined): boolean =>
  step !== undefined && kindOf(step) !== "bodies";

/** Whether a step has an eye. */
export const hasEye = (step: Step | undefined): boolean => hidesAlone(step) || isShaping(step);

/** The part that something goes along with, if any. */
export const homeOfThing = ({ part, name }: Picked, { belonging }: Eyes) =>
  part || (belonging.get(name)?.part ?? "");

/** At first there are only the axes. The planes and the point would be in the way. */
function showsOrigin(name: string, eyes: ReadonlyMap<string, Eye>) {
  const eye = eyes.get(name);
  return eye === undefined ? AXIS_NAMES.includes(name) : eye !== "hidden";
}

/**
 * The combine that a used up part is in, if the view leaves that out. Then what the part brought to the
 * whole is out of the view too.
 */
function lostWith(part: string, { document, leftOut }: Eyes) {
  if (!document || !leftOut.size) return undefined;
  const used = usedUp(document);
  const seen = new Set<string>(); // A file by hand could go around in a circle.
  for (let by = used.get(part); by && !seen.has(by.id); by = used.get(by.part)) {
    if (leftOut.has(by.id)) return by;
    seen.add(by.id);
  }
  return undefined;
}

/** Whether the eye of something is closed: of a part, a step that shapes one, a sketch, or a plane, axis, point or UCS. */
export function isOff(thing: Picked, now: Eyes) {
  const { kind, part, name } = thing;
  if (kind === "part") return now.hidden.has(part) || lostWith(part, now) !== undefined;
  const eye = now.eyes.get(name);
  if (kind === "origin") return !showsOrigin(name, now.eyes);
  if (name === now.open) return false;
  if (now.leftOut.has(name)) return true;
  if (lostWith(part, now) && now.document && isShaping(stepIn(now.document, name))) return true;
  if (eye === "alone") return false;
  if (eye === "hidden" || now.hidden.has(homeOfThing(thing, now))) return true;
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

/** What to do about a part that a combine has used up, as it has no eye of its own. */
export function whyNotPiece(part: string, now: Eyes) {
  const { document } = now;
  if (!document || !usedUp(document).has(part)) return undefined;
  const nameOf = (id: string) => document.parts.find((each) => each.id === id)?.name ?? id;
  const by = lostWith(part, now);
  if (by) return `${nameOf(part)} is in ${by.name}, which is left out now. Show that first.`;
  return `${nameOf(part)} is a piece of ${nameOf(wholeOf(document, part))} now. Hide or show that instead.`;
}

/** What to do first about a step that shapes a part, as its eye does nothing while all of that is hidden. */
export function whyNotStep({ kind, part, name }: Picked, now: Eyes) {
  const { document, hidden } = now;
  if (kind !== "step" || !document || !isShaping(stepIn(document, name))) return undefined;
  const piece = whyNotPiece(part, now);
  if (piece) return piece;
  const own = document.parts.find(({ id }) => id === part)?.name ?? part;
  return hidden.has(part) ? `${own} is hidden. Show that first.` : undefined;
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
