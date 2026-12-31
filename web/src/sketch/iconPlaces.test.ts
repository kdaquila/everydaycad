// @vitest-environment node

import { expect, test } from "vite-plus/test";

import { type Anchor, type Pixel, placeIcons } from "./iconPlaces";

const apart = (a: Pixel, b: Pixel) => Math.hypot(a.x - b.x, a.y - b.y);

test("icons at one spot line up without covering each other, the point or its lines", () => {
  const point = { x: 100, y: 100 };
  const anchors: Anchor[] = ["a", "b", "c"].map((id) => ({ id, ...point }));
  const places = [
    ...placeIcons(
      anchors,
      { points: [point], lines: [[point, { x: 300, y: 100 }]] },
      new Map(),
    ).values(),
  ];
  for (const [index, place] of places.entries()) {
    expect(place.isSmall).toBe(false);
    expect(apart(place, point)).toBeGreaterThan(18);
    expect(Math.abs(place.y - 100)).toBeGreaterThan(12);
    for (const other of places.slice(index + 1)) expect(apart(place, other)).toBeGreaterThan(22);
  }
});

test("where there is no room, an icon becomes a dot that still leaves the points free", () => {
  const points = Array.from({ length: 121 }, (_, index) => ({
    x: (index % 11) * 25,
    y: Math.floor(index / 11) * 25,
  }));
  const places = placeIcons([{ id: "a", ...points[60]! }], { points, lines: [] }, new Map());
  expect(places.get("a")?.isSmall).toBe(true);
  expect(Math.min(...points.map((point) => apart(point, places.get("a")!)))).toBeGreaterThan(11);
});

test("an icon stays on its side while something moves a little", () => {
  const before = new Map<string, number>();
  const line = { id: "a", x: 100, y: 100, along: { x: 1, y: 0 } };
  const inTheWay = { points: [{ x: 100, y: 117 }], lines: [] };
  expect(placeIcons([line], inTheWay, before).get("a")?.y).toBe(83);
  expect(placeIcons([line], { points: [], lines: [] }, before).get("a")?.y).toBe(83);
});
