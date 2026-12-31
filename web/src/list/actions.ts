import { editBlend } from "@/blend/mode";
import { editLoft } from "@/loft/mode";
import { editArray } from "@/array/mode";
import { editShell } from "@/shell/mode";
import { editThread } from "@/thread/mode";
import { editCombine } from "@/combining/mode";
import { editExtrude } from "@/extrude/mode";
import type { EcadDocument, Step } from "@/format";
import { editRigidGroup } from "@/grouping/mode";
import { editJoint } from "@/joint/mode";
import { jointOf, rigidGroupOf, stepOf } from "@/model/effects";
import { pointAt, usePointed } from "@/hiding/pointed";
import { isOrigin, whyBuiltIn } from "@/model/origin";
import { isIn, isSame, type Picked, select, useSelection } from "@/model/selection";
import { editPlaced } from "@/plane/mode";
import type { Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { editSketch } from "@/sketch/mode";
import { editImport } from "@/importing/mode";
import { editInsert } from "@/inserting/mode";
import { editMirror } from "@/mirror/mode";
import { homeOf } from "@/state/belonging";
import { isFromSketch, isMarker } from "@/state/edits";
import * as files from "@/state/file";
import { isMirrorImage } from "@/state/repeating";
import { say, showPanel } from "@/state/window";

import {
  foldedOver,
  groupKey,
  jointKey,
  parentsOf,
  partKey,
  REFERENCE,
  rigidGroupKey,
  type Row,
  rowsOf,
  shownRows,
  SKETCHES,
  stepKey,
} from "./rows";
import { setFolded, useList } from "./state";
import { canBe, isTaking, takeListed } from "./taking";

/* What can be done with the rows of the list, by mouse, by keyboard and from the menus. */

const { getState: get, setState: set } = useList;
const rowsNow = () => {
  const document = files.currentDocument();
  return document ? rowsOf(document) : [];
};
const selectedNow = () => useSelection.getState().selected;
const isListed = ({ kind }: Picked) =>
  ["step", "part", "joint", "rigid_group", "origin"].includes(kind);

/** Whether the row and all that is in it is selected. */
export const isWhole = (things: Picked[], selected: Picked[]) =>
  things.length > 0 && things.every((thing) => isIn(selected, thing));

/** The row that the keyboard is at: the one used last, or else the last one that is selected. */
export function cursorIn(rows: Row[], selected: Picked[], cursor: string | undefined) {
  const last = rows.find(({ key }) => key === cursor);
  // While a tool asks for something in the list, the keys go through it without selecting anything.
  if (last && (isWhole(last.things, selected) || isTaking())) return last;
  const thing = selected.findLast(isListed);
  // The row of the thing itself comes after those that it is in.
  return thing && rows.findLast(({ things }) => things.length === 1 && isIn(things, thing));
}

/** Selects a row. A group stands for all of its steps. */
export function selectRow({ key, things }: Pick<Row, "key" | "things">, isAdding = false) {
  if (!isAdding) useSelection.setState({ selected: things });
  else {
    const { selected } = useSelection.getState();
    if (things.length === 1) select(things[0]!, true);
    else if (isWhole(things, selected))
      useSelection.setState({ selected: selected.filter((thing) => !isIn(things, thing)) });
    else
      useSelection.setState({
        selected: [...selected, ...things.filter((thing) => !isIn(selected, thing))],
      });
  }
  set({ cursor: key });
}

/**
 * Unfolds what hides these rows, for those in a part that a combine has used up. A row that was used in
 * the list itself stays as it is, such as that of a folded group, which stands for its steps.
 */
export function unfoldUsed(keys: string[]) {
  const { folded, cursor } = get();
  if (!keys.length || !folded.size) return;
  const rows = rowsNow();
  const at = shownRows(rows, folded).find(({ key }) => key === cursor);
  const byList = new Set(
    at && isWhole(at.things, selectedNow())
      ? at.things.map(({ kind, part, name }) => (kind === "part" ? partKey(part) : stepKey(name)))
      : [],
  );
  const over = foldedOver(rows, new Set(keys.filter((key) => !byList.has(key))));
  if (over.some((key) => folded.has(key))) setFolded(over, false);
}

/** Shows the menu of a row at a place in the window. That selects it, unless it already is, also with others. */
export function showMenu({ key, things }: Pick<Row, "key" | "things">, x: number, y: number) {
  if (!isWhole(things, selectedNow())) selectRow({ key, things });
  set({ cursor: key, menu: { key, x, y } });
}

const KEYS = new Set(["ArrowUp", "ArrowDown", "Shift+ArrowUp", "Shift+ArrowDown"]);

/**
 * Moves through the list with the arrow keys. `isInList` is whether the list has the keyboard. If
 * not, they only work while something in it is selected. Gives back whether the key was for this.
 */
export function onListKey(key: string, isInList: boolean) {
  const rows = rowsNow();
  const { folded, cursor } = get();
  // What was just hidden isn't selected any more, but the keyboard is still there.
  const left = selectedNow().length ? undefined : rows.find((row) => row.key === cursor);
  const at = cursorIn(rows, selectedNow(), cursor) ?? (isInList ? left : undefined);
  if (!at && !isInList) return false;
  const shown = shownRows(rows, folded);
  const index = shown.findIndex((row) => row.key === at?.key);
  const go = (row: Row | undefined, isAdding = false) => {
    if (row && isTaking()) {
      const [thing, ...others] = row.things;
      set({ cursor: row.key });
      pointAt(thing && !others.length && canBe(thing) ? thing : undefined);
      return;
    }
    if (row && (!isAdding || !isWhole(row.things, selectedNow()))) selectRow(row, isAdding);
    else if (row) set({ cursor: row.key });
  };
  if (KEYS.has(key)) {
    const isUp = key.endsWith("Up");
    const next = index < 0 ? (isUp ? shown.length - 1 : 0) : index + (isUp ? -1 : 1);
    go(shown[next], key.startsWith("Shift+"));
    return true;
  }
  if (isInList && (key === "Home" || key === "End")) {
    go(shown.at(key === "Home" ? 0 : -1));
    return true;
  }
  if (key === "ArrowLeft" && at) {
    if (at.canFold && !folded.has(at.key)) setFolded([at.key], true);
    else go(rows.find((row) => row.key === at.parent));
    return true;
  }
  if (key === "ArrowRight" && at) {
    if (at.canFold && folded.has(at.key)) setFolded([at.key], false);
    else if (at.canFold) go(shown[index + 1]);
    return true;
  }
  return false;
}

// Editing

export const isRounds = ({ kind }: Step) => kind === "fillet" || kind === "chamfer";

/** Opens a step to change it, if it has a panel for that. */
export function openerOf(step: Step) {
  const { kind, id } = step;
  if (kind === "sketch") return () => editSketch(id);
  if (isMarker(step)) return () => editPlaced(id);
  if (isRounds(step)) return () => editBlend(id);
  if (kind === "loft") return () => editLoft(id);
  if (kind === "shell") return () => editShell(id);
  if (kind === "thread") return () => editThread(id);
  if (kind === "array") return () => editArray(id);
  if (kind === "import" || kind === "mesh") return () => editImport(id);
  if (kind === "mirror" || isMirrorImage(step)) return () => editMirror(id);
  if (kind === "insert") return () => editInsert(id);
  if (kind === "combine") return () => editCombine(id);
  return isFromSketch(step) ? () => editExtrude(id) : undefined;
}

/** The one step that is selected. */
function selectedStep() {
  const [thing, ...others] = selectedNow();
  if (thing?.kind !== "step" || others.length) return undefined;
  return files.currentDocument()?.steps.find(({ id }) => id === thing.name);
}

/**
 * Gives the row that the arrow keys went to, to the open tool, if that asks for such a thing. Once it
 * has that, or after a click, Enter is for the panel again.
 */
export function takeAtCursor() {
  const { pointed } = usePointed.getState();
  if (!pointed || !isTaking()) return false;
  const [thing, ...others] = rowsNow().find(({ key }) => key === get().cursor)?.things ?? [];
  return thing !== undefined && !others.length && isSame(thing, pointed) && takeListed(thing);
}

/** Opens the step, joint or rigid group that is selected. Gives back whether there is one. */
export function editSelected() {
  const [thing, ...others] = selectedNow();
  if (thing?.kind === "joint" && !others.length) {
    editJoint(thing.name);
    return true;
  }
  if (thing?.kind === "rigid_group" && !others.length) {
    editRigidGroup(thing.name);
    return true;
  }
  const step = selectedStep();
  const open = step && openerOf(step);
  open?.();
  return open !== undefined;
}

// Names

const whyNotNow = files.whyNoDocument;

/** The one row that is selected. */
function selectedRow() {
  const selected = selectedNow();
  const row = cursorIn(rowsNow(), selected, get().cursor);
  return row && row.things.length === selected.length ? row : undefined;
}

/** The rows that hold what is in no part have names of their own. */
const FIXED: Record<string, string> = {
  [REFERENCE]: "Reference geometry is what this list calls it. That can't be renamed.",
  [SKETCHES]: "Sketches is what this list calls them. That can't be renamed.",
};

export function whyNotRename() {
  const row = selectedRow();
  if (whyNotNow()) return whyNotNow();
  if (row && FIXED[row.key] !== undefined) return FIXED[row.key];
  if (selectedNow().some(isOrigin)) return whyBuiltIn(selectedNow(), "renamed");
  return row ? undefined : "Select one step, group, part or joint in the list first.";
}

/** Makes the name and description of a row ready to change, where they can be seen. */
export function startRename(key = selectedRow()?.key, isDescribing = false) {
  if (key === undefined) return;
  showPanel("outline");
  setFolded(parentsOf(rowsNow(), key), false);
  set({ renaming: key, isDescribing, cursor: key });
}

export const stopRename = () => set({ renaming: undefined, isDescribing: false });

/** Keeps a group folded, and what the keyboard is at, under its new name. */
export function renameGroup(part: string, name: string, steps: Step[], typed: string) {
  const next = typed.trim();
  if (!next) return;
  const [old, key] = [groupKey(part, name), groupKey(part, next)];
  const isThere = next !== name && rowsNow().some((row) => row.key === key);
  files.groupSteps(
    steps.map(({ id }) => id),
    next,
  );
  const { folded, cursor } = get();
  if (folded.has(old)) setFolded([key], true);
  setFolded([old], false);
  if (cursor === old) set({ cursor: key });
  if (isThere) say(`There was a group ${next} already, so these are in it now.`);
}

// Groups

function selectedSteps() {
  const ids = new Set(selectedNow().flatMap(({ kind, name }) => (kind === "step" ? [name] : [])));
  return files.currentDocument()?.steps.filter(({ id }) => ids.has(id)) ?? [];
}

/** The part that a step is listed in. */
function listedIn(step: Step, document: EcadDocument) {
  const home = homeOf(step, document);
  return document.parts.some(({ id }) => id === home) ? home! : "";
}

export function whyNotGroup() {
  const steps = selectedSteps();
  const document = files.currentDocument();
  if (whyNotNow()) return whyNotNow();
  if (selectedNow().some(isOrigin)) return whyBuiltIn(selectedNow(), "grouped");
  if (!document || !steps.length) return "Select steps in the list first. Shift+click adds more.";
  const homes = new Set(steps.map((step) => listedIn(step, document)));
  if (homes.size > 1) return "A group holds steps of one part.";
  const [first] = steps;
  return first?.group !== undefined && steps.every(({ group }) => group === first.group)
    ? "These are in a group already."
    : undefined;
}

/** Puts the selected steps in a group. If one of them is in a group already, the others join that. */
export function groupSelected() {
  const document = files.currentDocument();
  const steps = selectedSteps();
  if (!document || !steps[0] || whyNotGroup()) return;
  const part = listedIn(steps[0], document);
  const groups = new Set(steps.flatMap(({ group }) => group ?? []));
  const [there] = groups;
  const taken = new Set(
    document.steps.flatMap((step) => (listedIn(step, document) === part ? (step.group ?? []) : [])),
  );
  let number = 1;
  while (taken.has(`Group ${number}`)) number++;
  const name = there !== undefined && groups.size === 1 ? there : `Group ${number}`;
  files.groupSteps(
    steps.map(({ id }) => id),
    name,
  );
  if (name === there) set({ cursor: groupKey(part, name) });
  else startRename(groupKey(part, name));
}

export const whyNotUngroup = () =>
  whyNotNow() ??
  (selectedSteps().some(({ group }) => group !== undefined)
    ? undefined
    : "Select a group in the list first.");

export function ungroupSelected() {
  files.groupSteps(
    selectedSteps().map(({ id }) => id),
    undefined,
  );
}

// Problems

const partOf = ({ where }: Problem) => /^parts\/([^/]+)/.exec(where)?.[1];

/** The rows that something is wrong with, from the top. */
export function flaggedRows(rows: Row[], problems: Problem[]) {
  const wrong = new Set(
    problems.flatMap((problem) => {
      const [step, part, joint] = [stepOf(problem), partOf(problem), jointOf(problem)];
      const group = rigidGroupOf(problem);
      if (group !== undefined) return [rigidGroupKey(group)];
      if (step !== undefined) return [stepKey(step)];
      if (joint !== undefined) return [jointKey(joint)];
      return part !== undefined ? [partKey(part)] : [];
    }),
  );
  return rows.filter(({ key }) => wrong.has(key));
}

const flaggedNow = (rows = rowsNow()) => {
  const { solids, problems } = useServer.getState();
  return flaggedRows(rows, solids?.problems ?? problems);
};

export const whyNotNextProblem = () =>
  whyNotNow() ?? (flaggedNow().length ? undefined : "Nothing in the list has a problem.");

/** Selects the next step that something is wrong with, and unfolds what it is in. */
export function nextProblem() {
  const rows = rowsNow();
  const flagged = flaggedNow(rows);
  const at = cursorIn(rows, selectedNow(), get().cursor);
  const start = at ? rows.indexOf(at) : -1;
  const next = flagged.find((row) => rows.indexOf(row) > start) ?? flagged[0];
  if (!next) return;
  showPanel("outline");
  setFolded(parentsOf(rows, next.key), false);
  selectRow(next);
  if (flagged.length === 1 && next.key === at?.key) say("That's the only one.");
}
