import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import { startDeleting } from "@/deleting/mode";
import { useDeleting } from "@/deleting/state";
import { startDuplicating } from "@/duplicating/mode";
import { useDuplicate } from "@/duplicating/state";
import { chooseSketch, startExtrude } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import { partsFor as exported } from "@/export/mode";
import type { Combine, EcadFile, Step } from "@/format";
import { isGroundOn, whyNotGround } from "@/grouping/ground";
import { editRigidGroup, closeRigidGroup, togglePart } from "@/grouping/mode";
import { useGrouping } from "@/grouping/state";
import { editJoint } from "@/joint/mode";
import { useJoint } from "@/joint/state";
import { describe as say, describeEdge } from "@/model/names";
import { savedPlaces, shownParts } from "@/model/open";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { usedUp } from "@/state/combining";
import { addInsert, changeIds } from "@/state/edits";
import { currentDocument, openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { editCombine, pickPart } from "./mode";
import { isCombining, useCombine } from "./state";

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
  version: 2,
  variables: [],
  documents: [
    {
      id: "bench",
      name: "Bench",
      parts: [
        { id: "base", name: "Base", material: "wood", place: { moved: [0, 0, 5] } },
        { id: "peg", name: "Peg", material: "steel", place: { moved: [1, 2, 5] } },
        { id: "pin", name: "Pin", material: "wood" },
        { id: "empty", name: "Nothing yet" },
      ],
      steps: [made("base"), made("peg"), made("pin")],
      joints: [
        {
          id: "hinge",
          name: "Hinge",
          kind: "revolute",
          parts: ["base", "peg"],
          at: [0, 0, 0],
          direction: [0, 0, 1],
        },
      ],
      rigid_groups: [
        { id: "pair", name: "Pair", parts: ["peg", "pin"] },
        { id: "all", name: "All", parts: ["base", "peg", "pin"] },
      ],
    },
  ],
};
const joined: Combine = {
  id: "combine-1",
  name: "Combine 1",
  kind: "combine",
  part: "base",
  operation: "join",
  others: [{ part: "peg", place: { moved: [1, 2, 0] } }],
};
const withStep = (step: Combine, from = file): EcadFile => ({
  ...from,
  documents: from.documents.map((each) => ({ ...each, steps: [...each.steps, step] })),
});

let problems: Problem[];
const build = ({ documents: [home] }: EcadFile): Solids => ({
  name: "test.ecad.json",
  revision: "1",
  parts: home!.parts.flatMap(({ id }) =>
    id === "empty" || usedUp(home!).has(id) ? [] : [solidForTest(id)],
  ),
  sketches: [],
  problems,
});

function open(now: EcadFile) {
  act(() => {
    openForTest(now);
    useServer.setState({ solids: build(now), connection: "connected" });
  });
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  problems = [];
  useCombine.setState(useCombine.getInitialState(), true);
  useDeleting.setState(useDeleting.getInitialState(), true);
  useDuplicate.setState(useDuplicate.getInitialState(), true);
  useGrouping.setState(useGrouping.getInitialState(), true);
  useJoint.setState(useJoint.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useWindow.setState(startingWindow(1366));
  useSelection.setState({ selected: [] });
  useServer.setState({ showPreview: async (now) => build(now) });
  openForTest(file);
  useServer.setState({ solids: build(file), connection: "connected" });
  render(<App />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const start = () => act(async () => runCommand(commandOf("combine")));
const pick = (...ids: string[]) => act(async () => ids.forEach(pickPart));
const press = (name: string | RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const tick = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("checkbox", { name })));
const key = (name: string) => act(async () => void fireEvent.keyDown(document.body, { key: name }));
const panel = (name = "Combine") => screen.queryByRole("form", { name });
const last = () => currentDocument()?.steps.at(-1);
const notice = () => useWindow.getState().notice;
const saved = () => vi.waitFor(() => expect(useCombine.getState().draft?.isTouched).toBe(false));
/** Until the engine has said what comes of it. */
const ready = () =>
  vi.waitFor(() =>
    expect(screen.getByRole("button", { name: "OK" }).ariaDisabled).not.toBe("true"),
  );

test("parts are joined where they are now, in one step to undo", async () => {
  await start();
  expect(panel()).not.toBeNull();
  expect(screen.getByRole("button", { name: "OK" }).ariaDisabled).toBe("true");
  await pick("base", "peg");
  await ready();
  // It is in the view before it is in the file.
  expect(shownParts().map(({ solid }) => solid.id)).toEqual(["base", "pin"]);
  expect(openFile()).toEqual(file);
  await press("OK");
  expect(panel()).toBeNull();
  expect(last()).toEqual(joined);
  expect(useSelection.getState().selected).toEqual([
    { kind: "step", part: "base", name: "combine-1" },
  ]);
  act(() => void undo());
  expect(openFile()).toEqual(file);
});

test("it says what becomes of what is about the parts that are used up", async () => {
  await start();
  await pick("base", "peg");
  const says = within(await screen.findByRole("region", { name: "What happens to them" }));
  expect(says.getByText(/Peg is no part of its own after this/)).not.toBeNull();
  for (const name of ["Hinge", "Pair"]) expect(says.getByText(name)).not.toBeNull();
  expect(says.getByText("All goes on with the other parts.")).not.toBeNull();
  expect(says.getByText("Peg gets the material of Base.")).not.toBeNull();
  await tick("Keep the used parts too");
  expect(screen.queryByRole("region", { name: "What happens to them" })).toBeNull();
  await ready();
  await press("OK");
  expect(last()).toEqual({ ...joined, keep: true });
});

test("the part that stays can change places with one that is used", async () => {
  act(() => select({ kind: "part", part: "base", name: "" }));
  await start();
  await pick("peg", "pin");
  await act(
    async () =>
      void fireEvent.change(screen.getByRole("combobox", { name: "Stays" }), {
        target: { value: "peg" },
      }),
  );
  await press("Cut");
  await press("Leave out Pin");
  await ready();
  await press("OK");
  expect(last()).toMatchObject({
    part: "peg",
    operation: "cut",
    others: [{ part: "base", place: { moved: [-1, -2, 0] } }],
  });
});

test("a refusal is said, and nothing can be kept until that is solved", async () => {
  problems = [
    {
      where: "documents/bench/steps/combine-1/others/item 1/part",
      message: "They share nothing.",
      choices: [],
    },
  ];
  await start();
  await pick("base", "peg");
  expect(await screen.findAllByText("They share nothing.")).not.toHaveLength(0);
  await press("OK");
  expect(notice()).toBe("They share nothing.");
  expect(isCombining()).toBe(true);
  await key("Escape");
  expect(isCombining()).toBe(false);
  expect(openFile()).toEqual(file);
});

test("a part can't get its own copy, but the copy can get the part", async () => {
  open(addInsert(file, "bench", { original: "base" }));
  await start();
  await pick("base", "base-2");
  const why =
    '"Base 2" can\'t be a copy of "Base", as neither could be built first: "Base" needs "Base 2" ' +
    'for "Combine 1".';
  expect(await screen.findAllByText(why)).not.toHaveLength(0);
  await press("OK");
  expect(notice()).toBe(why);
  await press("Cancel");
  await start();
  await pick("base-2", "base");
  await ready();
  await press("OK");
  expect(last()).toMatchObject({ part: "base-2", others: [{ part: "base" }] });
});

test("a part that can't be used says why", async () => {
  await start();
  await pick("empty");
  expect(notice()).toMatch(/Nothing makes Nothing yet/);
  await press("Cancel");
  open(withStep(joined));
  await start();
  await pick("peg");
  expect(notice()).toBe("Peg is used by Combine 1 already.");
  // A click in the list is one on the part.
  act(() => select({ kind: "part", part: "pin", name: "" }));
  expect(useCombine.getState().draft).toMatchObject({ part: "pin", others: [] });
});

test("changing it keeps where the parts were, until someone asks for where they are", async () => {
  const others: Combine["others"] = [{ part: "peg", place: { moved: [9, 0, 0] } }];
  const kept = { ...joined, keep: true, others };
  open(withStep(kept));
  act(() => editCombine("combine-1"));
  expect(panel("Combine 1")).not.toBeNull();
  await press("Intersect");
  await saved();
  await press("Close");
  expect(last()).toEqual({ ...kept, operation: "intersect" });
  open(withStep(kept));
  act(() => editCombine("combine-1"));
  await press("Use it where it is now");
  await saved();
  await press("Close");
  expect(last()).toEqual({ ...joined, keep: true });
});

test("while it isn't known where the parts are, OK waits, and then it is made", async () => {
  // Something else changed the file, and the engine isn't done with that.
  act(() => useServer.setState({ file: { ...file }, saved: false }));
  await start();
  await pick("base", "peg");
  await press("OK");
  expect(isCombining()).toBe(true);
  expect(last()?.kind).not.toBe("combine");
  await act(async () => useServer.setState({ solids: build(file), saved: true }));
  await vi.waitFor(() => expect(isCombining()).toBe(false));
  expect(last()).toEqual(joined);
});

test("a sketch of a part that is used up goes on with the whole", () => {
  const now = withStep(joined);
  now.documents[0]!.steps.push({
    id: "more",
    name: "More",
    kind: "sketch",
    part: "peg",
    on: "XY",
    points: [],
    shapes: [],
    constraints: [],
    dimensions: [],
  });
  open(now);
  act(() => startExtrude());
  act(() => chooseSketch("more"));
  expect(useExtrude.getState().draft).toMatchObject({ operation: "add", part: "base" });
  act(() => useExtrude.setState({ draft: undefined }));
});

test("nothing is changed by only looking at it", async () => {
  const now = withStep(joined);
  open(now);
  act(() => editCombine("combine-1"));
  await key("Enter");
  expect(isCombining()).toBe(false);
  expect(openFile()).toBe(now);
});

test("a part that isn't used any more is back where it is on the whole", async () => {
  const moved = structuredClone(withStep(joined));
  moved.documents[0]!.parts[0]!.place = { moved: [0, 0, 50] };
  open(moved);
  expect(savedPlaces()("peg")).toEqual({ moved: [1, 2, 50] });
  act(() => startDeleting([{ kind: "step", part: "base", name: "combine-1" }]));
  await vi.waitFor(() => expect(useDeleting.getState().deletion).toBeUndefined());
  expect(currentDocument()?.steps).toHaveLength(3);
  expect(currentDocument()?.parts[1]?.place).toEqual({ moved: [1, 2, 50] });
  expect(notice()).toMatch(/Peg is a part of its own again/);
});

test("taking out the part that stays says which parts come back", async () => {
  open(withStep(joined));
  act(() => startDeleting([{ kind: "part", part: "base", name: "" }]));
  const back = await screen.findByRole("region", { name: "Parts of their own again" });
  expect(within(back).getByText("Peg")).not.toBeNull();
});

test("a part that is used up is only a piece of another one for the other tools", async () => {
  open(withStep(joined));
  const row = screen.getByRole("button", { name: /^Peg/ });
  expect(row.textContent).toContain("Used by Combine 1");
  expect(screen.getByRole("button", { name: /^Hinge/ }).textContent).toContain("Off · ");
  expect(screen.getByRole("button", { name: /^Pair/ }).textContent).toContain("Off · ");
  expect(screen.getByRole("button", { name: /^All/ }).textContent).not.toContain("Off");
  act(() => editJoint("hinge"));
  expect(notice()).toMatch(/Hinge is off, as Combine 1 used up a part of it/);
  expect(useJoint.getState().draft).toBeUndefined();

  const peg = { kind: "part", part: "peg", name: "" } as const;
  act(() => select(peg));
  expect(whyNotGround()).toMatch(/Peg is used by Combine 1/);
  expect(isGroundOn()).toBe(false);
  act(() => startDuplicating());
  expect(useDuplicate.getState().draft?.parts).toEqual([]);
  act(() => useDuplicate.setState({ draft: undefined }));
  const all = exported(currentDocument(), [], { isOnlySelected: false });
  expect(all.parts.map(({ id }) => id)).toEqual(["base", "pin"]);
  expect(all.empty.map(({ id }) => id)).toEqual(["empty"]);

  // It comes back into a group that is changed meanwhile.
  act(() => editRigidGroup("all"));
  act(() => togglePart("empty"));
  act(() => closeRigidGroup());
  expect(currentDocument()?.rigid_groups?.[1]?.parts).toEqual(["base", "pin", "empty", "peg"]);
});

test("faces of a kept part are called by what they are there", () => {
  const document = withStep({ ...joined, keep: true }).documents[0];
  const thing = { kind: "face", part: "base", name: "combine-1/from(peg-plate/top)" } as const;
  expect(say(thing, document)).toBe("Top of peg plate");
  const edge = "combine-1/from(peg-plate/l1) & combine-1/from(peg-plate/top)";
  expect(describeEdge(edge, document)).toBe("Top of peg plate");
});

test("it keeps up with new ids and with an undo", async () => {
  await start();
  await pick("base", "peg");
  const where = ["documents", "bench", "parts", "peg"];
  act(() => {
    const ids = [{ where, id: "peg-2" }];
    useServer.setState({ file: changeIds(file, ids), newIds: ids });
  });
  expect(useCombine.getState().draft?.others).toEqual([{ part: "peg-2" }]);
  await press("Cancel");
  open(withStep(joined));
  act(() => editCombine("combine-1"));
  act(() => useServer.setState({ file }));
  expect(isCombining()).toBe(false);
});

test("it is found by what it does", () => {
  for (const typed of ["combine", "join", "subtract"])
    expect(searchCommands(typed).map(({ id }) => id)).toContain("combine");
});
