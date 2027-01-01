import { useEffect, useMemo } from "react";

import { useDeleting } from "@/deleting/state";
import type { EcadDocument, Step } from "@/format";
import { hasEye, isGone, switchOf, turnOn, useEyes, whyNotStep } from "@/hiding/eyes";
import { pointAt } from "@/hiding/pointed";
import { stepsIn } from "@/model/names";
import { type Picked, useSelection } from "@/model/selection";
import type { Problem } from "@/server/messages";
import { isMarker } from "@/state/edits";
import { isShown, useWindow } from "@/state/window";
import { usersIn } from "@/steps/rows";

import { cursorIn, keyOfProblem } from "./actions";
import { useStaysInSight } from "./inSight";
import { parentsOf, partThing, type Row, stepThing } from "./rows";
import { type ListName, useList } from "./state";
import { useWhyNot } from "./taking";

/** How a row looks now. Each of these stays the same while nothing about the row changes. */
export interface RowState {
  isSelected: boolean;
  isRelated: boolean;
  isDoomed: boolean;
  /** Whether it was taken out of the 3D view, or the open tool has no use for it. */
  isFaint: boolean;
  isCurrent: boolean;
  isAt: boolean;
  isRenaming: boolean;
}

/** What only some rows have. */
export interface EyeState {
  /** Whether its eye is closed. Nothing for a step that has no eye. */
  isHidden?: boolean;
  /** Why the open tool can't use it. */
  whyNot?: string;
  /** Which switch of the View menu hides it. */
  switchedOff?: string;
}

/** Steps that a selected face, edge or corner is named after. */
const madeBy = (selected: Picked[]) =>
  selected.flatMap(({ kind, name }) =>
    kind === "face" || kind === "edge" || kind === "corner" ? stepsIn(name) : [],
  );

/** Problems by the row that they are about, so that no row has to look through all of them. */
function byRow(problems: Problem[]) {
  const found = new Map<string, Problem[]>();
  for (const problem of problems) {
    const key = keyOfProblem(problem);
    if (key === undefined) continue;
    const there = found.get(key);
    if (there) there.push(problem);
    else found.set(key, [problem]);
  }
  return found;
}

/** What is selected, hidden, wrong, or about to go, for the rows of one of the two lists. */
export function useLook(list: ListName, document: EcadDocument, rows: Row[], problems: Problem[]) {
  const selected = useSelection((state) => state.selected);
  const { folded, renaming, cursor, list: last } = useList();
  const doomed = useDeleting((state) => state.doomed);
  const removal = useDeleting((state) => state.deletion?.removal);
  const eyes = useEyes();
  const whyNotTake = useWhyNot();
  const isAsking = whyNotTake !== undefined;
  useEffect(() => {
    // The keyboard was at one for the tool.
    if (!isAsking) pointAt(undefined);
  }, [isAsking]);
  // What was selected out of sight is scrolled to once the list shows.
  const isSeen = useWindow((state) => isShown(list, state));
  const users = useMemo(() => usersIn(document), [document]);
  const wrong = useMemo(() => byRow(problems), [problems]);
  const chosen = new Set(selected.flatMap(({ kind, name }) => (kind === "step" ? [name] : [])));
  const chosenParts = new Set(
    selected.flatMap(({ kind, part }) => (kind === "part" ? [part] : [])),
  );
  /** The steps that have to do with what is selected. */
  const related = new Set([
    ...madeBy(selected),
    // Where a sketch or plane is used.
    ...[...chosen].flatMap((id) => users.get(id) ?? []),
  ]);
  const found = cursorIn(rows, selected, cursor)?.key;
  // What is folded away can't be scrolled to, so the folded row stands for it.
  const at = found && (parentsOf(rows, found).findLast((key) => folded.has(key)) ?? found);
  useStaysInSight(list, isSeen ? at : undefined);
  // Without one, Tab goes back to where you were.
  const current = at ?? (rows.find(({ key }) => key === cursor) ?? rows[0])?.key;

  /** While a tool asks for something, it is grey if that can't use it, and not if it is hidden. */
  const eyeOf = (thing: Picked, isReference: boolean): EyeState & { isFaint: boolean } => {
    const isHidden = isGone(thing, eyes);
    const whyNot = isReference ? whyNotTake?.(thing) : undefined;
    const isFaint = isReference && isAsking ? whyNot !== undefined : isHidden;
    const switchedOff = turnOn(switchOf(thing, eyes)) ?? whyNotStep(thing, eyes);
    return { isHidden, whyNot, isFaint, switchedOff };
  };
  return {
    selected,
    folded,
    doomed,
    removal,
    eyes,
    wrong,
    chosen,
    chosenParts,
    related,
    isSeen,
    /** The row that is selected and scrolled to. */
    at,
    stateOf: (key: string) => ({
      isCurrent: key === current,
      isAt: isSeen && key === at,
      isRenaming: key === renaming && list === last,
    }),
    eyeOf,
    lookOf: (step: Step): EyeState & { isFaint: boolean } =>
      hasEye(step)
        ? eyeOf(stepThing(step), isMarker(step))
        : { isFaint: step.part !== undefined && isGone(partThing(step.part), eyes) },
  };
}
