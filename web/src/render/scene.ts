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
} from "three";

import type { Solid } from "@/server/shapes";
import { place } from "@/view/Camera";
import type { Look } from "@/state/materials";
import type { Light } from "@/view/looks";
import { axes, type Pose } from "@/view/orbit";
import { layersOf, linear } from "@/view/realMaterial";
import type { measure } from "@/view/RealLights";
import { loadTexture } from "@/view/textures";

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
function surfaceOf(look: Look, texture?: Picture) {
  const { color, roughness, metalness, opacity } = look;
  return new MeshPhysicalMaterial({
    color: linear(color),
    map: texture ?? null,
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
    // A copy, as the tracer sorts the triangles, and the 3D view goes by their order.
    .setIndex(new BufferAttribute(triangles.slice(), 1));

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

/** A scene of its own, as the 3D view changes its shaders and mixes colors in its own way. */
/** Those of all parts, loaded. The 3D view has most of them already. */
export async function texturesFor({ parts }: Subject) {
  const names = new Set(parts.flatMap(({ look }) => look.texture ?? []));
  const loaded = await Promise.all(
    [...names].map(async (name) => [name, await loadTexture(name)] as const),
  );
  return new Map(loaded);
}

export function makeScene(
  subject: Subject,
  textures: Awaited<ReturnType<typeof texturesFor>> = new Map(),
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
    scene.add(
      new Mesh(
        shapeOf(solid),
        surfaceOf({ ...look, opacity }, look.texture && textures.get(look.texture)),
      ),
    );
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
