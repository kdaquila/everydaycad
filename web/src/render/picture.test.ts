// @vitest-environment node

import {
  Color,
  ColorManagement,
  Mesh,
  MeshPhysicalMaterial,
  Raycaster,
  Texture,
  Vector2,
  Vector3,
} from "three";
import { MeshPhysicalNodeMaterial } from "three/webgpu";
import { expect, test } from "vite-plus/test";

import { boxForTest } from "@/section/solidsForTest";
import { lookOf } from "@/state/materials";
import { rodForTest } from "@/thread/rodForTest";
import type { Light } from "@/view/looks";
import { linear, sunOf } from "@/view/realMaterial";

import { clearFor, lightFor, pictureOfRoom, toneMapped } from "./room";
import { makeScene, type Subject } from "./scene";
import { sizeOf } from "./size";
import { nextPicture } from "./steps";

const box = boxForTest("box", [0, 0, 0], [10, 10, 10]);
const subject = (change: Partial<Subject> = {}): Subject => ({
  parts: [{ solid: box, look: lookOf(null, "steel") }],
  light: "studio",
  lightAngle: 0,
  pose: { target: new Vector3(5, 5, 5), distance: 60, yaw: 0.5, pitch: 0.5 },
  isOrthographic: false,
  around: { center: new Vector3(5, 5, 5), radius: 9, floor: 0 },
  background: "#3b4045",
  width: 200,
  height: 100,
  ...change,
});
const meshes = ({ scene }: ReturnType<typeof makeScene>) =>
  scene.children.filter((child) => child instanceof Mesh);
const surface = (mesh?: Mesh) => {
  if (!(mesh?.material instanceof MeshPhysicalMaterial)) throw new Error("It has no surface.");
  return mesh.material;
};
const groundOf = (made: ReturnType<typeof makeScene>) => {
  for (const mesh of meshes(made))
    if (mesh.material instanceof MeshPhysicalNodeMaterial) return mesh.material;
  throw new Error("There is no ground.");
};
/** How many of 255 steps of a screen two colors are apart. */
const apart = (one: Color, two: Color) =>
  255 *
  Math.max(
    ...["r", "g", "b"].map((part) => {
      const [a, b] = [one, two].map((color) => color.clone().convertLinearToSRGB());
      return Math.abs(Reflect.get(a!, part) - Reflect.get(b!, part));
    }),
  );

test.each<[Light, number]>([
  ["studio", 0],
  ["workshop", 0],
  ["outdoors", 0],
  ["outdoors", 110],
])("the sun of %s, turned by %i°, is where it is in the 3D view, and as strong", (light, angle) => {
  const { picture, width, height } = pictureOfRoom(light, angle);
  const { toward, color, intensity } = sunOf(light, angle);
  // The brightest pixel lies in it.
  let brightest = 0;
  for (let at = 0; at < picture.length; at += 4)
    if (picture[at]! > picture[brightest]!) brightest = at;
  const pixel = brightest / 4;
  const up = ((Math.floor(pixel / width) + 0.5) / height - 0.5) * Math.PI;
  const round = (((pixel % width) + 0.5) / width - 0.5) * 2 * Math.PI;
  const way = new Vector3(
    Math.cos(round) * Math.cos(up),
    Math.sin(up),
    Math.sin(round) * Math.cos(up),
  );
  expect((way.angleTo(toward) * 180) / Math.PI).toBeLessThan(1.6);

  // All that comes from there is as much as from the lamp, but for the little of the room behind.
  let red = 0;
  for (let at = 0; at < picture.length; at += 4) {
    if (picture[at]! < picture[brightest]! / 2) continue;
    const tall = ((Math.floor(at / 4 / width) + 0.5) / height - 0.5) * Math.PI;
    red += picture[at]! * Math.cos(tall) * (Math.PI / height) * ((2 * Math.PI) / width);
  }
  expect(red / (color.r * intensity)).toBeCloseTo(1, 1);
});

test("a color comes out of the picture as it went in", () => {
  for (const color of ["#3b4045", "#ffffff", "#101418", "#c83c32"]) {
    // White is more than this way of drawing light can reach.
    const wanted = linear(color).multiplyScalar(0.7);
    expect(apart(toneMapped(lightFor(wanted)), wanted)).toBeLessThan(1);
  }
});

test.each<Light>(["studio", "workshop", "outdoors"])(
  "in %s, the empty ground can't be told from the background",
  (light) => {
    const made = makeScene(subject({ light }));
    const { color } = groundOf(made);
    const lit = color
      .clone()
      .multiply(pictureOfRoom(light).onGround)
      .multiplyScalar(1 / Math.PI);
    expect(apart(toneMapped(lit), linear("#3b4045"))).toBeLessThan(1);
  },
);

const screen = (light: Color) => toneMapped(light).convertLinearToSRGB();

/** The light of the room from one way, as a part mirrors it. */
function roomToward(light: Light, toward: Vector3, angle = 0) {
  const { picture, width, height } = pictureOfRoom(light, angle);
  const row = Math.floor((Math.asin(toward.y) / Math.PI + 0.5) * height);
  const column = Math.floor((Math.atan2(toward.z, toward.x) / (2 * Math.PI) + 0.5) * width);
  return new Color().fromArray(picture, (row * width + (column % width)) * 4);
}

test.each<Light>(["studio", "workshop", "outdoors"])(
  "in %s, an upright side of brass mirrors the room below and not the dark ground",
  (light) => {
    // Only what the camera looks at itself can be the ground. This can't be tried without a graphics
    // chip, so here is only that it is set.
    for (const isOrthographic of [true, false]) {
      const ground = groundOf(makeScene(subject({ light, isOrthographic })));
      expect(ground.opacityNode).toBeTruthy();
      expect(ground.transparent).toBe(true);
      expect(ground.opacity).toBeGreaterThan(0); // It would be left out, with its shadow.
      expect(ground.opacity).toBeLessThan(0.01);
    }

    const { color } = lookOf(null, "brass");
    for (const down of [0.2, 0.5, 0.8])
      for (let turn = 0; turn < 6; turn++) {
        const toward = new Vector3(Math.cos(turn), Math.sin(turn), -down).normalize();
        const seen = screen(roomToward(light, toward).multiply(linear(color)));
        expect(255 * seen.r).toBeGreaterThan(100);
      }
  },
);

test("the ground isn't in the way of a look from below", () => {
  expect(meshes(makeScene(subject()))).toHaveLength(2);
  const pose = { target: new Vector3(5, 5, 5), distance: 60, yaw: 0.5, pitch: -0.8 };
  expect(meshes(makeScene(subject({ pose })))).toHaveLength(1);
  // Without perspective, a look from just a little below already sees under the parts.
  const level = { ...pose, pitch: 0 };
  const below = { ...pose, pitch: -0.05 };
  expect(meshes(makeScene(subject({ pose: level, isOrthographic: true })))).toHaveLength(2);
  expect(meshes(makeScene(subject({ pose: below, isOrthographic: true })))).toHaveLength(1);
});

test("clear parts are see-through, and light goes straight on in them", () => {
  const look = { ...lookOf(null, "acrylic"), opacity: 0.3 };
  const clear = surface(meshes(makeScene(subject({ parts: [{ solid: box, look }] })))[0]);
  expect(clear).toMatchObject({ transparent: true, transmission: 0 });
  // In light, a bright surface covers much more than on the screen.
  expect(clear.opacity).toBeGreaterThan(0.03);
  expect(clear.opacity).toBeLessThan(0.2);
  expect(surface(meshes(makeScene(subject()))[0])).toMatchObject({
    transparent: false,
    opacity: 1,
  });
});

test("a clear part keeps its color, as the 3D view turns off how three.js converts colors", () => {
  const was = ColorManagement.enabled;
  ColorManagement.enabled = false;
  try {
    const parts = [{ solid: box, look: lookOf(null, "tinted acrylic") }];
    const { r, g, b } = surface(meshes(makeScene(subject({ parts })))[0]).color;
    // Orange. Red has hardly any green in it.
    expect(g / r).toBeGreaterThan(0.2);
    expect(b).toBeLessThan(g);
  } finally {
    ColorManagement.enabled = was;
  }
});

test("a clear surface comes out as when the colors are mixed on the screen", () => {
  const behind = new Color(0.05, 0.05, 0.05);
  const surfaces: [number, number, number][] = [
    [0.02, 0.02, 0.02],
    [0.6, 0.6, 0.6],
    [0.7, 0.13, 0.02],
  ];
  for (const each of surfaces) {
    const clear = new Color(...each);
    // Through its back and its front.
    const { opacity, light } = clearFor(0.25, clear, behind);
    const wanted = screen(behind).lerp(screen(clear), 0.25).lerp(screen(clear), 0.25);
    const seen = screen(behind.clone().lerp(light, opacity).lerp(light, opacity));
    for (const part of ["r", "g", "b"] as const) expect(seen[part]).toBeCloseTo(wanted[part], 2);
  }
  const gray = new Color(0.1, 0.1, 0.1);
  expect(clearFor(0.25, gray, gray)).toEqual({ opacity: 0.25, light: gray });
});

test("the tracer gets its own copy of the triangles, which it sorts", () => {
  const [mesh] = meshes(makeScene(subject()));
  const index = mesh!.geometry.index!;
  expect(index.array).toEqual(box.triangles);
  expect(index.array).not.toBe(box.triangles);
});

test.each([true, false])(
  "the middle of the picture is what the view turns around (orthographic: %s)",
  (isOrthographic) => {
    const made = makeScene(subject({ isOrthographic }));
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(0, 0), made.camera);
    expect(ray.ray.distanceToPoint(new Vector3(5, 5, 5))).toBeLessThan(1e-6);
    expect(ray.intersectObjects(meshes(made))[0]?.object).toBe(meshes(made)[0]);
  },
);

test.each([16 / 9, 1, 9 / 16, 1200 / 800])(
  "the picture of a camera, %s as wide as high, has as many pixels as the view",
  (frame) => {
    const { width, height } = sizeOf({ width: 1200, height: 800 }, frame);
    expect(width / height).toBeCloseTo(frame, 2);
    expect(Math.abs((width * height) / (1200 * 800) - 1)).toBeLessThan(0.002);
  },
);

test("without the edge of a camera it has the size of the view, and no side is too long", () => {
  expect(sizeOf({ width: 1201, height: 799 })).toEqual({ width: 1201, height: 799 });
  expect(sizeOf({ width: 3840, height: 2160 }, 10)).toEqual({ width: 8192, height: 819 });
  expect(sizeOf({ width: 3840, height: 2160 }, 1 / 10)).toEqual({ width: 819, height: 8192 });
});

function allPictures(wanted: number) {
  const pictures: number[] = [];
  let have = 0;
  while (have < wanted) {
    have = nextPicture(have, wanted, true);
    pictures.push(have);
  }
  return pictures;
}

test("with Denoise there is a picture early, then after four times as many samples", () => {
  expect(allPictures(3)).toEqual([3]);
  expect(allPictures(16)).toEqual([16]);
  expect(allPictures(64)).toEqual([8, 64]);
  expect(allPictures(256)).toEqual([8, 32, 256]);
  expect(allPictures(1024)).toEqual([8, 32, 128, 1024]);
  expect(nextPicture(0, 1024, false)).toBe(1024);
});

test("a coat and a sheen are in a render, and only where a look has them", () => {
  const plain = lookOf(null, "plain");
  const coat = { amount: 0.8, roughness: 0.2 };
  const sheen = { amount: 0.6, roughness: 0.4 };
  const parts = [plain, { ...plain, coat, sheen }].map((look) => ({ solid: box, look }));
  const [without, layered] = meshes(makeScene(subject({ parts })))
    .slice(0, 2)
    .map(surface);
  expect(without).toMatchObject({ clearcoat: 0, sheen: 0 });
  expect(layered).toMatchObject({ clearcoat: 0.8, clearcoatRoughness: 0.2 });
  expect(layered).toMatchObject({ sheen: 0.6, sheenRoughness: 0.4 });
  expect(layered?.sheenColor).toEqual(linear("#d4dde6"));
});

test.each([false, true])("a thread leans along its turns (left-handed: %s)", (isLeft) => {
  const solid = rodForTest("rod", "screw", isLeft);
  const pictures = { normal: new Texture(), shade: new Texture() };
  const parts = [{ solid, look: lookOf(null, "polished steel") }];
  const [smooth, threaded] = meshes(makeScene(subject({ parts }), pictures));
  expect(surface(smooth)).toMatchObject({ map: null, normalMap: null });
  expect(surface(threaded).normalMap).toBe(pictures.normal);
  expect(surface(threaded)).toMatchObject({
    map: pictures.shade,
    clearcoatMap: pictures.shade,
    specularColorMap: pictures.shade,
  });
  // A thread that mirrors the room looks like wire.
  expect(surface(smooth).roughness).toBeLessThan(0.3);
  expect(surface(threaded).roughness).toBe(0.3);
  const { index } = threaded!.geometry;
  expect(smooth!.geometry.index!.count + index!.count).toBe(solid.triangles.length);
  const [tangents, normals] = ["tangent", "normal"].map((name) =>
    threaded!.geometry.getAttribute(name),
  );
  for (let at = 0; at < index!.count; at++) {
    const corner = index!.getX(at);
    const [along, out] = [new Vector3(), new Vector3().fromBufferAttribute(normals, corner)];
    along.set(tangents!.getX(corner), tangents!.getY(corner), tangents!.getZ(corner));
    expect(along.length()).toBeCloseTo(1);
    expect(along.dot(out)).toBeCloseTo(0);
    // Up the rod, and a little against the way it winds.
    expect(along.z).toBeGreaterThan(0.99);
    const around = new Vector3(0, 0, 1).cross(out).dot(along);
    expect(Math.sign(around)).toBe(isLeft ? 1 : -1);
  }
});

test("close up, a thread has real grooves in a render", () => {
  const solid = rodForTest("rod", "screw");
  const pictures = { normal: new Texture(), shade: new Texture() };
  const pose = { target: new Vector3(0, 0, 15), distance: 20, yaw: 0.5, pitch: 0.2 };
  const parts = [{ solid, look: lookOf(null, "steel") }];
  const [smooth, grooves, ...others] = meshes(makeScene(subject({ parts, pose }), pictures));
  expect(others).toHaveLength(1); // The ground.
  expect(surface(grooves)).toMatchObject({ map: pictures.shade, normalMap: null });
  // They take the place of the threaded side, which is two triangles for each of its 24 pieces.
  expect(smooth!.geometry.index!.count).toBe(solid.triangles.length - 24 * 6);
  grooves!.geometry.applyMatrix4(grooves!.matrix).computeBoundingBox();
  const { min, max } = grooves!.geometry.boundingBox!;
  expect([min.z, max.z]).toEqual([expect.closeTo(10), expect.closeTo(20)]);
});

test("turned light is the same room, seen from another side", () => {
  const way = new Vector3(0.8, 0.3, 0.5).normalize();
  const turned = way.clone().applyAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
  const glowing = [way, turned].map((each) => roomToward("workshop", each).getHex());
  expect(glowing[0]).not.toBe(glowing[1]);
  expect(roomToward("workshop", turned, 90).getHex()).toBe(glowing[0]);
});
