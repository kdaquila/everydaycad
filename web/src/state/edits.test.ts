// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { EcadFile, Size, Variable } from "@/format";

import twoPlates from "../../../examples/two-plates.ecad.json";
import {
  changeVariable,
  duplicateDocument,
  inOrder,
  nameProblem,
  newFile,
  removeVariable,
  renameDocument,
  toSize,
} from "./edits";

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON loses the exact types.
const plates = twoPlates as unknown as EcadFile;

const withVariables = (...variables: Variable[]): EcadFile => ({ ...newFile("Test"), variables });

/** Renames the first variable to "side", and gives the formula in the second. */
function follow(name: string, formula: Size) {
  const file = withVariables({ name, value: 3 }, { name: "gap", value: formula });
  return changeVariable(file, file.variables[0]!, { name: "side" }).variables[1]?.value;
}

test.each([
  ["wall", "wall * 2 + wallpaper", "side * 2 + wallpaper"],
  ["wall", "max(wall, 2wall) - wall_2", "max(side, 2side) - wall_2"],
  // A file made elsewhere can have a variable named like a unit or a function.
  ["m", "3 m + 2.5m + m * 2", "3 m + 2.5m + side * 2"],
  ["e", "2e3 + e", "2e3 + side"],
  ["min", "min(1, 2)", "min(1, 2)"],
  ["pi", "pi * 2", "pi * 2"],
  ["e", "größe + e", "größe + side"],
])("renaming %s turns %j into %j", (name, before, after) => {
  expect(follow(name, before)).toBe(after);
});

test("every size in the file follows a renamed variable, and the rest is shared", () => {
  const renamed = changeVariable(plates, plates.variables[0]!, { name: "long" });
  const [before, after] = [plates.documents[0]!, renamed.documents[0]!];

  expect(JSON.stringify(renamed)).toBe(
    JSON.stringify(plates)
      .replace('"name":"length"', '"name":"long"')
      .replace('"value":"length"', '"value":"long"')
      .replaceAll("length - ", "long - "),
  );
  expect(after.steps[1]).toBe(before.steps[1]);
  expect(after.parts).toBe(before.parts);
});

test("renaming one of two variables with the same name leaves formulas to the other", () => {
  const file = withVariables(
    { name: "wall", value: 1 },
    { name: "wall", value: 2 },
    { name: "gap", value: "wall" },
  );

  const { variables } = changeVariable(file, file.variables[1]!, { name: "side" });

  expect(variables.map(({ name, value }) => `${name} = ${value}`)).toEqual([
    "wall = 1",
    "side = 2",
    "gap = wall",
  ]);
});

test("a copied document has ids of its own, and only refers to itself", () => {
  const { documents } = duplicateDocument(plates, "two-plates");
  const [original, copy] = [documents[0]!, documents[1]!];

  expect(original).toBe(plates.documents[0]);
  expect(copy.id).toBe("two-plates-copy");
  expect(copy.parts.map((part) => part.id)).toEqual(["base-2", "arm-2"]);
  expect(copy.steps.map((step) => step.id)).toContain("base-hole-outline-2");
  expect(copy.steps[2]).toMatchObject({ id: "arm-outline-2", part: "arm-2", on: "base-2/top" });
  expect(copy.steps[3]).toMatchObject({ id: "arm-2", part: "arm-2", sketch: "arm-outline-2" });
  expect(copy.joints[0]).toMatchObject({ id: "pin-2", parts: ["base-2", "arm-2"] });
  const { id: _id, parts: _parts, ...rest } = original.joints[0]!;
  expect(copy.joints[0]).toMatchObject(rest);
});

test("both steps in a face's full name are followed", () => {
  const file = duplicateDocument(
    {
      ...plates,
      documents: plates.documents.map((document) => ({
        ...document,
        steps: document.steps.map((step) =>
          step.id === "arm-outline" ? { ...step, on: "base/top[near base-hole/o1]" } : step,
        ),
      })),
    },
    "two-plates",
  );

  expect(file.documents[1]?.steps[2]).toMatchObject({ on: "base-2/top[near base-hole-2/o1]" });
});

test("a change that changes nothing gives the same file", () => {
  expect(renameDocument(plates, "two-plates", "Two plates")).toBe(plates);
  expect(duplicateDocument(plates, "missing")).toBe(plates);
});

test("an empty description isn't kept", () => {
  const file = withVariables({ name: "wall", value: 3, description: "Thin" });

  expect(changeVariable(file, file.variables[0]!, { description: "" }).variables).toEqual([
    { name: "wall", value: 3 },
  ]);
});

test("a variable is still found after another program rewrote the file", () => {
  const file = withVariables({ name: "wall", value: 3 });
  const old = { name: "wall", value: 1 };

  expect(changeVariable(file, old, { description: "Thin" }).variables).toEqual([
    { name: "wall", value: 3, description: "Thin" },
  ]);
  expect(removeVariable(file, old).variables).toEqual([]);
});

test.each([
  [" 3 ", 3],
  ["-2.5", -2.5],
  ["3 mm", "3 mm"],
  ["wall / 2", "wall / 2"],
  ["0x10", "0x10"],
  ["1e999", "1e999"],
])("reads %j as %j", (typed, size) => {
  expect(toSize(typed)).toBe(size);
});

test("a variable needs a usable name of its own", () => {
  const variables = [{ name: "wall", value: 3 }];

  expect(nameProblem(variables, "wall")).toBe("There's already a variable called wall.");
  expect(nameProblem(variables, "wall", variables[0])).toBeUndefined();
  expect(nameProblem(variables, "2wall")).toContain("don't start with a digit");
  expect(nameProblem(variables, " ")).toBe("Type a name.");
});

test.each(["mm", "deg", "sqrt", "pi"])("formulas already use the name %s", (name) => {
  expect(nameProblem([], name)).toBe("Formulas already use this name. Pick another.");
});

test("the sides of an axis that one line has go in order as in the engine", () => {
  // The same as in test_apart_names.py.
  expect(inOrder("f/corner(a/l3+a/l1(start)+a/l2(start)+a/l1(end))", ["s", "a", "f"])).toBe(
    "f/corner(a/l1(end)+a/l1(start)+a/l2(start)+a/l3)",
  );
});
