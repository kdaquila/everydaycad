import { beforeEach, expect, test } from "vite-plus/test";

import {
  addVariable,
  changeVariable,
  currentDocument,
  duplicateDocument,
  emptyFile,
  nameProblem,
  renameDocument,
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

  expect(file().past).toEqual([]);
});

test("formulas follow a renamed variable, and undo puts both back", () => {
  addVariable({ name: "wall", value: "3", note: "" });
  addVariable({ name: "gap", value: "wall * 2 + wallpaper", note: "" });
  const values = () => file().variables.map(({ name, value }) => `${name} = ${value}`);

  changeVariable(file().variables[0]?.id ?? "", { name: "side" });
  expect(values()).toEqual(["side = 3", "gap = side * 2 + wallpaper"]);

  undo();
  expect(values()).toEqual(["wall = 3", "gap = wall * 2 + wallpaper"]);
});

test("a variable needs a usable name of its own", () => {
  addVariable({ name: "wall", value: "3", note: "" });
  const id = file().variables[0]?.id;

  expect(nameProblem("wall")).toBe("There's already a variable called wall.");
  expect(nameProblem("wall", id)).toBeUndefined();
  expect(nameProblem("2wall")).toContain("don't start with a digit");
  expect(nameProblem(" ")).toBe("Type a name.");
});
