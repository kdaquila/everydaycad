import { type Camera, OrthographicCamera, PerspectiveCamera, Vector3 } from "three";

import type { Position } from "@/format";
import type { Thing } from "@/server/messages";
import { isMadeByCut } from "@/section/cut";
import type { Solid } from "@/server/shapes";
import type { Plane } from "@/sketch/plane";

/** How near the mouse has to be, in pixels. Edges reach less far, or thin sides couldn't be hit. */
export const CORNER_REACH = 7;
export const EDGE_REACH = 5;
/** Closer together than this, in pixels, two things look like one. */
const SAME_PLACE = 1;

/** What the picture was drawn with, and how big it is in pixels. */
export interface Lens {
  camera: Camera;
  width: number;
  height: number;
}

export interface Ray {
  from: Vector3;
  way: Vector3;
}

interface Hit {
  thing: Thing;
  /** How far along the ray. */
  distance: number;
  /** The three points of the triangle that it met. */
  corners: [number, number, number];
}

/** The ray that goes into the picture at a pixel. */
export function rayAt({ camera, width, height }: Lens, x: number, y: number): Ray {
  const [right, up] = [(x / width) * 2 - 1, 1 - (y / height) * 2];
  if (camera instanceof OrthographicCamera) {
    const from = new Vector3(right, up, -1).unproject(camera);
    return { from, way: camera.getWorldDirection(new Vector3()) };
  }
  const from = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  return { from, way: new Vector3(right, up, 0.5).unproject(camera).sub(from).normalize() };
}

/** So many triangles share a box. A mesh is one face with hundreds of thousands. The engine puts
 * those that are close together one after the other. */
const IN_A_BOX = 256;

interface Boxes {
  /** A box around each piece: the lowest x, y and z, then the highest. */
  numbers: Float32Array;
  /** Which face each piece is of, and its triangles. */
  pieces: { face: number; start: number; end: number }[];
}
const boxes = new WeakMap<Solid, Boxes>();

function boxesOf(solid: Solid) {
  const known = boxes.get(solid);
  if (known) return known;
  const { faces, triangles, positions } = solid;
  const pieces = faces.flatMap(({ start, triangles: count }, face) =>
    Array.from({ length: Math.ceil(count / IN_A_BOX) }, (_, piece) => ({
      face,
      start: start + piece * IN_A_BOX,
      end: start + Math.min((piece + 1) * IN_A_BOX, count),
    })),
  );
  const numbers = new Float32Array(pieces.length * 6);
  pieces.forEach(({ start, end }, piece) => {
    numbers.fill(Infinity, piece * 6, piece * 6 + 3).fill(-Infinity, piece * 6 + 3, piece * 6 + 6);
    for (let i = start * 3; i < end * 3; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[triangles[i]! * 3 + axis]!;
        const low = piece * 6 + axis;
        if (value < numbers[low]!) numbers[low] = value;
        if (value > numbers[low + 3]!) numbers[low + 3] = value;
      }
    }
  });
  const made = { numbers, pieces };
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
 * The nearest face along a ray. Looking at the box of each piece first leaves only a few whose
 * triangles have to be tried. Plain numbers instead of vectors, as this runs for every mouse move.
 * Where a section view cut the part open, there is no face, so that gives the part. So does a mesh.
 */
export function castRay(solids: Solid[], { from, way }: Ray): Hit | null {
  const [origin, step] = [from.toArray(), way.toArray()];
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = step;
  let hit: Hit | null = null;
  for (const solid of solids) {
    const { faces, triangles, positions } = solid;
    const { numbers, pieces } = boxesOf(solid);
    for (const [index, piece] of pieces.entries()) {
      if (!meetsBox(numbers, index * 6, origin, step, hit?.distance ?? Infinity)) continue;
      const face = faces[piece.face]!;
      for (let i = piece.start * 3; i < piece.end * 3; i += 3) {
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
          const thing: Thing =
            isMadeByCut(face) || solid.mesh
              ? { kind: "part", part: solid.id, name: "" }
              : { kind: "face", part: solid.id, name: face.name };
          hit = { thing, distance, corners: [a / 3, b / 3, c / 3] };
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

/** Where places are in the picture, in pixels, and what is too near or behind the camera to be in it. */
export function screenOf({ camera, width, height }: Lens) {
  const matrix = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).elements;
  // Nothing nearer to the camera than this is drawn. Without perspective, `w` is always 1.
  const nearest = camera instanceof PerspectiveCamera ? camera.near : 0;
  /** `w` is how much perspective shrinks a point: how far in front of the camera it is. */
  const depth = ({ x: px, y: py, z: pz }: Vector3) =>
    matrix[3] * px + matrix[7] * py + matrix[11] * pz + matrix[15];
  const toScreen = (place: Vector3) => {
    const { x: px, y: py, z: pz } = place;
    const w = depth(place);
    const right = (matrix[0] * px + matrix[4] * py + matrix[8] * pz + matrix[12]) / w;
    const up = (matrix[1] * px + matrix[5] * py + matrix[9] * pz + matrix[13]) / w;
    return { x: ((right + 1) / 2) * width, y: ((1 - up) / 2) * height, w, place };
  };
  /** The part of a line that is in front of the camera. */
  const cut = (from: Vector3, to: Vector3) => {
    const [a, b] = [depth(from) - nearest, depth(to) - nearest];
    if (a <= 0 && b <= 0) return null;
    const crossing = () => toScreen(from.clone().lerp(to, (a + 1e-9) / (a - b)));
    return [a > 0 ? toScreen(from) : crossing(), b > 0 ? toScreen(to) : crossing()] as const;
  };
  return { nearest, toScreen, cut };
}

/** How far something is from the mouse, in pixels, and how deep it lies there. Lower is nearer. */
interface Off {
  off: number;
  depth: number;
}

/** What is around something on a plane, in the plane's own x and y. */
export interface FlatBox {
  low: Position;
  high: Position;
}

/**
 * How far things on a plane are from a pixel, if that is less than `limit`. Plain numbers and nothing to
 * remember, as an imported drawing has tens of thousands of lines, and this runs for every mouse move.
 */
export function flatScreenOf({ camera, width, height }: Lens, { at, x: across, y: up }: Plane) {
  const matrix = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).elements;
  const nearest = camera instanceof PerspectiveCamera ? camera.near : 0;
  /** What a row of the matrix makes of x, of y and of the plane's own place. */
  const rowOf = (row: 0 | 1 | 2 | 3) => {
    const [a, b, c, d] = [matrix[row], matrix[row + 4]!, matrix[row + 8]!, matrix[row + 12]!];
    const along = ({ x, y, z }: Vector3) => a * x + b * y + c * z;
    return [along(across), along(up), along(at) + d] as const;
  };
  const [[xa, xb, xc], [ya, yb, yc], [za, zb, zc], [wa, wb, wc]] = [
    rowOf(0),
    rowOf(1),
    rowOf(2),
    rowOf(3),
  ];

  /**
   * Whether something in a box on the plane can be within `limit` of a pixel. Asking this first leaves
   * only a few things to look at.
   */
  const canBeNear = (x: number, y: number, { low, high }: FlatBox, limit: number) => {
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let corner = 0; corner < 4; corner++) {
      const u = corner & 1 ? high[0] : low[0];
      const v = corner & 2 ? high[1] : low[1];
      const w = wa * u + wb * v + wc;
      // Some of it is behind the camera, so its corners say nothing.
      if (w <= nearest) return true;
      const along = (((xa * u + xb * v + xc) / w + 1) / 2) * width;
      const down = ((1 - (ya * u + yb * v + yc) / w) / 2) * height;
      left = Math.min(left, along);
      right = Math.max(right, along);
      top = Math.min(top, down);
      bottom = Math.max(bottom, down);
    }
    return x > left - limit && x < right + limit && y > top - limit && y < bottom + limit;
  };

  const offPoint = (x: number, y: number, [u, v]: Position, limit: number): Off | undefined => {
    const w = wa * u + wb * v + wc;
    if (w <= nearest) return undefined;
    const right = (((xa * u + xb * v + xc) / w + 1) / 2) * width;
    const down = ((1 - (ya * u + yb * v + yc) / w) / 2) * height;
    const off = Math.hypot(right - x, down - y);
    return off < limit ? { off, depth: (za * u + zb * v + zc) / w } : undefined;
  };

  /** The same for the line between two points, as far as that is in front of the camera. */
  const offLine = (
    x: number,
    y: number,
    from: Position,
    to: Position,
    limit: number,
  ): Off | undefined => {
    let u1 = from[0];
    let v1 = from[1];
    let u2 = to[0];
    let v2 = to[1];
    let w1 = wa * u1 + wb * v1 + wc;
    let w2 = wa * u2 + wb * v2 + wc;
    if (w1 <= nearest && w2 <= nearest) return undefined;
    if (w1 <= nearest || w2 <= nearest) {
      const part = (nearest - w1) / (w2 - w1);
      const [u, v] = [u1 + part * (u2 - u1), v1 + part * (v2 - v1)];
      // A little in front of that, as nothing can be divided by zero.
      if (w1 <= nearest) [u1, v1, w1] = [u, v, nearest + 1e-9];
      else [u2, v2, w2] = [u, v, nearest + 1e-9];
    }
    const ax = (((xa * u1 + xb * v1 + xc) / w1 + 1) / 2) * width;
    const ay = ((1 - (ya * u1 + yb * v1 + yc) / w1) / 2) * height;
    const bx = (((xa * u2 + xb * v2 + xc) / w2 + 1) / 2) * width;
    const by = ((1 - (ya * u2 + yb * v2 + yc) / w2) / 2) * height;
    const [dx, dy] = [bx - ax, by - ay];
    const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
    const part = Math.min(Math.max(along, 0), 1);
    const off = Math.hypot(ax + dx * part - x, ay + dy * part - y);
    if (off >= limit) return undefined;
    // On screen, depth goes evenly from one end to the other.
    const [near, far] = [(za * u1 + zb * v1 + zc) / w1, (za * u2 + zb * v2 + zc) / w2];
    return { off, depth: near + part * (far - near) };
  };
  return { canBeNear, offPoint, offLine };
}

/** Corners and edges close to the mouse, whether or not something is in front of them. */
function findNear(solids: Solid[], lens: Lens, x: number, y: number) {
  const { nearest, toScreen, cut } = screenOf(lens);
  const corners: Near[] = [];
  const edges: Near[] = [];
  for (const solid of solids) {
    for (const { name, at, on_seam } of solid.corners) {
      if (on_seam) continue;
      const { place, w, ...screen } = toScreen(new Vector3(...at));
      const off = Math.hypot(screen.x - x, screen.y - y);
      if (w > nearest && off <= CORNER_REACH) {
        corners.push({ thing: { kind: "corner", part: solid.id, name }, off, place });
      }
    }
    for (const { name, line } of solid.edges) {
      let closest = EDGE_REACH;
      let place: Vector3 | undefined;
      let before = new Vector3().fromArray(line);
      for (let i = 3; i < line.length; i += 3) {
        const ends = cut(before, (before = new Vector3().fromArray(line, i)));
        if (!ends) continue;
        const [a, b] = ends;
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const along = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1);
        const part = Math.min(Math.max(along, 0), 1);
        const off = Math.hypot(a.x + dx * part - x, a.y + dy * part - y);
        if (off >= closest) continue;
        closest = off;
        // Halfway on screen isn't halfway in space, as the far end looks shorter.
        const real = (part * a.w) / (b.w + part * (a.w - b.w));
        place = a.place.clone().lerp(b.place, real);
      }
      if (place) edges.push({ thing: { kind: "edge", part: solid.id, name }, off: closest, place });
    }
  }
  return [corners, edges];
}

/** The name of a spot on a mesh: where that was drawn. */
const nameOfSpot = (at: number[]) => at.map((value) => Number(value.toFixed(4))).join(" ");

/** Where a spot on a mesh is now. */
export function spotPlace({ mesh }: Solid, name: string) {
  const [x = 0, y = 0, z = 0] = name.split(" ").map(Number);
  return mesh?.placed([x, y, z]);
}

/** The corner of the triangle that was hit on a mesh, if one is near enough to the mouse. */
function spotNear(solids: Solid[], lens: Lens, x: number, y: number, { thing, corners }: Hit) {
  const solid = solids.find(({ id }) => id === thing.part);
  const { drawn } = solid?.mesh ?? {};
  if (!solid || !drawn) return undefined;
  const near = corners.flatMap((corner): Near[] => {
    // What a section view made isn't a point of the mesh.
    if (corner * 3 >= drawn.length) return [];
    const place = new Vector3().fromArray(solid.positions, corner * 3);
    const { x: right, y: up } = place.clone().project(lens.camera);
    const off = Math.hypot(((right + 1) / 2) * lens.width - x, ((1 - up) / 2) * lens.height - y);
    const name = nameOfSpot([...drawn.subarray(corner * 3, corner * 3 + 3)]);
    return off <= CORNER_REACH
      ? [{ thing: { kind: "spot", part: solid.id, name }, off, place }]
      : [];
  });
  return near.toSorted((a, b) => a.off - b.off)[0];
}

/** Whether nothing is in front of a place on the parts. */
export function canSee(solids: Solid[], lens: Lens, place: Vector3) {
  const { width, height } = lens;
  const screen = place.clone().project(lens.camera);
  const ray = rayAt(lens, ((screen.x + 1) / 2) * width, ((1 - screen.y) / 2) * height);
  const distance = place.clone().sub(ray.from).dot(ray.way);
  // The faces beside an edge are right there too, so allow for about two pixels.
  const aside = rayAt(lens, ((screen.x + 1) / 2) * width + 2, ((1 - screen.y) / 2) * height);
  const slack = aside.from.addScaledVector(aside.way, distance).distanceTo(place);
  const hit = castRay(solids, ray);
  return !hit || hit.distance >= distance - slack;
}

/** Something at a pixel, and where on it. */
export interface Spotted {
  thing: Thing;
  place: Vector3;
}

/**
 * What is at a pixel. Corners win over edges, and edges over faces. What is hidden behind a face
 * doesn't count, unless you can see through the parts. Corners can be left out.
 */
export function spot(
  solids: Solid[],
  lens: Lens,
  x: number,
  y: number,
  seeThrough = false,
  hasCorners = true,
): Spotted | null {
  const isVisible = ({ place }: Near) => seeThrough || canSee(solids, lens, place);
  const way = lens.camera.getWorldDirection(new Vector3());
  const near = findNear(solids, lens, x, y);
  for (const things of hasCorners ? near : near.slice(1)) {
    const sorted = things.toSorted((a, b) => a.off - b.off);
    const closest = sorted.find(isVisible);
    if (!closest) continue;
    // Seen straight on, things lie exactly behind each other. The front one is the one you see.
    const same = sorted.filter((each) => Math.abs(each.off - closest.off) < SAME_PLACE);
    const front = same.toSorted((a, b) => a.place.dot(way) - b.place.dot(way)).find(isVisible);
    return front ?? closest;
  }
  const ray = rayAt(lens, x, y);
  const hit = castRay(solids, ray);
  const corner = hit && hasCorners && spotNear(solids, lens, x, y, hit);
  if (corner) return corner;
  return hit && { thing: hit.thing, place: ray.from.addScaledVector(ray.way, hit.distance) };
}

/** The same, for when it doesn't matter where on it. */
export const pick = (...at: Parameters<typeof spot>) => spot(...at)?.thing ?? null;

/** The face at a pixel, however close its edges are. */
export function pickFace(solids: Solid[], lens: Lens, x: number, y: number) {
  const thing = castRay(solids, rayAt(lens, x, y))?.thing;
  return thing?.kind === "face" ? thing : null;
}
