import {
  type Camera,
  Color,
  HalfFloatType,
  Mesh,
  MeshPhysicalMaterial,
  type Object3D,
  RenderTarget,
  Scene,
} from "three";
import { cameraViewMatrix, normalMap, normalWorld, texture, vec4 } from "three/tsl";
import {
  MeshBasicMaterial,
  MeshBasicNodeMaterial,
  MeshPhysicalNodeMaterial,
  type WebGPURenderer,
} from "three/webgpu";
import { OIDNDenoiser } from "three-gpu-pathtracer/webgpu";

/*
 * What removes the grain goes by two more pictures: the plain colors, and which way each surface
 * faces. The tracer's own have grain where there is something clear, as every ray goes through it or
 * not by chance. Some of that would stay in the result. So for clear parts they are drawn here in
 * the ordinary way, which has none.
 */

type Surface = MeshPhysicalMaterial | MeshPhysicalNodeMaterial;

/** The surface of a part, or of the ground. */
function surfaceOf(thing: Object3D): Surface | undefined {
  if (!(thing instanceof Mesh)) return undefined;
  const { material } = thing;
  return material instanceof MeshPhysicalMaterial || material instanceof MeshPhysicalNodeMaterial
    ? material
    : undefined;
}

/** The ground is the only one with nodes. It is clear for light, but the camera sees it. */
const opacityOf = (surface: Surface) =>
  surface instanceof MeshPhysicalNodeMaterial ? 1 : surface.opacity;
const isClear = (surface: Surface) => opacityOf(surface) < 1;

function plainOf(surface: Surface) {
  const { color, side, map } = surface;
  const opacity = opacityOf(surface);
  const transparent = isClear(surface);
  return new MeshBasicMaterial({
    color,
    map,
    transparent,
    opacity,
    side,
    depthWrite: !transparent,
  });
}

function facingOf(surface: Surface) {
  const { side, normalMap: thread } = surface;
  const opacity = opacityOf(surface);
  const transparent = isClear(surface);
  const material = new MeshBasicNodeMaterial({ transparent, side, depthWrite: !transparent });
  const facing = thread
    ? normalMap(texture(thread)).transformDirection(cameraViewMatrix)
    : normalWorld;
  material.colorNode = vec4(facing.mul(0.5).add(0.5), opacity);
  return material;
}

function draw(
  renderer: WebGPURenderer,
  scene: Scene,
  camera: Camera,
  background: Color,
  materialOf: (surface: Surface) => MeshBasicMaterial | MeshBasicNodeMaterial,
) {
  const { width, height } = renderer.domElement;
  const target = new RenderTarget(width, height, { type: HalfFloatType, samples: 4 });
  const copy = new Scene();
  copy.background = background;
  scene.updateMatrixWorld();
  scene.traverse((from) => {
    const surface = surfaceOf(from);
    if (!(surface && from instanceof Mesh)) return;
    const mesh = new Mesh(from.geometry, materialOf(surface));
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(from.matrixWorld);
    copy.add(mesh);
  });
  renderer.setRenderTarget(target);
  renderer.render(copy, camera);
  renderer.setRenderTarget(null);
  return target;
}

const hasClear = (scene: Scene) =>
  scene.children.some((child) => {
    const surface = surfaceOf(child);
    return surface && isClear(surface);
  });

export class Denoiser extends OIDNDenoiser {
  private guides: RenderTarget[] = [];

  /** Has to be called before the tracer gets the scene, as that sorts the triangles. */
  prepare(renderer: WebGPURenderer, scene: Scene, camera: Camera) {
    if (!hasClear(scene)) return;
    this.guides = [
      draw(renderer, scene, camera, new Color(0, 0, 0), plainOf),
      draw(renderer, scene, camera, new Color(0.5, 0.5, 0.5), facingOf),
    ];
  }

  override denoise(...[picture, color, facing]: Parameters<OIDNDenoiser["denoise"]>) {
    const [plain, normals] = this.guides;
    return super.denoise(picture, plain?.texture ?? color, normals?.texture ?? facing);
  }

  override dispose() {
    super.dispose();
    for (const guide of this.guides) guide.dispose();
  }
}
