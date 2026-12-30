import {
  Color,
  LinearSRGBColorSpace,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type MeshStandardMaterialParameters,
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

/**
 * A surface with reflections. The rest of the view mixes its colors plainly, as the mockup did. So
 * this turns its light into colors for the screen by itself, and lines, dots and the grid look the
 * same in every light.
 */
export function realMaterial(look: Look, options: MeshStandardMaterialParameters = {}) {
  const { roughness, metalness, opacity } = look;
  const material = new MeshStandardMaterial({
    color: linear(look.color),
    roughness,
    metalness,
    ...(opacity < 1 && { transparent: true, opacity, depthWrite: false }),
    ...options,
  });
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

/** The sun of a preset: which way it is, its color, and how strong it is for three.js. */
export function sunOf(light: Light) {
  const { from, color, strength } = lights[light].sun;
  return {
    toward: new Vector3().fromArray(from).normalize(),
    color: linear(color),
    intensity: strength * Math.PI,
  };
}
