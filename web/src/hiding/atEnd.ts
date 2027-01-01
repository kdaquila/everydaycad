import { findAgain, isSame, type Picked, useSelection } from "@/model/selection";
import { allNow } from "@/model/open";
import { currentDocument } from "@/state/file";

import { earlierNow } from "./leftOut";

/*
 * What is selected on a part that shows without its last steps. A tool puts its name in the file, where it
 * counts at the end of the part. It can go by another name there, or be gone.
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
const takes = ({ id, menu = "" }: { id: string; menu?: string }) =>
  (MENUS.has(menu) || ALSO.has(id)) && !OF_PARTS.has(id);

const isOnShape = ({ kind }: Picked) => kind === "face" || kind === "edge" || kind === "corner";

/** The selected things as they are at the end of their parts. Nothing for one that isn't there. */
function atEnd() {
  const earlier = earlierNow();
  const { selected } = useSelection.getState();
  if (!selected.some((thing) => isOnShape(thing) && earlier.has(thing.part))) return undefined;
  const solids = new Map(allNow().map(({ solid }) => [solid.id, solid]));
  return selected.map((thing) => {
    const isEarlier = isOnShape(thing) && earlier.has(thing.part);
    return { thing, now: isEarlier ? findAgain(thing, solids.get(thing.part))[0] : thing };
  });
}

/** Why a command can't be used on what is selected, if that is because a later step changes it. */
export function whyNotAtEnd(command: { id: string; menu?: string }) {
  const lost = takes(command) ? atEnd()?.find(({ now }) => !now)?.thing : undefined;
  if (!lost) return undefined;
  const part = currentDocument()?.parts.find(({ id }) => id === lost.part)?.name ?? lost.part;
  return `This ${lost.kind} isn't there at the end of ${part}, as a step that is left out changes it. Show all steps first, or click beside it.`;
}

/** Selects them by the names that they have there, right before a command takes them. */
export function selectAtEnd(command: { id: string; menu?: string }) {
  const things = takes(command) ? atEnd() : undefined;
  if (!things?.some(({ thing, now }) => now && !isSame(thing, now))) return;
  useSelection.setState({ selected: things.flatMap(({ now }) => now ?? []) });
}
