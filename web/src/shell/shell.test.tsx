import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import type { Combine, EcadFile, Shell, Step } from "@/format";
import { describe as nameOf } from "@/model/names";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { changeIds, changeVariable } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { chooseFace, editShell } from "./mode";
import { isShelling, useShell } from "./state";

const TOP = "plate/top";
const BOTTOM = "plate/bottom";

const base: EcadFile = {
  version: 2,
  variables: [{ name: "wall", value: 1 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "plate", name: "Plate" },
        { id: "lid", name: "Lid" },
      ],
      steps: [
        {
          id: "outline",
          name: "Outline",
          kind: "sketch",
          on: "XY",
          points: [{ id: "p1", at: [0, 0] }],
          shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
          constraints: [],
          dimensions: [],
        },
        {
          id: "plate",
          name: "Slab",
          kind: "extrude",
          part: "plate",
          operation: "new",
          sketch: "outline",
          extent: { kind: "distance", distance: 10 },
        },
      ],
      joints: [],
    },
  ],
};
const thin: Shell = {
  id: "thin",
  name: "Thin",
  kind: "shell",
  part: "plate",
  description: "For the lid",
  thickness: "wall * 2",
  open: [TOP],
  walls: [{ faces: [BOTTOM], thickness: 3 }],
};
const withStep = (...steps: Step[]): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, ...steps] })),
});
const solidsWith = (problems: Problem[] = [], parts = ["plate", "lid"]): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: parts.map((id) => solidForTest(id)),
  sketches: [],
  problems,
});

let looked: EcadFile[];
let answer: Solids | string | null;

const panel = (name = "Shell") => screen.queryByRole("form", { name });
const draft = () => useShell.getState().draft!;
const steps = () => openFile()!.documents[0]!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const box = (at = 0) =>
  screen.getAllByRole<HTMLInputElement>("textbox", { name: /^Thickness/ })[at]!;
const type = (value: string, at = 0) => fireEvent.change(box(at), { target: { value } });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const face = (name: string, part = "plate") => act(() => chooseFace({ kind: "face", part, name }));

function open(file: EcadFile, problems: Problem[] = []) {
  act(() => {
    openForTest(file);
    useServer.setState({ solids: solidsWith(problems) });
  });
}
const change = (file: EcadFile) => act(() => useServer.setState({ file }));

beforeEach(() => {
  useShell.setState(useShell.getInitialState(), true);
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

test("it opens the faces that are clicked, as soon as the view shows it", async () => {
  run("shell");
  expect(panel()?.textContent).toContain("Click a face of the part to hollow out.");
  expect(looked).toHaveLength(0);
  face(TOP);
  type("wall * 2");
  await settle();
  expect(last()).toMatchObject({ kind: "shell", open: [TOP] });
  expect(usePreview.getState().preview?.step).toBe("shell-1");
  expect(screen.getByText("Top of Slab")).not.toBeNull();

  fireEvent.click(button("Close"));
  expect(last()).toEqual({
    id: "shell-1",
    name: "Shell 1",
    kind: "shell",
    part: "plate",
    thickness: "wall * 2",
    open: [TOP],
  });
  expect(isShelling()).toBe(false);
  expect(useSelection.getState().selected).toEqual([
    { kind: "step", part: "plate", name: "shell-1" },
  ]);
  act(() => void undo());
  expect(openFile()).toEqual(base);
});

test("it is found by its name", () => {
  expect(searchCommands("shell")[0]).toMatchObject({ id: "shell", name: "Shell" });
});

test("without a face it is hollow and closed, and the part is chosen from a list", () => {
  run("shell");
  fireEvent.change(screen.getByRole("combobox", { name: "Part" }), { target: { value: "lid" } });
  expect(panel()?.textContent).toContain("it is hollow and closed");
  fireEvent.click(button("Outward"));
  press("Enter");
  expect(last()).toEqual({
    id: "shell-1",
    name: "Shell 1",
    kind: "shell",
    part: "lid",
    thickness: 2,
    outward: true,
  });
});

test("the only part needs no choosing, and is only made hollow when that is asked for", async () => {
  act(() => useServer.setState({ solids: solidsWith([], ["plate"]) }));
  run("shell");
  expect(draft().part).toBe("plate");
  expect(screen.queryByRole("combobox", { name: "Part" })).toBeNull();
  await settle();
  press("Escape");
  expect(openFile()).toBe(base);
  run("shell");
  press("Enter");
  expect(last()).toMatchObject({ kind: "shell", part: "plate" });
  expect(isShelling()).toBe(false);
});

test("it starts with the faces that are selected", () => {
  act(() => select({ kind: "face", part: "plate", name: TOP }));
  run("shell");
  expect(draft()).toMatchObject({ part: "plate", open: [TOP] });
  press("Escape");
  expect(last()).toMatchObject({ kind: "shell", open: [TOP] });
});

test("faces can have a thickness of their own, and are in one list only", () => {
  run("shell");
  face(TOP);
  face(BOTTOM);
  fireEvent.click(button("+ Another thickness"));
  type("5", 1);
  face(BOTTOM);
  expect(draft()).toMatchObject({ open: [TOP], walls: [{ faces: [BOTTOM], thickness: "5" }] });
  face(BOTTOM);
  expect(draft().walls[0]!.faces).toEqual([]);
  face("plate/l1");
  press("Enter");
  expect(last()).toMatchObject({ open: [TOP], walls: [{ faces: ["plate/l1"], thickness: 5 }] });
});

test("a thickness without faces isn't saved, and can be taken out", () => {
  run("shell");
  face(TOP);
  fireEvent.click(button("+ Another thickness"));
  type("0", 1);
  fireEvent.click(button("Remove this thickness"));
  expect(draft()).toMatchObject({ walls: [], active: "open" });
  press("Enter");
  expect(last()).not.toHaveProperty("walls");
});

test("only faces of one part", () => {
  run("shell");
  act(() => chooseFace({ kind: "edge", part: "plate", name: "plate/l1 & plate/top" }));
  expect(notice()).toContain("Click a face");
  face("plate/top (1 of 2)");
  expect(notice()).toContain("looks just like this");
  face(TOP);
  face("lid/top", "lid");
  expect(notice()).toBe("That is a face of another part. This shell is for Plate.");
  fireEvent.click(button("Remove Top of Slab"));
  face("lid/top", "lid");
  expect(draft()).toMatchObject({ part: "lid", open: ["lid/top"] });
});

test("walls that don't fit are said at their own field", async () => {
  const at = "documents/d/steps/shell-1";
  answer = solidsWith([{ where: `${at}/walls/item 1/thickness`, message: "No room" }]);
  run("shell");
  face(TOP);
  fireEvent.click(button("+ Another thickness"));
  face(BOTTOM);
  type("90", 1);
  await settle();
  expect(box(0).getAttribute("aria-invalid")).not.toBe("true");
  expect(box(1).getAttribute("aria-invalid")).toBe("true");
  press("Enter");
  expect(notice()).toBe("No room");
  expect(isShelling()).toBe(true);

  answer = solidsWith([{ where: `${at}/open`, message: "It would fall apart" }]);
  type("3", 1);
  await settle();
  // Asking again waits a little.
  await act(() => new Promise((done) => setTimeout(done, 320)));
  expect(panel()?.textContent).toContain("It would fall apart");
});

test("changing one picks from what was there before it", async () => {
  open(withStep(thin));
  act(() => editShell("thin"));
  await settle();
  await settle();
  expect(looked[0]!.documents[0]!.steps.map(({ id }) => id)).toEqual(["outline", "plate"]);
  expect(usePreview.getState().preview?.step).toBe("thin");
  face(TOP);
  type("4");
  press("Enter");
  const { open: _open, ...closed } = thin;
  expect(last()).toEqual({ ...closed, thickness: 4 });
});

test("nothing changes when nothing was changed", async () => {
  open(withStep(thin));
  const before = openFile();
  act(() => editShell("thin"));
  await settle();
  press("Escape");
  expect(openFile()).toBe(before);
  act(() => editShell("thin"));
  fireEvent.click(button("Close"));
  expect(openFile()).toEqual(before);
});

test("a lost face is flagged, and can be picked again", async () => {
  const lost: Shell = { ...thin, walls: [{ faces: ["plate/l9"], thickness: 3 }] };
  const problems: Problem[] = [
    {
      where: "documents/d/steps/thin/walls/item 1/faces/item 1",
      message: 'There is no face "plate/l9" at this point.',
      choices: [{ kind: "face", part: "plate", name: BOTTOM }],
    },
  ];
  answer = solidsWith(problems);
  open(withStep(lost), problems);
  act(() => editShell("thin"));
  expect(draft().replacing).toEqual({ list: 0, place: 0 });
  await settle();
  await settle();
  expect(panel("Thin")?.textContent).toContain(
    'The face "Side of Slab" isn\'t there at this point.',
  );
  answer = solidsWith();
  const list = screen.getByRole("group", { name: "Faces to pick from" });
  fireEvent.click(list.querySelector("button")!);
  await settle();
  press("Enter");
  expect(last()).toEqual({ ...lost, walls: [{ faces: [BOTTOM], thickness: 3 }] });
});

test("it follows a renamed variable, new ids and changes by others", () => {
  open(withStep(thin));
  act(() => editShell("thin"));
  change(changeVariable(openFile()!, openFile()!.variables[0]!, { name: "side" }));
  expect(draft().thickness).toBe("side * 2");
  const ids = [{ where: ["documents", "d", "steps", "plate"], id: "slab" }];
  act(() => useServer.setState({ file: changeIds(openFile()!, ids), newIds: ids }));
  expect(draft()).toMatchObject({ open: ["slab/top"], walls: [{ faces: ["slab/bottom"] }] });

  const [home] = openFile()!.documents;
  const theirs = home!.steps.map((step) =>
    step.kind === "shell" ? { ...step, thickness: 7 } : step,
  );
  change({ ...openFile()!, documents: [{ ...home!, steps: theirs }] });
  expect(draft().thickness).toBe("7");
  change({ ...openFile()!, documents: [{ ...home!, steps: theirs.slice(0, 2) }] });
  expect(isShelling()).toBe(false);
});

test("a part that somebody else uses up is let go of", () => {
  run("shell");
  face(TOP);
  expect(draft().part).toBe("plate");
  const others: Combine["others"] = [{ part: "plate" }];
  const shared = { id: "one", name: "One", kind: "combine", part: "lid" } as const;
  change(withStep({ ...shared, operation: "join", others }));
  expect(draft().part).toBeUndefined();
  expect(draft().open).toEqual([]);
});

test("the new faces are called after the shell", () => {
  const [home] = withStep(thin).documents;
  const called = (name: string) => nameOf({ kind: "face", part: "plate", name }, home);
  expect(called("thin/inside(plate/top)")).toBe("Inside of Thin");
  expect(called("thin/outside(plate/l1)")).toBe("Outside of Thin");
  expect(called("thin/side(plate/p1)")).toBe("Face of Thin");
});
