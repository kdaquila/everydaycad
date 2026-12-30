import { OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, test } from "vite-plus/test";

import { factsOf, isApproximate } from "@/model/readout";
import { meshForTest, solidForTest } from "@/model/solidForTest";
import { placedSolid } from "@/move/placedSolid";

import { castRay, type Lens, pick, pickFace } from "./pick";

const solid = solidForTest();

/** Looks straight down at the middle of the cube, with x to the right and y up. */
function above(camera: PerspectiveCamera | OrthographicCamera): Lens {
  camera.position.set(5, 5, 50);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return { camera, width: 400, height: 400 };
}

describe.each([
  // At the top of the cube, both show 10 mm as 200 pixels, from 100 to 300.
  ["perspective", above(new PerspectiveCamera((Math.atan(0.25) * 360) / Math.PI, 1, 1, 100))],
  ["no perspective", above(new OrthographicCamera(-10, 10, 10, -10, 1, 100))],
])("with %s", (_, lens) => {
  const at = (x: number, y: number, seeThrough = false) => {
    const thing = pick([solid], lens, x, y, seeThrough);
    return thing && `${thing.kind} ${thing.name}`;
  };

  test("on a mesh it is the point close by, or else all of it", () => {
    const mesh = meshForTest();
    const on = (x: number, y: number) => pick([mesh], lens, x, y);
    expect(on(296, 297)).toEqual({ kind: "spot", part: "scan", name: "10 0 10" });
    expect(on(200, 200)).toEqual({ kind: "part", part: "scan", name: "" });
    expect(pickFace([mesh], lens, 200, 200)).toBeNull();
    expect(on(50, 200)).toBeNull();
  });

  test("the nearest face is picked", () => {
    expect(at(200, 200)).toBe("face plate/top");
    expect(at(50, 200)).toBeNull();
  });

  test("edges win over faces, and corners over edges, but only close by", () => {
    expect(at(200, 297)).toBe("edge plate/l1 & plate/top");
    expect(at(200, 303)).toBe("edge plate/l1 & plate/top");
    expect(at(200, 292)).toBe("face plate/top");
    expect(at(296, 297)).toBe("corner plate/l1 & plate/l2 & plate/top");
  });
});

test("of two edges that lie behind each other, the one in front is picked", () => {
  const lens = above(new OrthographicCamera(-10, 10, 10, -10, 1, 100));
  const turned = { ...solid, edges: solid.edges.toReversed(), corners: solid.corners.toReversed() };
  for (const seeThrough of [false, true]) {
    for (let y = 296; y <= 304; y += 0.5) {
      expect(pick([turned], lens, 200, y, seeThrough)?.name).toBe("plate/l1 & plate/top");
    }
    expect(pick([turned], lens, 301, 299, seeThrough)?.name).toBe(
      "plate/l1 & plate/l2 & plate/top",
    );
  }
});

test("an edge that starts behind the camera can be picked", () => {
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  // 1 mm above the middle of the edge, looking along it and a little down.
  camera.position.set(5, 0, 11);
  camera.up.set(0, 0, 1);
  camera.lookAt(9, 0, 10);
  camera.updateMatrixWorld();
  const lens = { camera, width: 400, height: 400 };
  expect(pick([solid], lens, 200, 200)).toMatchObject({ name: "plate/l1 & plate/top" });
  // Behind the camera nothing is picked, though the same sums would put it on screen.
  camera.lookAt(5, 0, 20);
  camera.updateMatrixWorld();
  expect(pick([solid], lens, 200, 200, true)).toBeNull();
});

test("something behind a face only counts when you can see through", () => {
  const lens = above(new PerspectiveCamera((Math.atan(0.25) * 360) / Math.PI, 1, 1, 100));
  // Perspective draws the edge at the bottom, 50 mm away, nearer the middle: at 280.
  const at = (seeThrough: boolean) => pick([solid], lens, 200, 280, seeThrough)?.name;
  expect(at(false)).toBe("plate/top");
  expect(at(true)).toBe("plate/l1 & plate/bottom");
});

test("where a seam splits an edge, the edge is picked and not a corner", () => {
  const lens = above(new OrthographicCamera(-10, 10, 10, -10, 1, 100));
  const corners = solid.corners.map((corner) => ({
    ...corner,
    at: [5, 0, 10] satisfies [number, number, number],
    on_seam: true,
  }));
  expect(pick([{ ...solid, corners }], lens, 200, 300)?.name).toBe("plate/l1 & plate/top");
});

test("a point on a mesh goes along when that moves, and what it says is approximate", () => {
  const moved = placedSolid(meshForTest(), { moved: [100, 0, 0] });
  const spot = { kind: "spot", part: "scan", name: "10 0 10" } as const;
  expect(factsOf([spot], [moved]).map(({ value }) => value)).toEqual([110, 0, 10]);
  expect(isApproximate([spot], [moved, solid])).toBe(true);
  expect(isApproximate([{ kind: "part", part: "plate", name: "" }], [moved, solid])).toBe(false);

  const open = { ...moved, mesh: { ...moved.mesh!, closed: false } };
  const part = { kind: "part", part: "scan", name: "" } as const;
  expect(factsOf([part], [open])).toEqual([]);
});

test("a ray finds the right triangle among thousands", () => {
  // A floor of 100 by 100 squares, a little higher towards one corner.
  const side = 101;
  const positions = new Float32Array(
    Array.from({ length: side * side }, (_, index) => {
      const [x, y] = [index % side, Math.floor(index / side)];
      return [x, y, (x + y) / 100];
    }).flat(),
  );
  const triangles = new Uint32Array(
    Array.from({ length: 100 * 100 }, (_, index) => {
      const a = Math.floor(index / 100) * side + (index % 100);
      return [a, a + 1, a + side + 1, a, a + side + 1, a + side];
    }).flat(),
  );
  const mesh = meshForTest();
  const face = { ...mesh.faces[0]!, triangles: triangles.length / 3 };
  const floor = { ...mesh, positions, triangles, faces: [face] };
  for (const [x, y] of [
    [0.7, 0.2],
    [50.2, 73.4],
    [99.9, 99.8],
  ] as const) {
    const hit = castRay([floor], { from: new Vector3(x, y, 50), way: new Vector3(0, 0, -1) });
    expect(hit?.distance).toBeCloseTo(50 - (x + y) / 100, 4);
    const [corner = 0] = hit?.corners ?? [];
    expect(Math.hypot((corner % side) - x, Math.floor(corner / side) - y)).toBeLessThan(1.5);
  }
});
