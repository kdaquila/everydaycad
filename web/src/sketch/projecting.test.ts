// @vitest-environment node

import { afterEach, expect, test } from "vite-plus/test";

import type { Sketch } from "@/format";
import type { OutsideShape, SketchShape } from "@/server/messages";

import { useBuilt } from "./built";
import { keepMirrored } from "./mirroring";
import { fitsEdge, keepProjected } from "./projecting";
import { bulgesShown } from "./tools/editing/editing";

const EDGE = "arch/k1 & arch/top";
const sketch: Sketch = {
  id: "top",
  name: "Top",
  kind: "sketch",
  on: "XY",
  points: [
    { id: "p1", at: [0, 0] },
    { id: "p2", at: [30, 0] },
    { id: "p3", at: [10, 20] },
    { id: "p4", at: [0, 0] },
    { id: "p5", at: [30, 0] },
    { id: "p6", at: [10, -20] },
    { id: "p7", at: [50, 0] },
  ],
  shapes: [
    { id: "k1", kind: "conic", start: "p1", end: "p2", corner: "p3", rho: 0.3 },
    { id: "k2", kind: "conic", start: "p4", end: "p5", corner: "p6", rho: 0.3 },
    { id: "l1", kind: "line", start: "p1", end: "p7" },
  ],
  constraints: [
    { id: "c1", kind: "projected", items: ["k1", EDGE] },
    // The image comes first, which would lead if the other one weren't projected.
    { id: "c2", kind: "symmetric", items: ["k2", "k1"], about: "l1" },
  ],
  dimensions: [],
};
const places = new Map(sketch.points.map(({ id, at }) => [id, at]));
const rhos = ({ shapes }: Sketch) => shapes.flatMap((it) => (it.kind === "conic" ? [it.rho] : []));

function see(seen: OutsideShape) {
  const shape: SketchShape = {
    id: "top",
    plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
    outline: [],
    points: {},
    radii: {},
    outside: { [`${EDGE}|whole`]: seen },
  };
  useBuilt.setState({ sketches: new Map([["top", shape]]) });
}
const conic: OutsideShape = {
  points: [
    [0, 0],
    [10, 20],
    [30, 0],
  ],
  rho: 0.7,
};

afterEach(() => useBuilt.setState(useBuilt.getInitialState(), true));

test("a projected conic goes as far towards its corner as its edge does, and so does its image", () => {
  see(conic);
  expect(rhos(keepProjected(sketch, places))).toEqual([0.7, 0.3]);
  expect(rhos(keepMirrored(sketch, places))).toEqual([0.7, 0.7]);
  // Pulling at the image doesn't change the edge.
  expect(rhos(keepMirrored(sketch, places, ["k2"]))).toEqual([0.7, 0.7]);
});

test("nothing to pull at is shown on a projected conic or its image", () => {
  see(conic);
  expect(bulgesShown(sketch, ["k1"])).toEqual([]);
  expect(bulgesShown(sketch, ["k2"])).toEqual([]);
  expect(bulgesShown({ ...sketch, constraints: [] }, ["k1"])).toHaveLength(1);
});

test("only a conic can be a conic edge", () => {
  const [bow, , line] = sketch.shapes;
  expect(fitsEdge(bow!, conic)).toBe(true);
  expect(fitsEdge(line!, conic)).toBe(false);
  expect(fitsEdge({ id: "a1", kind: "arc", center: "p1", start: "p2", end: "p3" }, conic)).toBe(
    false,
  );
  expect(fitsEdge(bow!, { points: conic.points, radius: 5 })).toBe(false);
});
