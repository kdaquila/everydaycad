import { Vector2, Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import { solidForTest } from "@/model/solidForTest";
import type { Solid } from "@/server/shapes";
import { castRay } from "@/view/pick";

import { cutSolid, isMadeByCut } from "./cut";
import { meshForTest } from "@/model/solidForTest";

import { boxForTest } from "./solidsForTest";

const vector = (x: number, y: number, z: number) => new Vector3(x, y, z);
const cutAt = (at: Vector3, out: Vector3) => ({ at, out: out.normalize() });
const hollow = boxForTest(
  "box",
  [0, 0, 0],
  [20, 20, 20],
  [
    [2, 2, 2],
    [18, 18, 18],
  ],
);

/** The size of some triangles, and the volume that all of them are around. */
function measure(solid: Solid, isWanted = (_name: string) => true) {
  let [area, volume] = [0, 0];
  const at = (corner: number) => vector(0, 0, 0).fromArray(solid.positions, corner * 3);
  for (const face of solid.faces.filter(({ name }) => isWanted(name)))
    for (let i = face.start * 3; i < (face.start + face.triangles) * 3; i += 3) {
      const [a, b, c] = [0, 1, 2].map((corner) => at(solid.triangles[i + corner]!));
      volume += a!.dot(b!.clone().cross(c!)) / 6;
      area += b!.clone().sub(a!).cross(c!.clone().sub(a!)).length() / 2;
    }
  return { area, volume };
}
const madeIn = (solid: Solid) => measure(solid, (name) => isMadeByCut({ name })).area;

test("a hollow box is cut open with a solid rim, not an empty shell", () => {
  const { solid, outline } = cutSolid(hollow, cutAt(vector(0, 0, 10), vector(0, 0, 1)))!;
  expect(madeIn(solid)).toBeCloseTo(20 * 20 - 16 * 16);
  expect(measure(solid).volume).toBeCloseTo((20 ** 3 - 16 ** 3) / 2);
  expect(outline).toHaveLength(2);
  // Points that no triangle uses any more may stay in the list.
  expect([...solid.triangles].every((corner) => solid.positions[corner * 3 + 2]! <= 10)).toBe(true);
});

test("the pieces on both sides of any slanted plane make up the whole part", () => {
  for (const out of [vector(1, 2, 3), vector(-1, 0.3, 0.2), vector(1, 1, 0), vector(0.1, -5, 1)]) {
    for (const place of [vector(10, 10, 10), vector(3, 4, 5), vector(17, 9, 1.9)]) {
      const one = cutSolid(hollow, cutAt(place, out.clone()))!.solid;
      const other = cutSolid(hollow, cutAt(place, out.clone().negate()))!.solid;
      expect(measure(one).volume + measure(other).volume).toBeCloseTo(20 ** 3 - 16 ** 3, 1);
      expect(madeIn(one)).toBeCloseTo(madeIn(other), 1);
      expect(madeIn(one)).toBeGreaterThan(1);
    }
  }
});

test("a cut along a face keeps what is behind it, and takes all of what stands on it", () => {
  const cut = cutAt(vector(0, 0, 20), vector(0, 0, 1));
  expect(cutSolid(hollow, cut)?.solid).toBe(hollow);
  expect(cutSolid(boxForTest("lid", [0, 0, 20], [20, 20, 25]), cut)).toBeNull();
  // Along the floor of the hollow: only the walls around it are cut, and the floor stays a face.
  const { solid } = cutSolid(hollow, cutAt(vector(0, 0, 2), vector(0, 0, 1)))!;
  expect(madeIn(solid)).toBeCloseTo(20 * 20 - 16 * 16);
  expect(measure(solid).volume).toBeCloseTo(20 * 20 * 2);
  expect(measure(solid, (name) => name === "box/h4").area).toBeCloseTo(16 * 16);
});

test("edges and corners are cut as well, and keep their names", () => {
  const plate = solidForTest();
  const { solid } = cutSolid(plate, cutAt(vector(4, 0, 0), vector(1, 0, 0)))!;
  expect(solid.edges.map(({ name, line }) => [name, ...line])).toEqual([
    ["plate/l1 & plate/top", 0, 0, 10, 4, 0, 10],
    ["plate/l1 & plate/bottom", 0, 0, 0, 4, 0, 0],
  ]);
  expect(solid.corners).toEqual([]);
  expect(cutSolid(plate, cutAt(vector(4, 0, 0), vector(-1, 0, 0)))!.solid.corners).toHaveLength(2);
});

test("the mouse finds what the cut shows, and the part where it was cut through", () => {
  const { solid } = cutSolid(hollow, cutAt(vector(0, 0, 10), vector(0, 0, 1)))!;
  const under = (x: number, y: number) =>
    castRay([solid], { from: vector(x, y, 50), way: vector(0, 0, -1) });
  expect(under(10, 10)).toMatchObject({
    thing: { kind: "face", part: "box", name: "box/h4" },
    distance: 48,
  });
  expect(under(1, 10)).toMatchObject({
    thing: { kind: "part", part: "box", name: "" },
    distance: 40,
  });
});

test("a mesh is cut open too, with its lines, and spots stay where it was drawn", () => {
  const { solid } = cutSolid(meshForTest(), cutAt(vector(0, 0, 5), vector(0, 0, 1)))!;
  expect(solid.faces.at(-1)).toMatchObject({ name: "", area: 0 });
  const lines = Array.from(solid.mesh!.lines);
  expect(Math.max(...lines.filter((_, index) => index % 3 === 2))).toBe(5);
  expect(lines).toHaveLength(8 * 6); // The four around the top are gone, and four are shorter.
  const under = castRay([solid], { from: vector(2, 5, 50), way: vector(0, 0, -1) });
  expect(under).toMatchObject({ thing: { kind: "part", part: "scan", name: "" }, distance: 45 });
});

test("a mesh with gaps has no inside, so nothing is filled there", () => {
  const mesh = meshForTest();
  const open = { ...mesh, mesh: { ...mesh.mesh!, closed: false } };
  const { solid, outline } = cutSolid(open, cutAt(vector(0, 0, 5), vector(0, 0, 1)))!;
  expect(solid.faces.at(-1)).toMatchObject({ triangles: 0 });
  expect(outline).toEqual([]);
});

test("a texture stays where it is when a part is cut open, and is at real size on the cut", () => {
  const plate = solidForTest();
  const { solid: half } = cutSolid(plate, cutAt(vector(4, 0, 0), vector(1, 0, 0)))!;
  expect(half.uvs).toHaveLength((half.positions.length / 3) * 2);
  // This one has x to the right and y up.
  const used = half.faces
    .filter((face) => !isMadeByCut(face))
    .flatMap(({ start, triangles }) => [
      ...half.triangles.subarray(start * 3, (start + triangles) * 3),
    ]);
  for (const corner of used) {
    expect(half.uvs[corner * 2]).toBeCloseTo(half.positions[corner * 3]!);
    expect(half.uvs[corner * 2 + 1]).toBeCloseTo(-half.positions[corner * 3 + 1]!);
  }

  const { solid } = cutSolid(hollow, cutAt(vector(9, 9, 9), vector(1, 2, 3)))!;
  const made = solid.faces.find(isMadeByCut)!;
  const at = (corner: number) => vector(0, 0, 0).fromArray(solid.positions, corner * 3);
  const flat = (corner: number) => new Vector2().fromArray(solid.uvs, corner * 2);
  for (let i = made.start * 3; i < (made.start + made.triangles) * 3; i += 3) {
    const [a, b] = [solid.triangles[i]!, solid.triangles[i + 1]!];
    expect(flat(a).distanceTo(flat(b))).toBeCloseTo(at(a).distanceTo(at(b)), 3);
  }
});
