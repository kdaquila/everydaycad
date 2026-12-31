import { beforeEach, expect, test, vi } from "vite-plus/test";

import { TOOL_SECTIONS, type ToolLists } from "@/commands/toolPlaces";

import { defaultOf, keepTools, listsFrom, restoreTools, TOOLS, useTools } from "./toolChoice";
import { useWindow } from "./window";

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  restoreTools();
});

const now = (id: string) => useTools.getState().sections.find((each) => each.id === id)!;
const usual: ToolLists = { column: ["pen", "rectangle"], flapOut: ["circle", "arc", "slot"] };

test("each section has an id of its own, and no tool is in the panel twice", () => {
  const tools = TOOL_SECTIONS.flatMap(({ column, flapOut }) => [...column, ...flapOut]);
  expect(new Set(tools).size).toBe(tools.length);
  expect(new Set(TOOL_SECTIONS.map(({ id }) => id)).size).toBe(TOOL_SECTIONS.length);
});

test("a choice is there again after a restart, and other sections follow the default", () => {
  const { flapOut } = defaultOf("reference");
  keepTools("reference", { column: ["ucs"], flapOut: flapOut.filter((tool) => tool !== "ucs") });
  restoreTools();

  expect(now("reference").column).toEqual(["ucs"]);
  expect(Object.keys(JSON.parse(localStorage.getItem(TOOLS)!))).toEqual(["reference"]);
  expect(now("sketch")).toEqual(defaultOf("sketch"));

  // Back at the default, nothing is kept, so a later version can change it.
  keepTools("reference", defaultOf("reference"));
  expect(localStorage.getItem(TOOLS)).toBe("{}");
});

test("a new tool goes after its neighbor by default, in the column or the flap-out", () => {
  const before = { column: ["slot", "pen"], flapOut: ["circle"] };
  expect(listsFrom(before, usual)).toEqual({
    column: ["slot", "pen", "rectangle"],
    flapOut: ["circle", "arc"],
  });
  // None of those before it are there any more.
  expect(listsFrom({ column: ["pen", "rectangle", "circle"], flapOut: ["slot"] }, usual)).toEqual({
    column: ["pen", "rectangle", "circle"],
    flapOut: ["arc", "slot"],
  });
});

test("what was kept before there were labels stays, with each tool in its own group", () => {
  const before = { column: ["slot", "pen"], flapOut: ["mirror", "arc", "rectangle", "circle"] };
  const { column, flapOut } = listsFrom(before, defaultOf("sketch"));
  expect(column).toEqual(["sketch", "slot", "pen"]);
  expect(flapOut.slice(0, 4)).toEqual([
    "midLine",
    "centerRectangle",
    "threeRectangle",
    "rectangle",
  ]);
  expect(flapOut.at(-1)).toBe("trace");
});

test("tools that are gone, from another section or there twice are left out", () => {
  const kept = {
    column: ["arc", "lathe", "extrude", "arc", 7],
    flapOut: ["arc", "pen", "rectangle", "circle", null, "slot"],
  };
  expect(listsFrom(kept, usual)).toEqual({
    column: ["arc"],
    flapOut: ["pen", "rectangle", "circle", "slot"],
  });
});

test("Construction, which was in the panel once, goes without a gap", () => {
  const { column, flapOut } = defaultOf("sketch");
  const kept = {
    column: ["sketch", "construction", ...column.slice(1)],
    flapOut,
  };
  localStorage.setItem(TOOLS, JSON.stringify({ sketch: kept }));
  restoreTools();
  expect(now("sketch")).toEqual(defaultOf("sketch"));
});

test("whatever is damaged falls back to the default", () => {
  for (const broken of [null, 5, "pen", [], {}, { column: ["pen"] }, { column: 1, flapOut: [] }])
    expect(listsFrom(broken, usual)).toEqual(usual);
  expect(listsFrom({ column: [], flapOut: [] }, usual)).toEqual(usual);

  for (const broken of ['{"sketch":', "[1]", '"x"', '{"sketch":[],"gone":3}']) {
    localStorage.setItem(TOOLS, broken);
    restoreTools();
    expect(useTools.getState().sections).toEqual(TOOL_SECTIONS);
  }
});

test("what only another version knows stays, until that section is changed", () => {
  // Such as the section for notes, which there was once.
  const kept = {
    notes: { column: ["note"], flapOut: [] },
    solid: { column: ["loom"], flapOut: [] },
  };
  localStorage.setItem(TOOLS, JSON.stringify(kept));
  restoreTools();
  expect(useTools.getState().sections).toEqual(TOOL_SECTIONS);
  const reference = { column: ["ucs"], flapOut: ["plane", "axis", "placePoint"] } as const;
  keepTools("reference", { column: [...reference.column], flapOut: [...reference.flapOut] });
  expect(JSON.parse(localStorage.getItem(TOOLS)!)).toEqual({ ...kept, reference });
});

test("a choice from another window of the app shows up", () => {
  const reference = { column: ["axis"], flapOut: ["plane", "placePoint", "ucs"] };
  localStorage.setItem(TOOLS, JSON.stringify({ reference }));
  window.dispatchEvent(new StorageEvent("storage", { key: TOOLS }));
  expect(now("reference")).toMatchObject(reference);
});

test("it says so if the browser doesn't keep it, and this page still has all of it", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  keepTools("assemble", {
    column: ["joint"],
    flapOut: ["insertPart", "movePart", "putBack", "rigidGroup", "ground", "duplicateWithJoints"],
  });
  keepTools("reference", { column: ["ucs"], flapOut: ["plane", "axis", "placePoint"] });
  expect(now("assemble").column).toEqual(["joint"]);
  expect(now("reference").column).toEqual(["ucs"]);
  expect(useWindow.getState().notice).toMatch(/^The browser didn't keep that\./);
});
