import { rowForTest } from "@/list/rowForTest";
import { useExtrude } from "@/extrude/state";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import { editExtrude } from "@/extrude/mode";
import type { EcadFile, Sketch } from "@/format";
import { showDocument } from "@/leaving/moves";
import { describe as say } from "@/model/names";
import { select } from "@/model/selection";
import { useServer } from "@/server/store";
import type { FoundSolid } from "@/state/edits";
import { canUndo, currentDocument, openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { editImport, putImport } from "./mode";
import { type Found, useImport } from "./state";

const redSteel = {
  name: "Red steel",
  finish: "steel" as const,
  color: "#ff0000",
};
const solid = (name: string, more: Partial<FoundSolid> = {}): FoundSolid => ({
  name,
  solid: name,
  material: "plain",
  made: null,
  ...more,
});
const OLD = "kit-0a1b2c3d.step";
const NEW = "kit-4e5f6a7b.step";
const step = (id: string, name: string) =>
  ({ id, name, kind: "import", part: id, file: OLD, solid: name }) as const;
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "motor", name: "Drive" },
        { id: "arm", name: "Arm" },
      ],
      steps: [step("motor", "Motor"), step("arm", "Arm")],
      joints: [],
    },
    { id: "e", name: "E", parts: [], steps: [], joints: [] },
  ],
};

/** What the server is asked to compare, and what it finds. */
let elsewhere: Record<string, string>;
/** What the server says about each file, by its name there or the one it is sent with. */
let answers: Record<
  string,
  { name: string; solids: FoundSolid[]; mesh?: Found["mesh"]; warnings?: string[] } | string
>;

const COMPARE = "/imports/compare?folder=folder";

beforeEach(() => {
  openForTest(file);
  useImport.setState(useImport.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  select(null);
  answers = { [OLD]: { name: OLD, solids: [solid("Motor"), solid("Arm")] } };
  elsewhere = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (address: string) => {
      if (address === COMPARE)
        return new Response(JSON.stringify({ names: elsewhere, problem: null }));
      const name = decodeURIComponent(
        address.replace(/^\/imports(?:\/|\?name=)|[?&]folder=folder$/g, ""),
      );
      const answer = answers[name] ?? "That isn't here.";
      return typeof answer === "string"
        ? new Response(answer, { status: 400 })
        : new Response(JSON.stringify({ warnings: [], ...answer }));
    }),
  );
  render(<App />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const put = (name: string) => act(() => putImport(new File(["x"], name)));
const panel = () => screen.queryByRole("form", { name: "Import" });
const button = (name: string) => screen.getByRole("button", { name });
/** The button that brings it in, which is called after what it does. */
const bring = () => screen.getByRole("button", { name: /^(Import|Update)$/ });
const press = (name: string) => act(async () => void fireEvent.click(button(name)));
const choose = (label: string, value: string) =>
  act(
    async () =>
      void fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } }),
  );
const key = (name: string) =>
  act(async () => onKeyDown(new KeyboardEvent("keydown", { key: name })));
const steps = () => currentDocument()?.steps ?? [];
const parts = () => currentDocument()?.parts.map(({ name }) => name);
const said = () => useWindow.getState().notice;

test("the command asks for a file, and nothing opens before there is one", async () => {
  const asked: string[] = [];
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function click(
    this: HTMLInputElement,
  ) {
    asked.push(`${this.type} ${this.accept}`);
  });
  act(() => runCommand(commandOf("import")));
  expect(asked).toEqual(["file .step,.stp,.stl,.obj,.dxf,.svg"]);
  expect(panel()).toBeNull();
});

test("each solid becomes a part, in one step", async () => {
  answers["Side plate.stp"] = {
    name: "side-plate-11112222.step",
    solids: [solid("Rod", { material: null, made: redSteel }), solid("", { solid: "solid" })],
    warnings: ["2 faces left out, as they aren't part of a solid."],
  };
  await put("Side plate.stp");
  expect(fetch).toHaveBeenCalledWith(
    "/imports?name=Side%20plate.stp&folder=folder",
    expect.anything(),
  );
  expect(panel()?.textContent).toContain("2 new parts: Rod, Side plate");
  expect(panel()?.textContent).toContain("2 faces left out");
  expect(canUndo()).toBe(false);
  await act(async () => void fireEvent.click(bring()));
  expect(panel()).toBeNull();
  expect(parts()).toEqual(["Drive", "Arm", "Rod", "Side plate"]);
  expect(currentDocument()?.parts[2]).toMatchObject({ material: "red-steel" });
  expect(openFile()?.materials).toEqual([{ id: "red-steel", ...redSteel }]);
  expect(said()).toBe("Imported 2 parts from Side plate.stp.");
  act(() => void undo());
  expect(openFile()).toEqual(file);
});

test("what the server can't use is said, and Import does nothing", async () => {
  answers["a.step"] = "There is no solid in that STEP file.";
  await put("a.step");
  expect(panel()?.textContent).toContain("There is no solid in that STEP file.");
  expect(bring().ariaDisabled).toBe("true");
  await key("Enter");
  expect(canUndo()).toBe(false);
  await key("Escape");
  expect(panel()).toBeNull();
});

test("a file with the name of one in use is a newer version of it", async () => {
  answers["kit.step"] = {
    name: NEW,
    solids: [solid("Motor"), solid("Shoulder"), solid("Leg")],
  };
  await put("kit.step");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "This is" }).value).toBe(OLD);
  expect(panel()?.textContent).toContain("New shape: Drive");
  expect(panel()?.textContent).toContain("2 new parts: Shoulder, Leg");
  expect(panel()?.textContent).toContain("The solid of 1 part isn't in this file.");
  await choose("Arm", "Shoulder");
  expect(panel()?.textContent).not.toContain("isn't in this file");
  expect(panel()?.textContent).toContain("1 new part: Leg");
  await key("Enter");
  expect(parts()).toEqual(["Drive", "Arm", "Leg"]);
  expect(steps()).toMatchObject([
    { id: "motor", file: NEW, solid: "Motor" },
    { id: "arm", file: NEW, solid: "Shoulder" },
    { id: "leg", file: NEW, solid: "Leg" },
  ]);
  expect(said()).toBe("Updated 2 parts, 1 part new.");
  act(() => void undo());
  expect(openFile()).toEqual(file);
});

test("one that is left for later keeps the name that it can't find", async () => {
  answers["kit.step"] = { name: NEW, solids: [solid("Motor"), solid("Leg")] };
  await put("kit.step");
  await act(async () => void fireEvent.click(bring()));
  expect(steps()[1]).toMatchObject({ file: NEW, solid: "Arm" });
  expect(said()).toBe("Updated 1 part, 1 part new, 1 not in it any more.");
});

const onTop = {
  id: "up",
  name: "Up",
  kind: "sketch",
  part: "motor",
  on: "motor/flat z 4",
  points: [],
  shapes: [],
  constraints: [],
  dimensions: [],
} as const satisfies Sketch;
const withSketch: EcadFile = {
  ...file,
  documents: file.documents.map((document) =>
    document.id === "d"
      ? {
          ...document,
          steps: [...document.steps, onTop],
        }
      : document,
  ),
};

test("a name that would mean another face is lost instead", async () => {
  openForTest(withSketch);
  answers["kit.step"] = { name: NEW, solids: [solid("Motor"), solid("Arm")] };
  elsewhere = { "motor/flat z 4": "motor/flat z 4 at 1 1 4 size 9" };
  await put("kit.step");
  const asked = vi.mocked(fetch).mock.calls.find(([address]) => address === COMPARE);
  const sent = asked?.[1]?.body;
  expect(typeof sent === "string" && JSON.parse(sent)).toEqual({
    before: OLD,
    now: NEW,
    steps: [{ step: "motor", before: "Motor", now: "Motor", names: ["motor/flat z 4"] }],
  });
  await act(async () => void fireEvent.click(bring()));
  expect(steps()[2]).toMatchObject({ on: "motor/flat z 4 at 1 1 4 size 9" });
  act(() => void undo());
  expect(openFile()).toEqual(withSketch);
});

test("a comparison that failed is tried again with the file", async () => {
  openForTest(withSketch);
  answers["kit.step"] = { name: NEW, solids: [solid("Motor"), solid("Arm")] };
  const { fetch: usual } = globalThis;
  let isDown = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (address: string) =>
      isDown && address === COMPARE ? new Response("Not now.", { status: 503 }) : usual(address),
    ),
  );
  await put("kit.step");
  expect(panel()?.textContent).toContain("Pick the file again.");
  expect(bring().ariaDisabled).toBe("true");
  isDown = false;
  await put("kit.step");
  await act(async () => void fireEvent.click(bring()));
  expect(steps()[0]).toMatchObject({ file: NEW });
});

test("it waits until the older file is known, as nothing is guessed", async () => {
  const { fetch: usual } = globalThis;
  let done: (() => void) | undefined;
  const slow = async (address: string) => {
    if (address === `/imports/${OLD}?folder=folder`)
      await new Promise<void>((resolve) => (done = resolve));
    return usual(address);
  };
  vi.stubGlobal("fetch", vi.fn(slow));
  answers["kit.step"] = { name: NEW, solids: [solid("Motor")] };
  await put("kit.step");
  expect(bring().ariaDisabled).toBe("true");
  await key("Enter");
  expect(canUndo()).toBe(false);
  await act(async () => done?.());
  await act(async () => void fireEvent.click(bring()));
  expect(steps()[0]).toMatchObject({ file: NEW });
});

test("without the older file, it says that nothing was compared", async () => {
  answers = { "kit.step": { name: NEW, solids: [solid("Motor")] } };
  await put("kit.step");
  expect(panel()?.textContent).toContain("nothing to compare with");
  await act(async () => void fireEvent.click(bring()));
  expect(steps()[0]).toMatchObject({ file: NEW });
});

test("it can still be something new", async () => {
  answers["kit.step"] = { name: NEW, solids: [solid("Motor")] };
  await put("kit.step");
  await choose("This is", "");
  await act(async () => void fireEvent.click(bring()));
  expect(steps().map(({ id }) => id)).toEqual(["motor", "arm", "motor-2"]);
  expect(steps()[0]).toMatchObject({ file: OLD });
});

test("only the last file that was picked counts", async () => {
  let done: ((response: Response) => void) | undefined;
  vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => (done = resolve)));
  answers["b.step"] = { name: "b-11112222.step", solids: [solid("B")] };
  act(() => void putImport(new File(["x"], "a.step")));
  expect(panel()?.textContent).toContain("Reading the file…");
  await put("b.step");
  await act(async () =>
    done?.(new Response(JSON.stringify({ name: "a-1.step", solids: [solid("A")], warnings: [] }))),
  );
  expect(panel()?.textContent).toContain("1 new part: B");
});

test("a double-click on the step picks another solid of the same file", async () => {
  await act(async () => void fireEvent.doubleClick(rowForTest("steps", "Arm")));
  expect(panel()?.textContent).toContain(OLD);
  await key("Enter");
  expect(canUndo()).toBe(false);
  await act(async () => void fireEvent.doubleClick(rowForTest("steps", "Arm")));
  await choose("Arm", "Motor");
  await act(async () => void fireEvent.click(bring()));
  expect(steps()[1]).toMatchObject({ file: OLD, solid: "Motor" });
  expect(parts()).toEqual(["Drive", "Arm"]);
});

test("a problem with the file or the solid opens the panel", async () => {
  answers = {};
  act(() =>
    useServer.setState({
      solids: {
        name: "test.ecad.json",
        revision: "1",
        parts: [],
        sketches: [],
        planes: [],
        problems: [{ where: "documents/d/steps/arm/file", message: "It isn't there." }],
      },
    }),
  );
  await press("Pick again: Arm");
  expect(panel()?.textContent).toContain("That isn't here.");
  expect(button("Newer version…")).toBeTruthy();
});

test("going to another document closes the panel, and brings in nothing", async () => {
  answers["a.step"] = { name: "a-11112222.step", solids: [solid("A")] };
  await put("a.step");
  act(() => showDocument({ id: "e", name: "E" }));
  expect(panel()).toBeNull();
  expect(openFile()).toEqual(file);
});

test("it takes the place of another tool", async () => {
  openForTest({
    ...file,
    documents: [
      {
        ...file.documents[0]!,
        steps: [
          {
            id: "push",
            name: "Push",
            kind: "extrude",
            part: "arm",
            operation: "new",
            sketch: "none",
            extent: { kind: "distance", distance: 1 },
          },
        ],
      },
    ],
  });
  act(() => editExtrude("push"));
  await put("a.step");
  expect(useExtrude.getState().draft).toBeUndefined();
  expect(panel()).not.toBeNull();
});

const face = (name: string) =>
  say({ kind: "face", part: "motor", name: `motor/${name}` }, currentDocument());

test("faces are called what they are", () => {
  expect(face("flat z 4")).toBe("Flat face of Drive");
  expect(face("hole z 20 10 d 8")).toBe("Hole of Drive");
  expect(face("curved at 1 2 3 size 4")).toBe("Curved face of Drive");
  const alone = { kind: "face", part: "", name: "motor/flat z 4" } as const;
  expect(say(alone, currentDocument())).toBe("Flat face of Drive");
  const edge = { kind: "edge", part: "motor", name: "motor/edge at 0 0 0 size 4" } as const;
  expect(say(edge, currentDocument())).toBe("Edge of Drive");
});

const mesh = (name: string, size: [number, number, number] = [4, 2, 1.5]) => ({
  name,
  solids: [],
  mesh: { size, triangles: 1200 },
});
const meshes = () => steps().filter((each) => each.kind === "mesh");

test("a mesh asks for its unit, and shows its size before it comes in", async () => {
  answers["My scan.stl"] = { ...mesh("my-scan-0a1b2c3d.stl"), warnings: ["It has gaps."] };
  await put("My scan.stl");
  expect(panel()?.textContent).toContain("A mesh of 1,200 triangles");
  expect(panel()?.textContent).toContain("The file doesn't say its unit.");
  expect(panel()?.textContent).toContain("4 × 2 × 1.5");
  expect(panel()?.textContent).toContain("It has gaps.");
  expect(bring().ariaDisabled).toBe("true");
  await act(async () => void fireEvent.click(bring()));
  expect(said()).toBe("Pick the unit first.");
  await choose("Made in", "in");
  expect(panel()?.textContent).toContain("101.6 × 50.8 × 38.1 mm");
  await choose("Made in", "cm");
  expect(panel()?.textContent).toContain("40 × 20 × 15 mm");
  expect(canUndo()).toBe(false);
  await act(async () => void fireEvent.click(bring()));
  expect(panel()).toBeNull();
  expect(parts()).toEqual(["Drive", "Arm", "My scan"]);
  expect(meshes()).toEqual([
    {
      id: "my-scan",
      name: "My scan",
      kind: "mesh",
      part: "my-scan",
      file: "my-scan-0a1b2c3d.stl",
      unit: "cm",
    },
  ]);
  act(() => void undo());
  expect(openFile()).toEqual(file);
});

test("a unit that makes no sense is refused", async () => {
  answers["a.obj"] = mesh("a-0a1b2c3d.obj", [2000, 10, 10]);
  await put("a.obj");
  await choose("Made in", "m");
  await act(async () => void fireEvent.click(bring()));
  expect(said()).toBe("That is over 1 km. Pick another unit.");
  await choose("Made in", "mm");
  await act(async () => void fireEvent.click(bring()));
  expect(meshes()).toHaveLength(1);
});

test("the unit can be changed later, and a newer file takes the place of a mesh", async () => {
  answers["scan.stl"] = mesh("scan-0a1b2c3d.stl");
  answers["scan-0a1b2c3d.stl"] = answers["scan.stl"];
  await put("scan.stl");
  await choose("Made in", "mm");
  await act(async () => void fireEvent.click(bring()));
  await act(async () => editImport("scan"));
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Made in" }).value).toBe("mm");
  await choose("Made in", "in");
  await act(async () => void fireEvent.click(bring()));
  expect(meshes()).toMatchObject([{ unit: "in" }]);

  // The next one with that name is most likely a newer version, and in the same unit.
  answers["scan.stl"] = mesh("scan-4e5f6a7b.stl");
  await put("scan.stl");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "This is" }).value).toBe(
    "scan-0a1b2c3d.stl",
  );
  expect(panel()?.textContent).not.toContain("A newer kit");
  await act(async () => void fireEvent.click(bring()));
  expect(meshes()).toMatchObject([{ id: "scan", file: "scan-4e5f6a7b.stl", unit: "in" }]);
  expect(said()).toBe("Updated scan from scan.stl.");
});

test("a mesh and solids can't take each other's place", async () => {
  answers["scan.stl"] = mesh("scan-0a1b2c3d.stl");
  await act(async () => editImport("motor"));
  await put("scan.stl");
  expect(panel()?.textContent).toContain("a mesh can't take its place");
  await act(async () => void fireEvent.click(bring()));
  expect(openFile()).toEqual(file);
});
