// @vitest-environment node
// Names every mix of what is free, and turns places over, with `freeing.py`, and compares them.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { Joint, JointPlace } from "@/format";

import {
  AXES,
  freeIn,
  halfRound,
  isAllFree,
  movesInWords,
  named,
  needsX,
  turnedOver,
} from "./freeing";
import type { Axis, Free, Turns } from "./freeing";

const TURNS: Turns[] = [undefined, ...AXES, "free"];
const every: Free[] = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((bits) =>
  TURNS.map((turns) => ({ slides: AXES.filter((_, index) => bits & (1 << index)), turns })),
);
const places: JointPlace[] = [
  { at: { kind: "center", on: "a/top" }, z: "a/top" },
  { at: { kind: "center", on: "a/top" }, reverse: true, turn: 30, offset: [1, -2, 3] },
  { between: ["a/top", "a/bottom"], turn: -200, offset: ["gap", "gap * 2", 0] },
  { between: ["a/top", "a/bottom"], turn: "swing" },
  { at: { kind: "center", on: "a/top" }, reverse: true, turn: 180 },
];

const inPython = `
import json, sys
from everydaycad.format_types import JointPlace
from everydaycad.freeing import is_all_free, half_round, named, turned_over

asked = json.load(sys.stdin)
print(json.dumps({
    "named": [
        [named(it["slides"], it.get("turns")), is_all_free(it["slides"], it.get("turns"))]
        for it in asked["every"]
    ],
    "half": [
        half_round(JointPlace.model_validate(place), turns or None)
        .model_dump(mode="json", exclude_defaults=True)
        for place in asked["places"] for turns in ("", "x", "y", "z", "free")
    ],
    "over": [
        turned_over(JointPlace.model_validate(place), turns or None)
        .model_dump(mode="json", exclude_defaults=True)
        for place in asked["places"] for turns in ("", "x", "y", "z", "free")
    ],
}))
`;

/** Python writes a turn or an offset of 0, and the page leaves those out. */
const tidy = ({ turn, offset, ...place }: JointPlace) => ({
  ...place,
  turn: turn ?? 0,
  offset: offset ?? [0, 0, 0],
});

test("names, and places that are turned over, are those of Python", () => {
  const engine = path.resolve(import.meta.dirname, "../../../engine");
  const text = execFileSync("uv", ["run", "--directory", engine, "python", "-c", inPython], {
    input: JSON.stringify({ every, places }),
    encoding: "utf8",
  });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- It is what was just written.
  const answer = JSON.parse(text) as Record<"over" | "half", JointPlace[]> & { named: unknown[] };
  expect(
    every.map((free) => {
      const found = named(free);
      return [found ? [found.kind, found.z, found.x] : null, isAllFree(free)];
    }),
  ).toEqual(answer.named);
  const over = places.flatMap((place) => TURNS.map((turns) => turnedOver(place, turns)));
  expect(over.map(tidy)).toEqual(answer.over.map(tidy));
  const half = places.flatMap((place) => TURNS.map((turns) => halfRound(place, turns)));
  expect(half.map(tidy)).toEqual(answer.half.map(tidy));
});

test("what a kind leaves free is read back from what the file says", () => {
  const both = { id: "j", name: "J", parts: ["a", "b"] as [string, string], places: [places[0]!] };
  for (const free of every) {
    const found = named(free);
    const { slides, turns } = free;
    // oxlint-disable typescript/no-unsafe-type-assertion -- One of each kind is as good as typed.
    const joint = (
      found
        ? { ...both, kind: found.kind, z_is: found.z, ...(found.x !== "x" && { x_is: found.x }) }
        : { ...both, kind: "custom", slides, turns_around: turns }
    ) as Joint;
    if ("sides" in joint) throw new Error("It has places.");
    expect(freeIn(joint)).toEqual(free);
  }
});

test.each<[Axis[], Turns, string]>([
  [[], undefined, "Holds the two together as one."],
  [[], "x", "Turns around the red line."],
  [["x", "y"], undefined, "Slides along the red and the green lines."],
  [["x", "y", "z"], "z", "Slides every way, and turns around the blue line."],
  [["z"], "free", "Slides along the blue line, and turns every way."],
  [["x", "y", "z"], "free", "Holds nothing."],
])("sliding along %j and turning around %s in words", (slides, turns, text) => {
  expect(movesInWords({ slides, turns })).toBe(text);
});

test("the red line only matters if x isn't the same as y", () => {
  expect(needsX({ slides: ["x"], turns: "z" })).toBe(true);
  expect(needsX({ slides: [], turns: "y" })).toBe(true);
  expect(needsX({ slides: ["x", "y"], turns: "z" })).toBe(false);
  expect(needsX({ slides: ["z"], turns: undefined })).toBe(false);
});
