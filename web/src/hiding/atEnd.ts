import { findAgain, isSame, type Picked, useSelection } from "@/model/selection";
import { allNow } from "@/model/open";
import { usedUp, wholeOf } from "@/state/combining";
import { currentDocument } from "@/state/file";

import { earlierNow, seenDocument } from "./leftOut";

/*
 * What is selected while later steps are left out. A tool puts its name in the file, where it counts at the
 * end of the document. It can go by another name there, be on another part, or be gone.
 */

/** Commands of these menus start with what is selected. */
const MENUS = new Set(["Create", "Modify", "Assemble"]);
const ALSO = new Set(["copyName", "export"]);
/** These only take the part that it is on, or don't look at it. */
const OF_PARTS = new Set([
  "movePart",
  "putBack",
  "rigidGroup",
  "ground",
  "insertPart",
  "duplicateWithJoints",
  "materials",
  "newVariable",
  "rattle",
]);
/** These are about a part that is there at the end. The others can start without it. */
const OF_WHOLES = new Set([
  "movePart",
  "putBack",
  "rigidGroup",
  "ground",
  "duplicateWithJoints",
  "combine",
  "export",
]);
const takes = ({ id, menu = "" }: { id: string; menu?: string }) =>
  (MENUS.has(menu) || ALSO.has(id)) && !OF_PARTS.has(id);

const isOnShape = ({ kind }: Picked) => kind === "face" || kind === "edge" || kind === "corner";

/** Whether a part only shows because the step that uses it up is left out. */
function isBack(part: string) {
  const [document, seen] = [currentDocument(), seenDocument()];
  if (!document || !seen || document === seen) return false;
  return usedUp(document).has(part) && !usedUp(seen).has(part);
}

const isPiece = ({ kind, part }: Picked) => kind === "part" && isBack(part);

/** The selected things as they are at the end of their parts. Nothing for one that isn't there. */
function atEnd() {
  const earlier = earlierNow();
  const { selected } = useSelection.getState();
  const document = currentDocument();
  const isEarlier = (thing: Picked) => isOnShape(thing) && earlier?.parts.has(thing.part);
  if (!document || !selected.some((thing) => isEarlier(thing) || isPiece(thing))) return undefined;
  const solids = new Map(allNow().map(({ solid }) => [solid.id, solid]));
  return selected.map((thing) => {
    if (isPiece(thing)) return { thing };
    if (!isEarlier(thing)) return { thing, now: thing };
    const part = wholeOf(document, thing.part);
    return { thing, now: findAgain({ ...thing, part }, solids.get(part))[0] };
  });
}

/** What to say about a part that is back while the step that uses it up is left out. */
function whyNotAsPiece({ id }: { id: string }) {
  const document = currentDocument();
  if (!document || !OF_WHOLES.has(id)) return undefined;
  const thing = useSelection
    .getState()
    .selected.find((each) => (each.kind === "part" || isOnShape(each)) && isBack(each.part));
  if (!thing) return undefined;
  const nameOf = (part: string) => document.parts.find((it) => it.id === part)?.name ?? part;
  return `${nameOf(thing.part)} is a piece of ${nameOf(wholeOf(document, thing.part))} at the end. Show all steps first.`;
}

/** Why a command can't be used on what is selected, if that is because a later step changes it. */
export function whyNotAtEnd(command: { id: string; menu?: string }) {
  const piece = whyNotAsPiece(command);
  if (piece) return piece;
  const lost = takes(command)
    ? atEnd()?.find(({ thing, now }) => !now && isOnShape(thing))?.thing
    : undefined;
  if (!lost) return undefined;
  const document = currentDocument();
  const whole = document ? wholeOf(document, lost.part) : lost.part;
  const part = document?.parts.find(({ id }) => id === whole)?.name ?? whole;
  return `This ${lost.kind} isn't there at the end of ${part}, as a step that is left out changes it. Show all steps first, or click beside it.`;
}

/** Selects them by the names that they have there, right before a command takes them. */
export function selectAtEnd(command: { id: string; menu?: string }) {
  const things = takes(command) ? atEnd() : undefined;
  if (!things?.some(({ thing, now }) => !now || !isSame(thing, now))) return;
  useSelection.setState({ selected: things.flatMap(({ now }) => now ?? []) });
}
