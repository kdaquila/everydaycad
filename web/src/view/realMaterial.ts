import {
  Color,
  LinearSRGBColorSpace,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  type MeshPhysicalMaterialParameters,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  Vector3,
  type WebGLRenderer,
} from "three";

import type { Look } from "@/state/materials";

import { exposure, type Light, lights } from "./looks";

/** A color by the amount of light, which is what everything here reckons with. */
export const linear = (color: string) =>
  new Color()
    .setHex(Number.parseInt(color.slice(1), 16), LinearSRGBColorSpace)
    .convertSRGBToLinear();

/** Halfway to white, so that a velvet in any color looks like one. `materials.py` has the same rule. */
const paler = (color: string) =>
  `#${[1, 3, 5]
    .map((at) => (Number.parseInt(color.slice(at, at + 2), 16) + 255) >> 1)
    .map((part) => part.toString(16).padStart(2, "0"))
    .join("")}`;

/** Coat and sheen, as three.js has them. The 3D view and renders both go by this. */
export const layersOf = ({ color, coat, sheen }: Look) => ({
  clearcoat: coat.amount,
  clearcoatRoughness: coat.roughness,
  // Under lacquer, paint and wood hardly mirror anything themselves, or black would turn gray.
  specularIntensity: 1 - coat.amount,
  sheen: sheen.amount,
  sheenRoughness: sheen.roughness,
  sheenColor: linear(paler(color)),
});

/**
 * Gives a surface another look, also while a color is picked. Making a new one for each move would be
 * slow, as the graphics card then has to get ready for it again. The options can make it clearer than
 * the material is by itself.
 */
export function wear(
  material: MeshPhysicalMaterial,
  look: Look,
  { transparent = false, opacity = 1, depthWrite = true }: MeshPhysicalMaterialParameters = {},
) {
  const { roughness, metalness } = look;
  const { sheenColor, ...layers } = layersOf(look);
  const seen =
    look.opacity < 1
      ? { transparent: true, opacity: look.opacity * opacity, depthWrite: false }
      : { transparent, opacity, depthWrite };
  if (material.transparent !== seen.transparent) material.needsUpdate = true;
  Object.assign(material, { roughness, metalness, ...layers, ...seen });
  material.color.copy(linear(look.color));
  material.sheenColor.copy(sheenColor);
}

/**
 * A surface with reflections. The rest of the view mixes its colors plainly, as the mockup did. So
 * this turns its light into colors for the screen by itself, and lines, dots and the grid look the
 * same in every light.
 */
export function realMaterial(look?: Look, options: MeshPhysicalMaterialParameters = {}) {
  const material = new MeshPhysicalMaterial(options);
  if (look) wear(material, look, options);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.toneMappingExposure = { value: exposure };
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\n#include <tonemapping_pars_fragment>")
      .replace(
        "#include <tonemapping_fragment>",
        "gl_FragColor.rgb = ACESFilmicToneMapping(gl_FragColor.rgb);",
      )
      .replace("#include <colorspace_fragment>", "gl_FragColor = sRGBTransferOETF(gl_FragColor);");
  };
  material.customProgramCacheKey = () => "real material";
  return material;
}

/** What surfaces reflect: a room of glowing panels, made on the spot, so there is no picture to load. */
export function makeRoom(renderer: WebGLRenderer, light: Light) {
  const { around, panels } = lights[light];
  const scene = new Scene();
  scene.background = new Color().fromArray(around);
  const meshes = panels.map(({ size, at, glow }) => {
    const mesh = new Mesh(
      new PlaneGeometry(size[0], size[1]),
      new MeshBasicMaterial({ color: new Color().fromArray(glow) }),
    );
    mesh.up.set(0, 1, 0);
    mesh.position.fromArray(at);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
    return mesh;
  });
  const generator = new PMREMGenerator(renderer);
  const room = generator.fromScene(scene, 0.03);
  generator.dispose();
  for (const { geometry, material } of meshes) {
    geometry.dispose();
    material.dispose();
  }
  return room;
}

export const UP = new Vector3(0, 0, 1);
export const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** The sun of a preset: which way it is, its color, and how strong it is for three.js. */
export function sunOf(light: Light, angle = 0) {
  const { from, color, strength } = lights[light].sun;
  return {
    toward: new Vector3().fromArray(from).normalize().applyAxisAngle(UP, radians(angle)),
    color: linear(color),
    intensity: strength * Math.PI,
  };
}
