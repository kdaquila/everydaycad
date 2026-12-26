import { beforeEach, expect, test } from "vite-plus/test";

import {
  addVariable,
  changeVariable,
  currentDocument,
  duplicateDocument,
  emptyFile,
  hasChanges,
  nameProblem,
  newDocument,
  renameDocument,
  rowKey,
  toSize,
  undo,
  useFile,
} from "./file";

const file = useFile.getState;

beforeEach(() => useFile.setState(emptyFile()));

test("a copy sits after its original and is opened", () => {
  duplicateDocument(file().currentId);

  expect(file().documents.map((document) => document.name)).toEqual([
    "Document 1",
    "Document 1 copy",
  ]);
  expect(currentDocument(file())?.name).toBe("Document 1 copy");
});

test("an empty or unchanged name isn't a change", () => {
  renameDocument(file().currentId, "  ");
  renameDocument(file().currentId, "Document 1 ");

  expect(hasChanges()).toBe(false);
});

test("ids come from names, as in the file format, and no two are the same", () => {
  newDocument();
  duplicateDocument("document-1");
  duplicateDocument("document-1");

  expect(file().documents.map((document) => document.id)).toEqual([
    "document-1",
    "document-1-copy-2",
    "document-1-copy",
    "document-2",
  ]);
});

const values = () => file().variables.map(({ name, value }) => `${name} = ${value}`);

test("formulas follow a renamed variable, and undo puts both back", () => {
  addVariable({ name: "wall", value: 3 });
  addVariable({ name: "gap", value: "wall * 2 + wallpaper" });

  changeVariable("wall", { name: "side" });
  expect(values()).toEqual(["side = 3", "gap = side * 2 + wallpaper"]);

  undo();
  expect(values()).toEqual(["wall = 3", "gap = wall * 2 + wallpaper"]);
});

test("renaming leaves units alone", () => {
  // A file made elsewhere can have a variable named like a unit.
  useFile.setState({
    variables: [
      { name: "m", value: 3 },
      { name: "gap", value: "3 m + 2.5m + m * 2" },
    ],
  });

  changeVariable("m", { name: "side" });

  expect(values()).toEqual(["side = 3", "gap = 3 m + 2.5m + side * 2"]);
});

const key = () => file().variables.map(rowKey)[0];

test("a row keeps its key when its variable changes, and when that is undone", () => {
  addVariable({ name: "wall", value: 3 });
  const before = key();

  changeVariable("wall", { name: "side" });
  expect(key()).toBe(before);
  undo();
  expect(key()).toBe(before);
});

test("an empty note isn't kept", () => {
  addVariable({ name: "wall", value: 3, note: "" });

  expect(file().variables).toEqual([{ name: "wall", value: 3 }]);
});

test.each([
  [" 3 ", 3],
  ["-2.5", -2.5],
  ["3 mm", "3 mm"],
  ["wall / 2", "wall / 2"],
])("reads %j as %j", (typed, size) => {
  expect(toSize(typed)).toBe(size);
});

test("a variable needs a usable name of its own", () => {
  addVariable({ name: "wall", value: 3 });

  expect(nameProblem("wall")).toBe("There's already a variable called wall.");
  expect(nameProblem("wall", "wall")).toBeUndefined();
  expect(nameProblem("2wall")).toContain("don't start with a digit");
  expect(nameProblem(" ")).toBe("Type a name.");
});

test.each(["mm", "deg", "sqrt", "pi"])("formulas already use the name %s", (name) => {
  expect(nameProblem(name)).toBe("Formulas already use this name. Pick another.");
});
