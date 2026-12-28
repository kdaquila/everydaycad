import { OrthographicCamera, PerspectiveCamera } from "three";
import { describe, expect, test } from "vite-plus/test";

import { solidForTest } from "@/model/solidForTest";

import { type Lens, pick } from "./pick";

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
