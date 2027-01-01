import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { commandOf, commands, whyNotRun } from "@/commands/commands";
import type { EcadFile } from "@/format";
import { openForTest } from "@/state/openForTest";

import { select } from "./selection";
import { listedCommands, whyNotAs, whyNotWith } from "./works";

const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "scan", name: "Scan", material: "plain" },
        { id: "scan-2", name: "Scan 2" },
        { id: "plate", name: "Plate", material: "plain" },
      ],
      steps: [
        {
          id: "scan",
          name: "Scan",
          kind: "mesh",
          part: "scan",
          file: "s-0a1b2c3d.stl",
          unit: "mm",
        },
        { id: "scan-2", name: "Scan 2", kind: "insert", part: "scan-2", original: "scan" },
        { id: "p", name: "P", kind: "import", part: "plate", file: "p-0a1b2c3d.step", solid: "P" },
      ],
      joints: [],
    },
  ],
};

beforeEach(() => openForTest(file));
afterEach(() => select(null));

const whyNot = (id: Parameters<typeof commandOf>[0]) => whyNotRun(commandOf(id)) ?? "";
const part = (id: string) => ({ kind: "part", part: id, name: "" }) as const;

test("every command has one place in the table", () => {
  // If this fails, there is a new command. Say in works.json whether it works on a mesh, and why not.
  expect(listedCommands.toSorted()).toEqual(commands.map(({ id }) => id).toSorted());
});

test("with a mesh selected, what doesn't work on it says why", () => {
  for (const thing of [
    part("scan"),
    part("scan-2"),
    { kind: "spot", part: "scan", name: "1 2 3" } as const,
    { kind: "step", part: "scan", name: "scan" } as const,
  ]) {
    select(thing);
    expect(whyNot("fillet")).toMatch(/^"Scan.*" is a mesh\. It has no edges to round or bevel/);
    expect(whyNot("combine")).toContain("It can't be joined to another part");
    expect(whyNot("joint")).toContain("Put it in a rigid group");
    expect(whyNot("sketch")).toContain("Click beside it first");
    for (const id of ["materials", "section", "movePart", "export", "zoomToSelection"] as const)
      expect(whyNot(id)).not.toContain("is a mesh");
  }
  select(part("plate"));
  expect(whyNot("combine")).not.toContain("is a mesh");
  select(null);
  expect(whyNot("combine")).toContain("a mesh isn't one");
  expect(whyNot("sketch")).toBe("");
});

test("other places ask about one part, or about a kind of file", () => {
  expect(whyNotWith("scan-2", "shell")).toMatch(/^"Scan 2" is a mesh\. /);
  expect(whyNotWith("plate", "shell")).toBeUndefined();
  expect(whyNotWith("scan", "move")).toBeUndefined();
  const [scan, plate] = [{ id: "scan" }, { id: "plate" }];
  expect(whyNotAs([plate, scan], "step")).toContain("STEP only holds exact shapes");
  expect(whyNotAs([scan, plate, { id: "scan-2" }], "step")).toMatch(
    /^"Scan" and "Scan 2" are meshes\. STEP only/,
  );
  expect(whyNotAs([plate], "step")).toBeUndefined();
  expect(whyNotAs([scan], "stl")).toBeUndefined();
});
