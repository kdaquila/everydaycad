import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { areasOf } from "@/area/areas";
import { commandOf, runCommand } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import type { EcadFile, Loft, Sketch, Step } from "@/format";
import { describe as nameOf } from "@/model/names";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { shownSketches } from "@/plane/pickBase";
import { cancelQuick, choosePath } from "@/quick/mode";
import type { AreaShape, MeetingLine, Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { changeIds } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import {
  addOutline,
  cancelLoft,
  chooseArea,
  choosePlace,
  choosePoint,
  editLoft,
  placeAfter,
} from "./mode";
import { alongAt, placeAlong, spotAt } from "./picking";
import { isLofting, useLoft } from "./state";

const sketch = (id: string, name: string): Sketch => ({
  id,
  name,
  kind: "sketch",
  on: "XY",
  points: [
    { id: "p1", at: [0, 0] },
    { id: "p2", at: [5, 0] },
  ],
  shapes: [
    { id: "o1", kind: "circle", center: "p1", radius: 5 },
    { id: "o2", kind: "circle", center: "p1", radius: 2 },
  ],
  constraints: [],
  dimensions: [],
});
const base: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [
        sketch("foot", "Foot"),
        sketch("belly", "Belly"),
        sketch("neck", "Neck"),
        {
          id: "plate",
          name: "Slab",
          kind: "extrude",
          part: "plate",
          operation: "new",
          sketch: "foot",
          extent: { kind: "distance", distance: 10 },
        },
      ],
      joints: [],
    },
  ],
};
const outline = (id: string, sketchId: string) => ({
  id,
  kind: "outline" as const,
  sketch: sketchId,
});
const vase: Loft = {
  id: "vase",
  name: "Vase",
  kind: "loft",
  part: "plate",
  operation: "add",
  sections: [outline("s1", "foot"), outline("s2", "belly"), outline("s3", "neck")],
  matches: [
    {
      id: "m1",
      places: [
        { section: "s1", item: "o1", along: 0 },
        { section: "s2", item: "o1", along: 0.25 },
      ],
    },
  ],
};
const withStep = (...steps: Step[]): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, ...steps] })),
});
const plane = {
  at: [0, 0, 0] as [number, number, number],
  x: [1, 0, 0] as [number, number, number],
  y: [0, 1, 0] as [number, number, number],
};
const area = (around: string[], isWhole = true): AreaShape => ({
  around,
  is_in_whole: isWhole,
  size: 1,
  outlines: [],
});

const solidsWith = (problems: Problem[] = [], more: Partial<Solids> = {}): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [solidForTest("plate")],
  sketches: ["foot", "belly", "neck"].map((id) => ({
    id,
    plane,
    outline: [],
    points: {},
    radii: {},
    outside: {},
    areas: [area(["o1"]), area(["o2"], id === "belly")],
  })),
  problems,
  ...more,
});

let looked: EcadFile[];
let answer: Solids | string | null;

const panel = (name = "Loft") => screen.queryByRole("form", { name });
const draft = () => useLoft.getState().draft!;
const order = () => draft().sections.map(({ id }) => id);
const steps = () => openFile()!.documents[0]!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const add = (...sketches: string[]) => act(() => sketches.forEach((each) => addOutline(each)));

function open(file: EcadFile, problems: Problem[] = []) {
  act(() => {
    openForTest(file);
    useServer.setState({ solids: solidsWith(problems) });
  });
}
const change = (file: EcadFile) => act(() => useServer.setState({ file }));

beforeEach(() => {
  useLoft.setState(useLoft.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useWindow.setState(startingWindow(1366));
  looked = [];
  answer = solidsWith();
  openForTest(base);
  useServer.setState({
    solids: solidsWith(),
    showPreview: (file) => {
      looked.push(file);
      return Promise.resolve(answer);
    },
  });
  render(<App />);
});
afterEach(cleanup);

test("it goes through the outlines in the order they are picked, and shows that first", async () => {
  run("loft");
  expect(button("OK")).toHaveProperty("ariaDisabled", "true");
  add("foot");
  expect(looked).toHaveLength(0);
  fireEvent.change(screen.getByRole("combobox", { name: "Add" }), { target: { value: "neck" } });
  await settle();
  expect(openFile()).toBe(base);
  expect(usePreview.getState().preview?.step).toBe("loft-1");

  click("New part");
  click("OK");
  expect(last()).toEqual({
    id: "loft-1",
    name: "Loft 1",
    kind: "loft",
    part: "part-1",
    operation: "new",
    sections: [outline("s1", "foot"), outline("s2", "neck")],
  });
  expect(isLofting()).toBe(false);
  expect(useSelection.getState().selected).toEqual([
    { kind: "step", part: "part-1", name: "loft-1" },
  ]);
  act(() => void undo());
  expect(openFile()).toEqual(base);
});

test("it is found by its name", () => {
  expect(searchCommands("loft")[0]).toMatchObject({ id: "loft", name: "Loft" });
});

test("a sketch that is selected is the first one", () => {
  act(() => select({ kind: "step", part: "", name: "belly" }));
  run("loft");
  expect(draft().sections).toEqual([outline("s1", "belly")]);
});

test("a click on an area adds it, changes which one it is, or takes it out", () => {
  run("loft");
  const [ring, inner] = areasOf("belly");
  act(() => chooseArea("belly", inner!));
  expect(draft().sections).toEqual([{ ...outline("s1", "belly"), areas: [{ around: ["o2"] }] }]);
  act(() => chooseArea("belly", ring!));
  expect(draft().sections).toEqual([{ ...outline("s1", "belly"), areas: [{ around: ["o1"] }] }]);
  act(() => chooseArea("belly", ring!));
  expect(draft().sections).toEqual([]);
  // The only whole one there is stays the whole sketch.
  act(() => chooseArea("foot", areasOf("foot")[0]!));
  expect(draft().sections).toEqual([outline("s1", "foot")]);
});

test("the order can be changed, and each outline keeps its id", () => {
  open(withStep(vase));
  act(() => editLoft("vase"));
  click("Move Neck up");
  expect(order()).toEqual(["s1", "s3", "s2"]);
  expect(panel("Vase")?.textContent).toContain("Not used now");
  click("Remove Belly");
  expect(draft().matches).toEqual([]);
  add("belly");
  expect(order()).toEqual(["s1", "s3", "s2"]);
  press("Enter");
  expect(last()).toEqual({
    ...vase,
    matches: undefined,
    sections: [vase.sections[0], vase.sections[2], vase.sections[1]],
  });
});

test("it can end in a point, which stays at the end or goes to the start", () => {
  run("loft");
  add("foot");
  click("End in a point");
  act(() => choosePoint({ as: "spot", at: "point", on: "neck/p2" }));
  expect(draft().active).toBe("outlines");
  add("belly");
  const point = { id: "s2", kind: "point", at: { kind: "point", on: "neck/p2" } };
  expect(draft().sections).toEqual([outline("s1", "foot"), outline("s3", "belly"), point]);
  expect(placeAfter(draft(), 1, 1)).toBeUndefined();
  click("Move Point of Neck up");
  expect(order()).toEqual(["s2", "s1", "s3"]);
  click("End in a point");
  act(() => choosePoint({ as: "spot", at: "point", on: "origin" }));
  expect(order()).toEqual(["s2", "s1", "s3", "s4"]);
  // There is only room for one at the end.
  click("End in another point");
  act(() => choosePoint({ as: "spot", at: "point", on: "neck/p1" }));
  expect(draft().sections[3]).toEqual({ ...point, id: "s4", at: { kind: "point", on: "neck/p1" } });
});

test("two places are matched with two clicks, only between neighbors", () => {
  run("loft");
  add("foot", "belly", "neck");
  const [foot, belly, neck] = ["s1", "s2", "s3"].map((section) => ({
    section,
    item: "o1",
    along: 0.5,
  }));
  act(() => choosePlace(neck!));
  act(() => choosePlace(foot!));
  expect(notice()).toContain("aren't next to each other");
  expect(draft().matches).toEqual([]);
  act(() => choosePlace(belly!));
  expect(draft().matches).toEqual([{ id: "m1", places: [belly, neck] }]);
  // Another one for the same place goes instead of it.
  act(() => choosePlace(belly!));
  act(() => choosePlace({ ...neck!, along: 0.75 }));
  expect(draft().matches).toEqual([{ id: "m2", places: [belly, { ...neck, along: 0.75 }] }]);
  click("Match them all automatically");
  expect(draft().matches).toEqual([]);
});

const corner = (section: string, item: string) => ({ section, item });

test("a twist is undone by turning it one corner", async () => {
  const line = (one: string, other: string): MeetingLine => ({
    places: [corner("s1", one), corner("s2", other)],
    at: [
      [0, 0, 0],
      [0, 0, 1],
    ],
  });
  const lines = [line("p1", "p1"), line("p2", "p2"), line("p3", "p3")];
  answer = solidsWith([], { lofts: [{ id: "loft-1", lines }] });
  run("loft");
  add("foot", "belly");
  await settle();
  click("Turn Foot to Belly one corner on");
  const turned = [corner("s1", "p1"), corner("s2", "p2")];
  expect(draft().matches).toEqual([{ id: "m1", places: turned }]);
  // Without waiting for the engine.
  click("Turn Foot to Belly one corner on");
  expect(draft().matches[0]?.places[1]).toEqual(corner("s2", "p3"));
  click("Turn Foot to Belly one corner on");
  expect(draft().matches[0]?.places[1]).toEqual(corner("s2", "p1"));
});

test("between two circles a turn goes an eighth", async () => {
  const places: MeetingLine["places"] = [
    { section: "s1", item: "o1", along: 0 },
    { section: "s2", item: "o1", along: 0 },
  ];
  const at: MeetingLine["at"] = [
    [0, 0, 0],
    [0, 0, 1],
  ];
  answer = solidsWith([], { lofts: [{ id: "loft-1", lines: [{ places, at }] }] });
  run("loft");
  add("foot", "belly");
  await settle();
  click("Turn Foot to Belly one corner back");
  expect(draft().matches[0]?.places[1].along).toBe(0.875);
});

test("smooth needs three outlines", () => {
  run("loft");
  add("foot", "belly");
  click("Smooth");
  expect(draft().smooth).toBe(false);
  add("neck");
  click("Smooth");
  expect(draft().smooth).toBe(true);
});

test("what is wrong is said, and where", async () => {
  const at = "documents/d/steps/vase";
  answer = solidsWith([
    { where: `${at}/sections/s2`, message: "Belly has a hole.", choices: [] },
    { where: `${at}/matches/m1`, message: "That corner is gone.", choices: [] },
  ]);
  open(withStep(vase));
  act(() => editLoft("vase"));
  await settle();
  expect(screen.getAllByText("Belly has a hole.")).not.toHaveLength(0);
  expect(screen.getByText("That corner is gone.")).not.toBeNull();
  expect(button("OK")).toHaveProperty("ariaDisabled", "true");
});

test("a lost point is picked again in the panel", () => {
  const tip = { id: "s2", kind: "point", at: { kind: "corner", on: "plate/gone" } } as const;
  const file = withStep({ ...vase, sections: [outline("s1", "foot"), tip], matches: undefined });
  open(file, [
    { where: "documents/d/steps/vase/sections/s2/at/on", message: "Gone.", choices: [] },
  ]);
  act(() => editLoft("vase"));
  expect(draft()).toMatchObject({ active: "point", replacing: "s2" });
  act(() => choosePoint({ as: "spot", at: "point", on: "neck/p2" }));
  expect(draft().sections[1]).toEqual({ ...tip, at: { kind: "point", on: "neck/p2" } });
});

test("Esc lets go of what is picked first, and then keeps what was done", () => {
  run("loft");
  add("foot", "belly");
  act(() => choosePlace({ section: "s1", item: "o1", along: 0 }));
  press("Escape");
  expect(draft()).toMatchObject({ active: "outlines", first: undefined });
  press("Escape");
  expect(isLofting()).toBe(false);
  expect(last()).toMatchObject({ id: "loft-1" });
});

const isNeck = ({ id }: Step) => id === "neck";

test("a sketch that comes later can't be used by a loft that is there", () => {
  const file = withStep({ ...vase, sections: [vase.sections[0], vase.sections[1]] });
  const [home] = file.documents;
  const all = home!.steps;
  const later = [...all.filter((each) => !isNeck(each)), ...all.filter(isNeck)];
  open({ ...file, documents: [{ ...home!, steps: later }] });
  act(() => editLoft("vase"));
  add("neck");
  expect(order()).toEqual(["s1", "s2"]);
  expect(notice()).not.toBe("");
});

test("it follows what an agent changes meanwhile", () => {
  open(withStep(vase));
  act(() => editLoft("vase"));
  click("Smooth");
  change(withStep({ ...vase, operation: "cut", smooth: undefined }));
  expect(draft()).toMatchObject({ smooth: true, operation: "cut" });
  change(base);
  expect(isLofting()).toBe(false);
});

test("a sketch that goes away takes its outline and matches along", () => {
  run("loft");
  add("foot", "belly");
  act(() => choosePlace({ section: "s1", item: "o1", along: 0 }));
  act(() => choosePlace({ section: "s2", item: "o1", along: 0 }));
  change({
    ...base,
    documents: base.documents.map((each) => ({
      ...each,
      steps: each.steps.filter(({ id }) => id !== "belly"),
    })),
  });
  expect(order()).toEqual(["s1"]);
  expect(draft().matches).toEqual([]);
});

const read = (kind: "face" | "edge", name: string) =>
  nameOf({ kind, part: "plate", name }, openFile()!.documents[0]);

test("its faces and edges have names to read", () => {
  open(withStep(vase));
  expect(read("face", "vase/end(s1)")).toBe("Start of Vase");
  expect(read("face", "vase/end(s3)")).toBe("End of Vase");
  expect(read("face", "vase/o1(s1-s2)")).toContain("Vase");
});

test("it follows when something else gives new ids", () => {
  open(withStep(vase));
  act(() => editLoft("vase"));
  const ids = [
    { where: ["documents", "d", "steps", "belly"], id: "tummy" },
    { where: ["documents", "d", "steps", "vase"], id: "jug" },
  ];
  act(() => useServer.setState({ file: changeIds(openFile()!, ids), newIds: ids }));
  expect(draft()).toMatchObject({ id: "jug", matches: vase.matches });
  expect(draft().sections[1]).toEqual(outline("s2", "tummy"));
});

test("a place on a line goes by its length", () => {
  const bent = {
    points: [
      [0, 0],
      [3, 0],
      [3, 1],
    ] as [number, number][],
  };
  expect(alongAt(bent, 1, 0.5)).toBeCloseTo(3.5 / 4);
  expect(placeAlong(bent, 3.5 / 4)).toEqual([3, 0.5]);
  expect(placeAlong(bent, 1)).toEqual([3, 1]);
});

test("a first place along a line is shown where it is, before anything meets it", async () => {
  open(withStep(vase));
  act(() => editLoft("vase"));
  await settle();
  act(() => choosePlace({ section: "s1", item: "o1", along: 0.5 }));
  const spot = spotAt(draft().first!);
  expect(spot?.at[0]).toBeCloseTo(-5, 1);
  expect(spot?.at[1]).toBeCloseTo(0, 1);
});

const shown = () => shownSketches().map((each) => each.sketch.id);
test("a loft and a quick pipe each keep their sketches in the view", () => {
  expect(shown()).not.toContain("foot"); // The slab is made from it.
  act(() => runCommand(commandOf("loft")));
  expect(shown()).toEqual(["foot", "belly", "neck"]);
  act(cancelLoft);
  expect(shown()).not.toContain("foot");

  act(() => runCommand(commandOf("quickPipe")));
  act(() => choosePath({ path: [{ id: "a1", on: "foot/o1" }], isPickingPath: false }));
  expect(shown()).toContain("foot");
  act(cancelQuick);
  expect(shown()).not.toContain("foot");
});
