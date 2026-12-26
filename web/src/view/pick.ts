import { type Camera, OrthographicCamera, Vector3 } from "three";

import type { Thing } from "@/server/messages";
import type { Solid } from "@/server/shapes";

/** How near the mouse has to be, in pixels. Edges reach less far, or thin sides couldn't be hit. */
const CORNER_REACH = 7;
const EDGE_REACH = 5;

/** What the picture was drawn with, and how big it is in pixels. */
export interface Lens {
  camera: Camera;
  width: number;
  height: number;
}

interface Ray {
  from: Vector3;
  way: Vector3;
}

interface Hit {
  thing: Thing;
  /** How far along the ray. */
  distance: number;
}

/** The ray that goes into the picture at a pixel. */
function rayAt({ camera, width, height }: Lens, x: number, y: number): Ray {
  const [right, up] = [(x / width) * 2 - 1, 1 - (y / height) * 2];
  if (camera instanceof OrthographicCamera) {
    const from = new Vector3(right, up, -1).unproject(camera);
    return { from, way: camera.getWorldDirection(new Vector3()) };
  }
  const from = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  return { from, way: new Vector3(right, up, 0.5).unproject(camera).sub(from).normalize() };
}

/** A box around each face: the lowest x, y and z, then the highest. */
const boxes = new WeakMap<Solid, Float32Array>();

function boxesOf(solid: Solid) {
  const known = boxes.get(solid);
  if (known) return known;
  const { faces, triangles, positions } = solid;
  const made = new Float32Array(faces.length * 6);
  faces.forEach(({ start, triangles: count }, face) => {
    made.fill(Infinity, face * 6, face * 6 + 3).fill(-Infinity, face * 6 + 3, face * 6 + 6);
    for (let i = start * 3; i < (start + count) * 3; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[triangles[i]! * 3 + axis]!;
        const low = face * 6 + axis;
        if (value < made[low]!) made[low] = value;
        if (value > made[low + 3]!) made[low + 3] = value;
      }
    }
  });
  boxes.set(solid, made);
  return made;
}

/** Whether a ray meets a box nearer than `limit`. */
function meetsBox(box: Float32Array, at: number, from: number[], way: number[], limit: number) {
  let [near, far] = [0, limit];
  for (let axis = 0; axis < 3; axis++) {
    const [start, step] = [from[axis]!, way[axis]!];
    const [low, high] = [box[at + axis]!, box[at + axis + 3]!];
    if (Math.abs(step) < 1e-12) {
      if (start < low || start > high) return false;
      continue;
    }
    const [a, b] = [(low - start) / step, (high - start) / step];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  // A flat face has a box without any depth, so rounding has to be allowed for.
  return near <= far + 1e-4 * (1 + Math.abs(far));
}

/**
 * The nearest face along a ray. Looking at the box of each face first leaves only a few faces whose
 * triangles have to be tried. Plain numbers instead of vectors, as this runs for every mouse move.
 */
function castRay(solids: Solid[], { from, way }: Ray): Hit | null {
  const [origin, step] = [from.toArray(), way.toArray()];
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = step;
  let hit: Hit | null = null;
  for (const solid of solids) {
    const { faces, triangles, positions } = solid;
    const box = boxesOf(solid);
    for (const [index, face] of faces.entries()) {
      if (!meetsBox(box, index * 6, origin, step, hit?.distance ?? Infinity)) continue;
      for (let i = face.start * 3; i < (face.start + face.triangles) * 3; i += 3) {
        // The Möller–Trumbore test.
        const [a, b, c] = [triangles[i]! * 3, triangles[i + 1]! * 3, triangles[i + 2]! * 3];
        const [ax, ay, az] = [positions[a]!, positions[a + 1]!, positions[a + 2]!];
        const ux = positions[b]! - ax;
        const uy = positions[b + 1]! - ay;
        const uz = positions[b + 2]! - az;
        const vx = positions[c]! - ax;
        const vy = positions[c + 1]! - ay;
        const vz = positions[c + 2]! - az;
        const px = dy * vz - dz * vy;
        const py = dz * vx - dx * vz;
        const pz = dx * vy - dy * vx;
        const size = ux * px + uy * py + uz * pz;
        if (Math.abs(size) < 1e-14) continue;
        const [tx, ty, tz] = [ox - ax, oy - ay, oz - az];
        const u = (tx * px + ty * py + tz * pz) / size;
        if (u < -1e-6 || u > 1 + 1e-6) continue;
        const qx = ty * uz - tz * uy;
        const qy = tz * ux - tx * uz;
        const qz = tx * uy - ty * ux;
        const v = (dx * qx + dy * qy + dz * qz) / size;
        if (v < -1e-6 || u + v > 1 + 1e-6) continue;
        const distance = (vx * qx + vy * qy + vz * qz) / size;
        if (distance > 0 && distance < (hit?.distance ?? Infinity)) {
          hit = { thing: { kind: "face", part: solid.id, name: face.name }, distance };
        }
      }
    }
  }
  return hit;
}

interface Near {
  thing: Thing;
  /** In pixels from the mouse. */
  off: number;
  place: Vector3;
}

/** Corners and edges close to the mouse, whether or not something is in front of them. */
function findNear(solids: Solid[], { camera, width, height }: Lens, x: number, y: number) {
  const matrix = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).elements;
  /** Where a point is on screen, and how much perspective shrinks it. */
  const toScreen = (px: number, py: number, pz: number) => {
    const w = matrix[3] * px + matrix[7] * py + matrix[11] * pz + matrix[15];
    const right = (matrix[0] * px + matrix[4] * py + matrix[8] * pz + matrix[12]) / w;
    const up = (matrix[1] * px + matrix[5] * py + matrix[9] * pz + matrix[13]) / w;
    return { x: ((right + 1) / 2) * width, y: ((1 - up) / 2) * height, w };
  };

  const corners: Near[] = [];
  const edges: Near[] = [];
  for (const solid of solids) {
    for (const { name, at } of solid.corners) {
      const screen = toScreen(...at);
      const off = Math.hypot(screen.x - x, screen.y - y);
      if (screen.w > 0 && off <= CORNER_REACH) {
        const thing = { kind: "corner", part: solid.id, name } as const;
        corners.push({ thing, off, place: new Vector3(...at) });
      }
    }
    for (const { name, line } of solid.edges) {
      let nearest = EDGE_REACH;
      let place: Vector3 | undefined;
      let before = toScreen(line[0]!, line[1]!, line[2]!);
      for (let i = 3; i < line.length; i += 3) {
        const [a, b] = [before, toScreen(line[i]!, line[i + 1]!, line[i + 2]!)];
        before = b;
        if (a.w <= 0 || b.w <= 0) continue;
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const along = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1);
        const part = Math.min(Math.max(along, 0), 1);
        const off = Math.hypot(a.x + dx * part - x, a.y + dy * part - y);
        if (off >= nearest) continue;
        nearest = off;
        // Halfway on screen isn't halfway in space, as the far end looks shorter.
        const real = (part * a.w) / (b.w + part * (a.w - b.w));
        place = new Vector3().fromArray(line, i - 3).lerp(new Vector3().fromArray(line, i), real);
      }
      if (place) edges.push({ thing: { kind: "edge", part: solid.id, name }, off: nearest, place });
    }
  }
  const byDistance = (a: Near, b: Near) => a.off - b.off;
  return [...corners.toSorted(byDistance), ...edges.toSorted(byDistance)];
}

/**
 * What is at a pixel. Corners win over edges, and edges over faces. What is hidden behind a face
 * doesn't count, unless you can see through the parts.
 */
export function pick(solids: Solid[], lens: Lens, x: number, y: number, seeThrough = false) {
  const { camera, width, height } = lens;
  const isVisible = ({ place }: Near) => {
    if (seeThrough) return true;
    const screen = place.clone().project(camera);
    const ray = rayAt(lens, ((screen.x + 1) / 2) * width, ((1 - screen.y) / 2) * height);
    const distance = place.clone().sub(ray.from).dot(ray.way);
    // The faces beside an edge are right there too, so allow for about two pixels.
    const aside = rayAt(lens, ((screen.x + 1) / 2) * width + 2, ((1 - screen.y) / 2) * height);
    const slack = aside.from.addScaledVector(aside.way, distance).distanceTo(place);
    const hit = castRay(solids, ray);
    return !hit || hit.distance >= distance - slack;
  };
  const near = findNear(solids, lens, x, y).find(isVisible);
  return near?.thing ?? castRay(solids, rayAt(lens, x, y))?.thing ?? null;
}
