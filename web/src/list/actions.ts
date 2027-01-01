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
import { seenDocument } from "@/hiding/leftOut";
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
import { isFromSketch, isMarker } from "@/state/edits";
import * as files from "@/state/file";
import { isMirrorImage } from "@/state/repeating";
import { isShown, placeOf, say, showPanel } from "@/state/window";

import {
  type Filter,
  filtered,
  type Group,
  groupAround,
  groupKey,
  itemsOf,
  partFilter,
  rowsIn,
} from "@/steps/rows";

import {
  FOLDERS,
  isFolder,
  jointKey,
  outlineOf,
  parentsOf,
  partKey,
  rigidGroupKey,
  type Row,
  shownRows,
  stepKey,
} from "./rows";
import { type ListName, setFolded, useList } from "./state";
import { canBe, isTaking, takeListed } from "./taking";

/* What can be done with the rows of the Outline and of the Steps panel, by mouse, by keyboard and from the
 * menus. Selecting goes for both, as they show the same things. */

const { getState: get, setState: set } = useList;

/** The rows of one of the lists, also those that are folded away. The filter can leave some out. */
function rowsNow(list: ListName, filter = get().filter): Row[] {
  const [file, document] = [files.openFile(), files.currentDocument()];
  if (!file || !document) return [];
  return list === "outline"
    ? outlineOf(seenDocument() ?? document).rows
    : rowsIn(filtered(file, document, filter));
}

/** Both lists. The one that someone can see comes first, and then the one that was used last. */
function listsNow(): ListName[] {
  const both: ListName[] = get().list === "steps" ? ["steps", "outline"] : ["outline", "steps"];
  return both.toSorted((a, b) => Number(isShown(b)) - Number(isShown(a)));
}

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
export function selectRow(
  { key, things }: Pick<Row, "key" | "things">,
  isAdding = false,
  list: ListName = "outline",
) {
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
  set({ cursor: key, list });
}

/** Shows the menu of a row at a place in the window. That selects it, unless it already is, also with others. */
export function showMenu(
  { key, things }: Pick<Row, "key" | "things">,
  x: number,
  y: number,
  list: ListName = "outline",
) {
  if (!isWhole(things, selectedNow())) selectRow({ key, things }, false, list);
  set({ cursor: key, list, menu: { key, x, y } });
}

const KEYS = new Set(["ArrowUp", "ArrowDown", "Shift+ArrowUp", "Shift+ArrowDown"]);

/** At the bottom the steps go from left to right, so the keys are turned along with them. */
const TURNED: Record<string, string> = {
  ArrowLeft: "ArrowUp",
  ArrowRight: "ArrowDown",
  "Shift+ArrowLeft": "Shift+ArrowUp",
  "Shift+ArrowRight": "Shift+ArrowDown",
  ArrowUp: "ArrowLeft",
  ArrowDown: "ArrowRight",
};
const ACROSS = new Set(["Shift+ArrowUp", "Shift+ArrowDown"]);

/** Whether the steps go from left to right now. */
export const areStepsSideways = () => placeOf("steps") === "bottom";

/**
 * Moves through a list with the arrow keys. `focused` is the one that has the keyboard. Without one, they
 * only work while something in a list is selected. Gives back whether the key was for this.
 */
export function onListKey(pressed: string, focused?: ListName) {
  const { folded, cursor } = get();
  const list = focused ?? listsNow().find((each) => cursorIn(rowsNow(each), selectedNow(), cursor));
  if (!list) return false;
  const isTurned = list === "steps" && areStepsSideways();
  if (isTurned && ACROSS.has(pressed)) return false;
  const key = isTurned ? (TURNED[pressed] ?? pressed) : pressed;
  const isInList = focused !== undefined;
  const rows = rowsNow(list);
  // What was just hidden isn't selected any more, but the keyboard is still there.
  const left = selectedNow().length ? undefined : rows.find((row) => row.key === cursor);
  const at = cursorIn(rows, selectedNow(), cursor) ?? (isInList ? left : undefined);
  // There is nothing to select in an empty folder.
  const shown = shownRows(rows, folded).filter(({ things }) => things.length > 0);
  // In a folded group, it goes on from that.
  const seen = at && [at.key, ...parentsOf(rows, at.key)];
  const index = shown.findLastIndex((row) => seen?.includes(row.key));
  const go = (row: Row | undefined, isAdding = false) => {
    if (row && isTaking()) {
      const [thing, ...others] = row.things;
      set({ cursor: row.key, list });
      pointAt(thing && !others.length && canBe(thing) ? thing : undefined);
      return;
    }
    if (row && (!isAdding || !isWhole(row.things, selectedNow()))) selectRow(row, isAdding, list);
    else if (row) set({ cursor: row.key, list });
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
  const [thing, ...others] =
    rowsNow(get().list).find(({ key }) => key === get().cursor)?.things ?? [];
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

/** The one row that is selected, and the list that it is in. */
function selectedRow() {
  const selected = selectedNow();
  const find = (list: ListName, filter?: Filter) => {
    const row = cursorIn(rowsNow(list, filter), selected, get().cursor);
    return row && row.things.length === selected.length ? { ...row, list } : undefined;
  };
  for (const list of listsNow()) {
    const row = find(list);
    if (row) return row;
  }
  return find("steps", "all"); // The filter can leave it out.
}

export function whyNotRename() {
  const row = selectedRow();
  if (whyNotNow()) return whyNotNow();
  if (row && isFolder(row.key))
    return `${FOLDERS[row.key].name} is what the Outline calls this. That can't be renamed.`;
  if (selectedNow().some(isOrigin)) return whyBuiltIn(selectedNow(), "renamed");
  return row ? undefined : "Select one step, group, part or joint first.";
}

/** Makes the name and description of a row ready to change, where they can be seen. */
export function startRename(row: { key: string; list: ListName } | undefined = selectedRow()) {
  if (row) openField(row, false);
}
export const startDescribing = (key: string) => openField({ key, list: get().list }, true);

/** Shows all steps, if the filter leaves this one out. */
function showInFilter(key: string, list: ListName) {
  if (!rowsNow(list).some((row) => row.key === key)) set({ filter: "all" });
}

function openField({ key, list }: { key: string; list: ListName }, isDescribing: boolean) {
  showPanel(list);
  showInFilter(key, list);
  setFolded(parentsOf(rowsNow(list), key), false);
  set({ renaming: key, isDescribing, cursor: key, list });
}

export const stopRename = () => set({ renaming: undefined, isDescribing: false });

/** A group with all of its steps, by its key. */
function wholeGroup(key: string | undefined) {
  const document = files.currentDocument();
  return (
    document && itemsOf(document).find((item): item is Group => "key" in item && item.key === key)
  );
}

/** With the same name as a group right beside it, they become one. */
export function renameGroup({ key, name, steps: shown }: Group, typed: string) {
  const next = typed.trim();
  // The filter can leave out some of its steps, but they are all in it.
  const steps = wholeGroup(key)?.steps ?? shown;
  const [first] = steps;
  if (!next || !first) return;
  files.groupSteps(
    steps.map(({ id }) => id),
    next,
  );
  const document = files.currentDocument();
  const now = document && groupAround(document, first.id);
  if (!now || next === name) return;
  if (now.key !== key) {
    if (get().folded.has(key)) setFolded([now.key], true);
    if (get().cursor === key) set({ cursor: now.key });
  }
  if (now.steps.length > steps.length)
    say(`There was a group ${next} right beside it, so these are in it now.`);
}

// Groups

function selectedSteps() {
  const ids = new Set(selectedNow().flatMap(({ kind, name }) => (kind === "step" ? [name] : [])));
  return files.currentDocument()?.steps.filter(({ id }) => ids.has(id)) ?? [];
}

/** The selected steps with the group that one of them is in already, which the others then join. */
function groupToBe() {
  const document = files.currentDocument();
  const chosen = selectedSteps();
  if (!document || !chosen.length) return undefined;
  const there = new Set(chosen.flatMap(({ id }) => groupAround(document, id) ?? []));
  const [joined] = there.size === 1 ? there : [];
  const ids = new Set([...chosen, ...(joined?.steps ?? [])].map(({ id }) => id));
  const places = document.steps.flatMap(({ id }, place) => (ids.has(id) ? [place] : []));
  return { document, chosen, joined, ids, areTogether: places.at(-1)! - places[0]! < ids.size };
}

export function whyNotGroup() {
  if (whyNotNow()) return whyNotNow();
  if (selectedNow().some(isOrigin)) return whyBuiltIn(selectedNow(), "grouped");
  const group = groupToBe();
  if (!group) return "Select steps first. Shift+click adds more.";
  if (group.joined?.steps.length === group.ids.size) return "These are in a group already.";
  return group.areTogether
    ? undefined
    : "Only steps that come right after each other can be in a group.";
}

/** Puts the selected steps in a group. If one of them is in a group already, the others join that. */
export function groupSelected() {
  const group = groupToBe();
  if (!group || whyNotGroup()) return;
  const { document, chosen, joined } = group;
  const taken = new Set(document.steps.map((step) => step.group));
  let number = 1;
  while (taken.has(`Group ${number}`)) number++;
  files.groupSteps(
    chosen.map(({ id }) => id),
    joined?.name ?? `Group ${number}`,
  );
  const first = document.steps.find(({ id }) => group.ids.has(id))!;
  const now = { key: groupKey(first.id), list: "steps" } as const;
  if (!joined) startRename(now);
  else {
    if (get().folded.has(joined.key)) setFolded([now.key], true);
    set({ cursor: now.key, list: now.list });
  }
}

export const whyNotUngroup = () =>
  whyNotNow() ??
  (selectedSteps().some(({ group }) => group !== undefined) ? undefined : "Select a group first.");

export function ungroupSelected() {
  const whole = wholeGroup(selectedRow()?.key);
  files.groupSteps(
    (whole?.steps ?? selectedSteps()).map(({ id }) => id),
    undefined,
  );
}

/** Shows only the steps of a part, and those of others that it needs. */
export function showStepsOf(part: string) {
  set({ filter: partFilter(part) });
  showPanel("steps");
}

// Problems

const partOf = ({ where }: Problem) => /^parts\/([^/]+)/.exec(where)?.[1];

/** The keys of the rows that these are about. */
export function keyOfProblem(problem: Problem) {
  const [step, part, joint] = [stepOf(problem), partOf(problem), jointOf(problem)];
  const group = rigidGroupOf(problem);
  if (group !== undefined) return rigidGroupKey(group);
  if (step !== undefined) return stepKey(step);
  if (joint !== undefined) return jointKey(joint);
  return part === undefined ? undefined : partKey(part);
}

/**
 * The rows that something is wrong with: all steps in their order, and then the parts and joints. `seen` is
 * the document as the Outline has it.
 */
export function flaggedRows(
  document: EcadDocument,
  seen: EcadDocument,
  problems: Problem[],
): Row[] {
  if (!problems.length) return [];
  const wrong = new Set(problems.map(keyOfProblem));
  const steps = rowsIn(itemsOf(document));
  const others = outlineOf(seen).rows.filter(({ key }) => !key.startsWith("step "));
  return [...steps, ...others].filter(({ key }) => wrong.has(key));
}

function flaggedNow() {
  const { solids, problems } = useServer.getState();
  const document = files.currentDocument();
  return document
    ? flaggedRows(document, seenDocument() ?? document, solids?.problems ?? problems)
    : [];
}

export const whyNotNextProblem = () =>
  whyNotNow() ??
  (flaggedNow().length ? undefined : "Nothing in the Outline or the Steps panel has a problem.");

/** Selects the next step, part or joint that something is wrong with, in the panel that says what. */
export function nextProblem() {
  const flagged = flaggedNow();
  const isAt = ({ things }: Row) => isWhole(things, selectedNow());
  const at = flagged.findLastIndex(isAt);
  const document = files.currentDocument();
  const order = document?.steps.map(({ id }) => stepKey(id)) ?? [];
  const placeIn = ({ key }: Row) => order.indexOf(key);
  // From a step without a problem, it goes to the first one after that.
  const from = Math.max(-1, ...selectedNow().map(({ name }) => order.indexOf(stepKey(name))));
  const next =
    at >= 0
      ? flagged[(at + 1) % flagged.length]
      : (flagged.find((row) => placeIn(row) > from) ?? flagged[0]);
  if (!next) return;
  const list = next.key.startsWith("step ") ? "steps" : "outline";
  showPanel(list);
  showInFilter(next.key, list);
  setFolded(parentsOf(rowsNow(list), next.key), false);
  selectRow(next, false, list);
  if (flagged.length === 1 && at === 0) say("That's the only one.");
}
