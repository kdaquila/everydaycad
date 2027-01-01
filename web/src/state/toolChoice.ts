import { create } from "zustand";

import type { CommandId } from "@/commands/commands";
import {
  sortedInGroups,
  TOOL_SECTIONS,
  type ToolLists,
  type ToolSection,
} from "@/commands/toolPlaces";

import { isObject, read, write } from "./kept";
import { say } from "./window";

/**
 * Which tools someone wants in sight, and which in a flap-out. It belongs to the person and the
 * computer, as how the panels are arranged does, and is the same for every document. The browser has
 * an entry for each section that was customized, by its id. All others follow `TOOL_SECTIONS`.
 */
export const TOOLS = "everydaycad.tools";

export const isSameLists = (one: ToolLists, other: ToolLists) =>
  one.column.join() === other.column.join() && one.flapOut.join() === other.flapOut.join();

/** The place a section has without anyone's choice. */
export const defaultOf = (id: string): ToolSection => TOOL_SECTIONS.find((each) => each.id === id)!;

/** Puts a tool that isn't in a list after the nearest one that comes before it by default. */
function addTool(list: CommandId[], usual: CommandId[], tool: CommandId) {
  const before = usual.slice(0, usual.indexOf(tool)).findLast((each) => list.includes(each));
  list.splice(before ? list.indexOf(before) + 1 : 0, 0, tool);
}

/**
 * What was chosen for a section, as far as it makes sense. Tools that are gone, or in another section
 * by now, are left out. Those that the choice doesn't know are new, and get their default place.
 */
export function listsFrom(
  kept: unknown,
  usual: ToolLists & Pick<ToolSection, "groups">,
): ToolLists {
  if (!isObject(kept) || !Array.isArray(kept.column) || !Array.isArray(kept.flapOut)) return usual;
  let left = [...usual.column, ...usual.flapOut];
  const take = (wanted: unknown) => {
    const found = left.filter((tool) => tool === wanted);
    left = left.filter((tool) => tool !== wanted);
    return found;
  };
  const column = kept.column.flatMap(take);
  const flapOut = kept.flapOut.flatMap(take);
  for (const tool of left) {
    if (usual.column.includes(tool)) addTool(column, usual.column, tool);
    else addTool(flapOut, usual.flapOut, tool);
  }
  return { column, flapOut: sortedInGroups(flapOut, usual.groups) };
}

const keptFrom = (anything: unknown) => (isObject(anything) ? { ...anything } : {});
const sectionsFrom = (kept: Record<string, unknown>): ToolSection[] =>
  TOOL_SECTIONS.map((usual) => ({ ...usual, ...listsFrom(kept[usual.id], usual) }));

interface ToolsState {
  /** As the browser has it, with what only another version understands. */
  kept: Record<string, unknown>;
  sections: ToolSection[];
}

const stateFrom = (anything: unknown): ToolsState => {
  const kept = keptFrom(anything);
  return { kept, sections: sectionsFrom(kept) };
};

export const useTools = create<ToolsState>(() => stateFrom(read(TOOLS)));
const { getState: get, setState: set } = useTools;

/** Whether the browser took it the last time. If not, only this page has it. */
let isKept = true;

/** Takes the tools as the browser has them. */
export function restoreTools() {
  isKept = true;
  set(stateFrom(read(TOOLS)));
}

// What was chosen in another window of the app shows up here too.
window.addEventListener("storage", ({ key }) => {
  if ((key === TOOLS || key === null) && isKept) set(stateFrom(read(TOOLS)));
});

/** Keeps where the tools of a section are. If that is the default, it follows that from now on. */
export function keepTools(id: string, { column, flapOut }: ToolLists) {
  const kept = isKept ? keptFrom(read(TOOLS)) : { ...get().kept };
  if (isSameLists({ column, flapOut }, defaultOf(id))) delete kept[id];
  else kept[id] = { column, flapOut };
  set(stateFrom(kept));
  isKept = write(TOOLS, kept);
  if (!isKept)
    say(
      "The browser didn't keep that. The tools go back to their old places when you close the page.",
    );
}
