import {
  type Camera,
  Color,
  HalfFloatType,
  Mesh,
  MeshPhysicalMaterial,
  RenderTarget,
  Scene,
} from "three";
import { cameraViewMatrix, normalMap, normalWorld, texture, vec4 } from "three/tsl";
import { MeshBasicMaterial, MeshBasicNodeMaterial, type WebGPURenderer } from "three/webgpu";
import { OIDNDenoiser } from "three-gpu-pathtracer/webgpu";

/*
 * What removes the grain goes by two more pictures: the plain colors, and which way each surface
 * faces. The tracer's own have grain where there is something clear, as every ray goes through it or
 * not by chance. Some of that would stay in the result. So for clear parts they are drawn here in
 * the ordinary way, which has none.
 */

const plainOf = ({ color, map, transparent, opacity, side }: MeshPhysicalMaterial) =>
  new MeshBasicMaterial({ color, map, transparent, opacity, side, depthWrite: !transparent });

function facingOf({ transparent, opacity, side, normalMap: thread }: MeshPhysicalMaterial) {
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
  materialOf: (surface: MeshPhysicalMaterial) => MeshBasicMaterial | MeshBasicNodeMaterial,
) {
  const { width, height } = renderer.domElement;
  const target = new RenderTarget(width, height, { type: HalfFloatType, samples: 4 });
  const copy = new Scene();
  copy.background = background;
  scene.updateMatrixWorld();
  scene.traverse((from) => {
    if (!(from instanceof Mesh && from.material instanceof MeshPhysicalMaterial)) return;
    const mesh = new Mesh(from.geometry, materialOf(from.material));
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(from.matrixWorld);
    copy.add(mesh);
  });
  renderer.setRenderTarget(target);
  renderer.render(copy, camera);
  renderer.setRenderTarget(null);
  return target;
}

const isClear = (scene: Scene) =>
  scene.children.some(
    (child) =>
      child instanceof Mesh &&
      child.material instanceof MeshPhysicalMaterial &&
      child.material.transparent,
  );

export class Denoiser extends OIDNDenoiser {
  private guides: RenderTarget[] = [];

  /** Has to be called before the tracer gets the scene, as that sorts the triangles. */
  prepare(renderer: WebGPURenderer, scene: Scene, camera: Camera) {
    if (!isClear(scene)) return;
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
