import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { Position, Sketch } from "@/format";
import { putImport } from "@/importing/mode";
import { useImport } from "@/importing/state";
import { canUndo, currentDocument, undo } from "@/state/file";
import type { Linework } from "@/state/linework";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { ORIGIN_PLANES, toPixel } from "../plane";
import { useSketch } from "../state";
import { drawingTools } from "../tools";
import { useEditing } from "../tools/editing/editing";
import { useBringing } from "./state";

const user = userEvent.setup({ delay: null });
const [WIDTH, HEIGHT] = [800, 600];
const view = () => screen.getByRole("region", { name: "3D view" });

/** A square of 40 by 20 with a hole, that starts at 100, 100. */
const plate: Linework = {
  name: "plate",
  points: [
    [100, 100],
    [140, 100],
    [140, 120],
    [100, 120],
    [110, 110],
  ],
  smooth: [],
  shapes: [
    { kind: "line", start: 0, end: 1 },
    { kind: "line", start: 1, end: 2 },
    { kind: "line", start: 2, end: 3 },
    { kind: "line", start: 3, end: 0 },
    { kind: "circle", center: 4, radius: 3 },
  ],
  box: [100, 100, 140, 120],
  unit: "mm",
  likely: "mm",
  keeps_place: true,
  warnings: ["Left out: 2 texts."],
};

let answer: Partial<Linework> | string;
beforeEach(() => {
  Element.prototype.setPointerCapture = () => {};
  useSketch.setState(useSketch.getInitialState(), true);
  useImport.setState(useImport.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: WIDTH / HEIGHT });
  openForTest();
  answer = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      typeof answer === "string"
        ? new Response(answer, { status: 400 })
        : new Response(JSON.stringify({ ...plate, ...answer })),
    ),
  );
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
});
afterEach(() => {
  for (const tool of drawingTools.values()) tool.leave?.();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const startSketch = () => user.keyboard("s{Enter}");
const put = (name = "plate.dxf") => act(() => putImport(new File(["x"], name)));
const panel = () => screen.queryByRole("form", { name: "Import" });
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const field = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${name}`) });
async function type(name: string, text: string) {
  act(() => field(name).focus());
  await user.keyboard(`{Control>}a{/Control}${text}{Enter}`);
}
const choose = (label: string, value: string) =>
  act(
    async () =>
      void fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } }),
  );
const sketches = () =>
  (currentDocument()?.steps ?? []).filter((step): step is Sketch => step.kind === "sketch");
const sketch = () => sketches()[0]!;
const xs = () => sketch().points.map(({ at }) => at[0]);
const said = () => useWindow.getState().notice;
async function click(at: Position) {
  const { x, y } = toPixel(ORIGIN_PLANES.XY!, at, lensOf(view()));
  const spot = { clientX: x, clientY: y, button: 0 };
  fireEvent.pointerMove(view(), spot);
  await act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  fireEvent.pointerDown(view(), { ...spot, buttons: 1 });
  fireEvent.pointerUp(view(), spot);
}

test("a drawing goes into the open sketch as one piece, and one undo takes it back", async () => {
  await startSketch();
  await put();
  expect(fetch).toHaveBeenCalledWith("/drawings?name=plate.dxf&folder=folder", expect.anything());
  expect(panel()?.textContent).toContain("4 lines, 1 circle");
  expect(panel()?.textContent).toContain("Left out: 2 texts.");
  expect([field("Width").value, field("Height").value]).toEqual(["40", "20"]);
  expect(sketch().shapes).toEqual([]);
  await user.keyboard("{Enter}");
  expect(panel()).toBeNull();
  expect(sketch().shapes).toHaveLength(5);
  expect(new Set(sketch().shapes.map(({ drawing }) => drawing))).toEqual(new Set(["plate"]));
  expect(xs()).toEqual([100, 140, 140, 100, 110]);
  expect(useEditing.getState().selected).toHaveLength(5);
  expect(said()).toContain("Imported 5 shapes from plate.dxf as one piece.");
  await act(async () => undo());
  expect(sketch().shapes).toEqual([]);
  expect(sketch().points).toEqual([]);

  // While new lines are construction lines, so are these.
  await user.keyboard("q");
  await put();
  await user.keyboard("{Enter}");
  expect(sketch().shapes.map(({ construction }) => construction)).toEqual(Array(5).fill(true));
});

test("without a sketch it asks for a plane first", async () => {
  await put();
  expect(screen.getByRole("form", { name: "New sketch" })).toBeTruthy();
  await press("XZ plane");
  expect(sketch().on).toBe("XZ");
  await press("OK");
  expect(sketch().shapes).toHaveLength(5);
});

test("Esc takes the sketch that was started for it away too", async () => {
  await put();
  await user.keyboard("{Escape}");
  expect(useBringing.getState().draft).toBeUndefined();
  await put();
  await press("XY plane");
  expect(sketches()).toHaveLength(1);
  await user.keyboard("{Escape}");
  expect(sketches()).toEqual([]);
  expect(useSketch.getState().open).toBeUndefined();
});

test("asking for a new sketch while it waits for a plane keeps the drawing", async () => {
  await put();
  await user.keyboard("s");
  await press("XY plane");
  expect(panel()).not.toBeNull();
  await press("Cancel");
  expect(sketches()).toEqual([]);
});

test("a drawing that made way for another tool doesn't come back", async () => {
  await put();
  act(() => runCommand(commandOf("pen")));
  expect(said()).toBe("Open a sketch first.");
  await press("XY plane");
  expect(panel()).not.toBeNull();
  act(() => runCommand(commandOf("pen")));
  expect(panel()).toBeNull();
  expect(useBringing.getState().draft).toBeUndefined();
  await put();
  await press("Cancel");
  expect(sketches()).toHaveLength(1);
});

test("a sketch that was there stays when the import is cancelled", async () => {
  await startSketch();
  await put();
  await press("Cancel");
  expect(panel()).toBeNull();
  expect(useSketch.getState().open?.id).toBe(sketch().id);
  expect(sketch().shapes).toEqual([]);
});

test("the size can be set by unit, by width, and from a known length", async () => {
  answer = { unit: null, likely: "px" };
  await startSketch();
  await put();
  expect(panel()?.textContent).toContain("The file doesn't say how big this is.");
  await choose("Drawn in", "in");
  expect(field("Width").value).toBe("1016");
  await type("Height", "10");
  expect(field("Width").value).toBe("20");
  await choose("Place", "middle");
  await press("Set from a known length");
  // It lands on the corners, which are 10 mm off in x and 5 in y.
  await click([-10.05, -5]);
  await click([10, -5.05]);
  await type("Distance", "80");
  expect(field("Width").value).toBe("80");
  await press("OK");
  expect(xs()).toEqual([-40, 40, 40, -40, -20]);
  expect(sketch().shapes.at(-1)).toMatchObject({ kind: "circle", radius: 6 });
});

test("a size that can't be used stops OK", async () => {
  await startSketch();
  await put();
  await type("Width", "0.01");
  expect(panel()?.textContent).toContain("That is too small.");
  await press("OK");
  expect(sketch().shapes).toEqual([]);
});

test("what the server can't use is said", async () => {
  answer = "That file is broken, or only half there. Export it again.";
  await startSketch();
  await put("plate.svg");
  expect(panel()?.textContent).toContain("That file is broken");
  await user.keyboard("{Escape}");
  expect(panel()).toBeNull();
  expect(useSketch.getState().open).toBeDefined();
});

test("a STEP file can't go into a sketch", async () => {
  await startSketch();
  const asked: string[] = [];
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function pick(
    this: HTMLInputElement,
  ) {
    asked.push(this.accept);
  });
  act(() => runCommand(commandOf("import")));
  expect(asked).toEqual([".dxf,.svg"]);
  await put("motor.step");
  expect(fetch).not.toHaveBeenCalled();
  expect(said()).toContain("Finish the sketch first.");
});

test("letting go makes every line loose, as one step", async () => {
  await startSketch();
  await put();
  await press("OK");
  act(() => useEditing.setState({ selected: [] }));
  await press("plate");
  expect(useEditing.getState().selected).toHaveLength(5);
  await press("Let go");
  expect(sketch().shapes.some(({ drawing }) => drawing)).toBe(false);
  expect(screen.queryByRole("button", { name: "Let go" })).toBeNull();
  await act(async () => undo());
  expect(sketch().shapes.every(({ drawing }) => drawing === "plate")).toBe(true);
  expect(canUndo()).toBe(true);
});
