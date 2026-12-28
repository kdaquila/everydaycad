import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import { startDeleting } from "@/deleting/mode";
import { useDeleting } from "@/deleting/state";
import type { EcadFile, Step } from "@/format";
import { useLeaving } from "@/leaving/leaving";
import { showDocument } from "@/leaving/moves";
import { describe as say, describeEdge } from "@/model/names";
import { shownParts } from "@/model/open";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { whyNotFrom } from "@/state/copies";
import { addInsert } from "@/state/edits";
import { currentDocument, openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { solidForTest } from "@/model/solidForTest";

import { placesFor } from "./choices";
import { editInsert } from "./mode";
import { useInsert } from "./state";

const made = (id: string): Step => ({
  id: `${id}-plate`,
  name: `${id} plate`,
  kind: "extrude",
  part: id,
  sketch: `${id}-outline`,
  operation: "new",
  extent: { kind: "distance", distance: 5 },
});
const file: EcadFile = {
  version: 1,
  variables: [],
  documents: [
    { id: "machine", name: "Machine", parts: [], steps: [], joints: [] },
    {
      id: "bars",
      name: "Bars",
      parts: [
        { id: "bar", name: "Bar", material: "steel" },
        { id: "rod", name: "Rod" },
        { id: "empty", name: "Nothing yet" },
      ],
      steps: [made("bar"), made("rod")],
      joints: [],
    },
  ],
};
const twice = addInsert(addInsert(file, "machine", { original: "bar" }), "machine", {
  original: "bar",
});

/** What the engine finds wrong with a preview. */
let problems: Problem[];
const build = ({ documents }: EcadFile): Solids => ({
  name: "test.ecad.json",
  revision: "1",
  parts: documents.flatMap(({ parts }) =>
    parts.flatMap(({ id }) => (id === "empty" ? [] : [solidForTest(id)])),
  ),
  sketches: [],
  problems,
});

function open(now: EcadFile) {
  openForTest(now);
  useServer.setState({ solids: build(now), connection: "connected" });
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  problems = [];
  useInsert.setState(useInsert.getInitialState(), true);
  useDeleting.setState(useDeleting.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useWindow.setState(startingWindow(1366));
  select(null);
  useServer.setState({ showPreview: async (now) => build(now) });
  open(file);
  render(<App />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const start = () => act(async () => runCommand(commandOf("insertPart")));
const panel = (name = "Insert part") => screen.queryByRole("form", { name });
const pick = (name: string | RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole("radio", { name })));
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const type = (many: string) =>
  act(
    async () =>
      void fireEvent.change(screen.getByRole("textbox", { name: "How many" }), {
        target: { value: many },
      }),
  );
const key = (name: string) =>
  act(async () => onKeyDown(new KeyboardEvent("keydown", { key: name })));
const parts = () => currentDocument()?.parts ?? [];
const said = () => useWindow.getState().notice;

test("copies come in beside each other, selected, and in one step to undo", async () => {
  await start();
  expect(within(panel()!).getAllByRole("radio")).toHaveLength(2); // Not the empty one.
  expect(screen.getByRole("button", { name: "OK" }).ariaDisabled).toBe("true");
  await pick("Bar");
  await type("3");
  // They are in the view before they are in the file.
  await vi.waitFor(() =>
    expect(shownParts().map(({ solid }) => solid.id)).toEqual(["bar-2", "bar-3", "bar-4"]),
  );
  expect(shownParts()[1]).toMatchObject({ material: "steel", place: { moved: [20, 0, 0] } });
  expect(parts()).toEqual([]);
  await press("OK");
  expect(panel()).toBeNull();
  expect(parts()).toEqual([
    { id: "bar-2", name: "Bar" },
    { id: "bar-3", name: "Bar 2", place: { moved: [20, 0, 0] } },
    { id: "bar-4", name: "Bar 3", place: { moved: [40, 0, 0] } },
  ]);
  expect(currentDocument()?.steps[1]).toEqual({
    id: "bar-3",
    name: "Bar 2",
    kind: "insert",
    part: "bar-3",
    original: "bar",
  });
  expect(useSelection.getState().selected.map(({ part }) => part)).toEqual([
    "bar-2",
    "bar-3",
    "bar-4",
  ]);
  expect(said()).toBe("Inserted Bar, Bar 2 and Bar 3. Select one and press M to move it.");
  act(() => void undo());
  expect(openFile()).toEqual(file);
});

test("a row goes on past what is there", () => {
  const solid = solidForTest("bar");
  const there = placesFor(solid, [solid], 2);
  expect(there).toEqual([{ moved: [20, 0, 0] }, { moved: [40, 0, 0] }]);
  expect(placesFor(undefined, [solid], 2)).toEqual([undefined, undefined]);
});

test("a number that can't be is said, and nothing is inserted", async () => {
  await start();
  await pick("Rod");
  for (const many of ["0", "1.5", "", "51", "x"]) {
    await type(many);
    expect(panel()?.textContent).toContain("Type a whole number from 1 to 50.");
    await key("Enter");
    expect(parts()).toEqual([]);
  }
  await key("Escape");
  expect(panel()).toBeNull();
  expect(usePreview.getState().preview).toBeUndefined();
});

test("documents can't each have a part of the other", async () => {
  open(twice);
  act(() => showDocument({ id: "bars", name: "Bars" }));
  await start();
  expect(panel()).toBeNull();
  expect(said()).toContain('"Machine" already has a part from "Bars" in it.');
  expect(commandOf("insertPart").whyNot?.()).toContain("neither could be built first");
  open({ ...file, documents: [file.documents[0]!] });
  expect(commandOf("insertPart").whyNot?.()).toContain("no part in another document yet");
});

test("a circle by way of a third document is told as it is", () => {
  const empty = { id: "yard", name: "Yard", parts: [], steps: [], joints: [] };
  const three = addInsert({ ...twice, documents: [...twice.documents, empty] }, "yard", {
    original: "bar-2",
  });
  const [, bars, yard] = three.documents;
  expect(whyNotFrom(three, bars!, yard!)).toBe(
    '"Yard" has a part from "Machine", which can\'t be built without "Bars". So "Bars" can\'t ' +
      'have a part from "Yard", as neither could be built first.',
  );
});

test("one that can't be used is there, with the reason", async () => {
  const more = addInsert(file, "bars", { original: "bar" });
  const lid = { id: "lid", name: "Lid", parts: [], steps: [], joints: [] };
  const machine = {
    ...file.documents[0]!,
    parts: [{ id: "own", name: "Own" }],
    steps: [made("own")],
  };
  const third = addInsert({ ...more, documents: [machine, file.documents[1]!, lid] }, "lid", {
    original: "own",
  });
  open(third);
  await start();
  const group = screen.getByRole("group", { name: "Parts of Lid" });
  expect(within(group).getByRole<HTMLInputElement>("radio").disabled).toBe(true);
  expect(group.textContent).toContain('"Lid" already has a part from "Machine" in it.');
});

test("what the engine finds wrong keeps it from being inserted", async () => {
  await start();
  problems = [
    { where: "documents/machine/steps/rod-2/original", message: "It has no shape.", choices: [] },
  ];
  await pick("Rod");
  expect(panel()?.textContent).toContain("It has no shape.");
  await key("Enter");
  expect(parts()).toEqual([]);
});

test("a copy can become one of another part, also when its original is gone", async () => {
  open(twice);
  act(() => editInsert("bar-3"));
  expect(panel("Copy of")).not.toBeNull();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Bar" }).checked).toBe(true);
  await pick("Rod");
  await press("OK");
  expect(currentDocument()?.steps[1]).toMatchObject({ id: "bar-3", original: "rod" });
  expect(currentDocument()?.steps[0]).toMatchObject({ id: "bar-2", original: "bar" });
});

test("going to another document asks about what was picked", async () => {
  await start();
  await pick("Rod");
  act(() => showDocument({ id: "bars", name: "Bars" }));
  expect(useLeaving.getState().asking).toMatchObject({ what: "new copy" });
  await act(async () => useLeaving.setState({ asking: undefined }));
});

test("deleting an original names its copies, which go too or stay", async () => {
  open(twice);
  act(() => showDocument({ id: "bars", name: "Bars" }));
  const bar = [{ kind: "part" as const, part: "bar", name: "" }];
  await act(async () => startDeleting(bar));
  const copies = within(screen.getByRole("region", { name: "Copies in other documents" }));
  expect(copies.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([
    "Bar in Machine",
    "Bar 2 in Machine",
  ]);
  await press("OK");
  expect(openFile()?.documents.map((it) => it.parts.length)).toEqual([0, 2]);
  expect(said()).toContain("and 2 copies in other documents");
  act(() => void undo());
  expect(openFile()).toEqual(twice);
  await act(async () => startDeleting(bar));
  await pick(/^Keep the copies/);
  await press("OK");
  expect(openFile()?.documents.map((it) => it.parts.length)).toEqual([2, 2]);
});

test("deleting a document says that others have copies of its parts", async () => {
  open(twice);
  act(() => showDocument({ id: "bars", name: "Bars" }));
  act(() => runCommand(commandOf("deleteDocument")));
  expect(said()).toBe(
    "Deleted Bars. Parts in Machine were copies of its parts. Ctrl+Z brings it back.",
  );
});

test("a copy looks like its original until it has a look of its own", () => {
  open(twice);
  expect(shownParts().map(({ material }) => material)).toEqual(["steel", "steel"]);
  open({
    ...twice,
    documents: twice.documents.map((it) => ({
      ...it,
      parts: it.parts.map((part) => (part.id === "bar-3" ? { ...part, color: "#112233" } : part)),
    })),
  });
  expect(shownParts().map(({ color }) => color)).toEqual([undefined, "#112233"]);
  act(() => select({ kind: "part", part: "bar-2", name: "" }));
  act(() => runCommand(commandOf("material")));
  expect(screen.getByRole("button", { name: "As original" }).ariaPressed).toBe("true");
});

test("faces and edges of a copy have the words of the original", () => {
  open(twice);
  const [document] = twice.documents;
  expect(say({ kind: "face", part: "bar-3", name: "bar-3/bar-plate/top" }, document)).toBe(
    "Top of bar plate on Bar 2",
  );
  expect(describeEdge("bar-3/bar-plate/l1 & bar-3/bar-plate/top", document)).toBe(
    "Top of bar plate on Bar 2",
  );
  expect(describeEdge("bar-3/bar-plate/p1", document)).toBe("Corner of bar plate on Bar 2");
});
