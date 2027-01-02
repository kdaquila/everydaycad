import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  EquirectangularReflectionMapping,
  FloatType,
  LinearFilter,
  LinearSRGBColorSpace,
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
import { lightForWhite, WHITE_POINT } from "@/view/lightBox";
import { isBox, type Light } from "@/view/looks";
import { axes, type Pose } from "@/view/orbit";
import { layersOf, linear } from "@/view/realMaterial";
import type { measure } from "@/view/RealLights";
import { loadThread, onThread, type ThreadPictures } from "@/view/threadPictures";
import { closeFaces, deepGrooves, type RoundThread, threadsOn } from "@/view/threadGrooves";

import { clearFor, lightFor, pictureOfLightBox, pictureOfRoom } from "./room";

/** All that a render needs to know. Nothing in it changes while it is being made. */
export interface Subject {
  parts: { solid: Solid; look: Look }[];
  light: Light;
  /** How far that is turned around the vertical axis, in degrees. */
  lightAngle: number;
  pose: Pose;
  isOrthographic: boolean;
  /** The ball around all parts, and how low they go. */
  around: NonNullable<ReturnType<typeof measure>>;
  /** The color behind the parts, as written for a screen. */
  background: string;
  /** Without it, the parts float in the light box. */
  hasSheet?: boolean;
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
 * The ground, which only the camera sees, also through clear parts. A part would mirror it, and shiny
 * metal shows little else, so its upright sides would come out nearly black. They mirror the room
 * instead, as in the 3D view. Light passes through it from below, for the same reason.
 */
function groundOf(
  color: Color,
  camera: PerspectiveCamera | OrthographicCamera,
  pose: Pose,
  shape: BufferGeometry = new PlaneGeometry(),
) {
  const surface = new MeshPhysicalNodeMaterial({
    color,
    roughness: 1,
    metalness: 0,
    specularIntensity: 0,
    // Light goes by this, so for that it is hardly there. With 0 the tracer would leave it out.
    // What a ray sees goes by `opacityNode`.
    transparent: true,
    opacity: 1e-3,
  });
  // Where a ray hits, and back along it. three.js has nodes for that, but the tracer 0.0.31 loses the
  // functions behind them with three.js 0.188. So these are the names that it uses itself.
  const hit = "graphVertexData.position.xyz";
  const [toward, from] = [axes(pose).back, camera.position].map(
    ({ x, y, z }) => `vec3f(${[x, y, z].map((part) => part.toExponential()).join(", ")})`,
  );
  const toCamera = camera instanceof OrthographicCamera ? toward : `normalize(${from} - ${hit})`;
  const isSeen = `select(0.0, 1.0, distance(graphView, ${toCamera}) < 1e-3)`;
  Object.assign(surface, { opacityNode: new ExpressionNode(isSeen, "float") });
  return new Mesh(shape, surface);
}

/** How much light the sheet gives back. */
const SHEET = 0.8;

/**
 * The white sheet of the light box. It lies under the parts and curves up behind them. Sizes are in
 * radii of the ball around the parts, x is away from the camera, and y is to its left.
 */
function sheetShape() {
  const [STEPS, BEND, CURVE, FAR] = [32, 3, 4, 200];
  const rows = [
    [-FAR, 0, 0],
    ...Array.from({ length: STEPS + 1 }, (_, step) => {
      const turned = (step / STEPS) * (Math.PI / 2);
      return [BEND + CURVE * Math.sin(turned), CURVE * (1 - Math.cos(turned)), turned];
    }),
    [BEND + CURVE, FAR, Math.PI / 2],
  ];
  const [positions, normals, triangles]: number[][] = [[], [], []];
  rows.forEach(([away, up, turned], row) => {
    for (const side of [-FAR, FAR]) {
      positions!.push(away!, side, up!);
      normals!.push(-Math.sin(turned!), 0, Math.cos(turned!));
    }
    const at = row * 2;
    if (row) triangles!.push(at - 2, at, at - 1, at - 1, at, at + 1);
  });
  return new BufferGeometry()
    .setAttribute("position", new BufferAttribute(new Float32Array(positions!), 3))
    .setAttribute("normal", new BufferAttribute(new Float32Array(normals!), 3))
    .setIndex(triangles!);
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

/** The look that a clear part needs in a render, to come out as in the 3D view. */
function seenThrough(look: Look, onGround: Color, behind: Color): Look {
  const given = onGround.clone().multiplyScalar(1 / Math.PI);
  const { opacity, light } = clearFor(look.opacity, linear(look.color).multiply(given), behind);
  const color = new Color(
    Math.min(light.r / given.r, 1),
    Math.min(light.g / given.g, 1),
    Math.min(light.b / given.b, 1),
  );
  // As `linear` reads it.
  const hex = color.convertLinearToSRGB().getHexString(LinearSRGBColorSpace);
  return { ...look, opacity, color: `#${hex}` };
}

/** A picture of what there is to see all round. */
function allRound(picture: Float32Array<ArrayBuffer>, width: number, height: number) {
  const room = new DataTexture(picture, width, height, RGBAFormat, FloatType);
  room.mapping = EquirectangularReflectionMapping;
  room.minFilter = room.magFilter = LinearFilter;
  room.wrapS = RepeatWrapping;
  room.needsUpdate = true;
  return room;
}

/** A scene of its own, as the 3D view changes its shaders and mixes colors in its own way. */
export function makeScene(subject: Subject, thread?: ThreadPictures) {
  const { parts, light, lightAngle, around, background } = subject;
  const scene = new Scene();
  const camera = cameraOf(subject);
  const behind = lightFor(linear(background));
  let onGround: Color | undefined;
  let sheetWhite = SHEET;
  if (isBox(light)) {
    const box = pictureOfLightBox(axes(subject.pose), lightAngle);
    const { all, walls, width, height } = box;
    // A little more than needed, so that no grain shows in the white.
    if (light === "whiteLightBox")
      sheetWhite = (1.05 * lightForWhite(WHITE_POINT[light]) * Math.PI) / box.onGround;
    scene.environment = allRound(all, width, height);
    scene.background = allRound(walls, width, height);
  } else {
    const room = pictureOfRoom(light, lightAngle);
    onGround = room.onGround;
    scene.environment = allRound(room.picture, room.width, room.height);
    scene.background = behind;
  }

  // Threads that are the same share their grooves. The tracer sorts those as well, so they aren't the ones of the 3D view.
  const made = new Map<string, BufferGeometry>();
  const grooves = (one: RoundThread) => {
    const known = made.get(one.key) ?? deepGrooves(one);
    made.set(one.key, known);
    return known;
  };
  for (const { solid, look } of parts) {
    if (!solid.triangles.length) continue;
    const grooved = closeFaces(solid, new Matrix4(), camera, subject.height);
    const { smooth, threaded } = shapesOf(solid, grooved);
    const seen = look.opacity < 1 && onGround ? seenThrough(look, onGround, behind) : look;
    if (smooth) scene.add(new Mesh(smooth, surfaceOf(seen)));
    if (threaded) scene.add(new Mesh(threaded, surfaceOf(seen, thread)));
    const threads = threadsOn(solid, grooved);
    const surface = threads.length ? surfaceOf(seen, { shade: thread?.shade }) : undefined;
    for (const each of threads) {
      const mesh = new Mesh(grooves(each), surface);
      mesh.applyMatrix4(each.matrix);
      scene.add(mesh);
    }
  }

  // The tracer can't draw only a shadow. So the ground is real, in the color that comes out as the
  // background, and only its shadows can be seen. From below it would be in the way.
  const floor = around.floor - around.radius * 0.002;
  const isFromAbove = subject.isOrthographic
    ? axes(subject.pose).back.z > -1e-6
    : camera.position.z > floor;
  if (isFromAbove && !onGround && subject.hasSheet !== false) {
    const sheet = groundOf(
      new Color(sheetWhite, sheetWhite, sheetWhite),
      camera,
      subject.pose,
      sheetShape(),
    );
    sheet.position.set(around.center.x, around.center.y, floor);
    const { right } = axes(subject.pose);
    sheet.rotation.z = Math.atan2(right.x, -right.y);
    sheet.scale.setScalar(around.radius);
    scene.add(sheet);
  } else if (isFromAbove && onGround) {
    const { r, g, b } = behind.clone().multiplyScalar(Math.PI);
    const color = new Color(r / onGround.r, g / onGround.g, b / onGround.b);
    const ground = groundOf(color, camera, subject.pose);
    ground.position.set(around.center.x, around.center.y, floor);
    ground.scale.setScalar(around.radius * 400);
    scene.add(ground);
  }
  return { scene, camera };
}
