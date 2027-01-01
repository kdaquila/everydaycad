import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { hideAreas } from "@/area/mode";
import { commandOf, runCommand } from "@/commands/commands";
import { useExtrude } from "@/extrude/state";
import type { EcadFile, Position, Sketch, Step, Sweep } from "@/format";
import { describe } from "@/model/names";
import { select } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { pixelOf } from "@/plane/pickBase";
import type { AreaShape, Problem } from "@/server/messages";
import { DRAFT } from "@/server/drafts";
import type { Solids } from "@/server/shapes";
import { switchAxes } from "@/hiding/mode";
import { useServer } from "@/server/store";
import { holdsOthers, isShown, isUsed } from "@/sketch/shown";
import { useSketch } from "@/sketch/state";
import { changeIds, changeVariable } from "@/state/edits";
import { hasUnsavedDraft, openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { chainFrom } from "./pickPath";

/* A ring to run along a route of three lines, and a plate with edges beside those. */

const ring: Sketch = {
  id: "ring",
  name: "Ring",
  kind: "sketch",
  on: "XY",
  points: [{ id: "p1", at: [-30, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 2 }],
  constraints: [],
  dimensions: [],
};
const places: Position[] = [
  [-30, 0],
  [-30, 20],
  [-20, 30],
  [-20, 45],
];
const route: Sketch = {
  id: "route",
  name: "Route",
  kind: "sketch",
  on: "XZ",
  points: places.map((at, index) => ({ id: `p${index + 1}`, at })),
  shapes: [1, 2, 3].map((n) => ({
    id: `l${n}`,
    kind: "line" as const,
    start: `p${n}`,
    end: `p${n + 1}`,
  })),
  constraints: [],
  dimensions: [],
};
const plate: Step = {
  id: "plate",
  name: "Plate push",
  kind: "extrude",
  part: "plate",
  operation: "new",
  sketch: "outline",
  extent: { kind: "distance", distance: 3 },
};
const base: EcadFile = {
  version: 2,
  variables: [{ name: "rise", value: 5 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [{ ...ring, id: "outline", name: "Outline", part: "plate" }, plate, ring, route],
      joints: [],
    },
  ],
};
const pipe: Sweep = {
  id: "pipe",
  name: "Pipe",
  kind: "sweep",
  part: "plate",
  operation: "add",
  sketch: "ring",
  path: {
    kind: "along",
    items: [
      { id: "s1", on: "route/l1" },
      { id: "s2", on: "route/l2" },
    ],
  },
};
const spring: Sweep = {
  ...pipe,
  id: "spring",
  name: "Spring",
  path: { kind: "helix", axis: "Z", pitch: "rise", height: 40, left_handed: true, reverse: true },
};
const withSteps = (...steps: Step[]): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, ...steps] })),
});
const area: AreaShape = {
  around: ["o1"],
  size: 12,
  outlines: [
    [
      [-32, -2],
      [-28, -2],
      [-28, 2],
      [-32, 2],
    ],
  ],
  is_in_whole: true,
};
const solidsWith = (problems: Problem[] = []): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [solidForTest("plate")],
  sketches: ["outline", "ring", "route"].map((id) => ({
    id,
    plane: { at: [0, 0, 0], x: [1, 0, 0], y: id === "route" ? [0, 0, 1] : [0, 1, 0] },
    outline: [],
    points: {},
    radii: {},
    outside: {},
    areas: id === "route" ? [] : [area],
  })),
  problems,
});

let looked: EcadFile[];
let answer: Solids;

const draft = () => useExtrude.getState().draft!;
const steps = () => openFile()!.documents[0]!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const pick = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: new RegExp(`^${name}`) }), {
    target: { value },
  });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const view = () => screen.getByRole("region", { name: "3D view" });
/** Clicks in the view, right where this place is. */
function clickAt(...place: [number, number, number]) {
  const { x, y } = pixelOf(new Vector3(...place), lensOf(view()));
  fireEvent.click(view(), { clientX: x, clientY: y });
}
const names = () => draft().path.map(({ id, on }) => `${id} ${on}`);

function open(file = base, problems: Problem[] = []) {
  act(() => {
    openForTest(file);
    useServer.setState({
      solids: solidsWith(problems),
      showPreview: (asked) => {
        looked.push(asked);
        return Promise.resolve(answer);
      },
    });
  });
}
function edit(...added: Step[]) {
  open(withSteps(...added));
  act(() => select({ kind: "step", part: "plate", name: added[0]!.id }));
  run("editSweep");
}

beforeEach(() => {
  looked = [];
  answer = solidsWith();
  useSketch.setState(useSketch.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: 800 / 600 });
  open();
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
});
afterEach(() => {
  act(() => {
    useExtrude.setState({ draft: undefined });
    hideAreas();
  });
  cleanup();
});

test("a click on one line takes all that it is joined to, and that is saved", async () => {
  run("sweep");
  // The only sketch with something to fill is the outline.
  expect(draft()).toMatchObject({ sketch: "ring", isPickingPath: true, follows: "along" });
  press("Enter");
  expect(notice()).toBe("Pick the lines, curves or edges that it goes along.");
  clickAt(-30, 0, 10);
  expect(names()).toEqual(["s1 route/l1", "s2 route/l2", "s3 route/l3"]);
  await settle();
  expect(steps()).toHaveLength(5);
  pick("Sharp turns", "round");
  fireEvent.click(button("New part"));
  press("Enter");
  expect(last()).toEqual({
    id: "sweep-1",
    name: "Sweep 1",
    kind: "sweep",
    part: "part-1",
    operation: "new",
    sketch: "ring",
    path: {
      kind: "along",
      corners: "round",
      items: [1, 2, 3].map((n) => ({ id: `s${n}`, on: `route/l${n}` })),
    },
  });
  while (steps().length > 4) act(() => void undo());
  expect(openFile()).toEqual(base);
});

test("a sweep in a draft can be undone, also once the draft is a file", async () => {
  act(() => useServer.setState({ name: `${DRAFT}1` }));
  expect(hasUnsavedDraft()).toBe(true);
  run("sweep");
  pick("Sketch", "ring");
  clickAt(-30, 0, 10);
  await settle();
  // Its preview is asked for as in a file.
  expect(looked[0]?.documents[0]?.steps.at(-1)).toMatchObject({ kind: "sweep" });
  press("Enter");
  await settle();
  expect(last()).toMatchObject({ kind: "sweep", sketch: "ring" });
  act(() => useServer.setState({ name: "pipe.ecad.json" }));
  act(() => void undo());
  expect(last()).not.toMatchObject({ kind: "sweep" });
});

test("what is changed while lines are still picked is kept", () => {
  edit(pipe);
  expect(draft().corners).toBe("sharp");
  act(() => useExtrude.setState({ draft: { ...draft(), isPickingPath: true } }));
  pick("Sharp turns", "round");
  press("Escape");
  expect(last()).toMatchObject({ path: { corners: "round" } });
});

/** The lines all have the same words, so these go by their place. */
const removers = () => screen.getAllByRole("button", { name: /^Remove Line of / });

test("another click takes a line out, and an edge can go in", () => {
  run("sweep");
  clickAt(-30, 0, 10);
  clickAt(-20, 0, 40);
  expect(names()).toEqual(["s1 route/l1", "s2 route/l2"]);
  fireEvent.click(removers()[1]!);
  act(switchAxes); // They would be in the way.
  clickAt(5, 0, 0);
  expect(names()).toEqual(["s1 route/l1", "s2 plate/l1 & plate/bottom"]);
  clickAt(5, 0, 0);
  expect(names()).toEqual(["s1 route/l1"]);
});

test("the outline itself can't be the path", () => {
  run("sweep");
  clickAt(-28, 0, 0);
  expect(draft().path).toEqual([]);
});

test("a helix, by turns or by height", () => {
  run("sweep");
  fireEvent.click(button("Helix"));
  expect(draft()).toMatchObject({ isPickingTarget: true, isPickingPath: false });
  press("Enter");
  expect(notice()).toBe("Pick a line, an edge or an axis to turn around.");
  fireEvent.click(button("Y axis"));
  type("Pitch", "rise");
  type("Turns", "0");
  press("Enter");
  expect(notice()).toBe("It has to be more than 0.");
  type("Turns", "2.5");
  press("Enter");
  expect(last()).toMatchObject({ path: { kind: "helix", axis: "Y", pitch: "rise", turns: 2.5 } });
  expect(last()).not.toHaveProperty("path.height");
});

test("one that is there opens as it is, and closing it without a change leaves it so", () => {
  edit(spring);
  expect(draft()).toMatchObject({
    follows: "helix",
    measures: "height",
    height: "40",
    pitch: "rise",
    leftHanded: true,
    reverse: true,
  });
  press("Enter");
  expect(last()).toEqual(spring);
  edit(pipe);
  expect(names()).toEqual(["s1 route/l1", "s2 route/l2"]);
  press("Enter");
  expect(last()).toEqual(pipe);
});

test("a piece that goes and comes back keeps its id, and no id is used twice", () => {
  // A fillet still needs a face along a piece that was taken out before.
  const soft: Step = {
    id: "soft",
    name: "Soft",
    kind: "fillet",
    part: "plate",
    groups: [{ edges: ["pipe/end & pipe/o1(s4-s5)"], radius: 1 }],
  };
  edit(pipe, soft);
  fireEvent.click(button("Change the path"));
  fireEvent.click(removers()[0]!);
  clickAt(-30, 0, 10);
  // The rest of the route comes along.
  expect(names()).toEqual(["s2 route/l2", "s1 route/l1", "s3 route/l3"]);
  fireEvent.click(removers()[2]!);
  act(switchAxes); // They would be in the way.
  act(() => useExtrude.setState({ draft: { ...draft(), path: [{ id: "s3", on: "route/l1" }] } }));
  clickAt(5, 0, 0);
  expect(names()).toEqual(["s3 route/l1", "s6 plate/l1 & plate/bottom"]);
});

test("a saved sweep gets another path once the old one is cleared", () => {
  edit(pipe);
  expect(screen.queryByRole("button", { name: "Clear the path" })).toBeNull();
  fireEvent.click(button("Change the path"));
  fireEvent.click(button("Clear the path"));
  expect(draft()).toMatchObject({ path: [], isPickingPath: true });
  expect(screen.queryByRole("button", { name: "Clear the path" })).toBeNull();
  act(switchAxes); // They would be in the way.
  clickAt(5, 0, 0);
  // Its id is new, so no name of the old path ends up on it.
  expect(names()).toEqual(["s3 plate/l1 & plate/bottom"]);
});

test("a lost piece can be picked again, in its place and with its id", async () => {
  const where = "documents/d/steps/pipe/path/items/s2";
  const lost: Sweep = {
    ...pipe,
    path: {
      kind: "along",
      items: [
        { id: "s1", on: "route/l1" },
        { id: "s2", on: "plate/l1 & plate/l9" },
      ],
    },
  };
  const choices = [{ kind: "edge", part: "plate", name: "plate/l1 & plate/top" }] as const;
  open(withSteps(lost), [{ where, message: "There's no such edge.", choices: [...choices] }]);
  fireEvent.click(button(/^Pick again/));
  expect(draft()).toMatchObject({ id: "pipe", replacing: "s2", isPickingPath: true });
  await settle();
  expect(looked.at(-1)?.documents[0]?.steps.map(({ id }) => id)).not.toContain("pipe");
  const list = screen.getByRole("group", { name: "Edges to pick from" });
  fireEvent.click(within(list).getByRole("button", { name: /^Top of / }));
  expect(draft()).toMatchObject({ replacing: undefined, isPickingPath: false });
  press("Enter");
  expect(last()).toMatchObject({
    path: { items: [{ id: "s1" }, { id: "s2", on: "plate/l1 & plate/top" }] },
  });
});

test("what the engine says is shown, with the piece that it is about", async () => {
  answer = solidsWith([
    { where: "documents/d/steps/pipe/path/items/s2", message: "Too tight.", choices: [] },
  ]);
  edit(pipe);
  await settle();
  expect(document.querySelector("form output")!.textContent).toBe("Too tight.");
  expect(screen.getAllByRole("button", { name: "Pick again" })).toHaveLength(1);
});

test("it follows new ids and new names of variables", () => {
  edit(pipe);
  const newIds = [
    { where: ["documents", "d", "steps", "route"], id: "route-2" },
    { where: ["documents", "d", "steps", "route", "shapes", "l2"], id: "l8" },
  ];
  act(() => useServer.setState({ file: changeIds(openFile()!, newIds), newIds }));
  expect(names()).toEqual(["s1 route-2/l1", "s2 route-2/l8"]);
  press("Escape");
  edit(spring);
  const next = changeVariable(openFile()!, openFile()!.variables[0]!, { name: "lift", value: 5 });
  act(() => useServer.setState({ file: next }));
  expect(draft().pitch).toBe("lift");
});

test("its path is hidden once it is used, and is there again while one is picked", () => {
  const home = withSteps(pipe).documents[0]!;
  const isSeen = (kept: string | undefined) =>
    isShown(route, home, [], kept, {
      hidden: new Set(),
      eyes: new Map(),
      switched: new Set(),
      belonging: new Map(),
      leftOut: new Set<string>(),
    });
  expect(isUsed("route", home)).toBe(true);
  expect(isSeen(undefined)).toBe(false);
  expect(isSeen("route")).toBe(true);
  expect(isSeen("+paths")).toBe(true);
  expect(
    isShown(ring, home, [], "+paths", {
      hidden: new Set(),
      eyes: new Map(),
      switched: new Set(),
      belonging: new Map(),
      leftOut: new Set<string>(),
    }),
  ).toBe(false);
  const around = { ...spring, path: { ...spring.path, axis: "route/l1" } } as Sweep;
  expect(holdsOthers("route", withSteps(around).documents[0])).toBe(true);
});

test("a chain ends where lines split, and goes all the way round once", () => {
  const more = (start: string, end: string): Sketch => ({
    ...route,
    shapes: [...route.shapes, { id: "l4", kind: "line", start, end }],
  });
  expect(chainFrom(route, "l2")).toEqual(["l1", "l2", "l3"]);
  expect(chainFrom(more("p4", "p1"), "l1").toSorted()).toEqual(["l1", "l2", "l3", "l4"]);
  expect(chainFrom(more("p3", "p1"), "l1").toSorted()).toEqual(["l1", "l2", "l4"]);
});

test("its faces and edges have names to read", () => {
  const home = withSteps(pipe).documents[0];
  const nameOf = (name: string) => describe({ kind: "face", part: "plate", name }, home);
  expect(["start", "end", "o1(s1)", "o1(s1-s2)"].map((side) => nameOf(`pipe/${side}`))).toEqual([
    "Start of Pipe",
    "End of Pipe",
    "Side of Pipe",
    "Side of Pipe",
  ]);
  expect(describe({ kind: "edge", part: "plate", name: "pipe/end & pipe/o1(s2)" }, home)).toBe(
    "End of Pipe",
  );
});
