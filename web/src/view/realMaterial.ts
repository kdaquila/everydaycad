import {
  Color,
  DoubleSide,
  Float32BufferAttribute,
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

import { type Axes, FILMIC, lightBox } from "./lightBox";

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

const number = (value: number) => value.toFixed(5);
const FILMIC_SHADER = `
vec3 filmicToneMapping(vec3 light) {
  vec3 at = (log2(max(light * ${number(FILMIC.exposure / 0.18)}, 1e-10)) - ${number(FILMIC.middle)}) / ${number(FILMIC.half)};
  at = clamp(at, -1.0, 1.0);
  return clamp(${FILMIC.powers.reduceRight((rest, power) => (rest ? `(${rest}) * at + ${number(power)}` : `vec3(${number(power)})`), "")}, 0.0, 1.0);
}`;

/**
 * A surface with reflections. The rest of the view mixes its colors plainly, as the mockup did. So
 * this turns its light into colors for the screen by itself, and lines, dots and the grid stay as
 * they are.
 */
export function realMaterial(look?: Look, options: MeshPhysicalMaterialParameters = {}) {
  const material = new MeshPhysicalMaterial(options);
  if (look) wear(material, look, options);
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\n" + FILMIC_SHADER)
      .replace("#include <tonemapping_fragment>", "")
      .replace(
        "#include <colorspace_fragment>",
        `gl_FragColor.rgb = sRGBTransferEOTF(vec4(filmicToneMapping(gl_FragColor.rgb), 1.0)).rgb;
        gl_FragColor.rgb = min(gl_FragColor.rgb * ${number(FILMIC.brighter)}, 1.0);
        gl_FragColor = sRGBTransferOETF(gl_FragColor);`,
      );
  };
  material.customProgramCacheKey = () => "real material";
  return material;
}

/**
 * What surfaces reflect: the light box. It goes with the camera, so it is made anew while the view
 * turns, and what can stay does.
 */
export function makeLightBox(renderer: WebGLRenderer) {
  const generator = new PMREMGenerator(renderer);
  let last: ReturnType<PMREMGenerator["fromScene"]> | undefined;
  const SIDE = 12;
  return {
    turnTo(axes: Axes, angle: number) {
      const { wall, strips } = lightBox(axes, angle);
      const scene = new Scene();
      scene.background = new Color(0, 0, 0);
      const done: { dispose: () => void }[] = [];
      const add = (shape: PlaneGeometry, material: MeshBasicMaterial, order: number) => {
        const mesh = new Mesh(shape, material);
        mesh.renderOrder = order;
        scene.add(mesh);
        done.push(shape, material);
        return mesh;
      };
      const ways = [axes.right, axes.up, axes.back].flatMap((way) => [way, way.clone().negate()]);
      for (const way of ways.slice(0, -2).concat(ways.at(-1)!)) {
        const shape = new PlaneGeometry(2, 2, SIDE, SIDE);
        const mesh = add(
          shape,
          new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, depthTest: false }),
          0,
        );
        mesh.up.copy(Math.abs(way.dot(axes.up)) > 0.5 ? axes.back : axes.up);
        mesh.position.copy(way);
        mesh.lookAt(0, 0, 0);
        mesh.updateMatrixWorld();
        const places = shape.getAttribute("position");
        const colors: number[] = [];
        const toward = new Vector3();
        for (let at = 0; at < places.count; at++) {
          // A little inside, or the edge would count as the next wall.
          toward
            .fromBufferAttribute(places, at)
            .multiplyScalar(0.999)
            .applyMatrix4(mesh.matrixWorld);
          const light = wall(toward);
          colors.push(light, light, light);
        }
        shape.setAttribute("color", new Float32BufferAttribute(colors, 3));
      }
      for (const { middle, width, height, glow } of strips) {
        const mesh = add(
          new PlaneGeometry(width, height),
          new MeshBasicMaterial({
            color: new Color(glow, glow, glow),
            side: DoubleSide,
            depthTest: false,
          }),
          1,
        );
        mesh.up.copy(UP);
        mesh.position.copy(middle);
        mesh.lookAt(0, 0, middle.z);
      }
      const made = generator.fromScene(scene);
      for (const each of done) each.dispose();
      last?.dispose();
      last = made;
      return made.texture;
    },
    dispose() {
      last?.dispose();
      generator.dispose();
    },
  };
}

const UP = new Vector3(0, 0, 1);

/** Where the shadow on the ground comes from. Only the box lights the parts. */
export const shadowFrom = (angle: number) =>
  new Vector3(-60, -40, 240).normalize().applyAxisAngle(UP, (angle * Math.PI) / 180);
