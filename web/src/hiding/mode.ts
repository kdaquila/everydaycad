import { listed, namesOf } from "@/deleting/words";
import { rememberClick, useLastClick } from "@/model/lastClick";
import { hover, isIn, type Picked, useSelection } from "@/model/selection";
import { partsWith } from "@/move/mode";
import { whyNotWhileRendering } from "@/render/state";
import { usedUp, wholeOf } from "@/state/combining";
import * as files from "@/state/file";
import { say } from "@/state/window";

import { partsAtWork, withPieces } from "./look";
import { useHiding } from "./state";

/* Hiding parts, to get at what is behind them. Nothing here ever changes the file. */

const chosen = () => partsWith(useSelection.getState().selected);
const hiddenIds = () => useHiding.getState().hidden;
const partsNow = () => files.currentDocument()?.parts ?? [];
const names = (ids: string[]) => listed(namesOf(ids, partsNow()));

/** What is selected on a part that can't be seen any more would only get in the way of the next tool.
 * The part itself stays selected, so that the same key shows it again. */
function letGoOf(gone: ReadonlySet<string>) {
  const { selected, hovered } = useSelection.getState();
  const isOn = ({ kind, part }: Picked) =>
    gone.has(part) && ["face", "edge", "corner", "spot"].includes(kind);
  if (selected.some(isOn)) {
    const left: Picked[] = [];
    for (const thing of selected) {
      const kept: Picked = isOn(thing) ? { kind: "part", part: thing.part, name: "" } : thing;
      if (!isIn(left, kept)) left.push(kept);
    }
    useSelection.setState({ selected: left });
  }
  if (hovered && gone.has(hovered.part)) hover(null);
  const { clicked } = useLastClick.getState();
  if (clicked && gone.has(clicked.spotted.thing.part)) rememberClick(null);
}

function setHidden(hidden: ReadonlySet<string>) {
  const before = hiddenIds();
  useHiding.setState({ hidden });
  letGoOf(new Set([...hidden].filter((id) => !before.has(id))));
}

// One part, or a few

const isEvery = (parts: string[], hidden: ReadonlySet<string>) =>
  parts.every((id) => hidden.has(id));

/** Whether all of these are hidden already. */
export const areHidden = (parts = chosen()) =>
  parts.length > 0 && isEvery(parts, withPieces(hiddenIds(), files.currentDocument()));

/** Why these can't be hidden, or be shown again. */
export function whyNotHide(parts = chosen()) {
  const document = files.currentDocument();
  if (!document) return files.whyNoDocument();
  if (!parts.length) return "Select a part first.";
  const used = usedUp(document);
  const piece = parts.find((id) => used.has(id));
  if (piece !== undefined)
    return `${names([piece])} is a piece of ${names([wholeOf(document, piece)])} now. Hide or show that instead.`;
  if (areHidden(parts)) return undefined;
  const atWork = partsAtWork();
  const busy = parts.filter((id) => atWork.has(id));
  return busy.length ? `Finish what you are doing with ${names(busy)} first.` : undefined;
}

/** Hides these parts, or shows them if all of them are hidden. */
export function switchHidden(parts = chosen()) {
  const problem = whyNotHide(parts);
  if (problem) {
    say(problem);
    return;
  }
  const hidden = new Set(hiddenIds());
  if (areHidden(parts)) {
    for (const id of parts) hidden.delete(id);
    setHidden(hidden);
    say("");
    return;
  }
  for (const id of parts) hidden.add(id);
  setHidden(hidden);
  const one = parts.length === 1;
  say(
    `${names(parts)} ${one ? "is" : "are"} hidden. The eye in the Outline shows ${one ? "it" : "them"} again.`,
  );
}

/** For the eye in the list, which isn't a command of its own. */
export const whyNotSwitch = (part: string) =>
  whyNotWhileRendering({ id: "hidePart", menu: "View" }) ?? whyNotHide([part]);

// The others

/** What shows alone: the parts that are selected, and what the open tool works on. */
function wanted() {
  const document = files.currentDocument();
  if (!document) return [];
  const whole = chosen().map((id) => wholeOf(document, id));
  return [...new Set([...whole, ...partsAtWork()])].filter((id) => !usedUp(document).has(id));
}

/** What is hidden once only these show. The other documents stay as they are. */
function withOnly(keep: string[]) {
  const document = files.currentDocument();
  const used = document && usedUp(document);
  const hidden = new Set(hiddenIds());
  for (const { id } of partsNow()) {
    if (keep.includes(id)) hidden.delete(id);
    else if (!used?.has(id)) hidden.add(id);
  }
  return hidden;
}

export function whyNotHideOthers() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  const keep = wanted();
  if (!keep.length) return "Select a part first.";
  const [now, next] = [hiddenIds(), withOnly(keep)];
  const isSame = next.size === now.size && [...next].every((id) => now.has(id));
  return isSame ? "There's no other part in the view." : undefined;
}

export function hideOthers() {
  const problem = whyNotHideOthers();
  if (problem) {
    say(problem);
    return;
  }
  const keep = wanted();
  setHidden(withOnly(keep));
  say(`Only ${names(keep)} ${keep.length === 1 ? "shows" : "show"} now.`);
}

// Everything

function hiddenHere() {
  const hidden = withPieces(hiddenIds(), files.currentDocument());
  return partsNow().filter(({ id }) => hidden.has(id));
}

export const whyNotShowAll = () =>
  files.whyNoDocument() ?? (hiddenHere().length ? undefined : "No part is hidden.");

/** Shows every part of this document. */
export function showAll() {
  const hidden = new Set(hiddenIds());
  for (const { id } of partsNow()) hidden.delete(id);
  setHidden(hidden);
}
