import {
  type Camera,
  Color,
  HalfFloatType,
  Mesh,
  MeshPhysicalMaterial,
  type Object3D,
  RenderTarget,
  Scene,
  type Texture,
} from "three";
import { cameraViewMatrix, normalMap, normalWorld, texture, vec4 } from "three/tsl";
import { MeshBasicMaterial, MeshBasicNodeMaterial, type WebGPURenderer } from "three/webgpu";
import { OIDNDenoiser } from "three-gpu-pathtracer/webgpu";

import { makeCoverage, makeSpreader } from "./compose";

/*
 * What removes the grain goes by two more pictures: the plain colors, and which way each surface
 * faces. The tracer's own have grain where there is something clear, as every ray goes through it or
 * not by chance. Some of that would stay in the result. So for clear parts they are drawn here in
 * the ordinary way, which has none.
 */

/** The surface of a part. */
function surfaceOf(thing: Object3D) {
  if (!(thing instanceof Mesh)) return undefined;
  const { material } = thing;
  return material instanceof MeshPhysicalMaterial ? material : undefined;
}

const isClear = ({ opacity }: MeshPhysicalMaterial) => opacity < 1;

function plainOf(surface: MeshPhysicalMaterial) {
  const { color, side, map, opacity } = surface;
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

function facingOf(surface: MeshPhysicalMaterial) {
  const { side, normalMap: thread, opacity } = surface;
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
  materialOf: (surface: MeshPhysicalMaterial) => MeshBasicMaterial | MeshBasicNodeMaterial,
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

/** Takes the grain out of the colors, and with clear parts also out of how much they cover. */
export class Denoiser extends OIDNDenoiser {
  private guides: RenderTarget[] = [];
  private spreader: ReturnType<typeof makeSpreader> | undefined;
  private cover: { denoiser: OIDNDenoiser; from: ReturnType<typeof makeCoverage> } | undefined;
  private readonly options: ConstructorParameters<typeof OIDNDenoiser>[0];

  constructor(options: ConstructorParameters<typeof OIDNDenoiser>[0]) {
    super(options);
    this.options = options;
  }

  /** Has to be called before the tracer gets the scene, as that sorts the triangles. */
  prepare(renderer: WebGPURenderer, scene: Scene, camera: Camera) {
    if (!hasClear(scene)) return;
    this.guides = [
      draw(renderer, scene, camera, new Color(0, 0, 0), plainOf),
      draw(renderer, scene, camera, new Color(0.5, 0.5, 0.5), facingOf),
    ];
    this.cover = { denoiser: new OIDNDenoiser(this.options), from: makeCoverage(renderer) };
    this.cover.denoiser.init(renderer);
  }

  override init(renderer: WebGPURenderer) {
    super.init(renderer);
    this.spreader ??= makeSpreader(renderer);
  }

  override denoise(...[picture, color, facing]: Parameters<OIDNDenoiser["denoise"]>) {
    const [plain, normals] = this.guides;
    const { width, height } = picture;
    return super.denoise(
      this.spreader?.spread(picture, width, height) ?? picture,
      plain?.texture ?? color,
      normals?.texture ?? facing,
    );
  }

  /**
   * How much the parts cover, without grain. It comes after the colors, as both need the graphics chip.
   * There is nothing to wait for if all parts are opaque, as they have no grain there. After a `reset`,
   * the promise stays open.
   */
  coverOf(picture: Texture): Promise<Texture | null> | undefined {
    if (!this.cover) return undefined;
    const { denoiser, from } = this.cover;
    const [plain, normals] = this.guides;
    const { width, height } = picture;
    return new Promise((done, fail) => {
      denoiser.addEventListener("progress", function onProgress({ progress }) {
        if (progress < 1) return;
        denoiser.removeEventListener("progress", onProgress);
        done(denoiser.texture);
      });
      denoiser
        .denoise(from.of(picture, width, height), plain?.texture, normals?.texture)
        .catch(fail);
    });
  }

  override reset() {
    super.reset();
    this.cover?.denoiser.reset();
  }

  override dispose() {
    super.dispose();
    this.spreader?.dispose();
    this.cover?.denoiser.dispose();
    this.cover?.from.dispose();
    for (const guide of this.guides) guide.dispose();
  }
}
