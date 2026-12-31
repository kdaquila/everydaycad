import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { commandOf, runCommand } from "@/commands/commands";
import { startOnPlane } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { useServer } from "@/server/store";
import type { Solid } from "@/server/shapes";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";

import { type Picked, useSelection } from "./selection";
import { solidForTest } from "./solidForTest";

const writeText = vi.fn<(text: string) => Promise<void>>();
const command = commandOf("copyName");
const notice = () => useWindow.getState().notice;

const plate = solidForTest();
const LONG = "plate/top & housing/o1[near plate/top[near plate/l4]]";
const solid: Solid = {
  ...plate,
  edges: [
    { ...plate.edges[0]!, name: LONG },
    { ...plate.edges[1]!, name: "plate/l1 & plate/bottom (1 of 2)" },
  ],
};
const thing = (kind: "face" | "edge" | "corner", name: string): Picked => ({
  kind,
  part: "plate",
  name,
});
const part: Picked = { kind: "part", part: "plate", name: "" };
const top = thing("face", "plate/top");
const long = thing("edge", LONG);
const corner = thing("corner", "plate/l1 & plate/l2 & plate/top");
const counted = thing("edge", "plate/l1 & plate/bottom (1 of 2)");

const choose = (...selected: Picked[]) => useSelection.setState({ selected });

beforeEach(() => {
  writeText.mockReset().mockResolvedValue();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  useSketch.setState(useSketch.getInitialState(), true);
  openForTest();
  const { solids } = useServer.getState();
  useServer.setState({ solids: solids && { ...solids, parts: [solid] } });
  useWindow.setState({ notice: "" });
});
afterEach(() => vi.unstubAllGlobals());

test("each kind is copied as Python calls it", async () => {
  for (const [picked, name] of [
    [part, "plate"],
    [top, "plate/top"],
    [long, LONG],
    [corner, corner.name],
  ] as const) {
    choose(picked);
    runCommand(command);
    expect(writeText).toHaveBeenLastCalledWith(name);
    await vi.waitFor(() => expect(notice()).toBe(`Copied ${name}.`));
  }
});

test("several go on a line each", async () => {
  choose(top, long, part);
  runCommand(command);
  expect(writeText).toHaveBeenCalledWith(`plate/top\n${LONG}\nplate`);
  await vi.waitFor(() => expect(notice()).toBe("Copied 3 names."));
});

test("what is only counted has no name to copy, also among others", () => {
  choose(counted);
  runCommand(command);
  expect(notice()).toMatch(/^This edge has no lasting name\./);
  choose(top, counted);
  runCommand(command);
  expect(notice()).toMatch(/^One edge that is selected has no lasting name\./);
  expect(writeText).not.toHaveBeenCalled();
});

test("what a tool only shows so far isn't copied", () => {
  choose(thing("face", "extrude-1/top"));
  expect(command.whyNot?.()).toBe(
    "This face isn't in the file yet, as the open tool only shows it so far.",
  );
});

test("a step isn't copied, as it can have the same id as a part", () => {
  choose(part, { kind: "step", part: "plate", name: "plate" });
  expect(command.whyNot?.()).toBe("Only parts, faces, edges and corners have a name to copy.");
});

test("without anything selected, or in a sketch, it says what to do", () => {
  choose();
  expect(command.whyNot?.()).toBe("Select a part, face, edge or corner first.");
  choose(top);
  startOnPlane("XY");
  expect(command.whyNot?.()).toMatch(/Leave the sketch first\.$/);
});

test("a browser that doesn't allow it is told", async () => {
  writeText.mockRejectedValue(new Error("no"));
  choose(top);
  runCommand(command);
  await vi.waitFor(() => expect(notice()).toBe("The browser didn't allow copying."));
});
