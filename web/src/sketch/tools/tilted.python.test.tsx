import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { Vector3 } from "three";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { commands, runCommand } from "@/commands/commands";
import type { Position, Step } from "@/format";
import { solidForTest } from "@/model/solidForTest";
import type { Edge, Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { useBefore } from "@/sketch/partBefore";
import { pickRuleAgain } from "@/sketch/pickRule";
import { itemName } from "@/sketch/rules";
import { currentDocument, undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { click, openInPage, sketchNow } from "./editing/mouseForTest";
import { sketchForTest } from "./editing/sketchForTest";

/* Projecting a circle that the sketch sees at a slant, which comes in as four conics. */

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mine = sketchForTest({ p1: [-40, 35] }, [], { id: "mine", name: "Mine" });
const outline = sketchForTest({ p1: [0, 0] }, [], { id: "outline", name: "Outline" });
const peg: Step = {
  id: "peg",
  name: "Peg",
  kind: "extrude",
  part: "peg",
  sketch: "outline",
  operation: "add",
  extent: { kind: "distance", distance: 10 },
};

type Place = [number, number, number];

/** A circle around `center`, tilted up around the line along x through that by so many degrees. */
function rim(name: string, center: Place, radius: number, lean: number): Edge {
  const turn = (lean / 180) * Math.PI;
  const [at, long] = [new Vector3(...center), new Vector3(radius, 0, 0)];
  const short = new Vector3(0, Math.cos(turn), Math.sin(turn)).multiplyScalar(radius);
  const line = Array.from({ length: 65 }, (_, index) => {
    const angle = (index / 32) * Math.PI;
    return at
      .clone()
      .addScaledVector(long, Math.cos(angle))
      .addScaledVector(short, Math.sin(angle))
      .toArray();
  });
  return {
    ...solidForTest().edges[0]!,
    name,
    names: [],
    closed: true,
    center,
    radius,
    ring: { center, long: long.toArray(), short: short.toArray() },
    line: new Float32Array(line.flat()),
  };
}

function putIn(edges: Edge[]) {
  act(() => {
    const { file, solids } = useServer.getState();
    const [document] = file!.documents;
    const steps = document!.steps.some(({ id }) => id === "peg")
      ? document!.steps
      : [outline, peg, ...document!.steps];
    const parts = ["plate", "whole", "peg"].map((id) => ({ id, name: id }));
    const solid: Solid = { ...solidForTest(), edges, corners: [] };
    useServer.setState({
      file: { ...file!, documents: [{ ...document!, parts, steps }] },
      solids: { ...solids!, parts: [solid] },
    });
  });
}

const RIM = "peg/o1 & peg/top";
const OTHER = "peg/o2 & peg/top";
/** On the one side of the ellipses, and of the other. */
const ON: Position = [10, 0];
const ON_OTHER: Position = [40, 0];
const said = () => useWindow.getState().notice;
const held = () =>
  sketchNow().constraints.map(({ id, items }) => ({ id, shape: items[0], name: items[1]! }));
const FOUR = ["x and y", "-x and y", "-x and -y", "x and -y"];
const fourOf = (edge: string) => FOUR.map((way) => `${edge}[quarter ${way}]`);

async function start() {
  act(() => useWindow.setState({ notice: "" }));
  act(() => runCommand(commands.find(({ id }) => id === "project")!));
  await act(settled);
  fireEvent.click(screen.getByRole("button", { name: "One edge" }));
}

beforeEach(async () => {
  useBefore.setState(useBefore.getInitialState(), true);
  await openInPage(mine);
  putIn([rim(RIM, [0, 0, 10], 10, 60), rim(OTHER, [30, 0, 10], 10, 50)]);
  await start();
});

test("one click brings in all four, joined, as one step to undo", async () => {
  await click(ON);
  expect(said()).toBe("");
  const { shapes, points } = sketchNow();
  expect(shapes.map(({ kind }) => kind)).toEqual(["conic", "conic", "conic", "conic"]);
  const names = held().map(({ name }) => name);
  expect(names.toSorted()).toEqual(fourOf(RIM).toSorted());
  expect(itemName(sketchNow(), names[0]!, currentDocument())).toBe("tilted circle of Peg");
  // Half as high as it is wide, and each end is that of the next one.
  const places = new Map(points.map(({ id, at }) => [id, at]));
  const ends = shapes.flatMap((it) =>
    it.kind === "conic" ? [places.get(it.start)!, places.get(it.end)!] : [],
  );
  for (const spot of [
    [10, 0],
    [0, 5],
    [-10, 0],
    [0, -5],
  ] satisfies Position[]) {
    const there = ends.filter(([x, y]) => Math.hypot(x - spot[0], y - spot[1]) < 1e-5);
    expect(there.length).toBe(2);
  }
  await click(ON);
  expect(said()).toBe("That is in the sketch already.");
  act(() => void undo());
  await act(settled);
  expect(sketchNow()).toEqual(mine);
});

test("when it is gone, picking one of them again replaces all four in one step", async () => {
  await click(ON);
  const before = held();
  const { shapes } = sketchNow();
  act(() => useWindow.setState({ notice: "" }));
  putIn([rim(OTHER, [30, 0, 10], 10, 50)]);
  act(() => pickRuleAgain(before[1]!.id));
  await act(settled);
  await click(ON_OTHER);
  expect(said()).toBe("");
  // The same shapes, and each of them where it was as seen from the middle.
  expect(sketchNow().shapes.map(({ id }) => id)).toEqual(shapes.map(({ id }) => id));
  expect(held()).toEqual(before.map((each) => ({ ...each, name: each.name.replace(RIM, OTHER) })));
  act(() => void undo());
  await act(settled);
  expect(held()).toEqual(before);
});

test("only something tilted can take the place of all four", async () => {
  await click(ON);
  const before = held();
  putIn([rim(OTHER, [30, 0, 10], 10, 0)]);
  act(() => pickRuleAgain(before[0]!.id));
  await act(settled);
  await click(ON_OTHER);
  expect(said()).toMatch(/come from a tilted circle or ellipse/);
  expect(held()).toEqual(before);
});
