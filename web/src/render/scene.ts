import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  EquirectangularReflectionMapping,
  FloatType,
  LinearFilter,
  Mesh,
  MeshPhysicalMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  type Texture as Picture,
  Vector2,
  Vector3,
} from "three";

import { type Solid, threadStart } from "@/server/shapes";
import { place } from "@/view/Camera";
import type { Look } from "@/state/materials";
import type { Light } from "@/view/looks";
import { axes, type Pose } from "@/view/orbit";
import { layersOf, linear } from "@/view/realMaterial";
import type { measure } from "@/view/RealLights";
import { loadSurface, loadThread, type Maps } from "@/view/textures";

import { lightFor, opacityFor, pictureOfRoom } from "./room";

/** All that a render needs to know. Nothing in it changes while it is being made. */
export interface Subject {
  parts: { solid: Solid; look: Look }[];
  light: Light;
  pose: Pose;
  isOrthographic: boolean;
  /** The ball around all parts, and how low they go. */
  around: NonNullable<ReturnType<typeof measure>>;
  /** The color behind the parts, as written for a screen. */
  background: string;
  width: number;
  height: number;
}

/**
 * The only place that says what a surface is like in a render. What a look gets later goes in here
 * too.
 */
function surfaceOf(
  look: Look,
  maps?: Maps,
  /** Which way a thread seems to lean, for what has one. */
  thread?: Picture,
) {
  const { color, roughness, metalness, opacity } = look;
  return new MeshPhysicalMaterial({
    color: linear(color),
    ...maps,
    ...(thread && {
      normalMap: thread,
      normalScale: new Vector2(1, 1),
      clearcoatNormalMap: thread,
    }),
    roughness,
    metalness,
    ...layersOf(look),
    side: DoubleSide,
    // Only see-through: rays go on straight, where `transmission` would bend them.
    ...(opacity < 1 && { transparent: true, opacity }),
  });
}

const shapeOf = ({ positions, normals, uvs, triangles }: Solid) =>
  new BufferGeometry()
    .setAttribute("position", new BufferAttribute(positions, 3))
    .setAttribute("normal", new BufferAttribute(normals, 3))
    .setAttribute("uv", new BufferAttribute(uvs, 2))
    .setAttribute("tangent", new BufferAttribute(tangentsOf(positions, normals, uvs, triangles), 4))
    // A copy, as the tracer sorts the triangles, and the 3D view goes by their order.
    .setIndex(new BufferAttribute(triangles.slice(), 1));

/** What of a part is threaded, and the rest of it. They share all but their triangles. */
function shapesOf(solid: Solid): { smooth?: BufferGeometry; threaded?: BufferGeometry } {
  const shape = shapeOf(solid);
  const { turns, normals, positions, triangles } = solid;
  if (!turns) return { smooth: shape };
  const rows: Record<"smooth" | "threaded", number[]> = { smooth: [], threaded: [] };
  for (const face of solid.faces) {
    const from = threadStart(solid, face);
    for (let at = face.start * 3; at < (face.start + face.triangles) * 3; at++)
      rows[at < from * 3 ? "smooth" : "threaded"].push(triangles[at]!);
  }
  const threaded = new BufferGeometry()
    .setAttribute("position", shape.getAttribute("position"))
    .setAttribute("normal", shape.getAttribute("normal"))
    .setAttribute("uv", shape.getAttribute("uv"))
    .setAttribute("uv1", new BufferAttribute(turns, 2))
    .setAttribute(
      "tangent",
      new BufferAttribute(tangentsOf(positions, normals, turns, rows.threaded), 4),
    )
    .setIndex(rows.threaded);
  return { ...(rows.smooth.length && { smooth: shape.setIndex(rows.smooth) }), threaded };
}

/** Which way a picture goes right at each point, along the surface. The tracer can't work that out itself. */
function tangentsOf(
  positions: Float32Array,
  normals: Float32Array,
  places: Float32Array,
  triangles: ArrayLike<number>,
) {
  const found = new Float32Array((positions.length / 3) * 4);
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
  for (let at = 0; at < triangles.length; at += 3) {
    const [i, j, k] = [triangles[at]!, triangles[at + 1]!, triangles[at + 2]!];
    a.fromArray(positions, i * 3);
    b.fromArray(positions, j * 3).sub(a);
    c.fromArray(positions, k * 3).sub(a);
    const [u1, v1] = [places[j * 2]! - places[i * 2]!, places[j * 2 + 1]! - places[i * 2 + 1]!];
    const [u2, v2] = [places[k * 2]! - places[i * 2]!, places[k * 2 + 1]! - places[i * 2 + 1]!];
    const size = u1 * v2 - u2 * v1;
    if (!size) continue;
    b.multiplyScalar(v2).addScaledVector(c, -v1).multiplyScalar(Math.sign(size));
    for (const corner of [i, j, k])
      for (let axis = 0; axis < 3; axis++) found[corner * 4 + axis]! += b.getComponent(axis);
  }
  for (const corner of new Set(Array.from(triangles))) {
    a.fromArray(normals, corner * 3);
    b.fromArray(found, corner * 4);
    b.addScaledVector(a, -a.dot(b))
      .normalize()
      .toArray(found, corner * 4);
    found[corner * 4 + 3] = -1; // Down in the picture is down on the part, seen from outside.
  }
  return found;
}

function cameraOf({ pose, isOrthographic, around, width, height }: Subject) {
  const camera = isOrthographic ? new OrthographicCamera() : new PerspectiveCamera();
  place(camera, pose, width / height);
  if (camera instanceof OrthographicCamera) {
    // The 3D view stays very far away, where rays would get inexact. Just outside is enough.
    const away = pose.target.distanceTo(around.center) + around.radius * 2;
    camera.position.copy(pose.target).addScaledVector(axes(pose).back, away);
    camera.far = away * 2;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
  return camera;
}

/** Those of all parts, loaded. The 3D view has most of them already. */
export async function texturesFor({ parts }: Subject) {
  const names = new Set(parts.flatMap(({ look }) => look.surface ?? []));
  const loaded = await Promise.all(
    [...names].map(async (name) => [name, await loadSurface(name)] as const),
  );
  return new Map(loaded);
}

/** The picture of a thread, if a part has one. */
export const threadFor = async ({ parts }: Subject) =>
  parts.some(({ solid }) => solid.turns) ? (await loadThread())?.normal : undefined;

/** A scene of its own, as the 3D view changes its shaders and mixes colors in its own way. */
export function makeScene(
  subject: Subject,
  textures: Awaited<ReturnType<typeof texturesFor>> = new Map(),
  thread?: Picture,
) {
  const { parts, light, around, background } = subject;
  const scene = new Scene();
  const camera = cameraOf(subject);
  const { picture, width, height, onGround } = pictureOfRoom(light);
  const room = new DataTexture(picture, width, height, RGBAFormat, FloatType);
  room.mapping = EquirectangularReflectionMapping;
  room.minFilter = room.magFilter = LinearFilter;
  room.wrapS = RepeatWrapping;
  room.needsUpdate = true;
  scene.environment = room;

  const behind = lightFor(linear(background));
  scene.background = behind;

  for (const { solid, look } of parts) {
    if (!solid.triangles.length) continue;
    const lit = linear(look.color)
      .multiply(onGround)
      .multiplyScalar(1 / Math.PI);
    const opacity = look.opacity < 1 ? opacityFor(look.opacity, lit, behind) : 1;
    const { smooth, threaded } = shapesOf(solid);
    const seen = { ...look, opacity };
    const maps = look.surface && textures.get(look.surface);
    if (smooth) scene.add(new Mesh(smooth, surfaceOf(seen, maps || undefined)));
    if (threaded) scene.add(new Mesh(threaded, surfaceOf(seen, maps || undefined, thread)));
  }

  // The tracer can't draw only a shadow. So the ground is real, in the color that comes out as the
  // background, and only its shadows can be seen. From below it would be in the way.
  const floor = around.floor - around.radius * 0.002;
  const isFromAbove = subject.isOrthographic
    ? axes(subject.pose).back.z > -1e-6
    : camera.position.z > floor;
  if (isFromAbove) {
    const { r, g, b } = behind.clone().multiplyScalar(Math.PI);
    const ground = new Mesh(
      new PlaneGeometry(),
      new MeshPhysicalMaterial({
        color: new Color(r / onGround.r, g / onGround.g, b / onGround.b),
        roughness: 1,
        metalness: 0,
        specularIntensity: 0,
      }),
    );
    ground.position.set(around.center.x, around.center.y, floor);
    ground.scale.setScalar(around.radius * 400);
    scene.add(ground);
  }
  return { scene, camera };
}
