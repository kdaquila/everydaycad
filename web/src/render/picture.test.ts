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
import { filmic, GROUND_BRIGHTER } from "@/view/lightBox";
import { axes } from "@/view/orbit";
import { linear } from "@/view/realMaterial";

import { pictureOfRoom } from "./room";
import { makeScenes, type Subject } from "./scene";
import { sizeOf } from "./size";

const box = boxForTest("box", [0, 0, 0], [10, 10, 10]);
const subject = (change: Partial<Subject> = {}): Subject => ({
  parts: [{ solid: box, look: lookOf(null, "steel") }],
  lightAngle: 0,
  pose: { target: new Vector3(5, 5, 5), distance: 60, yaw: 0.5, pitch: 0.5 },
  isOrthographic: false,
  around: { center: new Vector3(5, 5, 5), radius: 9, floor: 0 },
  width: 200,
  height: 100,
  ...change,
});
type Made = Pick<ReturnType<typeof makeScenes>, "scene">;
const meshes = ({ scene }: Made) => scene.children.filter((child) => child instanceof Mesh);
const surface = (mesh?: Mesh) => {
  const material = mesh?.material;
  if (material instanceof MeshPhysicalMaterial || material instanceof MeshPhysicalNodeMaterial)
    return material;
  throw new Error("It has no surface.");
};
/** What is there for the shadow: the ground, and then the parts. */
const forShadow = ({ ground }: ReturnType<typeof makeScenes>) =>
  ground ? meshes({ scene: ground }) : [];

const room = pictureOfRoom(axes(subject().pose));
/** The light of the room from one way, as a part mirrors it. */
function roomToward(toward: Vector3, { picture, width, height } = room) {
  const row = Math.floor((Math.asin(toward.y) / Math.PI + 0.5) * height);
  const column = Math.floor((Math.atan2(toward.z, toward.x) / (2 * Math.PI) + 0.5) * width);
  return new Color().fromArray(picture, (row * width + (column % width)) * 4);
}

test("the ground is just white without a shadow, and a little shadow shows", () => {
  const [ground] = forShadow(makeScenes(subject()));
  const lit = surface(ground)
    .color.clone()
    .multiplyScalar(room.onGround / Math.PI);
  expect(filmic(lit).r * GROUND_BRIGHTER).toBeGreaterThanOrEqual(1);
  expect(filmic(lit.multiplyScalar(0.9)).r * GROUND_BRIGHTER).toBeLessThan(1);
});

test("no part mirrors the ground, and its own light box has no other light", () => {
  const made = makeScenes(subject());
  expect(meshes(made)).toHaveLength(1);
  expect(made.scene.background).toBeNull();
  expect(made.ground?.background).toBeNull();
});

test("for the shadow, the camera looks through the parts, and light doesn't", () => {
  // This can't be tried without a graphics chip, so here is only that it is set.
  for (const isOrthographic of [true, false]) {
    const [, part] = forShadow(makeScenes(subject({ isOrthographic })));
    if (!(part?.material instanceof MeshPhysicalNodeMaterial)) throw new Error("It is missing.");
    expect(part.material.opacityNode).toBeTruthy();
    expect(part.material).toMatchObject({ transparent: true, opacity: 1 });
  }
});

test("the ground isn't in the way of a look from below", () => {
  const pose = { target: new Vector3(5, 5, 5), distance: 60, yaw: 0.5, pitch: -0.8 };
  expect(makeScenes(subject({ pose })).ground).toBeUndefined();
  // Without perspective, a look from just a little below already sees under the parts.
  const level = { ...pose, pitch: 0 };
  const below = { ...pose, pitch: -0.05 };
  expect(makeScenes(subject({ pose: level, isOrthographic: true })).ground).toBeTruthy();
  expect(makeScenes(subject({ pose: below, isOrthographic: true })).ground).toBeUndefined();
});

test("clear parts are see-through, and light goes straight on in them", () => {
  const look = lookOf(null, "acrylic");
  const made = makeScenes(subject({ parts: [{ solid: box, look }] }));
  const clear = { transparent: true, opacity: look.opacity };
  expect(surface(meshes(made)[0])).toMatchObject({ ...clear, transmission: 0 });
  // They keep less light from the ground, too.
  expect(surface(forShadow(made)[1])).toMatchObject(clear);
  expect(surface(meshes(makeScenes(subject()))[0])).toMatchObject({
    transparent: false,
    opacity: 1,
  });
});

test("a part keeps its color, as the 3D view turns off how three.js converts colors", () => {
  const was = ColorManagement.enabled;
  ColorManagement.enabled = false;
  try {
    const parts = [{ solid: box, look: lookOf(null, "tinted acrylic") }];
    const made = makeScenes(subject({ parts }));
    for (const mesh of [meshes(made)[0], forShadow(made)[1]])
      expect(surface(mesh).color).toEqual(linear("#d9661f"));
  } finally {
    ColorManagement.enabled = was;
  }
});

test("the tracer gets its own copy of the triangles, which it sorts", () => {
  const [mesh] = meshes(makeScenes(subject()));
  const index = mesh!.geometry.index!;
  expect(index.array).toEqual(box.triangles);
  expect(index.array).not.toBe(box.triangles);
});

test.each([true, false])(
  "the middle of the picture is what the view turns around (orthographic: %s)",
  (isOrthographic) => {
    const made = makeScenes(subject({ isOrthographic }));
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

test("a coat and a sheen are in a render, and only where a look has them", () => {
  const plain = lookOf(null, "plain");
  const coat = { amount: 0.8, roughness: 0.2 };
  const sheen = { amount: 0.6, roughness: 0.4 };
  const parts = [plain, { ...plain, coat, sheen }].map((look) => ({ solid: box, look }));
  const [without, layered] = meshes(makeScenes(subject({ parts }))).map(surface);
  expect(without).toMatchObject({ clearcoat: 0, sheen: 0 });
  expect(layered).toMatchObject({ clearcoat: 0.8, clearcoatRoughness: 0.2 });
  expect(layered).toMatchObject({ sheen: 0.6, sheenRoughness: 0.4 });
  expect(layered?.sheenColor).toEqual(linear("#d4dde6"));
});

test.each([false, true])("a thread leans along its turns (left-handed: %s)", (isLeft) => {
  const solid = rodForTest("rod", "screw", isLeft);
  const pictures = { normal: new Texture(), shade: new Texture() };
  const parts = [{ solid, look: lookOf(null, "polished steel") }];
  const [smooth, threaded] = meshes(makeScenes(subject({ parts }), pictures));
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
  const made = makeScenes(subject({ parts, pose }), pictures);
  const [smooth, grooves] = meshes(made);
  // They make a shadow as well.
  expect(forShadow(made)).toHaveLength(3);
  expect(forShadow(made)[2]!.matrix).toEqual(grooves!.matrix);
  expect(surface(grooves)).toMatchObject({ map: pictures.shade, normalMap: null });
  // They take the place of the threaded side, which is two triangles for each of its 24 pieces.
  expect(smooth!.geometry.index!.count).toBe(solid.triangles.length - 24 * 6);
  grooves!.geometry.applyMatrix4(grooves!.matrix).computeBoundingBox();
  const { min, max } = grooves!.geometry.boundingBox!;
  expect([min.z, max.z]).toEqual([expect.closeTo(10), expect.closeTo(20)]);
});

test("turned light moves the lamps, and what is behind the camera stays dark", () => {
  const view = axes(subject().pose);
  const turned = pictureOfRoom(view, 90);
  const brightest = ({ picture, width }: typeof room) => {
    const at = picture.findIndex((light) => light > 15) / 4;
    return [Math.floor(at / width), at % width];
  };
  expect(brightest(room)).not.toEqual(brightest(turned));
  for (const each of [room, turned]) expect(roomToward(view.back, each).r).toBe(0);
});
