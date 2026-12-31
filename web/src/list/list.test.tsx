import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { onKeyDown } from "@/commands/shortcuts";
import { startDeleting, whyNotDelete } from "@/deleting/mode";
import { useDeleting } from "@/deleting/state";
import type { EcadFile, Extrude, Step } from "@/format";
import { switchHidden } from "@/hiding/mode";
import { select, useSelection } from "@/model/selection";
import { closePlacing, startPlacing } from "@/plane/mode";
import { usePlane } from "@/plane/state";
import { startSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { useServer } from "@/server/store";
import type { Solids } from "@/server/shapes";
import { currentDocument, openFile, renameStep, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";
import { DeleteTool } from "@/deleting/DeleteTool";
import { PartsList } from "@/window/PartsList";

import { takeAtCursor, whyNotGroup, whyNotRename } from "./actions";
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
const extrude = (id: string, name: string, part: string, from: string): Extrude => ({
  id,
  name,
  kind: "extrude",
  part,
  operation: "new",
  sketch: from,
  extent: { kind: "distance", distance: 10 },
});
const file: EcadFile = {
  version: 2,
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
    within(screen.getByRole("region", { name: "Sketches" })).getByRole("button", {
      name: "Doodle",
    }),
  ).toBeTruthy();
});

/** The names in a section of the list, from the top. */
const namesIn = (section: string) =>
  within(screen.getByRole("region", { name: section }))
    .queryAllByRole("button", { name: /^[A-Z]/ })
    .map((each) => each.textContent)
    .filter((name) =>
      /^(?:Doodle|Slot|Rib|Guide|Slab|Outline|Lid|Spare|Holes|Arm|Lever)/.test(name),
    );
const cut = (id: string, name: string, part: string, from: string, group?: string): Step => ({
  ...extrude(id, name, part, from),
  operation: "cut",
  ...(group && { group }),
});
const withSteps = (...more: Step[]): EcadFile => {
  const [home] = file.documents;
  return { ...file, documents: [{ ...home!, steps: [...home!.steps, ...more] }] };
};

test("a sketch that one part uses is in that part, and one that several use is not", () => {
  act(() => openForTest(withSteps(cut("slot", "Slot", "base", "doodle"))));
  expect(namesIn("Base")).toEqual(
    ["Outline", "Slab", "Lid", "Spare", "Doodle", "Slot"].map((it) =>
      it === "Lid" ? "LidAlso used by Arm" : it,
    ),
  );
  // Without any there is no row for them, and nothing in the file says where it is.
  expect(screen.queryByRole("region", { name: "Sketches" })).toBeNull();
  expect(currentDocument()?.steps.find(({ id }) => id === "doodle")?.part).toBeUndefined();
  act(() =>
    openForTest(
      withSteps(cut("slot", "Slot", "base", "doodle"), cut("rib", "Rib", "arm", "doodle")),
    ),
  );
  expect(namesIn("Sketches")).toEqual(["DoodleUsed by Base, Arm"]);
  // Those are in the reference geometry, and fold with it.
  const reference = screen.getByRole("region", { name: "Reference geometry" });
  expect(within(reference).getByRole("region", { name: "Sketches" })).toBeTruthy();
  row("Doodle").focus();
  fireEvent.click(row("Doodle"));
  press("ArrowLeft");
  press("ArrowLeft");
  press("ArrowLeft");
  press("ArrowLeft");
  expect(screen.queryByRole("region", { name: "Sketches" })).toBeNull();
});

test("a sketch comes before the group of the step that uses it, and goes back once nothing does", async () => {
  const rib = cut("rib", "Rib", "base", "spare", "Holes");
  act(() => openForTest(withSteps(rib, cut("slot", "Slot", "base", "doodle", "Holes"))));
  expect(namesIn("Base").slice(-4)).toEqual(["Doodle", "Holes", "Rib", "Slot"]);
  // It can go in a group with the steps of that part.
  select({ kind: "step", part: "base", name: "slab" });
  select({ kind: "step", part: "", name: "doodle" }, true);
  expect(whyNotGroup()).toBeUndefined();
  act(() => select({ kind: "step", part: "base", name: "slot" }));
  press("Delete");
  await waitFor(() => expect(namesIn("Sketches")).toEqual(["Doodle"]));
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
  // The origin is folded at first.
  press("Home");
  press("ArrowDown");
  press("ArrowRight");
  press("ArrowDown");
  press("ArrowDown");
  expect(chosen()).toEqual(["X"]);
  press("ArrowUp");
  press("ArrowUp");
  press("ArrowLeft");
  press("ArrowDown");
  press("ArrowDown");
  expect(chosen()).toEqual(["doodle"]);
  press("ArrowDown");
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

const inName = (name: string) => screen.getByRole("textbox", { name: `New name for ${name}` });
const inDescription = (name: string) =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Description of ${name}` });
const slab = () => currentDocument()?.steps[1];
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

test("a name and its description are changed together, as one step to undo", () => {
  fireEvent.click(row("Slab"));
  press("F2");
  type(inName("Slab"), "Plate");
  act(() => inDescription("Slab").focus());
  type(inDescription("Slab"), " Cut from one sheet ");
  fireEvent.keyDown(inDescription("Slab"), { key: "Enter", shiftKey: true }); // Another line.
  fireEvent.keyDown(inDescription("Slab"), { key: "Enter" });
  expect(slab()).toMatchObject({ name: "Plate", description: "Cut from one sheet" });
  expect(row("Plate").textContent).toBe("Plate"); // It takes no room in the list.
  act(() => void undo());
  expect(slab()).toEqual(file.documents[0]?.steps[1]);
});

test("parts, joints and steps can be described, but a group of steps can't", () => {
  for (const [name, find] of [
    ["Arm", () => currentDocument()?.parts[1]],
    ["Pin", () => currentDocument()?.joints[0]],
    ["Doodle", () => currentDocument()?.steps.at(-1)],
  ] as const) {
    const line = screen.getByRole("button", { name: new RegExp(`^${name}($|Revolute)`) });
    fireEvent.contextMenu(line);
    fireEvent.click(screen.getByRole("menuitem", { name: "Add description" }));
    expect(document.activeElement).toBe(inDescription(name));
    type(inDescription(name), "Oak");
    act(() => inDescription(name).blur());
    expect(find()).toMatchObject({ name, description: "Oak" });
  }
  fireEvent.contextMenu(row("Doodle"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit description" }));
  expect(inDescription("Doodle").value).toBe("Oak");
  type(inDescription("Doodle"), " ");
  act(() => inDescription("Doodle").blur());
  expect(currentDocument()?.steps.at(-1)).toEqual(file.documents[0]?.steps.at(-1));
  press("g", { ctrlKey: true });
  expect(inName("Group 1")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: /^Description/ })).toBeNull();
});

test("typing a description leaves a name alone that something else changed meanwhile", () => {
  fireEvent.click(row("Slab"));
  press("F2");
  act(() => renameStep("slab", "Plate"));
  type(screen.getByRole("textbox", { name: /^Description/ }), "Oak");
  act(() => inDescription("Plate").focus());
  act(() => inDescription("Plate").blur());
  expect(slab()).toMatchObject({ name: "Plate", description: "Oak" });
});

test("looking at a description with line breaks from Windows changes nothing", () => {
  act(() => renameStep("slab", "Slab", "Oak\r\n4 mm"));
  const before = slab();
  fireEvent.click(row("Slab"));
  press("F2");
  fireEvent.keyDown(inName("Slab"), { key: "Escape" });
  expect(slab()).toBe(before);
});

test("hovering over a row shows its description", async () => {
  act(() => renameStep("slab", "", "Cut from\none sheet"));
  expect(row("Slab").getAttribute("aria-describedby")).toBeTruthy();
  expect(row("Outline").getAttribute("aria-describedby")).toBeNull();
  await userEvent.hover(row("Slab"));
  // One of them is for screen readers, and always there.
  await waitFor(() => expect(screen.getAllByText(/Cut from\s+one sheet/)).toHaveLength(2));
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
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(steps()).not.toContain("lid");
  expect(steps()).toContain("lever");
  expect(useWindow.getState().notice).toMatch(
    /^Deleted Lid\. .* Arm outline and Lever need a look\.$/,
  );
  act(() => void undo());

  fireEvent.click(row("Lid"));
  press("Delete");
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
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

test("what nothing comes after is deleted without asking the engine", () => {
  const [home] = file.documents;
  const steps = home!.steps.slice(0, 6);
  const open = (some: Partial<EcadFile["documents"][number]>) =>
    act(() => openForTest({ ...file, documents: [{ ...home!, steps, joints: [], ...some }] }));
  const remove = (name: string) => {
    fireEvent.click(row(name));
    press("Delete");
  };
  open({});
  remove("Lever");
  expect(currentDocument()?.steps.map(({ id }) => id)).not.toContain("lever");
  expect(useWindow.getState().notice).toBe("Deleted Lever. Ctrl+Z brings it back.");
  expect(showPreview).not.toHaveBeenCalled();

  // Something comes after it, or goes by the whole part.
  const copy: Step = { id: "copy", name: "Copy", kind: "insert", part: "copy", original: "arm" };
  const parts = [...home!.parts, { id: "copy", name: "Copy" }];
  const lever = extrude("lever-2", "Lever 2", "arm", "arm-outline");
  const isStillThere = (id: string) => {
    expect(useDeleting.getState().deletion).toBeDefined();
    expect(currentDocument()?.steps.map((step) => step.id)).toContain(id);
  };
  open({ steps: home!.steps });
  remove("Lever");
  isStillThere("lever");
  open({ joints: home!.joints });
  remove("Lever");
  isStillThere("lever");
  open({ parts, steps: [copy, ...steps, { ...lever, operation: "add" }] });
  remove("Lever 2");
  isStillThere("lever-2");

  // The copy goes along, and something comes after that in its own document.
  const pole = extrude("pole", "Pole", "mast", "ring");
  const other = { id: "e", name: "E", parts: [parts[2]!], steps: [copy, pole], joints: [] };
  act(() => openForTest({ ...file, documents: [{ ...home!, steps, joints: [] }, other] }));
  showPreview.mockClear();
  act(() => startDeleting([{ kind: "part", part: "arm", name: "" }]));
  expect(useDeleting.getState().deletion?.copies).toHaveLength(1);
  expect(useDeleting.getState().deletion?.effects).toBeUndefined();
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

test("the menu of a row copies the id, as two parts can have the same name", async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  fireEvent.contextMenu(row("Arm"));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Copy name/ }));
  vi.unstubAllGlobals();
  expect(writeText).toHaveBeenCalledWith("arm");
  await waitFor(() => expect(useWindow.getState().notice).toBe("Copied arm."));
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
  const field = inName("Pin");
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

const unfoldOrigin = () => fireEvent.click(screen.getByRole("button", { name: "Unfold Origin" }));

test("the planes, axes and point of the origin can't be changed, and say why", () => {
  unfoldOrigin();
  fireEvent.contextMenu(row("XY plane"));
  for (const name of ["Edit", "Rename", "Group", "Delete"]) {
    const item = screen.getByRole("menuitem", { name: new RegExp(`^${name}`) });
    fireEvent.click(item);
  }
  expect(steps()).toEqual(file.documents[0]!.steps.map(({ id }) => id));
  expect(whyNotRename()).toBe("Every document has the XY plane. It can't be renamed.");
  expect(whyNotDelete()).toBe("Every document has the XY plane. It can't be deleted.");
  expect(whyNotGroup()).toBe("Every document has the XY plane. It can't be grouped.");
});

test("a click in the list counts for a tool that asks for a plane, and what it can't use is grey", () => {
  unfoldOrigin();
  act(() => startSketch());
  expect(row("Z axis").getAttribute("aria-disabled")).toBe("true");
  expect(row("Z axis").title).toBe("Pick a plane or a flat face.");
  // It is hidden, but can be picked.
  expect(row("XZ plane").className).not.toContain("opacity-50");
  fireEvent.click(row("Z axis"));
  expect(useSketch.getState().isPicking).toBe(true);
  fireEvent.click(row("XZ plane"));
  const { open } = useSketch.getState();
  expect(currentDocument()?.steps.find(({ id }) => id === open?.id)).toMatchObject({ on: "XZ" });
  act(() => useSketch.setState(useSketch.getInitialState(), true));
});

test("the keyboard can give a tool something from the list too", () => {
  unfoldOrigin();
  act(() => startPlacing("point"));
  row("Reference geometry").focus();
  act(() => useList.setState({ cursor: "reference" }));
  press("ArrowDown");
  press("ArrowDown");
  // That only goes there, and selects nothing.
  expect(chosen()).toEqual([]);
  expect(document.activeElement).toBe(row("Origin point"));
  press("Enter");
  expect(usePlane.getState().draft?.picks).toMatchObject([{ on: "origin", as: "spot" }]);
  // Now Enter is for the panel, also after a click in the list.
  fireEvent.click(row("Origin point"));
  expect(takeAtCursor()).toBe(false);
  act(() => closePlacing());
});

test("one that is selected is where a new sketch goes", () => {
  unfoldOrigin();
  // The keyboard stays where it is once something is hidden.
  row("Z axis").focus();
  fireEvent.click(row("Z axis"));
  act(() => switchHidden());
  expect(chosen()).toEqual([]);
  press("ArrowDown");
  expect(chosen()).toEqual(["XY"]);
  fireEvent.click(row("YZ plane"));
  act(() => startSketch());
  expect(currentDocument()?.steps.at(-1)).toMatchObject({ kind: "sketch", on: "YZ" });
  act(() => useSketch.setState(useSketch.getInitialState(), true));
});
