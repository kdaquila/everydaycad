import { create } from "zustand";

import type { CommandId } from "@/commands/commands";
import { sortedInGroups, type ToolLists } from "@/commands/toolPlaces";
import { defaultOf, isSameLists, keepTools, useTools } from "@/state/toolChoice";

export type ListName = keyof ToolLists;

/** Moving the tools of one section of the tools panel. Each place is kept as soon as a tool is there. */
interface CustomizingState {
  /** The id of the section, while it is being customized. */
  section: string | undefined;
  lists: ToolLists;
  /** The tool that is being moved, and where all of them were before that. */
  held: { tool: CommandId; by: "mouse" | "keys"; before: ToolLists } | undefined;
  /** The tool that Tab goes to. */
  active: CommandId | undefined;
  /** Whether it was ended with the keyboard, which then goes on from the row of the flap-out. */
  endedByKeys: boolean;
}

const nothing: ToolLists = { column: [], flapOut: [] };

export const useCustomizing = create<CustomizingState>(() => ({
  section: undefined,
  lists: nothing,
  held: undefined,
  active: undefined,
  endedByKeys: false,
}));
const { getState: get, setState: set } = useCustomizing;

export function startCustomizing(section: string) {
  const { column, flapOut } = useTools.getState().sections.find(({ id }) => id === section)!;
  const lists = { column, flapOut };
  set({ section, lists, held: undefined, active: undefined, endedByKeys: false });
}

export function closeCustomizing(byKeys: boolean) {
  putBack();
  set({ section: undefined, lists: nothing, held: undefined, endedByKeys: byKeys });
}

/** Keeps the lists as they are shown. */
function keep() {
  const { section, lists } = get();
  if (section) keepTools(section, lists);
}

export function resetTools() {
  const { section } = get();
  if (!section) return;
  const { column, flapOut } = defaultOf(section);
  set({ lists: { column, flapOut }, held: undefined });
  keep();
}

export const listOf = (tool: CommandId, { column }: ToolLists = get().lists): ListName =>
  column.includes(tool) ? "column" : "flapOut";

/** For the tool that has the focus. Another one that the keyboard holds is put down where it is. */
export function setActive(active: CommandId) {
  const { held } = get();
  const isLeft = held?.by === "keys" && held.tool !== active;
  if (isLeft) putDown();
  set({ active });
}

export const pickUp = (tool: CommandId, by: "mouse" | "keys") =>
  set({ held: { tool, by, before: get().lists }, active: tool });

export function putDown() {
  if (!get().held) return;
  set({ held: undefined });
  keep();
}

/** Lets go of the tool, and puts all of them where they were before it was picked up. */
export function putBack() {
  const { held } = get();
  if (held) set({ lists: held.before, held: undefined });
}

/** Moves the tool that is held to a place in one of the lists. */
export function moveHeld(to: ListName, index: number) {
  const { held, lists, section } = get();
  if (!held || !section) return;
  const { tool } = held;
  if (listOf(tool) === to && lists[to].indexOf(tool) === index) return;
  const without = {
    column: lists.column.filter((each) => each !== tool),
    flapOut: lists.flapOut.filter((each) => each !== tool),
  };
  const moved = { ...without, [to]: without[to].toSpliced(index, 0, tool) };
  // Under a heading, a tool can only go among those that belong there.
  moved.flapOut = sortedInGroups(moved.flapOut, defaultOf(section).groups);
  if (!isSameLists(moved, lists)) set({ lists: moved });
}

export const otherList = (name: ListName): ListName => (name === "column" ? "flapOut" : "column");

/** The place that an arrow key leads to from a tool, or nothing. */
export function placeByKey(tool: CommandId, key: string) {
  const { lists, held } = get();
  const from = listOf(tool);
  const index = lists[from].indexOf(tool);
  if (key === "ArrowUp" && index > 0) return { list: from, index: index - 1 };
  if (key === "ArrowDown" && index < lists[from].length - 1)
    return { list: from, index: index + 1 };
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const list = otherList(from);
    // A tool that moves there makes the list one longer.
    const last = held ? lists[list].length : lists[list].length - 1;
    if (last >= 0) return { list, index: Math.min(index, last) };
  }
  return undefined;
}
