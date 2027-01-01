import { beforeEach, expect, test } from "vite-plus/test";

import { startOnPlane } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { drawingTools } from "@/sketch/tools";
import { openFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";

import { commandOf, commands, runCommand } from "./commands";
import { searchCommands } from "./search";
import { keyOf } from "./shortcuts";
import { SHAPE_TOOLS } from "./toolPlaces";

beforeEach(() => {
  useSketch.setState(useSketch.getInitialState(), true);
  openForTest();
  useWindow.setState({ notice: "" });
});

const found = (typed: string) => searchCommands(typed).map((command) => command.name);
const names = () => openFile()?.documents.map((document) => document.name);

test("the joint tool is found by what it took the place of", () => {
  for (const typed of ["Align", "Relationship"]) expect(found(typed)[0]).toBe("Joint");
  expect(found("Center")).toContain("Joint");
});

test("every way to draw a shape is found by its own name", () => {
  for (const id of SHAPE_TOOLS.flatMap(({ tools }) => tools))
    expect(found(commandOf(id).name)[0]).toBe(commandOf(id).name);
});

test("a command that can't be used right now says why instead of running", () => {
  runCommand(commandOf("undo"));

  expect(useWindow.getState().notice).toBe("There's nothing to undo.");
});

test("everything that draws in a sketch needs an open one", () => {
  // Outside a sketch, Mirror is for parts and features.
  const drawing = commands.filter(({ id }) => drawingTools.has(id) && id !== "mirror");
  const drawn = drawing.map(({ name }) => name);
  expect(drawn).toEqual(expect.arrayContaining(["Pen", "Rectangle", "Circle", "Arc", "Slot"]));

  for (const command of drawing) expect(command.whyNot?.()).toMatch(/^Open a sketch first\./);
  runCommand(commandOf("sketch"));
  startOnPlane("XY");
  for (const command of drawing) expect(command.whyNot?.()).toBeUndefined();
});

test("undo and redo are only available when there is something to undo or redo", () => {
  const [undo, redo] = [commandOf("undo"), commandOf("redo")];
  expect(undo.whyNot?.()).toBe("There's nothing to undo.");

  runCommand(commandOf("newDocument"));
  expect(undo.whyNot?.()).toBeUndefined();
  expect(redo.whyNot?.()).toBe("There's nothing to redo.");

  runCommand(undo);
  expect(names()).toEqual(["Document 1"]);
  runCommand(redo);
  expect(names()).toEqual(["Document 1", "Document 2"]);
});

test("the last document can't be deleted, and others can be brought back", () => {
  const remove = commandOf("deleteDocument");
  expect(remove.whyNot?.()).toBe("A file needs at least one document.");

  runCommand(commandOf("newDocument"));
  runCommand(remove);
  expect(names()).toEqual(["Document 1"]);
  expect(useWindow.getState().notice).toBe("Deleted Document 2. Ctrl+Z brings it back.");

  runCommand(commandOf("undo"));
  expect(names()).toEqual(["Document 1", "Document 2"]);
});

test("no two commands share an id or a shortcut", () => {
  const ids = commands.map((command) => command.id);
  const keys = commands.flatMap((command) => command.keys ?? []);

  expect(new Set(ids).size).toBe(ids.length);
  expect(new Set(keys).size).toBe(keys.length);
});

test("search puts the closest names first, and also finds words in the menu's name", () => {
  expect(found("re").slice(0, 2)).toEqual(["Rename file…", "Rename document"]);
  expect(found("VIEW top")).toEqual(["Top"]);
  expect(found("nonsense")).toEqual([]);
  expect(found("")).toHaveLength(commands.length - 1); // Without Take snapshot, as there is no graphics chip.;
});

test.each([
  [{ key: "Home", code: "Numpad7" }, "7"],
  [{ key: "7", code: "Digit7", ctrlKey: true }, "Ctrl+7"],
  [{ key: "Home", code: "Home" }, "Home"],
  [{ key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true }, "Ctrl+Shift+Z"],
  [{ key: "z", code: "KeyZ", metaKey: true }, "Ctrl+Z"],
  [{ key: "+", code: "Equal", shiftKey: true }, "+"],
  [{ key: ",", code: "NumpadDecimal" }, "."],
  [{ key: " ", code: "Space" }, "Space"],
])("reads %o as %s", (press, name) => {
  expect(keyOf(new KeyboardEvent("keydown", press))).toBe(name);
});

test("the File menu is about files, and the search still finds what is done to documents", () => {
  const inMenu = commands.filter(({ menu }) => menu === "File").map(({ name }) => name);
  expect(inMenu).toEqual([
    "New draft",
    "Open file…",
    "Open from another folder…",
    "Rename file…",
    "Copy file path",
    "Save",
    "Save as…",
    "Millimeters",
    "Inches",
    "Import…",
    "Export…",
  ]);
  expect(searchCommands("document").map(({ name }) => name)).toEqual(
    expect.arrayContaining([
      "New document",
      "Rename document",
      "Duplicate document",
      "Delete document",
    ]),
  );
});
