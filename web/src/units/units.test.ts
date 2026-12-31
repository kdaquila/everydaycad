import { beforeEach, expect, test } from "vite-plus/test";

import { openForTest } from "@/state/openForTest";
import { newFile } from "@/state/edits";

import { clearly, hasNoUnit, plainSize, toFile } from "./formula";
import { lengthsIn } from "./lengths";
import { gridNow, gridStep, lengthsNow } from "./now";
import { inUnit } from "./said";
import { changeSettings, restoreSettings, SETTINGS, useSettings } from "./settings";

const [fractions, decimals, metric] = [
  lengthsIn("in", true),
  lengthsIn("in", false),
  lengthsIn("mm", true),
];

const inches = (count: number) => count * 25.4;

const VARIABLES = [
  { name: "width", value: "24 in" },
  { name: "ply", value: "3/4 in" },
  { name: "count", value: 4 },
  { name: "half", value: "width / 2" },
  { name: "ratio", value: "12 in * 3/4 in" },
  { name: "tilt", value: "30 deg" },
];
const kept = (typed: string) => toFile(typed, "in", VARIABLES);

beforeEach(() => {
  localStorage.clear();
  restoreSettings();
});

test("a size is a fraction only where that is as exact as a decimal", () => {
  expect([19.05, 38.1, -6.35, 25.4, 0, 0.396875].map((each) => fractions.size(each))).toEqual([
    "3/4",
    "1 1/2",
    "-1/4",
    "1",
    "0",
    "1/64",
  ]);
  // The plywood that is sold as 23/32 is 18 mm, and that is no fraction.
  expect(fractions.size(18)).toBe("0.7087");
  expect(fractions.size((23 / 32) * 25.4)).toBe("23/32");
  expect(decimals.size((23 / 32) * 25.4)).toBe("0.7188");
  expect(fractions.size(25.4 * 1200.5, true)).toBe("1,200 1/2");
  expect(metric.full(19.05)).toBe("19.05 mm");
  expect([metric.said(0.0001), fractions.said(0.0001)]).toEqual(["0.0001", "0.0000039"]);
});

test.each([
  ["2", "2 in"],
  ["0", "0"],
  ["3/4", "3/4 in"],
  ["1 1/2", "1 1/2 in"],
  ["-.5", "-.5 in"],
  ["1.5/2", "1.5 in/2"],
  ["18 mm", "18 mm"],
  ["2 in", "2 in"],
  ["width + 2", "width + 2 in"],
  ["width - 3/4", "width - 3/4 in"],
  ["2 - ply", "2 in - ply"],
  ["width * 2", "width * 2"],
  ["(width - 1) / count", "(width - 1 in) / count"],
  ["half + 1 1/2", "half + 1 1/2 in"],
  ["2 * (3 + 1)", "2 in * (3 + 1)"],
  ["2 * 3/4", "2 in * 3/4"],
  ["48/count", "48 in/count"],
  ["max(width, 3)", "max(width, 3 in)"],
  ["max(1, 3)", "max(1 in, 3 in)"],
  ["sqrt(4)", "sqrt(4) * 1 in"],
  ["sqrt((width + 1)^2 + 4 in^2)", "sqrt((width + 1 in)^2 + 4 in^2)"],
  ["sin(30 deg) * 2", "sin(30 deg) * 2 in"],
  ["count", "count * 1 in"],
  ["count / 2 + 1", "count * 1 in / 2 + 1 in"],
  // Nobody can tell whether this is 4 times 2 inches, or 4 mm twice.
  ["count * 2", "count * 2 ?"],
  // What makes no sense stays as it is, for the engine to say why.
  ["2 +", "2 +"],
  ["1 1", "1 1"],
  ["gone + 1", "gone + 1"],
  ["", ""],
])("in a file in inches, %j is kept as %j", (typed, text) => {
  expect(kept(typed)).toBe(text);
  expect(toFile(typed, "mm", VARIABLES)).toBe(typed);
});

test("a formula with plain numbers that are mm says so", () => {
  expect(clearly("width + 2", VARIABLES)).toBe("width + 2 mm");
  expect(clearly("width / 2 + 3/4 in", VARIABLES)).toBe("width / 2 + 3/4 in");
  expect(clearly("count * 2", VARIABLES)).toBe("count * 2");
});

test("knows how big a plain size is, and which values have no unit", () => {
  expect(["18", "2 in", "-1 1/2 in", "3/4 in", "2 cm"].map(plainSize)).toEqual([
    18, 50.8, -38.099999999999994, 19.049999999999997, 20,
  ]);
  expect(["width", "2 * 3", "30 deg", "3/4"].map(plainSize)).toEqual(Array(4).fill(undefined));
  expect(
    VARIABLES.filter(({ value }) => hasNoUnit(value, VARIABLES)).map(({ name }) => name),
  ).toEqual(["count", "ratio"]);
});

const said = (text: string) => inUnit(text, fractions);

test("the engine's messages say inches, except in quotes", () => {
  expect(said("It works up to about 25.4 mm.")).toBe("It works up to about 1 in.");
  expect(said("The parts go from x = -12.7 to 25.4 mm.")).toBe(
    "The parts go from x = -1/2 to 1 in.",
  );
  expect(said("At (25.4, 6.35) mm this touches itself.")).toBe(
    "At (1, 1/4) in this touches itself.",
  );
  expect(said('"rod 5 mm" is 645.16 square mm, or 10 mm²')).toBe(
    '"rod 5 mm" is 1 square in, or 0.0155 in²',
  );
  expect(said("walls of 25.4 and 50.8 mm")).toBe("walls of 1 and 2 in");
  expect(said("M5 and 3 degrees")).toBe("M5 and 3 degrees");
  expect(inUnit("5 mm", metric)).toBe("5 mm");
});

test("what is dragged and the grid go in steps that suit the unit", () => {
  expect([fractions, decimals, metric].map((each) => each.dragged(20, true))).toEqual([
    20.6375, 20.32, 20,
  ]);
  expect(metric.dragged(4.4567, false)).toBe(4.46);
  expect([20, 270, 3000].map((far) => metric.grid(far).step)).toEqual([1, 10, 100]);
  const squares = (lengths: typeof fractions) =>
    [30, 200, 700, 5000, 60_000].map((far) => lengths.size(lengths.grid(far).step));
  expect(squares(fractions)).toEqual(["1/16", "1/4", "1", "12", "120"]);
  expect(squares(decimals)).toEqual(["0.1", "0.1", "1", "10", "100"]);
  expect([metric.usual(10), fractions.usual(10), decimals.usual(10)]).toEqual([
    "10",
    "1/2 in",
    "0.5 in",
  ]);
});

test("far away, a chosen grid has fewer lines, and all of them are on it", () => {
  const drawn = (lengths: typeof fractions, chosen: number, distances: number[]) =>
    distances.map((far) => {
      const { square, strong } = lengths.gridOf(chosen, far);
      return `${lengths.size(square)} x ${strong}`;
    });
  expect(drawn(metric, 1, [5, 199, 201, 2100])).toEqual([
    "1 x 10",
    "1 x 10",
    "10 x 10",
    "100 x 10",
  ]);
  expect(drawn(metric, 2, [20, 500])).toEqual(["2 x 5", "10 x 10"]);
  expect(drawn(metric, 25, [20, 6000])).toEqual(["25 x 4", "100 x 10"]);
  // No round number is a multiple of these, or not soon enough.
  expect(drawn(metric, 0.3, [20, 700])).toEqual(["0.3 x 10", "30 x 10"]);
  expect(drawn(fractions, inches(1 / 16), [300, 400, 2000, 9000])).toEqual([
    "1/16 x 16",
    "1/4 x 4",
    "1 x 12",
    "12 x 10",
  ]);
  expect(drawn(fractions, inches(1 / 2), [200])).toEqual(["1/2 x 2"]);
  expect(drawn(decimals, inches(0.25), [200, 2000])).toEqual(["0.25 x 4", "1 x 10"]);

  for (const [lengths, sizes] of [
    [metric, [0.01, 0.7, 1.6, 5]],
    [fractions, [3 / 32, 1 / 3, 5].map(inches)],
    [decimals, [0.03, 1 / 16].map(inches)],
  ] as const)
    for (const chosen of [...sizes, ...lengths.gridChoices])
      for (let far = 2; far <= 20_000; far *= 1.7) {
        const { square } = lengths.gridOf(chosen, far);
        expect(square / chosen).toBeCloseTo(Math.round(square / chosen), 2);
        // Neither a gray area with a small patch of grid, nor nearly nothing.
        expect(square).toBeGreaterThanOrEqual((far / 200) * 0.999);
        expect(square).toBeLessThan(Math.max(far / 12, chosen * 1.01));
      }
});

test("what is wrong with a size for the grid", () => {
  expect([0, -1].map((size) => metric.whyNotGrid(size))).toEqual(
    Array(2).fill("This has to be more than 0."),
  );
  expect(metric.whyNotGrid(0.001)).toBe("This can be no less than 0.01 mm.");
  expect(metric.whyNotGrid(1e9)).toBe("This can be no more than 100,000 mm.");
  expect([0.01, 7, 100_000].map((size) => metric.whyNotGrid(size))).toEqual(
    Array(3).fill(undefined),
  );
});

test("a chosen grid is kept for each unit, and without one it follows the zoom", () => {
  openForTest();
  expect(gridNow(270)).toEqual({ size: 10, usual: 10, square: 10, strong: 10 });
  changeSettings({ grids: { mm: 2 } });
  expect(gridNow(270)).toEqual({ size: 2, usual: 10, square: 2, strong: 5 });
  expect(gridStep(20)).toEqual({ size: 2, usual: 1 });
  openForTest({ ...newFile("Shelf"), unit: "in" });
  expect(gridStep(200).size).toBe(6.35);

  restoreSettings();
  expect(useSettings.getState().grids).toEqual({ mm: 2 });
  localStorage.setItem(SETTINGS, '{"grids":{"mm":0,"in":"1"}}');
  restoreSettings();
  expect(useSettings.getState().grids).toEqual({});
});

test("each file has its unit, and the settings are kept on this computer", () => {
  openForTest({ ...newFile("Shelf"), unit: "in" });
  expect(lengthsNow()).toBe(fractions);
  changeSettings({ hasFractions: false, unit: "in" });
  expect(lengthsNow()).toBe(decimals);
  openForTest();
  expect(lengthsNow().unit).toBe("mm");

  restoreSettings();
  expect(useSettings.getState()).toEqual({ unit: "in", hasFractions: false, grids: {} });
  localStorage.setItem(SETTINGS, '{"unit":"miles"}');
  restoreSettings();
  expect(useSettings.getState()).toEqual({ unit: "mm", hasFractions: true, grids: {} });
});
