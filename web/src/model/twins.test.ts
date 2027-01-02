// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { EcadFile, Insert } from "@/format";

import { hiddenTwins } from "./twins";

const copy = (id: string, original: string): Insert => ({
  id,
  name: id,
  kind: "insert",
  part: id,
  original,
});
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "bench",
      name: "Bench",
      parts: ["arm", "lid", "arm-2", "arm-3", "arm-4"].map((id) => ({ id, name: id })),
      steps: [
        copy("arm-2", "arm"),
        copy("arm-3", "arm-2"),
        copy("arm-4", "arm"),
        {
          id: "soft",
          name: "Soft",
          kind: "fillet",
          part: "arm-4",
          groups: [{ edges: ["arm-4/arm/p1"], radius: 1 }],
        },
      ],
      joints: [],
    },
  ],
};
const [document] = file.documents;
const all = document!.parts.map(({ id }) => id);
const hidden = (work: string, shown = all) => [...hiddenTwins(file, document!, shown, work)];

test("copies are left out while they are inside their original, or the other way around", () => {
  // One with a step of its own looks different, so it stays until something is about another one.
  expect(hidden("")).toEqual(["arm-2", "arm-3"]);
  expect(hidden("part arm-2")).toEqual(["arm", "arm-3", "arm-4"]);
  expect(hidden("step soft")).toEqual(["arm", "arm-2", "arm-3"]);
  // So is the one that a new part is made from, such as along one of its edges.
  expect(hidden("from arm-2")).toEqual(["arm", "arm-3", "arm-4"]);
  expect(hidden("part lid")).toEqual(["arm-2", "arm-3"]);
  // One that is selected is shown, unless something else is being worked on.
  expect(hidden("picked arm-2")).toEqual(["arm", "arm-3", "arm-4"]);
  expect(hidden("part arm\npicked arm-2")).toEqual(["arm-2", "arm-3", "arm-4"]);
  // Without the original, the first copy stands for it.
  expect(hidden("", ["lid", "arm-2", "arm-3"])).toEqual(["arm-3"]);
});
