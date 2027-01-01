import {
  BufferAttribute,
  BufferGeometry,
  Frustum,
  Matrix4,
  OrthographicCamera,
  type PerspectiveCamera,
  Sphere,
  Vector3,
} from "three";

import { type Face, type Solid, threadStart } from "@/server/shapes";

import { groovesFit } from "./groovesFit";

/*
 * Real grooves for a thread that is close to the camera. They are only ever drawn: the part stays a plain cylinder, and
 * the mouse, the edges and a section view go by that.
 *
 * They go by the same `turns` as the flat pattern, so each crest and root is where the pattern has it. The cylinder is
 * at the crests, and the grooves go into the part. Only a plain, whole cylinder gets them.
 */

/** How much of a turn is flat, on each side of the middle of the crest and the root. As in `thread_pattern.py`. */
const [CREST, ROOT] = [0.03, 0.025];
/** How deep a groove is, for the pitch. */
const DEPTH = 0.55;
/** How much light gets to the bottom of a groove. Realistic can't work that out by itself, but a render does. */
const DIM = 0.45;
/** How much of the radius of a rod a groove may take. A coarse one on a thin rod would meet the other side. */
const MOST_OF_ROD = 0.6;
/** One flat piece covers no more than this much of a turn, in radians. */
const FINEST = 0.14;
/** A longer thread stays flat, as its grooves would be too much to draw. */
const MOST_TURNS = 400;

/** The corners of the outline of a turn: how far along it is, and how deep, both for the pitch. */
const CORNERS = [
  [CREST, 0],
  [0.5 - ROOT, DEPTH],
  [0.5 + ROOT, DEPTH],
  [1 - CREST, 0],
] as const;
/** How steep a side is, and how steep it seems in the flat pattern, which is `STEEPEST` in `thread_pattern.py`. */
const STEEP = DEPTH / (0.5 - ROOT - CREST);
const SEEMS = Math.tan((42 * Math.PI) / 180);
/** How far the wall at an end leans inwards, for its depth. In one plane with the end, it would show through. */
const SLANT = 0.1;

/** How deep the thread is there, for the pitch. */
function depthAt(turn: number) {
  const far = Math.abs(turn - Math.round(turn)); // from the middle of the crest
  return Math.min(Math.max(far - CREST, 0) * STEEP, DEPTH);
}

/** The flat pieces around an end of the face: at which angles they meet, and how far out. */
type Ring = { angle: number; out: number }[];

/** A thread on a plain, whole cylinder. Its own place has the axis as z, and starts at z = 0. */
export interface RoundThread {
  /** The same for threads that have the same grooves, wherever they are. */
  key: string;
  /** Which face of the solid it is on. */
  face: number;
  /** From its own place to that of the part. */
  matrix: Matrix4;
  radius: number;
  length: number;
  pitch: number;
  /** The ball around it, where the part is. */
  around: Sphere;
  isHole: boolean;
  /** -1 if it is left-handed, or else 1. */
  hand: number;
  /** Which turn it is at z = 0, where x points. */
  first: number;
  rings: [Ring, Ring];
}

const FULL = 2 * Math.PI;
const wrapped = (angle: number) => angle - FULL * Math.round(angle / FULL);

/** The triangles that hang together. The engine gives each thread points of its own. */
function pieces(triangles: Uint32Array) {
  const over = new Map<number, number>();
  const topOf = (point: number) => {
    let top = point;
    for (let next = over.get(top); next !== undefined && next !== top; next = over.get(top))
      top = next;
    over.set(point, top);
    return top;
  };
  for (let at = 0; at < triangles.length; at += 3) {
    const top = topOf(triangles[at]!);
    over.set(topOf(triangles[at + 1]!), top);
    over.set(topOf(triangles[at + 2]!), top);
  }
  const found = new Map<number, number[]>();
  for (let at = 0; at < triangles.length; at += 3) {
    const top = topOf(triangles[at]!);
    if (!found.has(top)) found.set(top, []);
    found.get(top)!.push(triangles[at]!, triangles[at + 1]!, triangles[at + 2]!);
  }
  return [...found.values()];
}

/** The line that the axis is on, and which way it goes. */
function axisOf({ positions, normals, triangles }: Solid, face: Face) {
  if (!face.axis || !face.radius) return undefined;
  const from = face.start * 3;
  // The first points are the ones that the engine didn't make by cutting, so they are right on the cylinder.
  const point = triangles
    .subarray(from, from + face.triangles * 3)
    .reduce((least, each) => Math.min(least, each), Infinity);
  const out = new Vector3().fromArray(normals, point * 3).normalize();
  const at = new Vector3().fromArray(positions, point * 3);
  at.addScaledVector(out, face.hollow ? face.radius : -face.radius);
  return { at, way: new Vector3(...face.axis).normalize() };
}

/** What is threaded in one go, if that is all the way around, with nothing cut out of it. */
function wholeThread(solid: Solid, index: number, corners: number[]): RoundThread | undefined {
  const face = solid.faces[index]!;
  const axis = axisOf(solid, face);
  if (!axis) return undefined;
  const { at, way } = axis;
  const radius = face.radius!;
  const { positions, turns } = solid;

  const point = new Vector3();
  const heights = new Map<number, number>();
  for (const corner of corners)
    if (!heights.has(corner))
      heights.set(
        corner,
        point
          .fromArray(positions, corner * 3)
          .sub(at)
          .dot(way),
      );
  let [low, high] = [Infinity, -Infinity];
  for (const height of heights.values()) {
    low = Math.min(low, height);
    high = Math.max(high, height);
  }
  const length = high - low;
  const near = 1e-4 * Math.max(radius, length);

  // Which way x points goes by the thread, so that copies in other places come to the same.
  const flat = (corner: number) =>
    point
      .fromArray(positions, corner * 3)
      .sub(at)
      .addScaledVector(way, -heights.get(corner)!);
  const start = corners.find((corner) => heights.get(corner)! < low + near)!;
  const x = flat(start).clone().normalize();
  const y = way.clone().cross(x);
  const places = new Map(
    [...heights.keys()].map((corner) => {
      const out = flat(corner);
      return [corner, { angle: Math.atan2(out.dot(y), out.dot(x)), out: out.length() }];
    }),
  );

  // How much of the cylinder there is, and how the turns go up, from the largest triangle.
  let [covered, largest] = [0, 0];
  let [perHeight, perAngle] = [0, 0];
  for (let i = 0; i < corners.length; i += 3) {
    const [a, b, c] = [corners[i]!, corners[i + 1]!, corners[i + 2]!];
    const [h1, h2] = [b, c].map((each) => heights.get(each)! - heights.get(a)!);
    const [a1, a2] = [b, c].map((each) => wrapped(places.get(each)!.angle - places.get(a)!.angle));
    const [t1, t2] = [b, c].map((each) => turns![each * 2]! - turns![a * 2]!);
    const size = h1! * a2! - h2! * a1!;
    covered += Math.abs(size) / 2;
    if (Math.abs(size) <= largest) continue;
    largest = Math.abs(size);
    perHeight = (t1! * a2! - t2! * a1!) / size;
    perAngle = (h1! * t2! - h2! * t1!) / size;
  }
  // Only as much as the points are rounded may be missing, or a small hole would be drawn over.
  const rounding = 2e-6 * (at.length() + length + radius);
  if (!largest || Math.abs(covered / FULL - length) > rounding) return undefined;
  const pitch = 1 / Math.abs(perHeight);
  if (!face.hollow && DEPTH * pitch > MOST_OF_ROD * radius) return undefined;
  if (length / pitch > MOST_TURNS || Math.abs(Math.abs(perAngle) * FULL - 1) > 0.01)
    return undefined;
  // Seen along the other way of the axis, it turns the same way.
  const hand = perHeight * perAngle < 0 ? 1 : -1;
  const sign = Math.sign(perHeight);
  const first = sign * (turns![start * 2]! - perHeight * (heights.get(start)! - low));

  const ring = (height: number): Ring => {
    const found: Ring = [];
    for (const [corner, { angle, out }] of places)
      if (Math.abs(heights.get(corner)! - height) < near)
        found.push({ angle: angle < -1e-4 ? angle + FULL : Math.max(angle, 0), out });
    return found
      .toSorted((one, other) => one.angle - other.angle)
      .filter(({ angle }, i, all) => !i || angle - all[i - 1]!.angle > 1e-4);
  };
  const rings: [Ring, Ring] = [ring(low), ring(high)];
  const origin = at.clone().addScaledVector(way, low);
  return {
    key: [
      radius,
      length,
      pitch,
      hand,
      Number(Boolean(face.hollow)),
      first - Math.floor(first + 1e-3),
      ...rings.flatMap((each) => each.flatMap(({ angle, out }) => [angle, out])),
    ]
      .map((value) => value.toFixed(3))
      .join(" "),
    face: index,
    matrix: new Matrix4().makeBasis(x, y, way).setPosition(origin),
    radius,
    length,
    pitch,
    around: new Sphere(
      origin.clone().addScaledVector(way, length / 2),
      Math.hypot(radius, length / 2),
    ),
    isHole: Boolean(face.hollow),
    hand,
    first,
    rings,
  };
}

const found = new WeakMap<Solid, RoundThread[]>();

/** The threads of a part that can have grooves. A face is left out unless all of its threads can. */
export function roundThreads(solid: Solid): RoundThread[] {
  const known = found.get(solid);
  if (known) return known;
  const threads = solid.turns
    ? solid.faces.flatMap((face, index) => {
        const [from, end] = [threadStart(solid, face), face.start + face.triangles];
        if (from === end) return [];
        const made = pieces(solid.triangles.subarray(from * 3, end * 3)).map((corners) =>
          wholeThread(solid, index, corners),
        );
        const whole = made.filter((each) => each !== undefined);
        const fits = (each: RoundThread) => groovesFit(solid, each, DEPTH * each.pitch);
        return whole.length === made.length && whole.every(fits) ? whole : [];
      })
    : [];
  found.set(solid, threads);
  return threads;
}

/** How far out the flat pieces of a ring are at an angle. */
function outAt(ring: Ring, angle: number) {
  const next = ring.findIndex((each) => each.angle > angle);
  const from = ring.at(next < 0 ? -1 : next - 1)!;
  const to = ring[next < 0 ? 0 : next]!;
  const before = angle - from.angle;
  const after = (next < 0 ? FULL : 0) + to.angle - angle;
  const wide = from.out * Math.sin(before) + to.out * Math.sin(after);
  return wide > 1e-9 ? (from.out * to.out * Math.sin(before + after)) / wide : from.out;
}

/** Where the flat pieces meet. Both rings have a say, so that there is no gap where the thread ends. */
function anglesOf(rings: [Ring, Ring]) {
  const both = [...rings.flat().map(({ angle }) => angle), FULL].toSorted((a, b) => a - b);
  const angles = [0];
  for (const angle of both) {
    const from = angles.at(-1)!;
    if (angle - from < 1e-4) continue;
    const count = Math.ceil((angle - from) / FINEST);
    for (let i = 1; i <= count; i++) angles.push(from + ((angle - from) * i) / count);
  }
  return angles;
}

/** The grooves of a thread, at its own place. */
function makeGrooves({ radius, length, pitch, isHole, hand, first, rings }: RoundThread) {
  const angles = anglesOf(rings);
  const into = isHole ? 1 : -1;
  // Each twice: as it is in the flat pattern, and with real grooves.
  const places: [number[], number[]] = [[], []];
  const normals: [number[], number[]] = [[], []];
  const turns: number[] = [];
  const lights: number[] = [];
  const triangles: number[] = [];

  const turnAt = (angle: number, z: number) => first + z / pitch - (hand * angle) / FULL;
  const normal = new Vector3();
  const columns = angles.map((angle) => ({
    angle,
    cos: Math.cos(angle),
    sin: Math.sin(angle),
    ends: rings.map((ring) => outAt(ring, angle)),
  }));
  type Column = (typeof columns)[number];
  // As far in as the walls lean, or the grooves wouldn't meet them.
  const rim = SLANT * DEPTH * pitch * 1.001;
  const crestAt = ({ ends }: Column, z: number) =>
    z <= rim ? ends[0]! : z >= length - rim ? ends[1]! : radius;

  /** `z` is where it is on the thread, before the slant of an end. */
  const point = (column: Column, z: number, depth: number, lean: number, wall = 0) => {
    const { cos, sin } = column;
    const crest = crestAt(column, z);
    const out = crest + into * depth * pitch;
    const slant = SLANT * depth * pitch;
    const place = [out * cos, out * sin, Math.min(Math.max(z, slant), length - slant)];
    [[crest * cos, crest * sin, z], place].forEach((each, at) => places[at]!.push(...each));
    [SEEMS, STEEP].forEach((steep, at) => {
      const around = (-hand * pitch * lean * steep) / FULL / radius;
      if (wall) normal.set(0, 0, wall);
      else
        normal
          .set(-into * cos - around * sin, -into * sin + around * cos, lean * steep)
          .normalize();
      normals[at]!.push(normal.x, normal.y, normal.z);
    });
    turns.push(turnAt(column.angle, z), 0);
    const light = 1 - ((1 - DIM) * depth) / DEPTH;
    lights.push(light, light, light);
    return turns.length / 2 - 1;
  };
  const depthOn = ({ angle }: Column, z: number) => depthAt(turnAt(angle, z));
  const [p, q, r, n] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  /** Goes around the way that its normals point, and leaves out what has no size. */
  const triangle = (a: number, b: number, c: number) => {
    p.fromArray(places[1], a * 3);
    q.fromArray(places[1], b * 3).sub(p);
    r.fromArray(places[1], c * 3).sub(p);
    const size = q.cross(r).dot(n.fromArray(normals[1], a * 3));
    if (Math.abs(size) < 1e-12 * radius * radius) return;
    triangles.push(a, ...(size > 0 ? [b, c] : [c, b]));
  };

  const band = ([a, b]: [number, number], [c, d]: [number, number]) => {
    triangle(a, c, d);
    triangle(a, d, b);
  };

  // Each side and each flat piece is a strip of its own, as the edges between them are sharp.
  const from = Math.floor(turnAt(hand > 0 ? FULL : 0, 0)) - 1;
  const to = Math.ceil(turnAt(hand > 0 ? 0 : FULL, length)) + 1;
  for (let whole = from; whole <= to; whole++)
    CORNERS.forEach(([start], index) => {
      const end = CORNERS[index + 1]?.[0] ?? 1 + CREST;
      const lean = index === 0 ? 1 : index === 2 ? -1 : 0;
      const rows = columns.map(({ angle }) => {
        const [low, high] = [start, end].map((along) => {
          const z = (whole + along - turnAt(angle, 0)) * pitch;
          return Math.min(Math.max(z, 0), length);
        });
        return [low!, high!] as const;
      });
      const isOpen = (i: number) => rows[i] !== undefined && rows[i][0] < rows[i][1];
      let before: [number, number] | undefined;
      columns.forEach((column, i) => {
        // Past an end, both of its points are at the same place.
        if (!isOpen(i - 1) && !isOpen(i) && !isOpen(i + 1)) return (before = undefined);
        const [low, high] = rows[i]!;
        const on = (z: number) => point(column, z, depthOn(column, z), lean);
        const now: [number, number] = [on(low), on(high)];
        if (before) band(before, now);
        return (before = now);
      });
    });

  // A small flat wall, where the cylinder ends and the grooves with it.
  for (const z of [0, length]) {
    const wall = z ? -1 : 1;
    let before: [number, number] | undefined;
    for (const column of columns) {
      const now: [number, number] = [
        point(column, z, 0, 0, wall),
        point(column, z, depthOn(column, z), 0, wall),
      ];
      if (before) band(before, now);
      before = now;
    }
  }
  return { places, normals, turns, lights, triangles };
}

const numbers = (values: number[], wide: number) =>
  new BufferAttribute(new Float32Array(values), wide);

/** The grooves of a thread, at its own place, as deep as they get. */
export function deepGrooves(thread: RoundThread) {
  const { places, normals, turns, triangles } = makeGrooves(thread);
  return new BufferGeometry()
    .setAttribute("position", numbers(places[1], 3))
    .setAttribute("normal", numbers(normals[1], 3))
    .setAttribute("uv1", numbers(turns, 2))
    .setIndex(triangles);
}

/** The same, but flat like the pattern, with the deep ones to morph to. Those are darker farther down. */
function growingGrooves(thread: RoundThread) {
  const { places, normals, turns, lights, triangles } = makeGrooves(thread);
  const grooves = new BufferGeometry()
    .setAttribute("position", numbers(places[0], 3))
    .setAttribute("normal", numbers(normals[0], 3))
    .setAttribute("uv1", numbers(turns, 2))
    .setIndex(triangles);
  grooves.setAttribute("color", numbers(Array<number>(lights.length).fill(1), 3));
  grooves.morphAttributes.color = [numbers(lights, 3)];
  grooves.morphAttributes.position = [numbers(places[1], 3)];
  grooves.morphAttributes.normal = [numbers(normals[1], 3)];
  return grooves;
}

const made = new Map<string, BufferGeometry>();
const users = new WeakMap<BufferGeometry, number>();

/** For the 3D view. Threads that are the same share them, wherever they are. */
export function groovesOf(thread: RoundThread): BufferGeometry {
  const known = made.get(thread.key);
  if (known) return known;
  const grooves = growingGrooves(thread);
  made.set(thread.key, grooves);
  return grooves;
}

/** Whoever draws them says so, and gets back how to stop. After the last one they go, also from the graphics card. */
export function holdGrooves(key: string, grooves: BufferGeometry) {
  made.set(key, grooves);
  users.set(grooves, (users.get(grooves) ?? 0) + 1);
  return () => {
    const left = users.get(grooves)! - 1;
    users.set(grooves, left);
    if (left) return;
    grooves.dispose();
    if (made.get(key) === grooves) made.delete(key);
  };
}

/**
 * From how many pixels for a turn on there are grooves, and when they are as deep as they get. They start out flat, so
 * nobody sees where the pattern ends. Going back takes a little less, so that it doesn't flicker.
 */
const [CLOSE, STILL_CLOSE, DEEP] = [5, 4, 14];

/** How many pixels one turn is, where the thread is nearest to the camera. */
function pixelsPerTurn(
  { matrix, radius, length, pitch }: RoundThread,
  toWorld: Matrix4,
  camera: PerspectiveCamera | OrthographicCamera,
  height: number,
) {
  if (camera instanceof OrthographicCamera)
    return (pitch * height * camera.zoom) / (camera.top - camera.bottom);
  const { x, y, z } = camera.position
    .clone()
    .applyMatrix4(new Matrix4().multiplyMatrices(toWorld, matrix).invert());
  const away = Math.hypot(
    Math.max(Math.abs(Math.hypot(x, y) - radius), camera.near),
    Math.max(-z, z - length, 0),
  );
  const slope = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
  return (pitch * height) / (2 * away * slope);
}

/**
 * The names of the faces with threads that are in view and close enough for grooves. `height` is that of the picture, in
 * pixels, and `before` what this came to the last time.
 */
export function closeFaces(
  solid: Solid,
  toWorld: Matrix4,
  camera: PerspectiveCamera | OrthographicCamera,
  height: number,
  before?: ReadonlySet<string>,
): ReadonlySet<string> {
  const threads = roundThreads(solid);
  const seen = new Frustum().setFromProjectionMatrix(
    new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
  const close = new Set<string>();
  for (const thread of threads) {
    const { name } = solid.faces[thread.face]!;
    const was = before?.has(name);
    // Those that go out of view keep them, as they cost nothing there.
    const isSeen = was || seen.intersectsSphere(thread.around.clone().applyMatrix4(toWorld));
    if (!isSeen) continue;
    if (pixelsPerTurn(thread, toWorld, camera, height) >= (was ? STILL_CLOSE : CLOSE))
      close.add(name);
  }
  return close;
}

export const threadsOn = (solid: Solid, faces: ReadonlySet<string>) =>
  faces.size ? roundThreads(solid).filter(({ face }) => faces.has(solid.faces[face]!.name)) : [];

/** How deep the grooves are at that distance, from 0 to 1. */
export const growth = (...of: Parameters<typeof pixelsPerTurn>) =>
  Math.min(Math.max((pixelsPerTurn(...of) - CLOSE) / (DEEP - CLOSE), 0), 1);
