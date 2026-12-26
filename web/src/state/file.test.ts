import { beforeEach, expect, test } from "vite-plus/test";

import type { Variable } from "@/format";
import { useServer } from "@/server/store";

import { newFile } from "./edits";
import {
  addVariable,
  canRedo,
  canUndo,
  changeVariable,
  currentDocument,
  deleteDocument,
  duplicateDocument,
  fileNameProblem,
  newDocument,
  openAnother,
  openDocument,
  openFile,
  redo,
  renameDocument,
  rowKey,
  undo,
} from "./file";
import { openForTest } from "./openForTest";

beforeEach(() => openForTest());

const names = () => openFile()?.documents.map((document) => document.name);
const values = () => openFile()?.variables.map(({ name, value }) => `${name} = ${value}`);
const variable = (name: string) => {
  const found = openFile()?.variables.find((each) => each.name === name);
  if (!found) throw new Error(`There is no ${name}.`);
  return found;
};
const add = (name: string, value: Variable["value"]) => addVariable({ name, value });

/** What the page sees when another program saves the open file. */
const replaceFile = (...variables: Variable[]) =>
  useServer.setState({ file: { ...newFile("Document 1"), variables } });

test("a new or copied document is shown, and undo goes back to the one before", () => {
  newDocument();
  expect(currentDocument()?.name).toBe("Document 2");
  duplicateDocument("document-1");
  expect(currentDocument()?.name).toBe("Document 1 copy");
  expect(names()).toEqual(["Document 1", "Document 1 copy", "Document 2"]);

  undo();
  expect(currentDocument()?.name).toBe("Document 2");
});

test("deleting the document that is shown shows its neighbour", () => {
  newDocument();
  deleteDocument("document-2");
  expect(currentDocument()?.name).toBe("Document 1");

  deleteDocument("document-1");
  expect(names()).toEqual(["Document 1"]);
});

test("an empty or unchanged name isn't a change", () => {
  renameDocument("document-1", "  ");
  renameDocument("document-1", "Document 1 ");

  expect(canUndo()).toBe(false);
  expect(useServer.getState().saved).toBe(true);
});

test("undo and redo are saved like any other change", () => {
  add("wall", 3);
  useServer.setState({ saved: true });

  undo();
  expect(values()).toEqual([]);
  expect(useServer.getState().saved).toBe(false);
  redo();
  expect(values()).toEqual(["wall = 3"]);
});

test("every version that another program replaced can be brought back", () => {
  add("wall", 3);
  replaceFile({ name: "wall", value: 4 });
  replaceFile({ name: "wall", value: 5 });
  changeVariable(variable("wall"), { value: 6 });

  const seen = [];
  while (canUndo()) {
    undo();
    seen.push(values());
  }
  expect(seen).toEqual([["wall = 5"], ["wall = 4"], ["wall = 3"], []]);

  while (canRedo()) redo();
  expect(values()).toEqual(["wall = 6"]);
});

test("what was undone isn't lost when another program replaces the file", () => {
  add("wall", 3);
  undo();
  replaceFile({ name: "gap", value: 1 });

  undo();
  expect(values()).toEqual([]);
  undo();
  expect(values()).toEqual(["wall = 3"]);
});

test("the history is about one file, but goes on in a kept copy", () => {
  add("wall", 3);
  useServer.setState({ name: "test (kept copy).ecad.json" });
  expect(canUndo()).toBe(true);

  useServer.setState({ name: "other.ecad.json", file: newFile("Other") });
  expect(canUndo()).toBe(false);
  expect(currentDocument()?.name).toBe("Other");
});

test("redo goes back to the document where the change was", () => {
  newDocument();
  add("wall", 3);
  openDocument("document-1");
  undo();
  expect(currentDocument()?.name).toBe("Document 2");
  openDocument("document-1");

  redo();
  expect(currentDocument()?.name).toBe("Document 2");
});

test("only the oldest versions of other programs are dropped from a long history", () => {
  add("mine", 1);
  for (let value = 1; value <= 60; value++) replaceFile({ name: "wall", value });

  const seen = [];
  while (canUndo()) {
    undo();
    seen.push(values()?.[0]);
  }
  expect(seen).toHaveLength(52);
  expect(seen.slice(0, 1)).toEqual(["wall = 59"]);
  expect(seen.slice(-3)).toEqual(["wall = 10", "mine = 1", undefined]);
});

test("another document is shown when the current one is gone", () => {
  newDocument();
  replaceFile();

  expect(currentDocument()?.name).toBe("Document 1");
});

test("a row keeps its key when its variable changes, here or elsewhere, and when that is undone", () => {
  add("wall", 3);
  const key = rowKey(variable("wall"));

  changeVariable(variable("wall"), { name: "side" });
  expect(rowKey(variable("side"))).toBe(key);
  replaceFile({ name: "gap", value: 1 }, { name: "side", value: 9 });
  expect(rowKey(variable("side"))).toBe(key);
  expect(rowKey(variable("gap"))).not.toBe(key);

  undo();
  undo();
  expect(rowKey(variable("wall"))).toBe(key);
});

test("a new file needs a usable name of its own", () => {
  useServer.setState({ files: ["Plate.ecad.json"] });

  expect(fileNameProblem("plate")).toContain("already");
  expect(fileNameProblem("plate.ecad.json")).toContain("already");
  expect(fileNameProblem("test")).toContain("already"); // Open, though not in the folder.
  expect(fileNameProblem("a/b")).toContain("Leave out");
  expect(fileNameProblem("plate 2")).toBeUndefined();
});

test("a version that is only in the page is saved before going to another file", () => {
  const { open, change } = useServer.getState();
  const calls: string[] = [];
  useServer.setState({
    saved: false,
    notice: { kind: "removed" },
    change: () => calls.push("save"),
    open: (name) => calls.push(name),
  });

  openAnother("other.ecad.json");

  expect(calls).toEqual(["save", "other.ecad.json"]);
  useServer.setState({ open, change });
});
