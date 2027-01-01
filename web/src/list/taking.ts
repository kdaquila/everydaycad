import { axisOf as arrayAxisOf } from "@/array/pick";
import { chooseAxis } from "@/array/mode";
import { useArray } from "@/array/state";
import { chooseTarget, TOO_LATE } from "@/extrude/mode";
import { goesRound, useExtrude } from "@/extrude/state";
import { pointAt } from "@/hiding/pointed";
import { withPick } from "@/joint/choice";
import { choose as chooseForJoint } from "@/joint/mode";
import { useJoint } from "@/joint/state";
import { PICK_POINT } from "@/loft/choices";
import { choosePoint, whyNotPoint } from "@/loft/mode";
import { useLoft } from "@/loft/state";
import { chooseAcross } from "@/mirror/mode";
import { flatOf } from "@/mirror/pick";
import { useMirroring } from "@/mirror/state";
import { isOrigin } from "@/model/origin";
import type { Picked } from "@/model/selection";
import { isAfter, isInView, pickOf } from "@/plane/bases";
import { choose as chooseForPlane, whyNotChoose } from "@/plane/mode";
import { spotIn } from "@/plane/reading";
import { type Taken, usePlane } from "@/plane/state";
import { askFor as askForQuick, isFromBefore, PICK_START, planesBefore } from "@/quick/choices";
import { chooseBase as chooseForQuick } from "@/quick/mode";
import { useQuick } from "@/quick/state";
import { axisOf } from "@/revolve/pickAxis";
import { chooseBase, PICK } from "@/section/mode";
import { useSection } from "@/section/state";
import { PICK_ONE, startOnPlane } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { isMarker } from "@/state/edits";
import { currentDocument, useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

/*
 * While a tool asks for a plane, an axis or a point, a click on one in the list counts like one in the 3D
 * view. What the tool can't use is greyed out, and says why.
 */

interface Taker {
  /** What it means to the tool, or why it can't be used. */
  read: (thing: Picked) => Taken | string;
  take: (taken: Taken) => void;
}

/** Only something flat, by what the file calls it. */
function flat(why: string) {
  return (thing: Picked): Taken | string => {
    const taken = pickOf("plane", thing);
    return typeof taken === "object" && taken.as === "flat" ? taken : why;
  };
}

/** What the open tool asks for, if that can be a plane, an axis or a point. */
function takerNow(): Taker | undefined {
  if (useSketch.getState().isPicking)
    return { read: flat(PICK_ONE), take: ({ on }) => startOnPlane(on) };
  if (useSection.getState().isOpen) return { read: flat(PICK), take: ({ on }) => chooseBase(on) };
  const extrude = useExtrude.getState().draft;
  if (extrude)
    return extrude.isPickingTarget && goesRound(extrude)
      ? { read: axisOf, take: ({ on }) => chooseTarget(on) }
      : undefined;
  const loft = useLoft.getState().draft;
  if (loft)
    return loft.active === "point"
      ? {
          read(thing) {
            const taken = pickOf("point", thing);
            const base = typeof taken === "object" ? spotIn(taken) : undefined;
            return base ? (whyNotPoint(base) ?? base) : PICK_POINT;
          },
          take: choosePoint,
        }
      : undefined;
  const array = useArray.getState().draft;
  if (array)
    return array.picking === "axis"
      ? {
          read(thing) {
            const taken = arrayAxisOf(thing);
            return typeof taken === "object" && isAfter(taken, array.id) ? TOO_LATE : taken;
          },
          take: ({ on }) => chooseAxis(on),
        }
      : undefined;
  const mirror = useMirroring.getState().draft;
  if (mirror)
    return mirror.picking === "across"
      ? {
          read(thing) {
            const taken = flatOf(thing);
            return typeof taken === "object" && isAfter(taken, mirror.id) ? TOO_LATE : taken;
          },
          take: ({ on }) => chooseAcross(on),
        }
      : undefined;
  const quick = useQuick.getState().draft;
  if (quick)
    // Until it has a place, another plane can still be chosen for it.
    return askForQuick(quick)
      ? {
          read(thing) {
            const taken = flat(PICK_START)(thing);
            return typeof taken === "object" && !isFromBefore(taken) ? TOO_LATE : taken;
          },
          take: ({ on }) =>
            chooseForQuick({ on, home: planesBefore().find((each) => each.on === on)?.part }),
        }
      : undefined;
  const joint = useJoint.getState().draft;
  if (joint)
    return {
      read(thing) {
        const taken = pickOf("ucs", thing);
        const next = typeof taken === "object" ? withPick(joint, taken) : taken;
        // It has no words of its own for something that isn't on a part.
        return typeof next === "string" ? next || NOT_ON_PART : taken;
      },
      take: chooseForJoint,
    };
  const { draft } = usePlane.getState();
  return draft
    ? {
        read(thing) {
          const taken = pickOf(draft.kind, thing);
          return typeof taken === "object" ? (whyNotChoose(taken) ?? taken) : taken;
        },
        take: (taken) => chooseForPlane(taken, [0, 0]),
      }
    : undefined;
}

const NOT_ON_PART = "That isn't in a part. Pick something on one of the parts.";
const NOT_THERE = "It couldn't be placed, so nothing can go by it.";

/** Whether a tool asks for something that the origin or the construction in the lists can be. */
export const isTaking = () => takerNow() !== undefined;

/** Whether this is of the origin or construction, which such a tool could use. */
export const canBe = (thing: Picked, document = currentDocument()) =>
  isOrigin(thing) ||
  (thing.kind === "step" && isMarker(document?.steps.find(({ id }) => id === thing.name)));

function readBy(taker: Taker, thing: Picked): Taken | string {
  const taken = taker.read(thing);
  return typeof taken === "object" && !isInView(taken) ? NOT_THERE : taken;
}

/**
 * Gives a plane, axis or point that was clicked in the list to the open tool. Gives back whether that was
 * the click's meaning.
 */
export function takeListed(thing: Picked | undefined) {
  const taker = takerNow();
  if (!taker || !thing || !canBe(thing, currentDocument())) return false;
  const taken = readBy(taker, thing);
  if (typeof taken === "string") say(taken);
  else {
    // Or it would stay lit up while the mouse is still on it.
    pointAt(undefined);
    taker.take(taken);
  }
  return true;
}

/** For each plane, axis and point in the list, why the open tool can't use it. Nothing if none asks. */
export function useWhyNot(): ((thing: Picked) => string | undefined) | undefined {
  // Each of these can change what is asked for.
  useSketch((state) => state.isPicking);
  useSection((state) => state.isOpen);
  useExtrude((state) => state.draft);
  useLoft((state) => state.draft);
  useArray((state) => state.draft);
  useMirroring((state) => state.draft);
  useQuick((state) => state.draft);
  useJoint((state) => state.draft);
  usePlane((state) => state.draft);
  const document = useCurrentDocument();
  const taker = takerNow();
  if (!taker) return undefined;
  return (thing) => {
    if (!canBe(thing, document)) return undefined;
    const taken = readBy(taker, thing);
    return typeof taken === "string" ? taken : undefined;
  };
}
