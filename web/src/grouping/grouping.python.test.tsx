import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Vector3 } from "three";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadDocument, EcadFile, Joint } from "@/format";
import { change, editJoint, finishJoint, heldTogether, startJoint, whyNotYet } from "@/joint/mode";
import { useJoint } from "@/joint/state";
import { select, useSelection } from "@/model/selection";
import { tryShift } from "@/move/joined";
import { boxForTest } from "@/section/solidsForTest";
import type { SketchPlane } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { stayingIn } from "@/state/bodies";
import { currentDocument, openFile, undo, useFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { editRigidGroup, escapeRigidGroup, togglePart } from "./mode";
import { useGrouping } from "./state";

/* Rigid groups and what stays still, with the real engine behind it. */

const PARTS = ["Base", "Shaft", "Gear", "Key"];
const PIN: SketchPlane = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] };
const pin: Joint = {
  id: "pin",
  name: "Pin",
  kind: "revolute",
  parts: ["base", "shaft"],
  places: [
    { at: { kind: "center", on: "base/s1" }, z: "base/s1" },
    { at: { kind: "center", on: "shaft/s1" }, z: "shaft/s1" },
  ],
};
const file: EcadFile = {
  version: 1,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: PARTS.map((name) => ({ id: name.toLowerCase(), name })),
      steps: PARTS.map((name) => ({
        id: name.toLowerCase(),
        name,
        kind: "import",
        part: name.toLowerCase(),
        file: "box.step",
        solid: name,
      })),
      joints: [pin],
    },
  ],
};
const build = (built: EcadFile): Solids => ({
  name: "test.ecad.json",
  revision: "1",
  parts: PARTS.map((name) => boxForTest(name.toLowerCase(), [0, 0, 0], [20, 20, 5])),
  sketches: [],
  problems: [],
  joints: built.documents[0]!.joints.map(({ id }) => ({ id, on: [PIN, PIN] })),
});
/** The page has built what is in the file by now. */
const built = () =>
  act(() => useServer.setState({ solids: build(openFile()!), saved: true, isBuilding: false }));

beforeAll(useEngine);
afterAll(stopEngine);
beforeEach(() => {
  useGrouping.setState(useGrouping.getInitialState(), true);
  useJoint.setState(useJoint.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  openForTest(file);
  useServer.setState({
    solids: build(file),
    showPreview: (asked) => Promise.resolve(build(asked)),
  });
  select(null);
  render(<App />);
  built();
});
afterEach(cleanup);

const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const pick = (...parts: string[]) =>
  act(() =>
    useSelection.setState({ selected: parts.map((part) => ({ kind: "part", part, name: "" })) }),
  );
const click = (name: string) =>
  act(() => void fireEvent.click(screen.getByRole("button", { name })));
const groups = () => currentDocument()!.rigid_groups ?? [];
const panel = () => within(screen.getByRole("form"));
const said = () => useWindow.getState().notice;
const text = () => panel().getByRole("status").textContent;
/** The parts with the mark for that in the list. */
const stays = () =>
  PARTS.filter((name) => within(screen.getByRole("region", { name })).queryByText(", stays still"));
function makeGroup(...parts: string[]) {
  pick(...parts);
  run("rigidGroup");
  click("OK");
  built();
}

test("a group is made of what is selected, changed and deleted, each as one step to undo", () => {
  makeGroup("gear", "shaft");
  expect(groups()).toEqual([
    { id: "rigid-group-1", name: "Rigid group 1", parts: ["shaft", "gear"] },
  ]);
  expect(useFile.getState().past).toHaveLength(1);
  const list = within(screen.getByRole("region", { name: "Rigid groups" }));
  expect(list.getByText("Shaft, Gear")).toBeDefined();
  expect(useSelection.getState().selected).toMatchObject([{ kind: "rigid_group" }]);

  act(() => editRigidGroup("rigid-group-1"));
  act(() => togglePart("key")); // As a click in the view does.
  click("Leave out Gear");
  expect(useGrouping.getState().draft?.parts).toEqual(["shaft", "key"]);
  act(() => void escapeRigidGroup()); // Esc keeps what was done.
  expect(groups()).toMatchObject([{ parts: ["shaft", "key"] }]);
  built();

  run("delete");
  expect(groups()).toEqual([]);
  act(() => void undo());
  act(() => void undo());
  expect(groups()).toMatchObject([{ parts: ["shaft", "gear"] }]);
  act(() => void undo());
  expect(openFile()).toEqual(file);
});

test("the panel says what is missing, and what the group means for the rest", () => {
  pick("shaft");
  run("rigidGroup");
  click("OK");
  expect(said()).toBe("Pick at least two parts.");
  act(() => togglePart("base"));
  expect(text()).toContain("Base is grounded, so all of them stay.");
  expect(text()).toContain("Pin can't move while they are together.");
  click("OK");
  built();
  pick("shaft", "gear");
  run("rigidGroup");
  expect(text()).toContain("Shaft is in Rigid group 1 too, so both hold together.");
  act(() => togglePart("gear"));
  act(() => togglePart("base"));
  click("OK");
  expect(said()).toBe("Rigid group 1 holds these together already.");
  act(() => void undo()); // The other group goes, but this one isn't in the file yet.
  expect(useGrouping.getState().draft?.parts).toEqual(["base", "shaft"]);
});

test("whatever moves one part takes the others along", async () => {
  makeGroup("shaft", "gear");
  makeGroup("gear", "key");
  const at = new Vector3(20, 10, 0);
  const reached = await tryShift({ part: "key", at, start: undefined }, { x: -10, y: 10 });
  if (typeof reached === "string") throw new Error(reached);
  const { base, shaft, gear, key } = reached.places;
  expect(base).toBeUndefined();
  expect(key?.turned?.angle).toBeGreaterThan(10);
  expect(shaft).toEqual(key);
  expect(gear).toEqual(key);
});

test("a joint between parts of one group isn't made, and it says why", () => {
  makeGroup("shaft", "gear");
  act(startJoint);
  const { draft } = useJoint.getState();
  const between = (one: string, two: string) =>
    heldTogether({ ...draft!, sides: [{ part: one }, { part: two }] });
  expect(between("shaft", "gear")).toContain("Rigid group 1 holds these parts together");
  expect(between("shaft", "key")).toBeUndefined();
});

test("a joint that a group already holds can still be changed", async () => {
  makeGroup("base", "shaft");
  act(() => editJoint("pin"));
  act(() => change({ leastTurn: "-20", mostTurn: "20" }));
  await act(async () => {
    for (let tries = 0; whyNotYet(useJoint.getState().draft!) && tries < 50; tries++)
      await settled();
  });
  act(finishJoint);
  expect(currentDocument()!.joints).toMatchObject([{ limits: { min: -20, max: 20 } }]);
});

const moved = (...at: [number, number, number]) => ({ moved: at });
const placeOf = (id: string) => currentDocument()!.parts.find((it) => it.id === id)?.place;

test.each([
  ["shaft", "gear"],
  ["base", "shaft", "gear"],
])("putting %s and %s back keeps their group as it is", async (...selected) => {
  const [home] = file.documents;
  const at = [moved(1, 0, 0), moved(5, 0, 0), moved(9, 0, 0), moved(9, 7, 0)];
  const parts = home!.parts.map((part, number) => ({ ...part, place: at[number] }));
  const rigid_groups = [{ id: "g", name: "G", parts: ["shaft", "gear", "key"] }];
  openForTest({ ...file, documents: [{ ...home!, parts, joints: [], rigid_groups }] });
  built();
  pick(...selected.filter(Boolean));
  run("putBack");
  await act(settled);
  expect(PARTS.slice(1).map((name) => placeOf(name.toLowerCase()))).toEqual([
    undefined,
    moved(4, 0, 0),
    moved(4, 7, 0),
  ]);
  expect(placeOf("base")).toEqual(selected.includes("base") ? undefined : moved(1, 0, 0));
});

test("a part is grounded in place of the first one, and let go again", () => {
  expect(stays()).toEqual(["Base"]);
  pick("shaft");
  run("ground");
  expect(said()).toBe("Shaft stays still now. Base can move.");
  expect(stays()).toEqual(["Shaft"]);
  // A part that is selected isn't a tool that is open.
  expect(screen.getByRole("button", { name: "More in Assemble" }).ariaDescription).toBeFalsy();
  built();
  makeGroup("shaft", "gear");
  expect(stays()).toEqual(["Shaft", "Gear"]);
  pick("shaft");
  run("ground");
  expect(said()).toBe("Base stays still now. Shaft and Gear can move.");
  built();
  pick("shaft", "gear");
  run("ground");
  pick("gear");
  built();
  run("ground");
  expect(said()).toBe("Gear still stays, as a rigid group holds it to something grounded.");
  built();
  pick("shaft");
  run("ground");
  built();
  pick("base");
  run("ground");
  expect(said()).toBe("Base can move now.");
  expect(stays()).toEqual([]);
  built();
  pick("base", "key");
  run("ground");
  built();
  run("ground");
  expect(said()).toBe("Base and Key can move now.");
  expect(stays()).toEqual([]);
});

test("a part that goes takes a group of two along, and it says so first", async () => {
  makeGroup("gear", "key");
  pick("key");
  run("delete");
  await act(settled);
  expect(panel().getByText("Rigid group 1")).toBeDefined();
  click("OK");
  expect(groups()).toEqual([]);
  expect(said()).toContain("1 rigid group");
});

test("the engine and the page agree on what stays", async () => {
  const [home] = file.documents;
  const each: Partial<EcadDocument>[] = [
    {},
    { rigid_groups: [{ id: "a", name: "A", parts: ["key", "gear"] }] },
    {
      parts: home!.parts.map((part) => (part.id === "key" ? { ...part, grounded: true } : part)),
      rigid_groups: [
        { id: "a", name: "A", parts: ["shaft", "gear"] },
        { id: "b", name: "B", parts: ["key", "gear"] },
      ],
    },
    { parts: home!.parts.map((part, at) => (at ? part : { ...part, grounded: false })) },
  ];
  const { askJoints } = useServer.getState();
  const replies = await Promise.all(
    each.map((more) =>
      askJoints("look_joints", {
        document: { ...home!, ...more, steps: [] },
        seats: [{ id: "pin", on: [PIN, PIN] }],
      }),
    ),
  );
  expect(replies.map((reply) => (typeof reply === "string" ? reply : reply.grounded))).toEqual(
    each.map((more) => [...stayingIn({ ...home!, ...more })]),
  );
});
