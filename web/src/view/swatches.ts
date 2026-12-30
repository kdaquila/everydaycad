import {
  DirectionalLight,
  LinearSRGBColorSpace,
  Mesh,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  WebGLRenderer,
} from "three";

import type { Look } from "@/state/materials";

import { makeRoom, realMaterial, sunOf } from "./realMaterial";

const SIZE = 112;
const made = new Map<string, string>();
const keyOf = (look: Look) => JSON.stringify(look);

/** Draws a ball of each, in the studio. It needs a canvas of its own, which goes away right after. */
function drawBalls(looks: Look[]) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.outputColorSpace = LinearSRGBColorSpace; // The material does this by itself.
  renderer.setSize(SIZE, SIZE, false);
  try {
    const scene = new Scene();
    const room = makeRoom(renderer, "studio");
    scene.environment = room.texture;
    const { color, intensity } = sunOf("studio");
    const lamp = new DirectionalLight(color, intensity);
    lamp.position.set(-2, -3, 4);
    const camera = new PerspectiveCamera(28, 1, 0.1, 20);
    camera.up.set(0, 0, 1);
    camera.position.set(1.4, -4, 1.6);
    camera.lookAt(0, 0, 0);
    const ball = new SphereGeometry(1, 48, 32);
    scene.add(lamp);
    for (const look of looks) {
      // As clear as acrylic really is, there would be almost nothing to see on its own.
      const material = realMaterial({ ...look, opacity: Math.max(look.opacity, 0.65) });
      const mesh = new Mesh(ball, material);
      scene.add(mesh);
      renderer.render(scene, camera);
      made.set(keyOf(look), renderer.domElement.toDataURL());
      scene.remove(mesh);
      material.dispose();
    }
    ball.dispose();
    room.dispose();
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

/** A picture of a ball for each look, or nothing where the browser can't draw them. */
export function ballsOf(looks: Look[]): (string | undefined)[] {
  const missing = looks.filter((look) => !made.has(keyOf(look)));
  if (missing.length) {
    try {
      drawBalls(missing);
    } catch {
      return looks.map(() => undefined);
    }
  }
  return looks.map((look) => made.get(keyOf(look)));
}
