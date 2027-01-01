// @vitest-environment node

import {
  type BufferGeometry,
  Matrix4,
  OrthographicCamera,
  PerspectiveCamera,
  Vector3,
} from "three";
import { expect, test } from "vite-plus/test";

import { type Solid, threadStart } from "@/server/shapes";
import { rodForTest } from "@/thread/rodForTest";

import { place } from "./Camera";
import {
  closeFaces,
  deepGrooves,
  groovesOf,
  growth,
  holdGrooves,
  roundThreads,
} from "./threadGrooves";

/** The points of some grooves, where the part is, with how far along the thread they are. */
function pointsOf(grooves: BufferGeometry, matrix: Matrix4) {
  const [at, turns] = ["position", "uv1"].map((name) => grooves.getAttribute(name));
  return Array.from({ length: at!.count }, (_, point) => {
    const { x, y, z } = new Vector3().fromBufferAttribute(at!, point).applyMatrix4(matrix);
    return { x, y, z, out: Math.hypot(x, y), turn: turns!.getX(point) };
  });
}

/** How far a number is from the nearest whole one. */
const offWhole = (value: number) => Math.abs(value - Math.round(value));

/** The same rod as a hole: all of it faces inwards. */
function holeForTest(): Solid {
  const rod = rodForTest("hole", "screw");
  const faces = rod.faces.map((face, at) => (at ? face : { ...face, hollow: true }));
  return { ...rod, normals: rod.normals.map((value) => -value), faces };
}

test.each([false, true])("the grooves are where the pattern has them (left-handed: %s)", (left) => {
  const [thread, ...others] = roundThreads(rodForTest("rod", "screw", left));
  expect(others).toEqual([]);
  expect(thread).toMatchObject({ face: 0, isHole: false, hand: left ? -1 : 1 });
  expect(thread!.pitch).toBeCloseTo(1);
  expect(thread!.length).toBeCloseTo(10);

  const points = pointsOf(deepGrooves(thread!), thread!.matrix);
  // They never go past the ends, or out of the rod.
  expect(Math.min(...points.map(({ z }) => z))).toBeCloseTo(10);
  expect(Math.max(...points.map(({ z }) => z))).toBeCloseTo(20);
  expect(Math.max(...points.map(({ out }) => out))).toBeCloseTo(3);
  const middle = points.filter(({ z }) => z > 10.1 && z < 19.9);
  expect(Math.min(...middle.map(({ out }) => out))).toBeCloseTo(2.45);
  for (const { x, y, z, out } of middle) {
    // As in `rodForTest`.
    const turn = z - 10 - ((left ? -1 : 1) * Math.atan2(y, x)) / (2 * Math.PI);
    const isCrest = out > 2.999;
    expect(offWhole(isCrest ? turn : turn + 0.5)).toBeLessThan(isCrest ? 0.031 : 0.026);
  }
});

test("in a hole they go out into the part", () => {
  const [thread] = roundThreads(holeForTest());
  expect(thread!.isHole).toBe(true);
  const outs = pointsOf(deepGrooves(thread!), thread!.matrix).map(({ out }) => out);
  expect(Math.max(...outs)).toBeCloseTo(3.55);
  // The flat pieces around the ends of the face are a little inside the circle.
  expect(Math.min(...outs)).toBeGreaterThan(2.97);
});

test.each([rodForTest("rod", "screw"), rodForTest("rod", "screw", true), holeForTest()])(
  "they have no gaps, end at the edges of the face, and every triangle faces out",
  (solid) => {
    const [thread] = roundThreads(solid);
    const grooves = deepGrooves(thread!);
    const points = pointsOf(grooves, thread!.matrix);
    const index = grooves.index!;
    const name = (corner: number) => {
      const { x, y, z } = points[index.getX(corner)]!;
      return [x, y, z].map((value) => (value + 1e-7).toFixed(4)).join();
    };
    const sides = new Map<string, { count: number; z: number[] }>();
    const normals = grooves.getAttribute("normal");
    const [a, b, c, out] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
    for (let at = 0; at < index.count; at += 3) {
      [a, b, c].forEach((each, corner) =>
        each.fromBufferAttribute(grooves.getAttribute("position"), index.getX(at + corner)),
      );
      out.fromBufferAttribute(normals, index.getX(at));
      expect(b.sub(a).cross(c.sub(a)).dot(out)).toBeGreaterThan(0);
      for (const [from, to] of [
        [at, at + 1],
        [at + 1, at + 2],
        [at + 2, at],
      ] as const) {
        const key = [name(from), name(to)].toSorted().join(" to ");
        const side = sides.get(key) ?? { count: 0, z: [] };
        side.count += 1;
        side.z = [from, to].map((corner) => points[index.getX(corner)]!.z);
        sides.set(key, side);
      }
    }
    const open = [...sides.values()].filter(({ count }) => count === 1);
    expect(open.length).toBeGreaterThan(40);
    for (const { z } of open)
      expect(
        z.every((each) => Math.abs(each - 10) < 1e-3) ||
          z.every((each) => Math.abs(each - 20) < 1e-3),
      ).toBe(true);
  },
);

test("only a whole cylinder has grooves", () => {
  const rod = rodForTest("rod", "screw");
  expect(roundThreads(rodForTest("rod"))).toEqual([]);
  // Without one of its triangles, it has a slot.
  const [side, ...others] = rod.faces;
  const without = { ...side!, triangles: side!.triangles - 1 };
  expect(roundThreads({ ...rod, faces: [without, ...others] })).toEqual([]);
});

test("a small hole in a long thread counts too", () => {
  const rod = rodForTest("rod", "screw");
  const [thread] = roundThreads(rod);
  // One more point, which leaves out a piece of 0.005% of the thread.
  const start = threadStart(rod, rod.faces[0]!) * 3;
  const [a, b] = rod.triangles.subarray(start, start + 2);
  const between = (values: Float32Array, wide: number) =>
    Array.from({ length: wide }, (_, at) => {
      const [from, to] = [values[a! * wide + at]!, values[b! * wide + at]!];
      return from + (to - from) * 0.0024;
    });
  const extra = rod.positions.length / 3;
  const more = (values: Float32Array, wide: number) =>
    new Float32Array([...values, ...between(values, wide)]);
  const holed = {
    ...rod,
    positions: more(rod.positions, 3),
    normals: more(rod.normals, 3),
    turns: more(rod.turns!, 2),
    triangles: rod.triangles.map((corner, at) => (at === start ? extra : corner)),
  };
  expect(thread).toBeDefined();
  expect(roundThreads(holed)).toEqual([]);
});

/** The same with a larger pitch. */
const coarse = (solid: Solid, times: number) => ({
  ...solid,
  // Only along the axis, so that it still goes up by one for each time around.
  turns: solid.turns!.map((turn, at) =>
    at % 2 || !turn
      ? turn
      : turn + (1 / times - 1) * (solid.positions[(at / 2) * 3 + 2]! - 10) + 20,
  ),
});

test("a coarse thread on a thin rod stays flat, as its grooves would meet", () => {
  expect(roundThreads(coarse(rodForTest("rod", "screw"), 3))).toHaveLength(1);
  expect(roundThreads(coarse(rodForTest("rod", "screw"), 4))).toEqual([]);
  // In a hole there is no other side.
  expect(roundThreads(coarse(holeForTest(), 4))).toHaveLength(1);
});

const extended = (values: Float32Array, more: number[]) => new Float32Array([...values, ...more]);

/** With a flat wall beside it, that far from the axis and between two heights. It is one big triangle. */
function withWall(solid: Solid, far: number, [low, high]: [number, number]): Solid {
  const first = solid.positions.length / 3;
  const wall = {
    ...solid.faces[1]!,
    name: "wall",
    start: solid.triangles.length / 3,
    triangles: 1,
  };
  return {
    ...solid,
    positions: extended(solid.positions, [far, -90, low, far, 90, low, far, 0, high]),
    normals: extended(solid.normals, [1, 0, 0, 1, 0, 0, 1, 0, 0]),
    turns: extended(solid.turns!, [0, 0, 0, 0, 0, 0]),
    triangles: new Uint32Array([...solid.triangles, first, first + 1, first + 2]),
    faces: [...solid.faces, wall],
  };
}

test("where the wall is thinner than the grooves are deep, the thread stays flat", () => {
  // The thread is from 10 to 20, and its grooves are 0.55 deep.
  const hole = holeForTest();
  expect(roundThreads(withWall(hole, 3.5, [0, 30]))).toEqual([]);
  expect(roundThreads(withWall(hole, 3.6, [0, 30]))).toHaveLength(1);
  // Only beside the thread does it matter.
  expect(roundThreads(withWall(hole, 3.5, [-20, 10]))).toHaveLength(1);
  // The same inside of a rod, and what is beside that is out of the way.
  const rod = rodForTest("rod", "screw");
  expect(roundThreads(withWall(rod, 2.6, [9, 10.5]))).toEqual([]);
  expect(roundThreads(withWall(rod, 3.1, [0, 30]))).toHaveLength(1);
});

test("grooves are freed once nobody draws them", () => {
  const [thread] = roundThreads(rodForTest("rod", "screw"));
  const grooves = groovesOf(thread!);
  let freed = 0;
  grooves.addEventListener("dispose", () => freed++);
  const ends = [holdGrooves(thread!.key, grooves), holdGrooves(thread!.key, grooves)];
  ends[0]!();
  expect(freed).toBe(0);
  expect(groovesOf(thread!)).toBe(grooves);
  ends[1]!();
  expect(freed).toBe(1);
  expect(groovesOf(thread!)).not.toBe(grooves);
});

test("copies in other places share their grooves", () => {
  const rod = rodForTest("rod", "screw");
  const moved = {
    ...rod,
    positions: rod.positions.map((value, at) => value + [70, -20, 5][at % 3]!),
  };
  const [one, two] = [rod, moved].map((solid) => roundThreads(solid)[0]!);
  expect(groovesOf(two!)).toBe(groovesOf(one!));
  expect(two!.matrix.equals(one!.matrix)).toBe(false);
  const [left] = roundThreads(rodForTest("rod", "screw", true));
  expect(groovesOf(left!)).not.toBe(groovesOf(one!));
});

/** Looks at the middle of the thread from the side. One turn is 1 mm. */
function cameraAt(distance: number, x = 0, isFlat = false) {
  const camera = isFlat ? new OrthographicCamera() : new PerspectiveCamera();
  place(camera, { target: new Vector3(x, 0, 15), distance, yaw: -1, pitch: 0 }, 1);
  return camera;
}

test.each([false, true])("there are grooves only close up (without perspective: %s)", (isFlat) => {
  const rod = rodForTest("rod", "screw");
  const here = new Matrix4();
  const at = (distance: number, before?: ReadonlySet<string>, x?: number) => [
    ...closeFaces(rod, here, cameraAt(distance, x, isFlat), 800, before),
  ];
  const side = "rod/side";
  expect(at(100)).toEqual([side]);
  expect(at(1000)).toEqual([]);
  // Just past the change, those that are there stay.
  expect(at(310)).toEqual([]);
  expect(at(310, new Set([side]))).toEqual([side]);
  // Out of view none are made.
  expect(at(100, undefined, 500)).toEqual([]);

  const [thread] = roundThreads(rod);
  const deep = (distance: number) => growth(thread!, here, cameraAt(distance, 0, isFlat), 800);
  expect(deep(310)).toBe(0);
  expect(deep(150)).toBeGreaterThan(0.2);
  expect(deep(150)).toBeLessThan(0.8);
  expect(deep(50)).toBe(1);
});

test("they start out flat, like the pattern", () => {
  const [thread] = roundThreads(rodForTest("rod", "screw"));
  const grooves = groovesOf(thread!);
  for (const { out } of pointsOf(grooves, thread!.matrix)) expect(out).toBeGreaterThan(2.97);
  // Those of the same thread elsewhere, which can be rounded a little differently.
  const [grown] = grooves.morphAttributes.position!;
  const deep = deepGrooves(thread!).getAttribute("position");
  expect(grown!.count).toBe(deep.count);
  const apart = Array.from(deep.array, (value, at) => Math.abs(value - grown!.array[at]!));
  expect(Math.max(...apart)).toBeLessThan(1e-4);

  // Only the deep ones are darker at the bottom.
  const [flat, dark] = [grooves.getAttribute("color"), grooves.morphAttributes.color![0]!];
  expect(new Set(flat.array)).toEqual(new Set([1]));
  expect(Math.max(...dark.array)).toBe(1);
  expect(Math.min(...dark.array)).toBeCloseTo(0.45);
});
