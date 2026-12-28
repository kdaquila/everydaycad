import { expect, test } from "vite-plus/test";

import type { Edge, Solid } from "@/server/shapes";

import { placedSolid } from "./placedSolid";

test("a curved edge moves with its part, and so do the points that shape it", () => {
  const edge = {
    name: "curve",
    line: new Float32Array([0, 0, 0, 3, 0, 0]),
    poles: [
      [0, 0, 0],
      [1, 2, 0],
      [2, 2, 0],
      [3, 0, 0],
    ],
  } as unknown as Edge;
  const solid = { id: "part", edges: [edge] } as unknown as Solid;
  const place = { moved: [10, 0, 5], turned: { angle: 90, around: [0, 0, 1] } } as const;
  const [placed] = placedSolid(solid, place as never).edges;
  const expected = [
    [10, 0, 5],
    [8, 1, 5],
    [8, 2, 5],
    [10, 3, 5],
  ];
  placed!.poles!.flat().forEach((value, i) => expect(value).toBeCloseTo(expected.flat()[i]!));
  expect(placed!.line.slice(3).map(Math.round)).toEqual([10, 3, 5]);
  expect(edge.poles![1]).toEqual([1, 2, 0]);
});
