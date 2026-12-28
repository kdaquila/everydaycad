import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { onKeyDown } from "@/commands/shortcuts";
import { useDeleting } from "@/deleting/state";
import type { EcadFile, Step } from "@/format";
import { select, useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import type { Solids } from "@/server/shapes";
import { currentDocument, openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";
import { DeleteTool } from "@/deleting/DeleteTool";
import { PartsList } from "@/window/PartsList";

import { useList } from "./state";

const sketch = (id: string, name: string, part: string | undefined, on: string): Step => ({
  id,
  name,
  kind: "sketch",
  ...(part && { part }),
  on,
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
});
const extrude = (id: string, name: string, part: string, from: string): Step => ({
  id,
  name,
  kind: "extrude",
  part,
  operation: "new",
  sketch: from,
  extent: { kind: "distance", distance: 10 },
});
const file: EcadFile = {
  version: 1,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "base", name: "Base" },
        { id: "arm", name: "Arm" },
      ],
      steps: [
        sketch("outline", "Outline", "base", "XY"),
        extrude("slab", "Slab", "base", "outline"),
        {
          id: "lid",
          name: "Lid",
          kind: "plane",
          part: "base",
          place: { kind: "lean", on: "slab/top" },
        },
        sketch("spare", "Spare", "base", "XY"),
        sketch("arm-outline", "Arm outline", "arm", "lid/plane"),
        extrude("lever", "Lever", "arm", "arm-outline"),
        sketch("doodle", "Doodle", undefined, "XY"),
      ],
      joints: [
        {
          id: "pin",
          name: "Pin",
          kind: "revolute",
          parts: ["base", "arm"],
          places: [{ at: { kind: "center", on: "slab/top" }, z: "slab/top" }],
        },
      ],
    },
  ],
};
const none: Solids = {
  name: "test.ecad.json",
  revision: "1",
  parts: [],
  sketches: [],
  problems: [],
};

const showPreview = vi.fn<(file: EcadFile) => Promise<Solids | string | null>>();
beforeEach(() => {
  useDeleting.setState(useDeleting.getInitialState(), true);
  useList.setState(useList.getInitialState(), true);
  openForTest(file);
  showPreview.mockReset().mockResolvedValue({ ...none, revision: "2" });
  useServer.setState({ solids: none, showPreview });
  select(null);
  render(
    <>
      <PartsList />
      <DeleteTool />
    </>,
  );
});
afterEach(cleanup);

const row = (name: string) =>
  screen.getByRole("button", { name: new RegExp(`^${name}(Also|Used|!|\\d|$)`) });
const press = (key: string, with_: KeyboardEventInit = {}) =>
  act(() => {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...with_ }),
    );
  });
beforeEach(() => window.addEventListener("keydown", onKeyDown));
afterEach(() => window.removeEventListener("keydown", onKeyDown));
const chosen = () => useSelection.getState().selected.map(({ part, name }) => name || part);
const steps = () => currentDocument()?.steps.map(({ id }) => id);
const settle = () => act(() => Promise.resolve());

test("a sketch or plane says which other parts use it, and those steps light up", () => {
  expect(row("Lid").textContent).toBe("LidAlso used by Arm");
  expect(row("Outline").textContent).toBe("Outline");
  expect(
    within(screen.getByRole("region", { name: "Not in a part" })).getAllByRole("button")[0]
      ?.textContent,
  ).toBe("Doodle");
});

test("the arrow keys go through the list, fold it and reach its ends", () => {
  fireEvent.click(row("Outline"));
  row("Outline").focus();
  press("ArrowDown");
  expect(chosen()).toEqual(["slab"]);
  expect(document.activeElement).toBe(row("Slab"));
  press("ArrowDown", { shiftKey: true });
  expect(chosen()).toEqual(["slab", "lid"]);
  press("ArrowLeft");
  expect(chosen()).toEqual(["base"]);
  press("ArrowLeft");
  expect(screen.queryByRole("button", { name: /^Outline/ })).toBeNull();
  press("ArrowDown");
  expect(chosen()).toEqual(["arm"]);
  press("End");
  expect(chosen()).toEqual(["pin"]);
  press("Home");
  press("ArrowRight");
  expect(row("Outline")).toBeTruthy();
});

test("F2 renames, and undo takes it back", () => {
  fireEvent.click(row("Slab"));
  press("F2");
  const field = screen.getByRole("textbox", { name: "New name for Slab" });
  fireEvent.change(field, { target: { value: " Plate " } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(row("Plate")).toBeTruthy();
  act(() => void undo());
  expect(row("Slab")).toBeTruthy();
});

test("steps are grouped, renamed as a group, and taken out again", () => {
  fireEvent.click(row("Outline"));
  fireEvent.click(row("Spare"), { shiftKey: true });
  press("g", { ctrlKey: true });
  const field = screen.getByRole("textbox", { name: "New name for Group 1" });
  fireEvent.change(field, { target: { value: "Drawings" } });
  fireEvent.keyDown(field, { key: "Enter" });
  const group = screen.getByRole("group", { name: "Drawings" });
  expect(within(group).getAllByRole("button", { name: /^(Outline|Spare)$/ })).toHaveLength(2);
  expect(steps()).toEqual(file.documents[0]?.steps.map(({ id }) => id));
  fireEvent.click(row("Drawings"));
  expect(chosen()).toEqual(["outline", "spare"]);
  press("G", { ctrlKey: true, shiftKey: true });
  expect(openFile()).toEqual(file);
});

test("steps of two parts can't be one group", () => {
  fireEvent.click(row("Outline"));
  fireEvent.click(row("Lever"), { shiftKey: true });
  press("g", { ctrlKey: true });
  expect(openFile()).toEqual(file);
  expect(useWindow.getState().notice).toBe("A group holds steps of one part.");
});

test("a step that nothing needs goes right away, and says how to get it back", async () => {
  fireEvent.click(row("Spare"));
  press("Delete");
  await settle();
  expect(steps()).not.toContain("spare");
  expect(screen.queryByRole("region", { name: "Delete Spare" })).toBeNull();
  expect(useWindow.getState().notice).toBe("Deleted Spare. Ctrl+Z brings it back.");
});

test("what needs a step is named first, and goes along or stays", async () => {
  fireEvent.click(row("Lid"));
  press("Delete");
  await settle();
  expect(steps()).toContain("lid");
  const built = screen.getByRole("region", { name: "Built on it" });
  expect(built.textContent).toBe("Built on itArm outline in ArmLever in Arm");
  expect([...useDeleting.getState().doomed]).toEqual(["lid", "arm-outline", "lever"]);
  press("Escape");
  expect(openFile()).toEqual(file);

  fireEvent.click(row("Lid"));
  press("Delete");
  await settle();
  fireEvent.click(screen.getByRole("radio", { name: /^Keep/ }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(steps()).not.toContain("lid");
  expect(steps()).toContain("lever");
  expect(useWindow.getState().notice).toMatch(
    /^Deleted Lid\. .* Arm outline and Lever need a look\.$/,
  );
  act(() => void undo());

  fireEvent.click(row("Lid"));
  press("Delete");
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(steps()).toEqual(["outline", "slab", "spare", "doodle"]);
  expect(useWindow.getState().notice).toBe(
    "Deleted Lid and 2 steps built on it. Ctrl+Z brings them back.",
  );
});

test("a problem that only the engine finds is told first too", async () => {
  const where = "documents/d/steps/lever";
  showPreview.mockResolvedValue({
    ...none,
    revision: "2",
    problems: [{ where, message: "Nothing to reach." }],
  });
  fireEvent.click(row("Spare"));
  press("Delete");
  await settle();
  expect(steps()).toContain("spare");
  expect(screen.getByRole("region", { name: "Won't work any more" }).textContent).toMatch(
    /Nothing to reach/,
  );
});

test("without an answer from the engine it says so, and doesn't delete by itself", async () => {
  showPreview.mockResolvedValue(null);
  fireEvent.click(row("Spare"));
  press("Delete");
  await settle();
  expect(steps()).toContain("spare");
  expect(screen.getByText(/couldn't try this/)).toBeTruthy();
  press("Enter");
  expect(steps()).not.toContain("spare");
});

test("deleting stops when someone else deletes it first", async () => {
  fireEvent.click(row("Lid"));
  press("Delete");
  await settle();
  const [document] = file.documents;
  const without = { ...file, documents: [{ ...document!, steps: document!.steps.slice(0, 2) }] };
  act(() => useServer.setState({ file: without }));
  expect(useDeleting.getState().deletion).toBeUndefined();
});

test("the strip goes from one problem to the next, also in a folded part", () => {
  const problems = ["slab", "lever"].map((id) => ({
    where: `documents/d/steps/${id}`,
    message: "Lost.",
  }));
  act(() => {
    useServer.setState({ solids: { ...none, problems } });
    useList.setState({ folded: new Set(["part arm"]) });
  });
  const strip = screen.getByRole("button", { name: "2 steps need a look" });
  expect(row("Arm").textContent).toBe("Arm!");
  fireEvent.click(strip);
  expect(chosen()).toEqual(["slab"]);
  fireEvent.click(strip);
  expect(chosen()).toEqual(["lever"]);
  expect(screen.getByText("Lever")).toBeTruthy();
  fireEvent.click(strip);
  expect(chosen()).toEqual(["slab"]);
});

test("the menu of a row works on that row", () => {
  fireEvent.contextMenu(row("Slab"));
  expect(chosen()).toEqual(["slab"]);
  fireEvent.click(screen.getByRole("menuitem", { name: /^Rename/ }));
  expect(screen.getByRole("textbox", { name: "New name for Slab" })).toBeTruthy();
});

const lid = (x: number): Solids["planes"] => [
  { id: "lid", plane: { at: [x, 0, 0], x: [1, 0, 0], y: [0, 1, 0] } },
];

test("someone who doesn't wait for the engine still hears what moved", async () => {
  act(() => useServer.setState({ solids: { ...none, planes: lid(0) } }));
  showPreview.mockReturnValue(new Promise(() => {}));
  fireEvent.click(row("Spare"));
  press("Delete");
  press("Enter");
  expect(steps()).not.toContain("spare");
  act(() =>
    useServer.setState({
      solids: { ...none, revision: "2", planes: lid(4) },
      saved: true,
      isBuilding: false,
    }),
  );
  expect(useWindow.getState().notice).toBe("Deleted Spare. Ctrl+Z brings it back. Lid moved.");
  await settle();
});

test("another file ends it, also if that has the same ids", async () => {
  fireEvent.click(row("Lid"));
  press("Delete");
  await settle();
  act(() => useServer.setState({ name: "copy.ecad.json", file: structuredClone(file) }));
  expect(useDeleting.getState().deletion).toBeUndefined();
});

test("the list stays where it is when a face is picked or nothing is", () => {
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  fireEvent.click(row("Doodle"));
  scroll.mockClear();
  act(() => select({ kind: "face", part: "base", name: "slab/top" }));
  act(() => select(null));
  expect(scroll).not.toHaveBeenCalled();
  expect(row("Doodle").tabIndex).toBe(0); // Tab still goes back to it.
  scroll.mockRestore();
});

/** Someone else has used the id of Slab meanwhile, so this one gets another. */
const takeSlab = () => {
  const [home] = openFile()!.documents;
  const withTheirs = home!.steps.flatMap((step) =>
    step.id === "slab"
      ? [
          { ...step, name: "Theirs" },
          { ...step, id: "slab-2" },
        ]
      : [step],
  );
  act(() =>
    useServer.setState({
      file: { ...openFile()!, documents: [{ ...home!, steps: withTheirs }] },
      newIds: [{ where: ["documents", "d", "steps", "slab"], id: "slab-2" }],
    }),
  );
};

test("a name that is being typed stays with its step when that gets another id", () => {
  fireEvent.click(row("Slab"));
  press("F2");
  takeSlab();
  expect(screen.getByRole("textbox", { name: "New name for Slab" })).toBeTruthy();
  expect(useList.getState()).toMatchObject({ renaming: "step slab-2", cursor: "step slab-2" });
  expect(row("Theirs")).toBeTruthy();
});

test("deleting goes on with a step that gets another id", () => {
  fireEvent.click(row("Slab"));
  press("Delete");
  takeSlab();
  expect(useDeleting.getState().deletion?.asked.steps).toEqual(["slab-2"]);
  press("Enter");
  expect(steps()).toContain("slab");
  expect(steps()).not.toContain("slab-2");
});

const joints = () => currentDocument()?.joints.map(({ name }) => name);
const joint = () => screen.getByRole("button", { name: /^Pin/ });

test("a joint is in the list with its kind and parts, and can be renamed and deleted there", async () => {
  expect(joint().textContent).toBe("PinRevolute · Base and Arm");
  fireEvent.click(joint());
  press("F2");
  const field = screen.getByRole("textbox");
  fireEvent.change(field, { target: { value: "Pivot" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(joints()).toEqual(["Pivot"]);
  act(() => void undo());

  fireEvent.click(joint());
  press("Delete");
  await settle();
  expect(joints()).toEqual([]);
  act(() => void undo());
  expect(joints()).toEqual(["Pin"]);
});

test("deleting says which joints go along or lose their place", async () => {
  const where = "documents/d/joints/pin/places/item 1";
  showPreview.mockResolvedValue({
    ...none,
    revision: "2",
    problems: ["at/on", "z"].map((field) => ({ where: `${where}/${field}`, message: "Gone." })),
  });
  fireEvent.click(row("Spare"));
  press("Delete");
  await settle();
  // Once, though it names the face twice.
  expect(screen.getByRole("region", { name: "Won't work any more" }).textContent).toMatch(
    /PinGone\.$/,
  );
  press("Enter");
  expect(useWindow.getState().notice).toMatch(/Pin needs a look\.$/);
  act(() => void undo());

  fireEvent.click(row("Arm"));
  press("Delete");
  await settle();
  press("Enter");
  expect(joints()).toEqual([]);
});
