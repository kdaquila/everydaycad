import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import type { EcadFile, Extrude, Sketch } from "@/format";
import { select } from "@/model/selection";
import { startPlacing } from "@/plane/mode";
import { usePlane } from "@/plane/state";
import { type ExportedFile, type ServerState, useServer } from "@/server/store";
import { openDocument, renameDocument } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { fileNameFor } from "./mode";
import { isExporting, useExport } from "./state";

const sketch: Sketch = {
  id: "drawn",
  name: "Drawn",
  kind: "sketch",
  on: "XY",
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
};
const push = (part: string): Extrude => ({
  id: `${part}-push`,
  name: `Push ${part}`,
  kind: "extrude",
  part,
  operation: "new",
  sketch: "drawn",
  extent: { kind: "distance", distance: 10 },
});
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "hinge",
      name: "Hinge: 2/3",
      parts: [
        { id: "plate", name: "Plate" },
        { id: "arm", name: "Arm" },
        { id: "idea", name: "Idea" },
      ],
      steps: [sketch, push("plate"), push("arm")],
      joints: [],
    },
    { id: "other", name: "Other", parts: [], steps: [], joints: [] },
  ],
};

let exportParts: ReturnType<typeof vi.fn<ServerState["exportParts"]>>;
let saved: string[];

beforeEach(() => {
  openForTest(file);
  useExport.setState(useExport.getInitialState(), true);
  usePlane.setState(usePlane.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  select(null);
  exportParts = vi.fn<ServerState["exportParts"]>(() =>
    Promise.resolve({ data: new Uint8Array([1, 2, 3]) }),
  );
  useServer.setState({ exportParts });
  saved = [];
  URL.createObjectURL = () => "blob:test";
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click(
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
  render(<App />);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const start = () => act(() => runCommand(commandOf("export")));
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => fireEvent.click(button(name));
const ok = () => act(async () => press("OK"));
const panel = () => screen.queryByRole("form", { name: "Export" });
const key = (name: string) =>
  act(async () => onKeyDown(new KeyboardEvent("keydown", { key: name })));
const fineness = () => screen.getByLabelText<HTMLSelectElement>("Fineness");
const said = () => useWindow.getState().notice;

test("everything goes into one STEP file, except a part that nothing makes yet", async () => {
  start();
  expect(button("All parts").ariaPressed).toBe("true");
  expect(panel()?.textContent).toContain("2 parts: Plate, Arm");
  expect(panel()?.textContent).toContain("Not Idea, as nothing makes it yet.");
  await ok();
  expect(exportParts).toHaveBeenCalledWith({ format: "step", parts: ["plate", "arm"] });
  expect(saved).toEqual(["Hinge 2 3.step"]);
  expect(said()).toContain("Exported 2 parts");
  expect(panel()).toBeNull();
});

test("the part that something is selected on goes by itself, under its own name", async () => {
  select({ kind: "face", part: "arm", name: "arm/top" });
  start();
  expect(button("Selected").ariaPressed).toBe("true");
  await ok();
  expect(exportParts).toHaveBeenCalledWith({ format: "step", parts: ["arm"] });
  expect(saved).toEqual(["Arm.step"]);
});

test("parts can still be selected while the panel is open", async () => {
  start();
  press("Selected");
  expect(button("OK").ariaDisabled).toBe("true");
  act(() => select({ kind: "part", part: "plate", name: "" }));
  act(() => select({ kind: "part", part: "arm", name: "" }, true));
  expect(panel()?.textContent).toContain("2 parts: Plate, Arm");
  act(() => select({ kind: "part", part: "idea", name: "" }));
  expect(button("OK").ariaDisabled).toBe("true");
});

test("STL asks how fine, and says its units", async () => {
  exportParts.mockResolvedValue({ data: new Uint8Array(1), triangles: 12_345 });
  start();
  expect(screen.queryByLabelText("Fineness")).toBeNull();
  press("STL");
  expect(panel()?.textContent).toContain("in mm");
  fireEvent.change(screen.getByLabelText("Fineness"), { target: { value: "fine" } });
  expect(panel()?.textContent).toContain("At most 0.01 mm off");
  await ok();
  expect(exportParts).toHaveBeenCalledWith({
    format: "stl",
    parts: ["plate", "arm"],
    fineness: "fine",
  });
  expect(said()).toContain("12,345 triangles");
  start(); // The next one starts with the same choices.
  expect(button("STL").ariaPressed).toBe("true");
});

test("3MF starts on Normal, and is saved with its own ending", async () => {
  exportParts.mockResolvedValue({ data: new Uint8Array(1), triangles: 1040 });
  start();
  press("3MF");
  expect(fineness().value).toBe("normal");
  await ok();
  expect(exportParts).toHaveBeenCalledWith({
    format: "3mf",
    parts: ["plate", "arm"],
    fineness: "normal",
  });
  expect(said()).toContain("as Hinge 2 3.3mf");
});

test("glTF starts on Fine, and has a choice of its own", async () => {
  exportParts.mockResolvedValue({ data: new Uint8Array(1), triangles: 1040 });
  start();
  press("glTF");
  expect(fineness().value).toBe("fine");
  press("STL");
  expect(fineness().value).toBe("normal");
  press("glTF");
  fireEvent.change(fineness(), { target: { value: "coarse" } });
  expect(panel()?.textContent).toContain("At most 0.5 mm off, and 30°");
  await ok();
  expect(exportParts).toHaveBeenCalledWith({
    format: "glb",
    parts: ["plate", "arm"],
    fineness: "coarse",
  });
  expect(said()).toContain("1,040 triangles");
  start();
  expect(fineness().value).toBe("coarse");
  press("STL");
  expect(fineness().value).toBe("normal");
});

test("a part with a problem is named in the panel, and nothing is saved", async () => {
  const about = 'Nothing was exported, because "Arm" has a problem.';
  const problems = [{ where: "documents/hinge/steps/arm-push", message: "It misses." }];
  exportParts.mockResolvedValue({ about, problems });
  start();
  await ok();
  expect(saved).toEqual([]);
  expect(panel()?.textContent).toContain(`${about}Push armIt misses.`);
  press("glTF"); // That is another question.
  expect(panel()?.textContent).not.toContain(about);
});

test("nothing is saved once the panel is closed, and it can't be asked for twice", async () => {
  let resolve: ((made: ExportedFile) => void) | undefined;
  exportParts.mockReturnValue(new Promise((done) => (resolve = done)));
  const stopExport = vi.fn<() => void>();
  useServer.setState({ stopExport });
  start();
  await ok();
  expect(button("OK").ariaDisabled).toBe("true");
  await ok();
  expect(exportParts).toHaveBeenCalledTimes(1);
  press("Selected");
  expect(said()).toBe("It is being made. This can take a moment.");
  expect(button("Selected").ariaPressed).not.toBe("true");
  press("Cancel");
  expect(stopExport).toHaveBeenCalledTimes(1);
  await act(async () => resolve?.({ data: new Uint8Array(1) }));
  expect(saved).toEqual([]);
});

test("Enter exports, Esc closes it, and so do another tool and another document", async () => {
  start();
  await key("Enter");
  expect(saved).toHaveLength(1);
  start();
  await key("Escape");
  expect(isExporting()).toBe(false);
  start();
  act(() => startPlacing("plane"));
  expect(isExporting()).toBe(false);
  start(); // What is being made isn't in the file yet.
  expect(isExporting()).toBe(false);
  expect(said()).toBe("Finish the plane first.");
  press("Cancel");
  start();
  act(() => renameDocument("hinge", "Door"));
  expect(isExporting()).toBe(true);
  act(() => openDocument("other"));
  expect(isExporting()).toBe(false);
  start();
  expect(said()).toBe("There's nothing to export yet.");
});

test("a file name fits every computer", () => {
  expect(fileNameFor('  ..a<b>:"c"/d\\e|f?g*\n', "stl")).toBe("a b c d e f g.stl");
  expect(fileNameFor("???", "glb")).toBe("Parts.glb");
  expect(fileNameFor("Säge 😀", "step")).toBe("Säge 😀.step");
});

test("clicking the other choice while it is being made doesn't lose the file", async () => {
  let resolve: ((made: ExportedFile) => void) | undefined;
  exportParts.mockReturnValue(new Promise((done) => (resolve = done)));
  start();
  await ok();
  press("Selected");
  await act(async () => resolve?.({ data: new Uint8Array(1) }));
  expect(saved).toHaveLength(1);
  expect(isExporting()).toBe(false);
});

test("a mesh can't be in a STEP file, and the panel says why", async () => {
  const [home, other] = file.documents;
  const scan = { id: "scan", name: "Scan" };
  openForTest({
    ...file,
    documents: [
      {
        ...home!,
        parts: [...home!.parts, scan],
        steps: [
          ...home!.steps,
          { ...scan, kind: "mesh", part: "scan", file: "s-0a1b2c3d.stl", unit: "mm" },
        ],
      },
      other!,
    ],
  });
  useServer.setState({ exportParts });
  start();
  press("STEP");
  const form = screen.getByRole("form", { name: "Export" });
  expect(form.textContent).toContain('"Scan" is a mesh. STEP only holds exact shapes.');
  expect(button("OK").ariaDisabled).toBe("true");
  press("STL");
  expect(form.textContent).not.toContain("is a mesh");
  press("SVG");
  act(() => select({ kind: "spot", part: "scan", name: "1 2 3" }));
  expect(form.textContent).toContain(
    '"Scan" is a mesh. It has no flat faces to take an outline of',
  );
  act(() => select(null));
  press("STL");
  await ok();
  expect(exportParts).toHaveBeenCalledWith(
    expect.objectContaining({ format: "stl", parts: ["plate", "arm", "scan"] }),
  );
});

const drawn = { kind: "step", part: "", name: "drawn" } as const;
const outlined = (size: [number, number]) => ({ data: new Uint8Array(3), size });

test("a selected sketch goes in an SVG, and its size shows before OK", async () => {
  exportParts.mockResolvedValue(outlined([80, 50.5]));
  select(drawn);
  await act(async () => start());
  expect(button("SVG").ariaPressed).toBe("true");
  expect(exportParts).toHaveBeenCalledWith({
    format: "svg",
    outline: { kind: "sketch", name: "drawn" },
  });
  expect(panel()?.textContent).toContain("80 × 50.5 mm");
  expect(saved).toEqual([]);
  await ok();
  expect(exportParts).toHaveBeenCalledTimes(1);
  expect(saved).toEqual(["Drawn.svg"]);
  expect(said()).toContain("Exported Drawn, 80 × 50.5 mm.");
});

test("a face can be picked while the panel is open, but only one", async () => {
  exportParts.mockResolvedValue(outlined([10, 10]));
  start();
  await act(async () => press("DXF"));
  expect(panel()?.textContent).toContain("Click a flat face in the view, or a sketch in the list.");
  expect(button("OK").ariaDisabled).toBe("true");
  expect(exportParts).not.toHaveBeenCalled();
  const top = { kind: "face", part: "arm", name: "arm-push/top" } as const;
  await act(async () => select(top));
  expect(exportParts).toHaveBeenCalledWith({ format: "dxf", outline: top });
  await act(async () => select(drawn, true));
  expect(panel()?.textContent).toContain("Select only one sketch or flat face.");
  await act(async () => select({ kind: "part", part: "arm", name: "" }));
  expect(button("OK").ariaDisabled).toBe("true");
  await act(async () => select(top));
  await ok();
  expect(saved).toEqual(["Top of Push arm.dxf"]);
});

test("only the outline of what is selected now counts, and it follows the file", async () => {
  const answers: ((made: Awaited<ReturnType<ServerState["exportParts"]>>) => void)[] = [];
  exportParts.mockImplementation(() => new Promise((done) => answers.push(done)));
  select(drawn);
  start();
  expect(panel()?.textContent).toContain("Working out the size…");
  expect(button("OK").ariaDisabled).toBe("true");
  act(() => renameDocument("hinge", "Door"));
  expect(answers).toHaveLength(2);
  await act(async () => answers[0]?.(outlined([1, 1])));
  expect(panel()?.textContent).not.toContain("1 × 1 mm");
  const problems = [{ where: "documents/hinge/steps/drawn", message: "A line has no length." }];
  await act(async () => answers[1]?.({ about: "Nothing was exported.", problems }));
  expect(panel()?.textContent).toContain("DrawnA line has no length.");
  expect(button("OK").ariaDisabled).toBe("true");
  press("STEP");
  expect(panel()?.textContent).not.toContain("Nothing was exported.");
});
