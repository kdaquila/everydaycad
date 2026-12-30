import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import { startDeleting } from "@/deleting/mode";
import { useDeleting } from "@/deleting/state";
import type { EcadDocument, EcadFile, Extrude, Step } from "@/format";
import { useLeaving } from "@/leaving/leaving";
import { showDocument } from "@/leaving/moves";
import { describe as say, describeEdge } from "@/model/names";
import { shownParts } from "@/model/open";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { openedUp } from "@/section/shown";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { addInsert, changeInsert } from "@/state/edits";
import { changeSketch, currentDocument, openFile, undo } from "@/state/file";
import { lookOf } from "@/state/materials";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { solidForTest } from "@/model/solidForTest";

import { placesFor } from "./choices";
import { editInsert } from "./mode";
import { useInsert } from "./state";

const made = (id: string): Extrude => ({
  id: `${id}-plate`,
  name: `${id} plate`,
  kind: "extrude",
  part: id,
  sketch: `${id}-outline`,
  operation: "new",
  extent: { kind: "distance", distance: 5 },
});
const file: EcadFile = {
  version: 2,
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
  expect(shownParts()[1]).toMatchObject({
    look: lookOf(null, "steel"),
    place: { moved: [20, 0, 0] },
  });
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

test("the parts of this document come first, and one of them can be copied too", async () => {
  open(twice);
  await start();
  const [here, there] = screen.getAllByRole("group").filter(({ ariaLabel }) => ariaLabel);
  expect(here?.ariaLabel).toBe("Parts of this document");
  expect(there?.ariaLabel).toBe("Parts of Bars");
  await pick("Bar 2");
  await press("OK");
  expect(currentDocument()?.steps.at(-1)).toMatchObject({ id: "bar-4", original: "bar-3" });
  expect(parts().map(({ name }) => name)).toEqual(["Bar", "Bar 2", "Bar 3"]);
});

test("documents can each have a part of the other", async () => {
  open(twice);
  act(() => showDocument({ id: "bars", name: "Bars" }));
  await start();
  await pick("Bar 2");
  await press("OK");
  expect(currentDocument()?.steps.at(-1)).toMatchObject({ kind: "insert", original: "bar-3" });
  open({ ...file, documents: [file.documents[0]!] });
  expect(commandOf("insertPart").whyNot?.()).toContain("no part to copy yet");
});

/** With a mast that starts on the first copy of the bar. */
const pinned = {
  ...twice,
  documents: twice.documents.map((document): EcadDocument => {
    if (document.id !== "machine") return document;
    const outline: Step = {
      id: "pin-outline",
      name: "Pin outline",
      kind: "sketch",
      part: "mast",
      on: "bar-2/bar-plate/top",
      points: [],
      shapes: [],
      constraints: [],
      dimensions: [],
    };
    const pin: Step = { ...made("mast"), id: "pin", name: "Pin", sketch: outline.id };
    return {
      ...document,
      parts: [...document.parts, { id: "mast", name: "Mast" }],
      steps: [...document.steps, outline, pin],
    };
  }),
};

test("a copy can't become one of a part that needs it, and says why", async () => {
  open(pinned);
  act(() => editInsert("bar-2"));
  const mast = screen.getByRole<HTMLInputElement>("radio", { name: "Mast" });
  expect(mast.disabled).toBe(true);
  expect(document.getElementById(mast.getAttribute("aria-describedby")!)?.textContent).toBe(
    '"Bar" can\'t be a copy of "Mast", as neither could be built first: "Mast" needs "Bar" for "Pin".',
  );
  // Not of itself either, but the other copy of the bar is fine.
  expect(screen.getAllByRole("radio", { name: "Bar" })).toHaveLength(1);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Bar 2" }).disabled).toBe(false);
});

test("a change that makes a part need its own copy is refused, but undo isn't", async () => {
  open(pinned);
  const circle = changeInsert(pinned, "bar-3", "mast");
  open(circle);
  await act(async () => changeSketch("pin-outline", (it) => ({ ...it, on: "bar-3/pin/top" })));
  expect(openFile()).toEqual(circle);
  expect(said()).toContain("neither could be built first");
  await act(async () => changeSketch("pin-outline", (it) => ({ ...it, on: "XY" })));
  expect(currentDocument()?.steps[2]).toMatchObject({ on: "XY" });
  act(() => void undo());
  expect(openFile()).toEqual(circle);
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
  const bars = within(screen.getByRole("group", { name: "Parts of Bars" }));
  expect(bars.getByRole<HTMLInputElement>("radio", { name: "Bar" }).checked).toBe(true);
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

test("copies in the same document go along with their original too", async () => {
  open(addInsert(twice, "machine", { original: "bar-2" }));
  const before = openFile();
  const bar = [{ kind: "part" as const, part: "bar-2", name: "" }];
  await act(async () => startDeleting(bar));
  const copies = within(screen.getByRole("region", { name: "Copies" }));
  expect(copies.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual(["Bar 3"]);
  expect([...useDeleting.getState().doomed]).toContain("bar-4");
  await press("OK");
  expect(parts().map(({ id }) => id)).toEqual(["bar-3"]);
  expect(said()).toBe("Deleted Bar, with 1 step, and 1 copy. Ctrl+Z brings them back.");
  act(() => void undo());
  expect(openFile()).toEqual(before);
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
  const [steel, wood] = [lookOf(null, "steel"), lookOf(null, "wood")];
  expect(shownParts().map(({ look }) => look)).toEqual([steel, steel]);
  open({
    ...twice,
    documents: twice.documents.map((it) => ({
      ...it,
      parts: it.parts.map((part) => (part.id === "bar-3" ? { ...part, material: "wood" } : part)),
    })),
  });
  expect(shownParts().map(({ look }) => look)).toEqual([steel, wood]);
  act(() => select({ kind: "part", part: "bar-2", name: "" }));
  act(() => runCommand(commandOf("material")));
  fireEvent.click(screen.getByRole("button", { name: "Material: Steel (as original)" }));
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

/** The parts in the view, which have to be the ones that a click can be on. */
function shownIds() {
  const ids = shownParts().map(({ solid }) => solid.id);
  const solids = useServer.getState().solids!.parts;
  const there = new Set(currentDocument()?.parts.map(({ id }) => id));
  expect(openedUp(solids).flatMap(({ id }) => (there.has(id) ? [id] : []))).toEqual(ids);
  return ids;
}
test("with a tool open, a copy that is clicked in the list takes the place of its original", async () => {
  open(addInsert(file, "bars", { original: "bar" }));
  act(() => showDocument(openFile()!.documents[1]!));
  const all = shownIds();
  expect(all).toContain("bar-2");
  await act(async () => runCommand(commandOf("fillet")));
  expect(shownIds()).toEqual(all.filter((id) => id !== "bar-2"));
  act(() => select({ kind: "part", part: "bar-2", name: "" }));
  expect(shownIds()).toEqual(all.filter((id) => id !== "bar"));
  await key("Escape");
  expect(shownIds()).toEqual(all);
  // What was selected before the tool opened counts too, but not after it is done.
  act(() => select({ kind: "part", part: "bar-2", name: "" }));
  await act(async () => runCommand(commandOf("fillet")));
  expect(shownIds()).toEqual(all.filter((id) => id !== "bar"));
  await key("Escape");
  await act(async () => runCommand(commandOf("fillet")));
  expect(shownIds()).toEqual(all.filter((id) => id !== "bar-2"));
});
