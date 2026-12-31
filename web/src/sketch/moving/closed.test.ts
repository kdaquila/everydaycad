// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { Position } from "@/format";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { line, sketchForTest } from "@/sketch/tools/editing/sketchForTest";

import { otherAreas } from "./closed";

const half = (around: string[], ...outline: Position[]) => ({
  around,
  size: 157,
  is_in_whole: true,
  outlines: [outline],
});

test("both halves of a circle that a line cuts are told apart", () => {
  const sketch = sketchForTest({ p1: [20, 20], p2: [0, 20], p3: [40, 20], p4: [20, 0] }, [
    { id: "o1", kind: "circle", center: "p1", radius: 10 },
    line("l1", "p2", "p3"),
  ]);
  const areas = [
    half(["o1", "l1"], [30, 20], [20, 30], [10, 20]),
    half(["o1", "-l1"], [10, 20], [20, 10], [30, 20]),
  ];
  const built = useBuilt.getState();
  useBuilt.setState({
    file: useServer.getState().file,
    sketches: new Map([[sketch.id, { ...built.sketches.get(sketch.id)!, areas }]]),
  });
  const found = otherAreas(sketch);
  expect(found.map(({ ids }) => ids)).toEqual([
    ["o1", "l1"],
    ["o1", "l1"],
  ]);
  expect(new Set(found.map(({ key }) => key)).size).toBe(2);
});
