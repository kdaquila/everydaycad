import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DoubleSide,
  EquirectangularReflectionMapping,
  FloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  Vector3,
} from "three";
import { ExpressionNode, MeshPhysicalNodeMaterial } from "three/webgpu";

import { type Solid, threadStart } from "@/server/shapes";
import { place } from "@/view/Camera";
import type { Look } from "@/state/materials";
import { lightForWhite } from "@/view/lightBox";
import { axes, type Pose } from "@/view/orbit";
import { layersOf, linear } from "@/view/realMaterial";
import type { measure } from "@/view/RealLights";
import { loadThread, onThread, type ThreadPictures } from "@/view/threadPictures";
import { closeFaces, deepGrooves, type RoundThread, threadsOn } from "@/view/threadGrooves";

import { pictureOfRoom } from "./room";

/** All that a render needs to know. Nothing in it changes while it is being made. */
export interface Subject {
  parts: { solid: Solid; look: Look }[];
  /** How far the lamps are turned around the vertical axis, in degrees. */
  lightAngle: number;
  pose: Pose;
  isOrthographic: boolean;
  /** The ball around all parts, and how low they go. */
  around: NonNullable<ReturnType<typeof measure>>;
  width: number;
  height: number;
}

/**
 * The only place that says what a surface is like in a render. What a look gets later goes in here
 * too.
 */
function surfaceOf(
  look: Look,
  /** For what has one. Real grooves lean by themselves, so they have no `normal`. */
  thread?: Partial<ThreadPictures>,
) {
  const { color, metalness, opacity } = look;
  return new MeshPhysicalMaterial({
    color: linear(color),
    map: thread?.shade ?? null,
    clearcoatMap: thread?.shade ?? null,
    specularColorMap: thread?.shade ?? null,
    normalMap: thread?.normal ?? null,
    clearcoatNormalMap: thread?.normal ?? null,
    roughness: (thread ? onThread(look) : look).roughness,
    metalness,
    ...layersOf(look),
    side: DoubleSide,
    // Only see-through: rays go on straight, where `transmission` would bend them.
    ...(opacity < 1 && { transparent: true, opacity }),
  });
}

const shapeOf = ({ positions, normals, triangles }: Solid) =>
  new BufferGeometry()
    .setAttribute("position", new BufferAttribute(positions, 3))
    .setAttribute("normal", new BufferAttribute(normals, 3))
    // A copy, as the tracer sorts the triangles, and the 3D view goes by their order.
    .setIndex(new BufferAttribute(triangles.slice(), 1));

/**
 * What of a part has the flat pattern of a thread, and the rest of it. They share all but their triangles. The threads
 * on the faces that are `grooved` are in neither.
 */
function shapesOf(
  solid: Solid,
  grooved: ReadonlySet<string>,
): { smooth?: BufferGeometry; threaded?: BufferGeometry } {
  const shape = shapeOf(solid);
  const { turns, normals, positions, triangles } = solid;
  if (!turns) return { smooth: shape };
  const rows: Record<"smooth" | "threaded", number[]> = { smooth: [], threaded: [] };
  for (const face of solid.faces) {
    const from = threadStart(solid, face);
    const end = grooved.has(face.name) ? from : face.start + face.triangles;
    for (let at = face.start * 3; at < end * 3; at++)
      rows[at < from * 3 ? "smooth" : "threaded"].push(triangles[at]!);
  }
  const smooth = rows.smooth.length ? { smooth: shape.setIndex(rows.smooth) } : {};
  if (!rows.threaded.length) return smooth;
  const threaded = new BufferGeometry()
    .setAttribute("position", shape.getAttribute("position"))
    .setAttribute("normal", shape.getAttribute("normal"))
    .setAttribute("uv1", new BufferAttribute(turns, 2))
    .setAttribute(
      "tangent",
      new BufferAttribute(tangentsOf(positions, normals, turns, rows.threaded), 4),
    )
    .setIndex(rows.threaded);
  return { ...smooth, threaded };
}

/** Which way the turns go up at each point, along the surface. The tracer can't work that out itself. */
function tangentsOf(
  positions: Float32Array,
  normals: Float32Array,
  turns: Float32Array,
  triangles: number[],
) {
  const found = new Float32Array((positions.length / 3) * 4);
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
  for (let at = 0; at < triangles.length; at += 3) {
    const [i, j, k] = [triangles[at]!, triangles[at + 1]!, triangles[at + 2]!];
    a.fromArray(positions, i * 3);
    b.fromArray(positions, j * 3).sub(a);
    c.fromArray(positions, k * 3).sub(a);
    const [u1, v1] = [turns[j * 2]! - turns[i * 2]!, turns[j * 2 + 1]! - turns[i * 2 + 1]!];
    const [u2, v2] = [turns[k * 2]! - turns[i * 2]!, turns[k * 2 + 1]! - turns[i * 2 + 1]!];
    const size = u1 * v2 - u2 * v1;
    if (!size) continue;
    b.multiplyScalar(v2).addScaledVector(c, -v1).multiplyScalar(Math.sign(size));
    for (const corner of [i, j, k])
      for (let axis = 0; axis < 3; axis++) found[corner * 4 + axis]! += b.getComponent(axis);
  }
  for (const corner of new Set(triangles)) {
    a.fromArray(normals, corner * 3);
    b.fromArray(found, corner * 4);
    b.addScaledVector(a, -a.dot(b))
      .normalize()
      .toArray(found, corner * 4);
    found[corner * 4 + 3] = 1; // The picture only leans along the turns, so the other way is all the same.
  }
  return found;
}

/**
 * 1 for what the camera looks at itself, and 0 for light on its way. three.js has nodes for where a ray
 * hits, and back along it, but the tracer 0.0.31 loses the functions behind them with three.js 0.188.
 * So these are the names that it uses itself.
 */
function seenByCamera(camera: PerspectiveCamera | OrthographicCamera, pose: Pose) {
  const hit = "graphVertexData.position.xyz";
  const [toward, from] = [axes(pose).back, camera.position].map(
    ({ x, y, z }) => `vec3f(${[x, y, z].map((part) => part.toExponential()).join(", ")})`,
  );
  const toCamera = camera instanceof OrthographicCamera ? toward : `normalize(${from} - ${hit})`;
  return `step(distance(graphView, ${toCamera}), 1e-3)`;
}

/**
 * The ground. It has a scene of its own, as it is only there for its shadow, and that has to be known
 * behind the parts as well. Parts never mirror it: shiny metal shows little else, so its upright sides
 * would come out nearly black.
 */
function groundOf(given: number) {
  // A little more than just white, so that no grain shows where there is no shadow.
  const white = (1.05 * lightForWhite() * Math.PI) / given;
  const surface = new MeshPhysicalMaterial({ roughness: 1, metalness: 0, specularIntensity: 0 });
  surface.color.setRGB(white, white, white);
  return new Mesh(new PlaneGeometry(), surface);
}

/** What a part is like for the ground: it keeps light away and gives some back, but the camera doesn't see it. */
function unseen(look: Look, isSeen: string) {
  const surface = new MeshPhysicalNodeMaterial({
    color: linear(look.color),
    roughness: look.roughness,
    metalness: look.metalness,
    side: DoubleSide,
    // Shadows go by this, and what a ray sees goes by `opacityNode`.
    transparent: true,
    opacity: look.opacity,
  });
  const opacity = new ExpressionNode(
    `((1.0 - ${isSeen}) * ${look.opacity.toExponential()})`,
    "float",
  );
  return Object.assign(surface, { opacityNode: opacity });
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

/** The pictures of a thread, if a part has one. */
export const threadFor = async ({ parts }: Subject) =>
  parts.some(({ solid }) => solid.turns) ? await loadThread() : undefined;

/** A picture of what there is to see all round. */
function allRound(picture: Float32Array<ArrayBuffer>, width: number, height: number) {
  const room = new DataTexture(picture, width, height, RGBAFormat, FloatType);
  room.mapping = EquirectangularReflectionMapping;
  room.minFilter = room.magFilter = LinearFilter;
  room.wrapS = RepeatWrapping;
  room.needsUpdate = true;
  return room;
}

/**
 * Scenes of their own, as the 3D view changes its shaders and mixes colors in its own way: the parts
 * with nothing behind them, and the ground with their shadow. From below there is no ground, as it would
 * be in the way.
 */
export function makeScenes(subject: Subject, thread?: ThreadPictures) {
  const { parts, lightAngle, around, pose } = subject;
  const camera = cameraOf(subject);
  const { picture, width, height, onGround } = pictureOfRoom(axes(pose), lightAngle);
  const scene = new Scene();
  scene.environment = allRound(picture, width, height);

  const floor = around.floor - around.radius * 0.002;
  const isFromAbove = subject.isOrthographic
    ? axes(pose).back.z > -1e-6
    : camera.position.z > floor;
  const ground = isFromAbove ? new Scene() : undefined;
  if (ground) {
    // Its own one, as its tracer is gone before the other one is done.
    ground.environment = allRound(picture, width, height);
    const mesh = groundOf(onGround);
    mesh.position.set(around.center.x, around.center.y, floor);
    mesh.scale.setScalar(around.radius * 400);
    ground.add(mesh);
  }
  const isSeen = seenByCamera(camera, pose);

  // Threads that are the same share their grooves. The tracer sorts those as well, so they aren't the ones of the 3D view.
  const made = new Map<string, BufferGeometry>();
  const grooves = (one: RoundThread) => {
    const known = made.get(one.key) ?? deepGrooves(one);
    made.set(one.key, known);
    return known;
  };
  for (const { solid, look } of parts) {
    if (!solid.triangles.length) continue;
    const forGround = ground && unseen(look, isSeen);
    const add = (shape: BufferGeometry, surface: MeshPhysicalMaterial, moved?: Matrix4) => {
      const mesh = new Mesh(shape, surface);
      if (moved) mesh.applyMatrix4(moved);
      scene.add(mesh);
      if (!ground) return;
      const copy = new Mesh(shape, forGround);
      if (moved) copy.applyMatrix4(moved);
      ground.add(copy);
    };
    const grooved = closeFaces(solid, new Matrix4(), camera, subject.height);
    const { smooth, threaded } = shapesOf(solid, grooved);
    if (smooth) add(smooth, surfaceOf(look));
    if (threaded) add(threaded, surfaceOf(look, thread));
    const threads = threadsOn(solid, grooved);
    const surface = threads.length ? surfaceOf(look, { shade: thread?.shade }) : undefined;
    for (const each of threads) add(grooves(each), surface!, each.matrix);
  }
  return { scene, ground, camera };
}
