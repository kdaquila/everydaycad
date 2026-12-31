// @vitest-environment node

import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import type { Solid } from "@/server/shapes";

import { across, crossing, edgeLine, facing } from "./maths";

type Edge = Solid["edges"][number];
const edge = (
  points: number[][],
  more: { center?: [number, number, number]; closed?: boolean },
): Edge => ({
  name: "",
  names: [],
  points: 0,
  length: 0,
  faces: [],
  beside: [],
  closed: false,
  line: new Float32Array(points.flat()),
  ...more,
});

test("a level round edge points straight up, at a height that the view can't hold exactly", () => {
  const center = [10.3, 10.1, 12.3] as const;
  const points = Array.from({ length: 33 }, (_, index) => {
    const turned = (index / 32) * 2 * Math.PI;
    return [center[0] + 4 * Math.cos(turned), center[1] + 4 * Math.sin(turned), center[2]];
  });
  const { at, way } = edgeLine(edge(points, { closed: true, center: [...center] }))!;
  expect(at.toArray()).toEqual(center);
  expect(way.toArray()).toEqual([0, 0, 1]);
  expect(across(way).toArray()).toEqual([1, 0, 0]);
});

test("an edge far away that runs along a plane never goes through it", () => {
  const along = new Vector3(3, -2, 1.7).normalize();
  const start = new Vector3(2750.13, 1910.37, 40.71);
  const end = start.clone().addScaledVector(along, 12);
  const line = edgeLine(edge([start.toArray(), end.toArray()], {}))!;
  const x = across(along);
  const plane = facing(new Vector3(), along, x);
  expect(() => crossing(line, plane)).toThrow("never goes through");
  expect(crossing(line, facing(new Vector3(), x, along))).toBeInstanceOf(Vector3);
});
