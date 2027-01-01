import { expect, test } from "vite-plus/test";

import type { EcadFile } from "@/format";
import { newFile } from "@/state/edits";
import { BUILT_IN } from "@/state/materials";

import { AT_FIRST, inOrder, sortAgain, sorted } from "./sorting";

const color = "#123456";
const file: EcadFile = {
  ...newFile("D"),
  materials: [
    { id: "a", name: "Yacht blue", base: "steel", color },
    { id: "b", name: "Apple", base: "oak", color },
  ],
};
const withParts = (...materials: string[]): EcadFile => ({
  ...file,
  documents: file.documents.map((document) => ({
    ...document,
    parts: materials.map((material, at) => ({ id: `p${at}`, name: `P${at}`, material })),
  })),
});

test("the most used come first, then your own, and then it goes by name", () => {
  const used = withParts("steel", "steel", "a");
  expect(sorted(used, AT_FIRST).slice(0, 4)).toEqual(["steel", "a", "b", "acrylic"]);
  const turned = sorted(used, sortAgain(AT_FIRST, "used"));
  expect(turned.slice(0, 2)).toEqual(["b", "acrylic"]);
  expect(turned.slice(-2)).toEqual(["a", "steel"]);
});

test("a click sorts by a column, and another one turns it round", () => {
  const byName = sortAgain(AT_FIRST, "material");
  const names = sorted(file, byName);
  expect(names.indexOf("b")).toBeLessThan(names.indexOf("brass"));
  expect(names.at(-1)).toBe("a");
  expect(sorted(file, sortAgain(byName, "material"))).toEqual(names.toReversed());
  const families = sorted(file, sortAgain(AT_FIRST, "family"));
  expect(families[0]).toBe("acrylic");
  expect(families).toHaveLength(BUILT_IN.length + 2);
});

test("those without a base are last, whichever way it is sorted", () => {
  const byBase = sortAgain(AT_FIRST, "base");
  expect(sorted(file, byBase).slice(0, 2)).toEqual(["b", "a"]);
  expect(sorted(file, sortAgain(byBase, "base")).slice(0, 2)).toEqual(["a", "b"]);
});

test("new ones are on top, and the others stay where they were", () => {
  const before = sorted(file, AT_FIRST);
  const more = [...file.materials!, ...["c", "d"].map((id) => ({ ...file.materials![0]!, id }))];
  expect(inOrder({ ...file, materials: more }, before)).toEqual(["d", "c", ...before]);
  expect(inOrder({ ...file, materials: [] }, before)).toEqual(before.slice(2));
});
