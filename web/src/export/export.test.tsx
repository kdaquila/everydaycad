import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import type { EcadFile, Extrude, Joint, Sketch } from "@/format";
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
  version: 1,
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
const field = (name: string | RegExp) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string | RegExp, value: string) =>
  fireEvent.change(field(name), { target: { value } });
const pickMotion = (value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name: "Motion" }), { target: { value } });
const askedMotion = () => exportParts.mock.lastCall?.[0].motion;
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

test("only STL asks how fine, and says its units", async () => {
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

test("a joint can move in a glTF file, from limit to limit or as typed", async () => {
  const [home, other] = file.documents;
  const joints: Joint[] = [
    {
      id: "pin",
      name: "Pin",
      kind: "revolute",
      parts: ["plate", "arm"],
      at: [0, 0, 0],
      direction: [0, 0, 1],
      limits: { min: -10, max: "wide" },
    },
    {
      id: "drawer",
      name: "Drawer",
      kind: "slider",
      parts: ["plate", "arm"],
      places: [{ at: { kind: "point", on: "origin" } }],
    },
  ];
  act(() => openForTest({ ...file, documents: [{ ...home!, joints }, other!] }));
  start();
  expect(screen.queryByLabelText("Motion")).toBeNull(); // Only for glTF.
  press("glTF");
  await ok();
  expect(askedMotion()).toBeUndefined();

  start();
  pickMotion("turn pin");
  expect([field("Where it starts"), field("Where it ends")].map((it) => it.placeholder)).toEqual([
    "-10",
    "wide",
  ]);
  await ok();
  expect(askedMotion()).toEqual({ joint: "pin", moves: "turn", seconds: 2 });

  start(); // It is still chosen.
  type("Where it ends", "wide / 2");
  type(/^Takes/, "0");
  expect(button("OK").ariaDisabled).toBe("true");
  type(/^Takes/, "1.5");
  await ok();
  expect(askedMotion()).toEqual({ joint: "pin", moves: "turn", end: "wide / 2", seconds: 1.5 });

  start();
  pickMotion("slide drawer"); // It has no limits to go by.
  expect(button("OK").ariaDisabled).toBe("true");
  type("Where it starts", "0");
  type("Where it ends", "40");
  await ok();
  expect(askedMotion()).toEqual({
    joint: "drawer",
    moves: "slide",
    start: 0,
    end: 40,
    seconds: 1.5,
  });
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
  expect(said()).toBe("There's no part to export yet.");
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
