// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { PartPlace } from "@/format";
import type { Edge, Solid } from "@/server/shapes";

import { placedSolid } from "./placedSolid";

const edge: Edge = {
  name: "curve",
  points: 2,
  length: 4,
  closed: false,
  names: [],
  faces: [],
  beside: [],
  line: new Float32Array([0, 0, 0, 3, 0, 0]),
  poles: [
    [0, 0, 0],
    [1, 2, 0],
    [2, 2, 0],
    [3, 0, 0],
  ],
  conic: {
    points: [
      [0, 0, 0],
      [1, 2, 0],
      [3, 0, 0],
    ],
    rho: 0.3,
  },
};
const solid: Solid = {
  id: "part",
  key: "part",
  volume: 1,
  middle: [0, 0, 0],
  corners: [],
  faces: [],
  edges: [edge],
  positions: new Float32Array(),
  normals: new Float32Array(),
  triangles: new Uint32Array(),
};

test("a curved edge moves with its part, and so do the points that shape it", () => {
  const place: PartPlace = { moved: [10, 0, 5], turned: { angle: 90, around: [0, 0, 1] } };
  const [placed] = placedSolid(solid, place).edges;
  const rounded = placed?.poles?.map((at) => at.map((value) => Math.round(value * 1e6) / 1e6));
  expect(rounded).toEqual([
    [10, 0, 5],
    [8, 1, 5],
    [8, 2, 5],
    [10, 3, 5],
  ]);
  const { points = [], rho } = placed?.conic ?? {};
  expect(points.map((at) => at.map((value) => Math.round(value * 1e6) / 1e6))).toEqual([
    [10, 0, 5],
    [8, 1, 5],
    [10, 3, 5],
  ]);
  expect(rho).toBe(0.3);
  expect([...(placed?.line ?? [])].map(Math.round)).toEqual([10, 0, 5, 10, 3, 5]);
  // What was drawn stays as it was.
  expect(edge.poles?.[1]).toEqual([1, 2, 0]);
});
