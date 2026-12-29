import { listed, namesOf } from "@/deleting/words";
import { usedUp } from "@/state/combining";
import { whyNotNow } from "@/inserting/mode";
import { useSelection } from "@/model/selection";
import { partsWith } from "@/move/mode";
import { groundedIn, stayingIn } from "@/state/bodies";
import * as files from "@/state/file";
import { say } from "@/state/window";

import { whyNotPlaced } from "./placed";

/* Choosing which parts stay where they are when joints move the others. */

const chosen = () => partsWith(useSelection.getState().selected);

function whyNotUsed(parts: string[]) {
  const document = files.currentDocument();
  const [id] = document ? parts.filter((part) => usedUp(document).has(part)) : [];
  if (!document || id === undefined) return undefined;
  const [name] = namesOf([id], document.parts);
  return `${name} is used by ${usedUp(document).get(id)?.name}, so it goes where that part goes.`;
}

export const whyNotGround = () =>
  whyNotNow() ??
  whyNotUsed(chosen()) ??
  (chosen().length ? undefined : "Select a part first.") ??
  whyNotPlaced();

/** Whether all parts that are selected stay by themselves already. */
export function isGroundOn() {
  const document = files.currentDocument();
  const parts = chosen();
  const grounded = document ? groundedIn(document) : [];
  return parts.length > 0 && parts.every((id) => grounded.includes(id));
}

export function switchGround() {
  const before = files.currentDocument();
  const problem = whyNotGround();
  if (problem || !before) {
    say(problem ?? "");
    return;
  }
  const [parts, isOn] = [chosen(), !isGroundOn()];
  files.setGrounded(parts, isOn);
  const after = files.currentDocument();
  if (!after) return;
  // A rigid group can hold a part still, whatever is said about the part itself.
  const [was, now] = [[...stayingIn(before)], [...stayingIn(after)]];
  const names = (ids: string[]) => listed(namesOf(ids, after.parts));
  const [held, freed] = [
    now.filter((id) => !was.includes(id)),
    was.filter((id) => !now.includes(id)),
  ];
  if (!held.length && !freed.length) {
    const one = parts.length === 1;
    say(
      isOn
        ? `${names(parts)} ${one ? "is" : "are"} grounded now.`
        : `${names(parts)} still ${one ? "stays" : "stay"}, as a rigid group holds ${one ? "it" : "them"} to something grounded.`,
    );
    return;
  }
  say(
    [
      held.length && `${names(held)} ${held.length === 1 ? "stays" : "stay"} still now.`,
      freed.length && `${names(freed)} can move${held.length ? "" : " now"}.`,
    ]
      .filter(Boolean)
      .join(" "),
  );
}
