import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import type { EcadFile, Joint, Step, UcsPlace } from "@/format";
import { useLeaving } from "@/leaving/leaving";
import { showDocument } from "@/leaving/moves";
import { shownParts } from "@/model/open";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { JointSeat, Problem, SketchPlane } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import * as files from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { togglePart } from "./mode";
import { useDuplicate } from "./state";

const made = (id: string): Step => ({
  id: `${id}-plate`,
  name: `${id} plate`,
  kind: "extrude",
  part: id,
  sketch: `${id}-outline`,
  operation: "new",
  extent: { kind: "distance", distance: 5 },
});
const on = (face: string): UcsPlace => ({ at: { kind: "center", on: face }, z: face });
const hinge = (id: string, name: string, one: string, two: string): Joint => ({
  id,
  name,
  kind: "revolute",
  parts: [one, two],
  places: [on(`${one}-plate/l1`), on(two === "jack" ? "jack/bar-plate/l1" : `${two}-plate/l1`)],
  limits: { min: -10, max: 50 },
});
/** A hammer on a frame, and a jack on the hammer that is a copy of a bar. */
const file: EcadFile = {
  version: 1,
  variables: [{ name: "pitch", value: 24 }],
  documents: [
    {
      id: "action",
      name: "Action",
      parts: [
        { id: "frame", name: "Frame", grounded: true },
        { id: "hammer", name: "Hammer", material: "wood" },
        { id: "jack", name: "Jack" },
      ],
      steps: [
        made("frame"),
        made("hammer"),
        { id: "jack", name: "Jack", kind: "insert", part: "jack", original: "bar" },
      ],
      joints: [hinge("swing", "Swing", "frame", "hammer"), hinge("lift", "Lift", "hammer", "jack")],
      links: [
        { id: "tie", name: "Tie", joints: ["swing", "lift"], moves: ["turn", "turn"], ratio: 2 },
      ],
    },
    {
      id: "library",
      name: "Library",
      parts: [{ id: "bar", name: "Bar" }],
      steps: [made("bar")],
      joints: [],
    },
  ],
};

/** Both hinges turn around Y. */
const plane: SketchPlane = { at: [0, 0, 0], x: [0, 0, 1], y: [1, 0, 0] };
const seats: JointSeat[] = ["swing", "lift"].map((id) => ({ id, on: [plane, plane] }));
/** What the engine finds wrong with a preview. */
let problems: Problem[];
const build = ({ documents }: EcadFile): Solids => ({
  name: "test.ecad.json",
  revision: "1",
  parts: documents.flatMap(({ parts }) => parts.map(({ id }) => solidForTest(id))),
  sketches: [],
  joints: seats,
  problems,
});

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  problems = [];
  useDuplicate.setState(useDuplicate.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useWindow.setState(startingWindow(1366));
  select(null);
  useServer.setState({ showPreview: async (now) => build(now) });
  openForTest(file);
  useServer.setState({ solids: build(file) });
  render(<App />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const choose = (...parts: string[]) =>
  act(() =>
    useSelection.setState({
      selected: parts.map((part) => ({ kind: "part", part, name: "" })),
    }),
  );
const start = () => act(async () => runCommand(commandOf("duplicateWithJoints")));
const panel = () => screen.queryByRole("form", { name: "Duplicate with joints" });
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const key = (name: string) =>
  act(async () => onKeyDown(new KeyboardEvent("keydown", { key: name })));
const field = (axis: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name: new RegExp(`^Move ${axis}`) });
const type = (axis: string, value: string) =>
  act(async () => void fireEvent.change(field(axis), { target: { value } }));
const far = () => ["X", "Y", "Z"].map((axis) => field(axis).value);
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const action = () => files.openFile()!.documents[0]!;
const where = (list: string, id: string) => ["documents", "action", list, id];
const said = () => useWindow.getState().notice;

test("parts come with their joints beside the originals, in one step to undo", async () => {
  choose("jack", "hammer");
  await start();
  // The panel says what happens to each kind of part.
  const separate = within(screen.getByRole("region", { name: "Separate copies" }));
  expect(separate.getAllByRole("listitem").map((it) => it.textContent)).toEqual(["Hammer"]);
  const following = within(screen.getByRole("region", { name: "Copies that follow" }));
  expect(following.getAllByRole("listitem").map((it) => it.textContent)).toEqual([
    "Jack of Bar in Library",
  ]);
  expect(panel()?.textContent).toContain("1 joint and 1 motion link between them come along.");
  expect(box(/Swing to Frame/).checked).toBe(true);
  // Along the hinge, however much of the frame is there.
  expect(far()).toEqual(["0", "20", "0"]);
  await vi.waitFor(() => expect(shownParts()).toHaveLength(5));
  expect(files.openFile()).toEqual(file);
  await press("OK");
  expect(panel()).toBeNull();
  const { parts, steps, joints, links } = action();
  expect(parts.slice(3)).toEqual([
    { id: "hammer-2", name: "Hammer 2", material: "wood", place: { moved: [0, 20, 0] } },
    { id: "jack-2", name: "Jack 2", place: { moved: [0, 20, 0] } },
  ]);
  expect(steps.at(-1)).toMatchObject({ id: "jack-2", kind: "insert", original: "bar" });
  expect(joints[2]).toMatchObject({
    name: "Swing 2",
    parts: ["frame", "hammer-2"],
    places: [{ offset: [0, 0, 20] }, on("hammer-plate-2/l1")],
    limits: { min: -10, max: 50 },
  });
  expect(joints[3]).toMatchObject({ places: [{}, on("jack-2/bar-plate/l1")] });
  expect(links?.[1]).toMatchObject({ id: "tie-2", joints: ["swing-2", "lift-2"], ratio: 2 });
  expect(useSelection.getState().selected.map(({ part }) => part)).toEqual(["hammer-2", "jack-2"]);
  expect(said()).toBe("Added Hammer 2 and Jack 2.");
  act(() => void files.undo());
  expect(files.openFile()).toEqual(file);
});

test("parts are picked while it is open, and what is left out says so", async () => {
  await start();
  expect(panel()?.textContent).toContain("Select the parts to copy");
  await key("Enter");
  expect(said()).toBe("Select the parts to copy first.");
  await act(async () => togglePart("hammer"));
  // The jack hangs on the hammer, and would hang on two of them.
  expect(box(/Swing to Frame/).checked).toBe(true);
  expect(box(/Lift to Jack/).checked).toBe(false);
  expect(panel()?.textContent).toContain("Tie stays with the originals only");
  await act(async () => togglePart("nobody"));
  await act(async () => togglePart("jack"));
  expect(useDuplicate.getState().draft?.parts).toEqual(["hammer", "jack"]);
  await act(async () => togglePart("hammer"));
  expect(useDuplicate.getState().draft?.parts).toEqual(["jack"]);
  await key("Escape");
  expect(panel()).toBeNull();
  expect(usePreview.getState().preview).toBeUndefined();
  expect(files.openFile()).toEqual(file);
});

test("without its joint to the frame, a copy goes beside everything", async () => {
  choose("hammer");
  await start();
  expect(far()).toEqual(["0", "20", "0"]);
  act(() => void fireEvent.click(box(/Swing to Frame/)));
  expect(far()).toEqual(["20", "0", "0"]);
  await press("OK");
  expect(action().joints).toHaveLength(2);
  expect(action().parts[3]?.place).toEqual({ moved: [20, 0, 0] });
});

test("a rigid group gets a copy, or the copies go into it", async () => {
  const held: EcadFile = {
    ...file,
    documents: [
      {
        ...file.documents[0]!,
        rigid_groups: [{ id: "stand", name: "Stand", parts: ["frame", "hammer", "jack"] }],
      },
      file.documents[1]!,
    ],
  };
  openForTest(held);
  act(() => useServer.setState({ solids: build(held) }));
  choose("hammer", "jack");
  await start();
  // The group holds them to the frame, so they need no hinge to it.
  expect(box(/Stand to Frame/).checked).toBe(true);
  expect(box(/Swing to Frame/).checked).toBe(false);
  expect(panel()?.textContent).not.toContain("rigid group");
  await act(async () => void fireEvent.click(box(/Stand to Frame/)));
  expect(box(/Swing to Frame/).checked).toBe(true);
  expect(panel()?.textContent).toContain("1 joint, 1 motion link and 1 rigid group between them");
  await press("OK");
  expect(action().rigid_groups).toEqual([
    held.documents[0]!.rigid_groups![0],
    { id: "stand-2", name: "Stand 2", parts: ["hammer-2", "jack-2"] },
  ]);
  act(() => void files.undo());
  choose("hammer", "jack");
  await start();
  await press("OK");
  expect(action().rigid_groups).toEqual([
    { id: "stand", name: "Stand", parts: ["frame", "hammer", "jack", "hammer-2", "jack-2"] },
  ]);
  expect(action().parts.map(({ grounded }) => grounded)).toEqual([true, ...Array(4)]);
});

test("the distance can be a formula, of which the file keeps the number", async () => {
  useServer.setState({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this question is asked.
    askSketch: ((_: string, { formulas }: { formulas: string[] }) =>
      Promise.resolve({
        results: formulas.map((it) =>
          it === "pitch" ? { value: 24, length: 1 } : { problem: `There's no "${it}".` },
        ),
      })) as ReturnType<typeof useServer.getState>["askSketch"],
  });
  choose("hammer");
  await start();
  await type("Y", "pitches");
  expect(panel()?.textContent).toContain('There\'s no "pitches".');
  await key("Enter");
  expect(files.openFile()).toEqual(file);
  await type("Y", "pitch");
  await type("Z", "");
  await press("OK");
  expect(action().parts[3]?.place).toEqual({ moved: [0, 24, 0] });
});

test("a joint that can't be made there is off, with the reason", async () => {
  // It is a slanted line in plain numbers, which no place can say.
  const slanted: SketchPlane = { at: [0, 0, 0], x: [0, 0, 1], y: [0.6, 0.8, 0] };
  const [, lift] = file.documents[0]!.joints;
  const line: Joint = {
    id: "swing",
    name: "Swing",
    kind: "revolute",
    parts: ["frame", "hammer"],
    at: [0, 0, 0],
    direction: [0.8, -0.6, 0],
  };
  const leaning = {
    ...file,
    documents: [{ ...file.documents[0]!, joints: [line, lift!] }, file.documents[1]!],
  };
  openForTest(leaning);
  act(() =>
    useServer.setState({
      solids: { ...build(leaning), joints: [{ id: "swing", on: [slanted, slanted] }] },
    }),
  );
  choose("hammer");
  await start();
  expect(box(/Swing to Frame/).disabled).toBe(true);
  expect(panel()?.textContent).toContain("It turns around a slanted line");
  await press("OK");
  expect(action().joints).toHaveLength(2);
  expect(action().parts).toHaveLength(4);
});

test("a relationship comes along where it still holds, and is off with the reason elsewhere", async () => {
  const flat: Joint = {
    id: "flat",
    name: "Flat",
    kind: "align",
    parts: ["frame", "hammer"],
    sides: [{ on: "frame-plate/top" }, { on: "hammer-plate/bottom" }],
    reverse: true,
  };
  const side: Joint = {
    id: "side",
    name: "Side",
    kind: "align",
    parts: ["hammer", "jack"],
    sides: [{ on: "hammer-plate/l1" }, { on: "jack/bar-plate/l1" }],
  };
  const related: EcadFile = {
    ...file,
    documents: [
      { ...file.documents[0]!, joints: [flat, side], links: undefined },
      file.documents[1]!,
    ],
  };
  openForTest(related);
  const level: SketchPlane = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] };
  const held: JointSeat[] = [
    { id: "flat", on: [level, level], tie: { holds: "flush" } },
    { id: "side", on: [plane, plane], tie: { holds: "flush" } },
  ];
  act(() => useServer.setState({ solids: { ...build(related), joints: held } }));
  choose("hammer", "jack");
  await start();
  expect(panel()?.textContent).toContain("1 relationship between them comes along.");
  expect(box(/Flat to Frame/).checked).toBe(true);
  await type("Z", "30");
  expect(box(/Flat to Frame/).disabled).toBe(true);
  expect(panel()?.textContent).toContain("It would pull the copy back");
  await type("Z", "0");
  expect(box(/Flat to Frame/).checked).toBe(true);
  await press("OK");
  expect(action().joints.slice(2)).toEqual([
    {
      ...flat,
      id: "flat-2",
      name: "Flat 2",
      parts: ["frame", "hammer-2"],
      sides: [{ on: "frame-plate/top" }, { on: "hammer-plate-2/bottom" }],
    },
    {
      ...side,
      id: "side-2",
      name: "Side 2",
      parts: ["hammer-2", "jack-2"],
      sides: [{ on: "hammer-plate-2/l1" }, { on: "jack-2/bar-plate/l1" }],
    },
  ]);
});

test("problems that the copies would have are said, but not those of the originals", async () => {
  const known = { where: "documents/action/joints/lift", message: "It's lost.", choices: [] };
  problems = [known];
  act(() => useServer.setState({ solids: build(file) }));
  problems = [
    known,
    { ...known, where: "documents/action/joints/lift-2" },
    { ...known, where: "documents/action/links/tie-2", message: "It can't move." },
  ];
  choose("hammer", "jack");
  await start();
  await vi.waitFor(() => expect(panel()?.textContent).toContain("It can't move."));
  expect(panel()?.textContent).not.toContain("It's lost.");
});

test("it waits while the parts are being built", async () => {
  choose("hammer");
  await start();
  await act(async () => {
    useServer.setState({ isBuilding: true });
    files.setMaterial(["frame"], "brass");
  });
  expect(useBuilt.getState().file).not.toBe(files.openFile());
  await key("Enter");
  expect(said()).toContain("still being built");
  await act(async () => useServer.setState({ isBuilding: false, saved: true }));
  await key("Enter");
  expect(action().parts).toHaveLength(4);
  expect(action().parts[0]?.material).toBe("brass");
});

test("it follows new ids, and parts that go", async () => {
  choose("hammer", "jack");
  await start();
  await act(async () => void fireEvent.click(box(/Swing to Frame/)));
  // Someone else made another hammer and swing with the same ids first.
  const [document, library] = files.openFile()!.documents;
  const text = JSON.stringify(document)
    .replaceAll('"hammer"', '"hammer-2"')
    .replaceAll('"swing"', '"swing-2"');
  const renamed: EcadFile = { ...file, documents: [JSON.parse(text), library!] };
  await act(async () =>
    useServer.setState({
      file: renamed,
      solids: {
        ...build(renamed),
        joints: seats.map((it) => ({ ...it, id: it.id === "swing" ? "swing-2" : it.id })),
      },
      newIds: [
        { where: where("parts", "hammer"), id: "hammer-2" },
        { where: where("joints", "swing"), id: "swing-2" },
      ],
    }),
  );
  expect(useDuplicate.getState().draft).toMatchObject({
    parts: ["hammer-2", "jack"],
    outside: { "swing-2": false },
  });
  const without = {
    ...document!,
    parts: document!.parts.slice(0, 2),
    steps: document!.steps.slice(0, 2),
    joints: [],
    links: [],
  };
  await act(async () =>
    useServer.setState({ file: { ...file, documents: [without, library!] }, newIds: [] }),
  );
  expect(useDuplicate.getState().draft?.parts).toEqual([]);
});

test("going to another document asks about what was typed", async () => {
  choose("hammer");
  await start();
  await type("X", "5");
  act(() => showDocument({ id: "library", name: "Library" }));
  expect(useLeaving.getState().asking).toMatchObject({ what: "set of copies" });
  await act(async () => useLeaving.setState({ asking: undefined }));
});
