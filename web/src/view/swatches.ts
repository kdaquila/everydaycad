import { useEffect } from "react";
import {
  BufferAttribute,
  CanvasTexture,
  CircleGeometry,
  DirectionalLight,
  LinearSRGBColorSpace,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
} from "three";
import { create } from "zustand";

import type { Look } from "@/state/materials";

import { makeRoom, realMaterial, sunOf } from "./realMaterial";
import { loadSurface } from "./textures";

/* Pictures of balls, one for each look. Each is drawn once, and kept until the page closes. */

const SIZE = 112;
/** How many mm of a texture there are from the middle of a ball to its edge. */
const RADIUS = 22;
/** How long to draw before the page gets a turn, in ms. */
const TURN = 12;
const FROM = new Vector3(1.4, -4, 1.6);

const useDrawn = create<Partial<Record<string, string>>>(() => ({}));
const waiting = new Map<string, Look>();
let isDrawing = false;
/** Then they stay plain colors. */
let cannotDraw = false;

/** The shaded color doesn't show on a ball. */
const keyOf = (look: Look) => JSON.stringify({ ...look, shaded: "" });

/** A ball that has its texture laid on from the front, so that no seam or pole can be seen. */
function makeBall() {
  const ball = new SphereGeometry(1, 48, 32);
  const back = FROM.clone().normalize();
  const right = new Vector3(0, 0, 1).cross(back).normalize();
  const up = back.clone().cross(right);
  const places = ball.getAttribute("position");
  const uvs = new Float32Array(places.count * 2);
  const way = new Vector3();
  for (let at = 0; at < places.count; at++) {
    way.fromBufferAttribute(places, at).normalize();
    const [x, y] = [way.dot(right), way.dot(up)];
    // As far along the ball as it really is from its middle.
    const far = Math.acos(Math.min(1, Math.max(-1, way.dot(back)))) / (Math.hypot(x, y) || 1);
    uvs.set([x * far * RADIUS, -y * far * RADIUS], at * 2);
  }
  return ball.setAttribute("uv", new BufferAttribute(uvs, 2));
}

/** Light and dark squares, to see how clear something is that they are behind. */
function makeSquares(blur: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const draw = canvas.getContext("2d")!;
  draw.filter = `blur(${blur}px)`;
  for (let at = 0; at < 64; at++) {
    const [column, row] = [at % 8, Math.floor(at / 8)];
    draw.fillStyle = (column + row) % 2 ? "#f4f4f4" : "#3c4046";
    draw.fillRect(column * 16, row * 16, 16, 16);
  }
  return new CanvasTexture(canvas);
}

/** A canvas of its own in the light of the studio, and what draws one ball there. */
function makeStudio() {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.outputColorSpace = LinearSRGBColorSpace; // The material does this by itself.
  renderer.setSize(SIZE, SIZE, false);
  const scene = new Scene();
  const room = makeRoom(renderer, "studio");
  scene.environment = room.texture;
  const { color, intensity } = sunOf("studio");
  const lamp = new DirectionalLight(color, intensity);
  lamp.position.set(-2, -3, 4);
  const camera = new PerspectiveCamera(28, 1, 0.1, 20);
  camera.up.set(0, 0, 1);
  camera.position.copy(FROM);
  camera.lookAt(0, 0, 0);
  const ball = makeBall();
  const [sharp, blurred] = [makeSquares(0), makeSquares(9)];
  const board = new Mesh(new CircleGeometry(0.96, 48), new MeshBasicMaterial({ map: sharp }));
  board.lookAt(FROM);
  scene.add(lamp, board);
  return {
    async draw(look: Look) {
      const maps = look.surface && (await loadSurface(look.surface));
      const material = realMaterial(look, maps || {});
      board.visible = look.opacity < 1;
      board.material.map = look.roughness > 0.5 ? blurred : sharp;
      const mesh = new Mesh(ball, material);
      scene.add(mesh);
      renderer.render(scene, camera);
      scene.remove(mesh);
      material.dispose();
      return renderer.domElement.toDataURL();
    },
    dispose() {
      ball.dispose();
      board.geometry.dispose();
      board.material.dispose();
      sharp.dispose();
      blurred.dispose();
      room.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

const nextTurn = () => new Promise((done) => setTimeout(done));

/** Draws these and all others that wait, a few at a time, so that the page stays quick meanwhile. */
async function drawSoon(looks: Look[]) {
  if (cannotDraw) return;
  for (const look of looks) waiting.set(keyOf(look), look);
  if (isDrawing) return;
  isDrawing = true;
  let studio: ReturnType<typeof makeStudio> | undefined;
  try {
    await nextTurn(); // What asked for them shows first.
    studio = makeStudio();
    let ready: Record<string, string> = {};
    let since = performance.now();
    // More can come in while this goes on.
    for (const [key, look] of waiting) {
      ready[key] = await studio.draw(look);
      waiting.delete(key);
      if (waiting.size && performance.now() - since < TURN) continue;
      useDrawn.setState(ready);
      ready = {};
      await nextTurn();
      since = performance.now();
    }
  } catch {
    cannotDraw = true;
    waiting.clear();
  } finally {
    studio?.dispose();
    isDrawing = false;
  }
}

/** Gives the picture of a ball for each of these looks, or nothing while there is none. */
export function useBalls(looks: Look[]) {
  const drawn = useDrawn();
  useEffect(() => {
    const missing = looks.filter((look) => !drawn[keyOf(look)]);
    if (missing.length) void drawSoon(missing);
  });
  return (look: Look) => drawn[keyOf(look)];
}
