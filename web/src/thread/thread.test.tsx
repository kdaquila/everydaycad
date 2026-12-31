import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Step, Thread } from "@/format";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { meshForTest, solidForTest } from "@/model/solidForTest";
import { cutSolid } from "@/section/cut";
import type { Problem } from "@/server/messages";
import { type Solids, threadStart } from "@/server/shapes";
import { useServer } from "@/server/store";
import { changeIds, changeVariable } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { crestsOf } from "./crests";
import { endsOf } from "./ends";
import { chooseRound, editThread } from "./mode";
import { rodForTest } from "./rodForTest";
import { sizesFor } from "./sizes";
import { isThreading, useThread } from "./state";

const SIDE = "rod/side";
const TOP = "rod/top";

const base: EcadFile = {
  version: 2,
  variables: [{ name: "grip", value: 12 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "rod", name: "Rod" },
        { id: "plate", name: "Plate" },
        { id: "scan", name: "Scan" },
      ],
      steps: [
        {
          id: "outline",
          name: "Outline",
          kind: "sketch",
          on: "XY",
          points: [{ id: "p1", at: [0, 0] }],
          shapes: [{ id: "side", kind: "circle", center: "p1", radius: 3 }],
          constraints: [],
          dimensions: [],
        },
        {
          id: "rod",
          name: "Rod",
          kind: "extrude",
          part: "rod",
          operation: "new",
          sketch: "outline",
          extent: { kind: "distance", distance: 20 },
        },
        { id: "scan", name: "Scan", kind: "mesh", part: "scan", file: "scan.stl", unit: "mm" },
      ],
      joints: [],
    },
  ],
};
const saved: Thread = {
  id: "screw",
  name: "Screw",
  kind: "thread",
  part: "rod",
  description: "For the lid",
  face: SIDE,
  pitch: "grip / 8",
  reach: { face: TOP, distance: "grip" },
  left_handed: true,
};
const withStep = (...steps: Step[]): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, ...steps] })),
});
const solidsWith = (problems: Problem[] = [], step?: string): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [rodForTest("rod", step), solidForTest("plate"), meshForTest("scan")],
  sketches: [],
  problems,
});

let answer: Solids;

const panel = (name = "Thread") => screen.queryByRole("form", { name });
const draft = () => useThread.getState().draft!;
const steps = () => openFile()!.documents[0]!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
const type = (name: RegExp, value: string) => fireEvent.change(box(name), { target: { value } });
const list = (name: string) => screen.getByRole<HTMLSelectElement>("combobox", { name });
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const face = (name: string, part = "rod") => act(() => chooseRound({ kind: "face", part, name }));

function open(file: EcadFile, problems: Problem[] = []) {
  act(() => {
    openForTest(file);
    useServer.setState({ solids: solidsWith(problems) });
  });
}

const change = (file: EcadFile) => act(() => useServer.setState({ file }));

beforeEach(() => {
  useThread.setState(useThread.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useWindow.setState(startingWindow(1366));
  answer = solidsWith([], "thread-1");
  openForTest(base);
  useServer.setState({ solids: solidsWith(), showPreview: () => Promise.resolve(answer) });
  render(<App />);
});
afterEach(cleanup);

test("a click on a rod gives it the size that fits, as soon as the view shows it", async () => {
  run("thread");
  expect(last()?.kind).not.toBe("thread");
  face(SIDE);
  await settle();
  expect(list("Size").value).toBe("M6");
  expect(last()).toMatchObject({ kind: "thread" });
  expect(usePreview.getState().preview?.step).toBe("thread-1");

  click("Close");
  expect(last()).toEqual({
    id: "thread-1",
    name: "Thread 1",
    kind: "thread",
    part: "rod",
    face: SIDE,
    size: "M6",
  });
  expect(isThreading()).toBe(false);
  expect(useSelection.getState().selected).toEqual([
    { kind: "step", part: "rod", name: "thread-1" },
  ]);
  act(() => void undo());
  expect(openFile()).toEqual(base);
});

test("it starts with the round face that is selected", () => {
  act(() => select({ kind: "face", part: "rod", name: SIDE }));
  run("thread");
  expect(draft()).toMatchObject({ part: "rod", face: SIDE, size: "M6" });
  press("Escape"); // Keeps what was chosen, as in every tool.
  expect(last()).toMatchObject({ kind: "thread", face: SIDE });
});

test("it can have a pitch of its own, wind the other way, and go only part of the way", () => {
  run("thread");
  face(SIDE);
  fireEvent.change(list("Size"), { target: { value: "own" } });
  expect(box(/^Pitch/).value).toBe("1"); // As that of the size there was.
  type(/^Pitch/, "0");
  expect(panel()?.textContent).toContain("It has to be more than 0.");
  type(/^Pitch/, "grip / 8");
  click("Left-handed");
  click("Part of it");
  // Where a screw goes in, and not at the head.
  expect(list("Starts at").value).toBe(TOP);
  type(/^Length/, "grip");
  press("Enter");
  const { id: _id, name: _name, description: _description, ...rest } = saved;
  expect(last()).toEqual({ ...rest, id: "thread-1", name: "Thread 1" });
});

test("a click on the face at the other end starts it there", () => {
  run("thread");
  face(SIDE);
  face("rod/head");
  expect(notice()).toContain("isn't a round face");
  click("Part of it");
  face("plate/top", "plate");
  expect(notice()).toContain("isn't at an end of the round one");
  face("rod/head");
  expect(draft()).toMatchObject({ face: SIDE, start: "rod/head" });
});

test("only a round face will do, and a mesh has none", () => {
  run("thread");
  face("plate/top", "plate");
  expect(notice()).toContain("isn't a round face");
  face("scan/mesh", "scan");
  expect(notice()).toContain("no round faces to put a thread on");
  expect(draft().face).toBeUndefined();
  press("Escape");
  expect(openFile()).toBe(base);
});

test("one that is saved opens as it is, and keeps the rest of the step", async () => {
  open(withStep(saved));
  act(() => editThread("screw"));
  await settle();
  expect(panel("Screw")).not.toBeNull();
  expect(box(/^Pitch/).value).toBe("grip / 8");
  expect(button("Left-handed").getAttribute("aria-pressed")).toBe("true");
  click("Right-handed");
  click("All of it");
  fireEvent.change(list("Size"), { target: { value: "M6" } });
  click("Close");
  expect(last()).toEqual({
    id: "screw",
    name: "Screw",
    kind: "thread",
    part: "rod",
    description: "For the lid",
    face: SIDE,
    size: "M6",
  });
});

test("one that lost its face asks for another, and nothing is guessed", async () => {
  const lost: Thread = { ...saved, face: "rod/gone" };
  const where = "documents/d/steps/screw/face";
  const problem = { where, message: 'There is no face "rod/gone".' };
  const choices = [{ kind: "face" as const, part: "rod", name: SIDE }];
  open(withStep(lost), [{ ...problem, choices }]);
  answer = solidsWith([{ ...problem, choices }]);
  act(() => editThread("screw"));
  await settle();
  expect(draft()).toMatchObject({ face: "rod/gone", isReplacing: true });
  expect(panel("Screw")?.textContent).toContain("There is no face");
  answer = solidsWith([], "screw");
  face(SIDE);
  await settle();
  click("Close");
  expect(last()).toEqual({ ...saved, face: SIDE });
});

test("what the engine finds wrong is said at its field, and holds it up", async () => {
  const where = "documents/d/steps/thread-1/reach/distance";
  answer = solidsWith([{ where, message: "This face is only 20 mm long." }]);
  run("thread");
  face(SIDE);
  click("Part of it");
  type(/^Length/, "30");
  await settle();
  expect(box(/^Length/).getAttribute("aria-invalid")).toBe("true");
  click("Close");
  expect(last()).not.toHaveProperty("reach");
});

test("it keeps up with new names and ids, and closes when its step is gone", () => {
  open(withStep(saved));
  act(() => editThread("screw"));
  const now = openFile()!;
  change(changeVariable(now, now.variables[0]!, { name: "reach", value: 12 }));
  expect(draft()).toMatchObject({ pitch: "reach / 8", distance: "reach" });

  const ids = [{ where: ["documents", "d", "steps", "rod"], id: "stem" }];
  act(() => useServer.setState({ file: changeIds(openFile()!, ids), newIds: ids }));
  expect(draft()).toMatchObject({ face: "stem/side", start: "stem/top" });
  change(base);
  expect(isThreading()).toBe(false);
});

test("the sizes that fit are those that Python offers", () => {
  // `test_the_sizes_that_fit` in `test_threads.py` has the same ones.
  expect(sizesFor({ radius: 3 })).toEqual(["M6"]);
  expect(sizesFor({ radius: 2.5, hollow: true })).toEqual(["M6", "M5"]);
  expect(sizesFor({ radius: 2.5 })).toEqual(["M5"]);
  expect(sizesFor({ radius: 3.7 })).toEqual([]);
});

test("the ends of a rod are the faces it meets there, the free one first", () => {
  const rod = rodForTest("rod");
  expect(endsOf(rod, rod.faces[0])).toEqual([
    { name: TOP, isFree: true },
    { name: "rod/head", isFree: false },
  ]);
  expect(endsOf(rod, rod.faces[1])).toEqual([]);
});

test.each([false, true])("the crests rise the way the thread winds (left-handed: %s)", (isLeft) => {
  const lines = crestsOf(rodForTest("rod", "screw", isLeft), "screw");
  expect(lines.length).toBeGreaterThan(6 * 200); // Ten turns around 24 sides.
  let [ups, lowest] = [0, Infinity];
  for (let at = 0; at < lines.length; at += 6) {
    const [a, b] = [0, 3].map((next) => new Vector3().fromArray(lines, at + next));
    const isAround = a!.clone().cross(b!).z > 0;
    ups += Math.sign(b!.z - a!.z) * (isAround ? 1 : -1);
    lowest = Math.min(lowest, a!.z, b!.z);
  }
  expect(Math.sign(ups)).toBe(isLeft ? -1 : 1);
  expect(lowest).toBeGreaterThanOrEqual(10);
  expect(crestsOf(rodForTest("rod", "screw"), "other")).toHaveLength(0);
});

test("turns too fine to tell apart have no crests, as they could be millions", () => {
  const rod = rodForTest("rod", "screw");
  const turns = rod.turns!.map((turn) => (turn >= 1 ? turn * 1e5 : turn));
  expect(crestsOf({ ...rod, turns }, "screw")).toHaveLength(0);
});

test("a section view takes the thread along, and what it cuts through has none", () => {
  const rod = rodForTest("rod", "screw");
  const { solid } = cutSolid(rod, { at: new Vector3(), out: new Vector3(0, 1, 0) })!;
  const [side] = solid.faces;
  const start = threadStart(solid, side!);
  expect(start).toBeGreaterThan(0);
  expect(start).toBeLessThan(side!.triangles);
  expect(solid.turns).toHaveLength((solid.positions.length / 3) * 2);
  for (let at = 0; at < solid.triangles.length; at++) {
    const corner = solid.triangles[at]!;
    const isOn = at >= start * 3 && at < side!.triangles * 3;
    expect(solid.turns![corner * 2]! > 0).toBe(isOn);
  }
});
