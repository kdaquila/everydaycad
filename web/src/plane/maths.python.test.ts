// @vitest-environment node
// Places the same things as the engine does, and compares where they come out.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import { type Plane, planeOf } from "../sketch/plane";
import * as maths from "./maths";

const engine = path.resolve(import.meta.dirname, "../../../engine");

type Numbers = [number, number, number];
interface Input {
  a: Numbers[];
  b: Numbers[];
  points: Numbers[];
  sizes: number[];
}

/** Two planes, three points and some sizes. The later ones are level, upright or parallel. */
function inputs(): Input[] {
  let seed = 7;
  const next = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const numbers = (size: number): Numbers => [next() * size, next() * size, next() * size];
  const plane = (out: Numbers) => {
    const z = new Vector3(...out).normalize();
    const x = z
      .clone()
      .cross(new Vector3(...numbers(1)))
      .normalize();
    return [numbers(40), x.toArray(), z.clone().cross(x).toArray()];
  };
  const straight: Numbers[] = [
    [0, 0, 1],
    [0, 0, -1],
    [1, 0, 0],
    [0, -1, 0],
  ];
  return Array.from({ length: 40 }, (_, index) => {
    const out = straight[index] ?? numbers(1);
    const other = index % 5 === 4 ? out : (straight[(index + 2) % 9] ?? numbers(1));
    const [a, b] = [plane(out), plane(other)];
    return { a, b, points: [numbers(40), numbers(40), numbers(40)], sizes: numbers(90) };
  });
}

const script = `
import json, sys
from build123d import Axis, Plane, Vector
from everydaycad import places

def flat(plane):
    return [list(each) for each in (plane.origin, plane.x_dir, plane.y_dir)]
def line(axis):
    return [list(axis.position), list(axis.direction)]
def attempt(show, make):
    try:
        return show(make())
    except places.NoPlace as error:
        return str(error)
def answers(given):
    def plane(at, x, y):
        return Plane(Vector(*at), Vector(*x), Vector(*x).cross(Vector(*y)))
    a, b = plane(*given["a"]), plane(*given["b"])
    p, q, r = (Vector(*point) for point in given["points"])
    u, v, w = given["sizes"]
    axis = Axis(p, q - p)
    return [
        attempt(flat, lambda: places.middle_plane(a, b)),
        attempt(flat, lambda: places.plane_through(p, q, r)),
        attempt(flat, lambda: places.square_plane(axis, r)),
        attempt(flat, lambda: places.touching_plane(axis, 8, u)),
        attempt(line, lambda: places.meeting(a, b)),
        attempt(line, lambda: places.axis_through(p, q)),
        attempt(list, lambda: places.lifted(a, (u, v), w)),
        attempt(list, lambda: places.crossing(axis, a)),
        attempt(list, lambda: places.crossing(axis, Axis(q, r - q))),
        attempt(flat, lambda: places.coordinate_system(p, a, b, u > 0, v, (u, v, w))),
        attempt(flat, lambda: places.coordinate_system(p, axis, None, u < 0, v, (0, 0, 0))),
        attempt(flat, lambda: places.coordinate_system(p, None, axis, False, 0, (u, v, w))),
    ]
print(json.dumps([answers(each) for each in json.load(sys.stdin)]))
`;

const attempt = <Made>(show: (made: Made) => number[][] | number[], make: () => Made) => {
  try {
    return show(make());
  } catch (error) {
    if (error instanceof maths.NoPlace) return error.message;
    throw error;
  }
};
const flat = ({ at, x, y }: Plane) => [at, x, y].map((each) => each.toArray());
const line = ({ at, way }: maths.Line) => [at, way].map((each) => each.toArray());
const list = (at: Vector3) => at.toArray();

function answers({ a: first, b: second, points, sizes: [u = 0, v = 0, w = 0] }: Input) {
  const [a, b] = [first, second].map(([at, x, y]) => planeOf({ at: at!, x: x!, y: y! }));
  const [p, q, r] = points.map((point) => new Vector3(...point));
  if (!a || !b || !p || !q || !r) throw new Error("Something is missing.");
  const axis = maths.lineThrough(p, q);
  return [
    attempt(flat, () => maths.middlePlane(a, b)),
    attempt(flat, () => maths.planeThrough(p, q, r)),
    attempt(flat, () => maths.squarePlane(axis, r)),
    attempt(flat, () => maths.touchingPlane(axis, 8, u)),
    attempt(line, () => maths.meeting(a, b)),
    attempt(line, () => maths.lineThrough(p, q)),
    attempt(list, () => maths.lifted(a, [u, v], w)),
    attempt(list, () => maths.crossing(axis, a)),
    attempt(list, () => maths.crossing(axis, maths.lineThrough(q, r))),
    attempt(flat, () => maths.coordinateSystem(p, { z: a, x: b }, u > 0, v, [u, v, w])),
    attempt(flat, () => maths.coordinateSystem(p, { z: axis }, u < 0, v, [0, 0, 0])),
    attempt(flat, () => maths.coordinateSystem(p, { x: axis }, false, 0, [u, v, w])),
  ];
}

test("a preview is where the engine will put it", () => {
  const given = inputs();
  const output = execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: engine,
    input: JSON.stringify(given),
    encoding: "utf8",
  });
  const theirs: (string | number[] | number[][])[][] = JSON.parse(output);
  const wrong = given.flatMap((each, index) =>
    answers(each).flatMap((mine, way) => {
      const other = theirs[index]![way]!;
      const isSame =
        typeof mine === "string" || typeof other === "string"
          ? mine === other
          : mine.flat().every((value, at) => Math.abs(value - other.flat()[at]!) < 1e-4);
      return isSame ? [] : [{ index, way, mine, other }];
    }),
  );
  expect(wrong).toEqual([]);
}, 60_000);
