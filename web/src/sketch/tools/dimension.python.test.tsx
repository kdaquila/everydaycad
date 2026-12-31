import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import { commands, runCommand } from "@/commands/commands";
import type { Position, Sketch } from "@/format";
import { solidForTest } from "@/model/solidForTest";
import { useServer } from "@/server/store";
import { closeSketch } from "@/sketch/mode";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { useSizing } from "@/sketch/dimensions/sizing";
import { pickRuleAgain } from "@/sketch/pickRule";
import { useSolving } from "@/sketch/solving";
import { useSketch } from "@/sketch/state";
import { changeSketch, undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { selectItems } from "./editing/editing";
import { choose, click, drag, move, openInPage, sketchNow, user } from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A slanted line, another one, a circle, an arc and an upright construction line. */
const drawing = sketchForTest(
  {
    p1: [-40, 0],
    p2: [-10, 20],
    p3: [-40, -20],
    p4: [-10, -20],
    p5: [15, 15],
    p6: [40, -30],
    p7: [40, 30],
    p8: [20, -20],
    p9: [28, -20],
    p10: [20, -12],
  },
  [
    line("l1", "p1", "p2"),
    line("l2", "p3", "p4"),
    { id: "o1", kind: "circle", center: "p5", radius: 8 },
    { id: "a1", kind: "arc", center: "p8", start: "p9", end: "p10" },
    { ...line("l3", "p6", "p7"), construction: true },
  ],
);

const start = async (id = "dimension") => {
  act(() => runCommand(commands.find((each) => each.id === id)!));
  await act(settled);
};
const sizes = () =>
  sketchNow().dimensions.map(({ kind, items, value, reverse }) => ({
    kind,
    items,
    value,
    ...(reverse && { reverse }),
  }));
const at = (id: string) => sketchNow().points.find((point) => point.id === id)!.at;
const box = () => screen.getByRole<HTMLInputElement>("textbox", { name: /^Size/ });
const labels = () => within(screen.getByRole("group", { name: "Dimensions" }));
const label = (name: string) => labels().getByRole("button", { name: `Dimension ${name}` });
async function type(text: string) {
  await user.clear(box());
  if (text) await user.keyboard(text);
  await user.keyboard("{Enter}");
  await act(settled);
}
/** Clicks these, and then where the label goes. */
async function measure(...places: Position[]) {
  for (const place of places) await click(place);
}
async function takeBack() {
  act(() => void undo());
  await act(settled);
}

test("where the label goes says how a line is measured", async () => {
  await openInPage(drawing);
  await start();
  for (const [place, kind, value] of [
    [[-25, 32], "horizontal", 30],
    [[-50, 10], "vertical", 20],
    [[-55, 35], "distance", 36.056],
  ] as const) {
    await measure([-25, 10], [...place]);
    expect(box().value).toBe(String(value));
    expect(document.activeElement === box()).toBe(true);
    await user.keyboard("{Enter}");
    await act(settled);
    expect(sizes()).toEqual([{ kind, items: ["l1"], value }]);
    await takeBack();
  }
});

test("each kind of thing has its own size", async () => {
  await openInPage(drawing);
  await start();
  for (const [places, expected] of [
    [
      [
        [15, 23],
        [-5, 35],
      ],
      { kind: "diameter", items: ["o1"], value: 16 },
    ],
    [
      [
        [25.6, -14.3],
        [32, -8],
      ],
      { kind: "radius", items: ["a1"], value: 8 },
    ],
    [
      [
        [-40, 0],
        [15, 15],
        [-10, 30],
      ],
      { kind: "horizontal", items: ["p1", "p5"], value: 55 },
    ],
    [
      [
        [15, 23],
        [40, 10],
        [28, 5],
      ],
      { kind: "distance", items: ["p5", "l3"], value: 25 },
    ],
    [
      [
        [-25, 10],
        [-25, -20],
        [-10, 0],
      ],
      { kind: "angle", items: ["l2", "l1"], value: 33.69 },
    ],
  ] satisfies [Position[], object][]) {
    await measure(...places);
    await user.keyboard("{Enter}");
    await act(settled);
    expect(useWindow.getState().notice).toBe("");
    expect(sizes()).toEqual([expected]);
    await takeBack();
  }
});

test("a size moves the sketch, and a clash names what is in the way and changes nothing", async () => {
  await openInPage(drawing);
  await start();
  await measure([-25, -20], [-25, -32]);
  await type("40");
  expect(at("p4")[0] - at("p3")[0]).toBeCloseTo(40, 4);
  const before = sketchNow();

  await measure(at("p3"), at("p4"), [-25, -40]);
  await type("50");
  expect(sketchNow()).toBe(before);
  expect(box().value).toBe("50");
  expect(document.activeElement === box()).toBe(true);
  expect(screen.getByText(/clash with dimension 40/)).toBeTruthy();
  expect(useSolving.getState().holding).toEqual([before.dimensions[0]!.id]);

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox", { name: /^Size/ })).toBeNull();
  expect(sketchNow()).toBe(before);
  expect(useSolving.getState().holding).toEqual([]);
});

test("a size can be a formula, and follows its variable", async () => {
  await openInPage(drawing);
  act(() =>
    useServer.setState(({ file }) => ({
      file: { ...file!, variables: [{ name: "width", value: 50 }] },
    })),
  );
  await start();
  await measure([-25, -20], [-25, -32]);
  await user.clear(box());
  await user.keyboard("width / 2");
  await act(settled);
  expect(screen.getByText("= 25")).toBeTruthy();
  await user.keyboard(" + depth{Enter}");
  await act(settled);
  expect(box().parentElement?.parentElement?.textContent).toMatch(/depth/);
  expect(sizes()).toEqual([]);

  await type("width / 2");
  expect(sizes()).toEqual([{ kind: "distance", items: ["l2"], value: "width / 2" }]);
  expect(label("width / 2 = 25")).toBeTruthy();
});

test("what isn't a size is refused before it is tried", async () => {
  await openInPage(drawing);
  await start();
  await measure([15, 23], [-5, 35]);
  for (const [text, why] of [
    ["0", /more than 0/],
    ["-3", /more than 0/],
    ["", /Type a number/],
  ] as const) {
    await type(text);
    expect(screen.getByText(why)).toBeTruthy();
  }
  expect(sizes()).toEqual([]);
});

test("a label is dragged, and saved once", async () => {
  const dimension = { id: "d1", kind: "distance", items: ["l2"], value: 30 } as const;
  await openInPage({ ...drawing, dimensions: [{ ...dimension, items: ["l2"] }] });
  const save = vi.fn<() => void>();
  const stop = useServer.subscribe((now, was) => now.file !== was.file && save());
  const button = label("30");
  const pointer = { pointerId: 1, button: 0 };
  fireEvent.pointerDown(button, { ...pointer, clientX: 300, clientY: 300 });
  fireEvent.pointerMove(button, { ...pointer, buttons: 1, clientX: 320, clientY: 330 });
  fireEvent.pointerMove(button, { ...pointer, buttons: 1, clientX: 340, clientY: 340 });
  expect(save).not.toHaveBeenCalled();
  fireEvent.pointerUp(button, pointer);
  fireEvent.click(button);
  await act(settled);
  stop();
  expect(save).toHaveBeenCalledTimes(1);
  const [x, y] = sketchNow().dimensions[0]!.label!;
  expect(x).toBeGreaterThan(5);
  expect(y).toBeLessThan(-5);
  expect(label("30").getAttribute("aria-pressed")).toBe("false");

  await user.click(label("30"));
  expect(label("30").getAttribute("aria-pressed")).toBe("true");
  await user.keyboard("{Delete}");
  expect(sizes()).toEqual([]);
});

test("a dimension is changed by a double click, and its label stays put", async () => {
  await openInPage({
    ...drawing,
    dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: 30, label: [3, -9] }],
  });
  await user.dblClick(label("30"));
  await type("36");
  expect(sketchNow().dimensions).toEqual([
    { id: "d1", kind: "distance", items: ["l2"], value: 36, label: [3, -9] },
  ]);
  expect(at("p4")[0] - at("p3")[0]).toBeCloseTo(36, 4);
});

test("a distance to a construction line can be a diameter", async () => {
  await openInPage(drawing);
  await start();
  await measure([15, 15], [40, 10], [28, 5]);
  expect(box().value).toBe("25");
  // Not with a real press: without a layout, the edges between the panels think it is for them.
  fireEvent.click(screen.getByRole("button", { name: "Diameter" }));
  expect(box().value).toBe("50");
  await type("60");
  expect(sizes()).toEqual([{ kind: "diameter", items: ["p5", "l3"], value: 60 }]);
  const [[x, y], [ax, ay], [bx, by]] = [at("p5"), at("p6"), at("p7")];
  const twist = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  expect(Math.abs(twist) / Math.hypot(bx - ax, by - ay)).toBeCloseTo(30, 3);

  selectItems([]);
  fireEvent.contextMenu(label("⌀ 60"));
  await choose(/^Diameter/);
  expect(sizes()).toEqual([{ kind: "distance", items: ["p5", "l3"], value: 30 }]);
});

test("clicking the view keeps what was typed and does nothing else", async () => {
  await openInPage(drawing);
  await start();
  await measure([-25, -20], [-25, -32]);
  await user.clear(box());
  await user.keyboard("35");
  await click([15, 23]);
  await act(settled);
  expect(sizes()).toEqual([{ kind: "distance", items: ["l2"], value: 35 }]);
  expect(screen.queryByRole("textbox", { name: /^Size/ })).toBeNull();
});

test("undo and leaving wait for a size that is still being tried", async () => {
  await openInPage(drawing);
  const first = sketchNow();
  act(() =>
    changeSketch(first.id, (now) => ({
      ...now,
      points: [...now.points, { id: "p50", at: [0, 0] }],
    })),
  );
  const second = sketchNow();
  await start();
  await measure([-25, -20], [-25, -32]);
  fireEvent.keyDown(box(), { key: "Enter" });
  act(() => runCommand(commands.find(({ id }) => id === "undo")!));
  await act(settled);
  expect(sketchNow()).toEqual(second);

  await measure([-25, -20], [-25, -32]);
  await act(async () => closeSketch());
  await act(settled);
  expect(sizes()).toHaveLength(1);
  expect(useSketch.getState().open).toBeUndefined();
});

test("what is selected is measured straight away, and two fixed things can't be", async () => {
  await openInPage(drawing);
  act(() => selectItems(["l1"]));
  await start();
  await move([-25, 32]);
  expect(labels().getByRole("button", { name: "Dimension 30" })).toBeTruthy();
  await click([-25, 32]);
  await user.keyboard("{Escape}");
  expect(sizes()).toEqual([]);
  expect(useSketch.getState().tool).toBe("dimension");

  await click([-40, 0]);
  await user.keyboard("{Escape}");
  await click([0, 0]);
  await click([0, 0]);
  expect(screen.queryByRole("textbox", { name: /^Size/ })).toBeNull();
});

test("dragging keeps every size", async () => {
  const sketch: Sketch = {
    ...drawing,
    dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: 30 }],
  };
  await openInPage(sketch);
  await drag([-10, -20], [-5, -25], [0, -30]);
  const [a, b] = [at("p3"), at("p4")];
  expect(b).not.toEqual([-10, -20]);
  expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(30, 3);
});

/** The same drawing in a file with a block, whose front edge runs from 0, 0 to 10, 0. */
async function openBesideBlock(rest: Partial<Sketch> = {}) {
  await openInPage({ ...drawing, ...rest });
  act(() => {
    const { file, solids } = useServer.getState();
    const [document] = file!.documents;
    const block = {
      id: "plate",
      name: "Plate",
      kind: "extrude",
      part: "plate",
      sketch: "sketch-0",
      operation: "add",
      extent: { kind: "distance", distance: 10 },
    } as const;
    useServer.setState({
      file: {
        ...file!,
        documents: [
          {
            ...document!,
            parts: [{ id: "plate", name: "Plate" }],
            steps: [block, ...document!.steps],
          },
        ],
      },
      solids: { ...solids!, parts: [solidForTest()] },
    });
  });
  await act(settled);
}
/** It is right above the one at the bottom, and nearer to you. */
const FRONT = "plate/l1 & plate/top";

test("a point is measured to an edge outside, and moves to fit", async () => {
  await openBesideBlock();
  await start();
  await measure([15, 15], [7, 0], [30, 7]);
  await type("12");
  expect(sizes()).toEqual([{ kind: "distance", items: ["p5", FRONT], value: 12 }]);
  expect(at("p5")[1]).toBeCloseTo(12, 6);
});

test("a dimension that lost its edge says so, and can be tied to another", async () => {
  await openBesideBlock({
    dimensions: [{ id: "d1", kind: "distance", items: ["p5", "plate/l9 & plate/top"], value: 15 }],
  });
  fireEvent.contextMenu(label("15"));
  await choose(/^Pick again/);
  expect(screen.getByText(/Click what .* should go to now/)).toBeTruthy();
  await click([7, 0]);
  expect(sizes()).toEqual([{ kind: "distance", items: ["p5", FRONT], value: 15 }]);
  expect(useSketch.getState().tool).toBeUndefined();
  await takeBack();
  expect(sizes()[0]?.items).toEqual(["p5", "plate/l9 & plate/top"]);
});

test("the label of a dimension that lost its edge can still be put back", async () => {
  const items: [string, string] = ["p5", "plate/l9 & plate/top"];
  await openBesideBlock({
    dimensions: [{ id: "d1", kind: "distance", items, value: 15, label: [9, 9] }],
  });
  act(() => selectItems(["d1"]));
  await choose(/^Put the label back/);
  expect(sketchNow().dimensions[0]?.label).toBeUndefined();
});

test("an edge outside is projected, and tied to another once it is lost", async () => {
  await openBesideBlock();
  const before = sketchNow();
  await start("project");
  await click([7, 0]);
  const [added] = sketchNow().shapes.slice(-1);
  expect(added).toMatchObject({ kind: "line" });
  expect(sketchNow().constraints).toMatchObject([{ kind: "projected", items: [added!.id, FRONT] }]);
  await click([7, 0]);
  expect(useWindow.getState().notice).toBe("That is in the sketch already.");
  expect(sketchNow().constraints).toHaveLength(1);

  // Every point of it is held.
  await act(settled);
  const { loose } = useSolving.getState();
  if (added?.kind !== "line") throw new Error("It is a line.");
  expect([added.start, added.end].filter((id) => loose.has(id))).toEqual([]);
  await takeBack();
  expect(sketchNow()).toEqual(before);
});

const arcName = "plate/o1 & plate/top";

test("an arc outside is projected, also if its ends are no round numbers", async () => {
  await openBesideBlock();
  // The end of a slot 7 wide, on a circle with a radius of 20.
  const turns = Array.from({ length: 9 }, (_, index) => Math.asin(3.5 / 20) * (index / 4 - 1));
  const places = turns.flatMap((turn) => [20 * Math.cos(turn) - 20, 20 * Math.sin(turn) - 5, 10]);
  act(() => {
    const { solids } = useServer.getState();
    const block = solidForTest();
    const arc = {
      ...block.edges[0]!,
      name: arcName,
      radius: 20,
      center: [-20, -5, 10] as [number, number, number],
      points: 9,
      line: new Float32Array(places),
    };
    const parts = [{ ...block, edges: [...block.edges, arc] }];
    useServer.setState({ solids: { ...solids!, parts } });
  });
  await act(settled);
  await start("project");
  await user.keyboard("q");
  await click([0, -5]);
  expect(sketchNow().constraints).toMatchObject([{ kind: "projected", items: ["a2", arcName] }]);
  const added = sketchNow().shapes.at(-1);
  if (added?.kind !== "arc") throw new Error("It is an arc.");
  expect(added.construction).toBe(true);
  expect(at(added.end)[1]).toBeCloseTo(-1.5, 4);
});

test("a projected line that lost its edge can go to another one", async () => {
  await openBesideBlock({
    constraints: [{ id: "c1", kind: "projected", items: ["l1", "plate/l9 & plate/top"] }],
  });
  act(() => pickRuleAgain("c1"));
  await click([7, 0]);
  expect(sketchNow().constraints).toEqual([{ id: "c1", kind: "projected", items: ["l1", FRONT] }]);
  expect(at("p1")).toEqual([0, 0]);
  expect(at("p2")).toEqual([10, 0]);
});

test("measuring the same thing again changes the size that is there", async () => {
  await openInPage({
    ...drawing,
    dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: 30 }],
  });
  await start();
  await measure([-25, -20], [-18, -36]);
  expect(box().value).toBe("30");
  await type("25");
  expect(sizes()).toEqual([{ kind: "distance", items: ["l2"], value: 25 }]);
});

/** What a row of the variables grid says. */
const cells = (name: string) =>
  [...screen.getByDisplayValue(name).closest("tr")!.querySelectorAll("td")].map(
    ({ textContent }) => textContent,
  );

test("the grid shows what variables come to, and what uses them", async () => {
  await openInPage({
    ...drawing,
    dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: "width / 2" }],
  });
  act(() => {
    const { file } = useServer.getState();
    const variables = [
      { name: "width", value: 60 },
      { name: "half", value: "width / 2" },
      { name: "wrong", value: "gone + 1" },
    ];
    useServer.setState({ file: { ...file!, variables } });
  });
  fireEvent.click(screen.getByRole("tab", { name: "Variables" }));
  await act(settled);
  expect(cells("width")).toEqual(expect.arrayContaining(["60", "half, Sketch 1"]));
  expect(cells("half")).toEqual(expect.arrayContaining(["30", "Not used"]));
  expect(cells("wrong").join()).toContain("gone");
});

test("a formula with an unknown name is explained without the inner workings", async () => {
  await openInPage(drawing);
  await start();
  await measure([-25, -20], [-25, -32]);
  await type("nope + 1");
  expect(screen.getByText(/There is no variable called "nope"/).textContent).not.toContain(
    "/value",
  );
  expect(sizes()).toEqual([]);
});

test("dragging a label never takes it out of the page", async () => {
  await openInPage({
    ...drawing,
    dimensions: [
      { id: "d1", kind: "distance", items: ["l2"], value: 30, label: [3, -9] },
      { id: "d2", kind: "radius", items: ["o1"], value: 8, label: [4, 12] },
    ],
  });
  const before = labels().getAllByRole("button");
  const pointer = { pointerId: 1, button: 0, buttons: 1 };
  fireEvent.pointerDown(before[0]!, { ...pointer, clientX: 300, clientY: 300 });
  fireEvent.pointerMove(before[0]!, { ...pointer, clientX: 340, clientY: 340 });
  expect(labels().getAllByRole("button")).toEqual(before);
  fireEvent.lostPointerCapture(before[0]!, pointer);
  expect(useSizing.getState().moving).toBeUndefined();
});

test("a size that can't be used keeps the keyboard, however often you click away", async () => {
  await openInPage(drawing);
  await start();
  await measure([-25, -20], [-25, -32]);
  await type("0");
  for (let count = 0; count < 3; count++) {
    await click([0, 25]);
    expect(document.activeElement).toBe(box());
  }
  // Esc is for the box first.
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox", { name: /^Size/ })).toBeNull();
  expect(useSketch.getState().tool).toBe("dimension");
});

test("a new size leaves alone what someone else changed in the dimension meanwhile", async () => {
  await openInPage({
    ...drawing,
    dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: 30, label: [3, -9] }],
  });
  await user.dblClick(label("30"));
  act(() =>
    changeSketch(sketchNow().id, (sketch) => ({
      ...sketch,
      dimensions: sketch.dimensions.map((each) => ({ ...each, label: [20, 20] })),
    })),
  );
  await type("36");
  expect(sketchNow().dimensions).toEqual([
    { id: "d1", kind: "distance", items: ["l2"], value: 36, label: [20, 20] },
  ]);
});

test("a lost dimension can go to a circle, and an angle with a formula to any line", async () => {
  await openBesideBlock({
    dimensions: [
      { id: "d1", kind: "distance", items: ["p1", "plate/l9 & plate/top"], value: 50 },
      { id: "d2", kind: "angle", items: ["l1", "plate/l9 & plate/top"], value: "15 + 15" },
    ],
    shapes: drawing.shapes.map((shape) => (shape.id === "l2" ? line("l2", "p4", "p3") : shape)),
  });
  act(() => pickRuleAgain("d1"));
  await click([15, 23]);
  expect(sizes()[0]?.items).toEqual(["p1", "p5"]);
  act(() => pickRuleAgain("d2"));
  await click([-25, at("p3")[1]]);
  expect(sizes()[1]?.items.toSorted()).toEqual(["l1", "l2"]);
});

/** What the hint says with these picked and the mouse here. */
async function says(picks: Position[], mouse: Position, words: string) {
  await measure(...picks);
  await move(mouse);
  expect(screen.getByText(new RegExp(`^${words}\\. Click where the label`))).toBeTruthy();
  await user.keyboard("{Escape}");
}

test("the hint says which dimension it will be, and follows the mouse", async () => {
  await openInPage({
    ...drawing,
    points: [...drawing.points, { id: "p11", at: [-40, -30] }, { id: "p12", at: [-10, -29.9] }],
    shapes: [...drawing.shapes, line("l4", "p11", "p12")],
  });
  await start();
  const slanted: Position = [-25, 10];
  await says([slanted], [-25, 32], "Horizontal distance");
  await says([slanted], [-50, 10], "Vertical distance");
  await says([slanted], [-55, 35], "Length");
  await says([[15, 23]], [-5, 35], "Diameter");
  await says([[25.66, -14.34]], [36, -8], "Radius");
  await says([slanted, [-25, -20]], [-20, -8], "Angle");
  await says([slanted, [48, 0]], [-15, 5], "Angle");
  await says(
    [
      [15, 15],
      [48, 0],
    ],
    [30, 8],
    "Distance",
  );
  await says(
    [
      [-25, -20],
      [48, 0],
    ],
    [-45, -10],
    "Distance",
  );
  // These two look parallel.
  await says(
    [
      [-25, -20],
      [-25, -29.95],
    ],
    [-5, -25],
    "Angle, as these aren't quite parallel",
  );
  expect(sizes()).toEqual([]);

  await click(slanted);
  await move([48, 0]);
  expect(screen.getByText(/^Click to measure the angle to this/)).toBeTruthy();
  await move([15, 23]);
  expect(screen.getByText(/^Click to measure the distance to this/)).toBeTruthy();
});
