import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { onKeyDown } from "@/commands/shortcuts";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Step } from "@/format";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { iconOf } from "@/pieces/stepIcon";
import { useServer } from "@/server/store";
import type { Solid, Solids } from "@/server/shapes";
import { currentDocument, openDocument } from "@/state/file";
import { useWindow } from "@/state/window";

import { Footer } from "./Footer";
import { rowForTest } from "@/list/rowForTest";
import { StepsPanel } from "@/steps/StepsPanel";

import { PartsList } from "./PartsList";

const extrude = {
  kind: "extrude",
  sketch: "s",
  operation: "add",
  extent: { kind: "distance", distance: 10 },
} as const;
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "plate", name: "Plate part" },
        { id: "arm", name: "Arm part" },
      ],
      steps: [
        { ...extrude, id: "plate", name: "Slab", part: "plate" },
        { ...extrude, id: "arm", name: "Arm", part: "arm" },
      ],
      joints: [],
    },
  ],
};
const top: Picked = { kind: "face", part: "plate", name: "plate/top" };
const edge: Picked = { kind: "edge", part: "plate", name: "plate/l1 & plate/top" };
const solids: Solids = {
  name: "a.ecad.json",
  revision: "r1",
  sketches: [],
  parts: [solidForTest()],
  problems: [
    { where: "documents/d/steps/arm", message: "This sketch isn't closed." },
    { where: "documents/d/steps/arm/distance", message: "No size." },
    { where: "", message: "Something else." },
  ],
};
const selected = () => useSelection.getState().selected;
const row = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

/** What is said on the step Arm, and beside it. */
const aroundArm = () => rowForTest("steps", "Arm").closest(String.raw`.group\/row`)!.textContent;

beforeEach(() => {
  useServer.setState({ name: "a.ecad.json", file, solids, engine: "ready", isBuilding: false });
  select(null);
  hover(null);
});
afterEach(cleanup);

test("a row selects its part, and Shift adds", () => {
  render(<PartsList />);
  fireEvent.click(row("Plate part"));
  expect(selected()).toEqual([{ kind: "part", part: "plate", name: "" }]);
  fireEvent.click(row("Arm part"), { shiftKey: true });
  expect(selected()).toHaveLength(2);
  expect(row("Arm part").getAttribute("aria-current")).toBe("true");
});

test("every problem of a step is shown on it, and the rest above the list", () => {
  render(
    <>
      <PartsList />
      <StepsPanel />
    </>,
  );
  expect(aroundArm()).toBe("!ArmArm partThis sketch isn't closed.No size.");
  expect(screen.getByRole("region", { name: "Other problems" }).textContent).toBe(
    "Something else.",
  );
});

/** Each one above the list, line by line. */
const otherProblems = () =>
  [...screen.getByRole("region", { name: "Other problems" }).children].map((each) =>
    [...each.children].map(({ textContent }) => textContent),
  );

test("a note is under its step, and flags nothing", () => {
  const message = "There is a crease where this meets other edges.";
  const notes = [{ where: "documents/d/steps/arm", message }];
  useServer.setState({ problems: [], solids: { ...solids, problems: [], notes } });
  render(<StepsPanel />);
  expect(aroundArm()).toBe(`ArmArm part${message}`);
});

test("a problem with a variable is under its name, without its place in the file", () => {
  const message = "There is no variable called \u201cnope\u201d.";
  const problem = { where: "variables/width/value", place: "Variable width", message };
  useServer.setState({ solids: { ...useServer.getState().solids!, problems: [problem] } });
  render(<PartsList />);
  expect(otherProblems()).toEqual([["Variable width", message]]);
});

test("a problem in another document says where it is, and a click goes there", () => {
  const lid = {
    ...file.documents[0]!,
    id: "lid",
    name: "Lid",
    steps: [],
    parts: [
      {
        id: "disc",
        name: "Disc",
      },
    ],
  };
  const empty = { id: "new", name: "New", parts: [], steps: [], joints: [] };
  const problems = [
    ...solids.problems,
    { where: "documents/d/steps/arm/start", message: "No size." }, // said once for each step
    { where: "parts/disc", message: "This part can't be drawn." },
    { where: "documents/lid/parts/disc/place/turned/around", message: "This points nowhere." },
    { where: "documents/gone/steps/old", message: "Of a document that was just deleted." },
  ];
  useServer.setState({
    file: { ...file, documents: [...file.documents, lid, empty] },
    solids: { ...solids, problems },
  });
  openDocument("new");
  render(
    <>
      <PartsList />
      <StepsPanel />
    </>,
  );
  expect(otherProblems()).toEqual([
    ["Something else."],
    ["In D", "Arm: This sketch isn't closed.", "Arm: No size."],
    ["In Lid", "Disc: This part can't be drawn.", "Disc: This points nowhere."],
  ]);

  fireEvent.click(screen.getByRole("button", { name: /^In D/ }));
  expect(currentDocument()?.id).toBe("d");
  expect(aroundArm()).toBe("!ArmArm partThis sketch isn't closed.No size.");
  expect(otherProblems()).toEqual([
    ["Something else."],
    ["In Lid", "Disc: This part can't be drawn.", "Disc: This points nowhere."],
  ]);
});

test("Esc clears the selection", () => {
  select(top);
  onKeyDown(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(selected()).toEqual([]);
});

test("a rebuild keeps what still has its name, and drops the rest", () => {
  select(top);
  select(edge, true);
  const solid = solidForTest();
  // The top was joined to an older face, and the edge is gone.
  solid.faces[0] = { ...solid.faces[0]!, name: "older/top", names: ["older/top", "plate/top"] };
  solid.edges = [];
  useServer.setState({ solids: { ...solids, revision: "r2", parts: [solid] } });
  expect(selected()).toEqual([{ ...top, name: "older/top" }]);
});

const rebuild = (solid: Solid, revision: string) =>
  useServer.setState({ solids: { ...solids, revision, parts: [solid] } });

test("the selection keeps a name while it is still true", () => {
  const near = { ...top, name: "plate/top[near plate/l1]" };
  select(near);
  rebuild(solidForTest(), "r2");
  expect(selected()).toEqual([top]);

  // Now it isn't next to that side any more.
  select(near);
  const solid = solidForTest();
  solid.faces[0]!.beside = [3];
  rebuild(solid, "r3");
  expect(selected()).toEqual([]);
});

test("the selection is named beside its numbers, and the mouse has its own label", () => {
  select(top);
  hover(edge);
  render(<Footer />);
  const measured = screen.getByRole("region", { name: "Measurements" });
  expect(measured.textContent).toMatch(/^Top of SlabArea 100 mm²/);
  expect(screen.getByRole("status").textContent).toBe("Top of Slab");
  // With the mouse on what is selected, it isn't there twice.
  act(() => hover(top));
  expect(screen.getByRole("status").textContent).toBe("");
  act(() => select(edge, true));
  expect(screen.getByRole("status").textContent).toBe("Top of Slab");
  act(() => hover(null));
  expect(screen.getByRole("status").textContent).toBe("");
});

const said = () => screen.getByRole("status").textContent;

test("a build that takes long says so, and stops saying so when it is done", async () => {
  vi.useFakeTimers();
  render(<Footer />);
  act(() => useServer.setState({ isBuilding: true }));
  expect(said()).toBe("");
  act(() => void vi.advanceTimersByTime(1100));
  expect(said()).toBe("Still building the last change…");
  act(() => useServer.setState({ isBuilding: false }));
  expect(said()).toBe("");
  vi.useRealTimers();
});

test("clicking a number copies it", async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  select(top);
  render(<Footer />);
  fireEvent.click(screen.getByRole("button", { name: /Area/ }));
  expect(writeText).toHaveBeenCalledWith("100");
  vi.unstubAllGlobals();
  await vi.waitFor(() => expect(useWindow.getState().notice).toBe("Copied 100."));
});

test("a copied name is in the message letter for letter, and nowhere else", async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  select(top);
  render(<Footer />);
  expect(document.body.textContent).not.toContain(top.name);
  act(() => runCommand(commandOf("copyName")));
  vi.unstubAllGlobals();
  expect(writeText).toHaveBeenCalledWith(top.name);
  expect(await screen.findByText(`Copied ${top.name}.`)).toBeTruthy();
});

test("the icon says that a step cuts, whichever tool made it", () => {
  const [step] = file.documents[0]!.steps;
  if (step?.kind !== "extrude") throw new Error("It should be an extrude.");
  const turn = { ...step, kind: "revolve", axis: "Z", extent: { kind: "full" } } as const;
  expect([step, turn].map(iconOf)).toEqual(["extrude", "revolve"]);
  const cuts = [step, turn].map((each) => ({ ...each, operation: "cut" as const }));
  expect(cuts.map(iconOf)).toEqual(["hole", "hole"]);
});

const isTagged = (name: string, tag = "STEP") => within(row(name)).queryByText(tag) !== null;

test("a part from a file has a tag with its type, and so do its copies", () => {
  const home = file.documents[0]!;
  const copy = { kind: "insert", part: "copy", original: "motor" } as const;
  const parts = [
    { id: "motor", name: "Motor part" },
    { id: "copy", name: "Copied part" },
    { id: "third", name: "Third part" },
    { id: "slab-2", name: "Slab copy" },
    { id: "scan", name: "Scan part" },
    { id: "scan-2", name: "Scan copy" },
    { id: "bust", name: "Bust part" },
  ];
  const mesh = { kind: "mesh", unit: "mm" } as const;
  const array: Step = {
    id: "row",
    name: "Row",
    kind: "array",
    parts: ["copy"],
    shape: { kind: "line", count: 2, axis: "X", distance: 40 },
  };
  const document: EcadFile["documents"][0] = {
    ...home,
    parts: [...home.parts, ...parts],
    steps: [
      ...home.steps,
      { id: "motor", name: "Motor", kind: "import", part: "motor", file: "m.step", solid: "M" },
      { ...extrude, id: "cut", name: "Cut", part: "motor", operation: "cut" },
      { ...copy, id: "copy", name: "Copy" },
      array,
      {
        ...copy,
        id: "third",
        name: "Third",
        part: "third",
        original: "copy",
        array: "row",
        number: 2,
      },
      { ...copy, id: "slab-2", name: "Slab 2", part: "slab-2", original: "plate" },
      { ...mesh, id: "scan", name: "Scan", part: "scan", file: "s-0a1b2c3d.stl" },
      { ...copy, id: "scan-2", name: "Scan 2", part: "scan-2", original: "scan" },
      { ...mesh, id: "bust", name: "Bust", part: "bust", file: "b-0a1b2c3d.obj" },
    ],
  };
  // One that is in another document than its original.
  const other = {
    ...home,
    id: "other",
    name: "Other",
    parts: [{ id: "far", name: "Far part" }],
    steps: [{ ...copy, id: "far", name: "Far", part: "far" }],
  };
  useServer.setState({ file: { ...file, documents: [document, other] }, solids: null });
  openDocument("d");
  render(<PartsList />);
  expect(["Motor part", "Copied part", "Third part"].map((name) => isTagged(name))).toEqual([
    true,
    true,
    true,
  ]);
  expect(["Plate part", "Slab copy", "Bust part"].map((name) => isTagged(name))).toEqual([
    false,
    false,
    false,
  ]);
  expect(["Scan part", "Scan copy"].map((name) => isTagged(name, "STL"))).toEqual([true, true]);
  expect([isTagged("Scan part"), isTagged("Bust part", "OBJ")]).toEqual([false, true]);
  // It is read out as what it means.
  expect(screen.getByRole("button", { name: /^Motor part ?, from a STEP file$/i })).toBeTruthy();

  act(() => openDocument("other"));
  expect(isTagged("Far part")).toBe(true);
});
