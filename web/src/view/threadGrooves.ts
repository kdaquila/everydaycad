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
/** How steep a side is. */
const STEEP = DEPTH / (0.5 - ROOT - CREST);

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
  if (!largest || Math.abs(covered / (FULL * length) - 1) > 1e-4) return undefined;
  const pitch = 1 / Math.abs(perHeight);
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
        return whole.length === made.length ? whole : [];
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
  const places: number[] = [];
  const normals: number[] = [];
  const turns: number[] = [];
  const triangles: number[] = [];

  const turnAt = (angle: number, z: number) => first + z / pitch - (hand * angle) / FULL;
  const columns = angles.map((angle) => ({
    angle,
    cos: Math.cos(angle),
    sin: Math.sin(angle),
    ends: rings.map((ring) => outAt(ring, angle)),
  }));
  type Column = (typeof columns)[number];
  const crestAt = ({ ends }: Column, z: number) =>
    z <= 0 ? ends[0]! : z >= length ? ends[1]! : radius;

  const point = ({ cos, sin }: Column, out: number, z: number, normal: Vector3, turn: number) => {
    places.push(out * cos, out * sin, z);
    normals.push(normal.x, normal.y, normal.z);
    turns.push(turn, 0);
    return places.length / 3 - 1;
  };
  const surfacePoint = (column: Column, z: number, normal: Vector3) => {
    const turn = turnAt(column.angle, z);
    return point(column, crestAt(column, z) + into * depthAt(turn) * pitch, z, normal, turn);
  };
  const [p, q, r, n] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  /** Goes around the way that its normals point, and leaves out what has no size. */
  const triangle = (a: number, b: number, c: number) => {
    p.fromArray(places, a * 3);
    q.fromArray(places, b * 3).sub(p);
    r.fromArray(places, c * 3).sub(p);
    const size = q.cross(r).dot(n.fromArray(normals, a * 3));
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
  const normal = new Vector3();
  for (let whole = from; whole <= to; whole++)
    CORNERS.forEach(([start], index) => {
      const end = CORNERS[index + 1]?.[0] ?? 1 + CREST;
      const lean = index === 0 ? STEEP : index === 2 ? -STEEP : 0;
      const around = (-hand * pitch) / FULL / radius;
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
        const { cos, sin } = column;
        normal
          .set(-into * cos - lean * around * sin, -into * sin + lean * around * cos, lean)
          .normalize();
        const [low, high] = rows[i]!;
        const on = (z: number) => surfacePoint(column, z, normal);
        const now: [number, number] = [on(low), on(high)];
        if (before) band(before, now);
        return (before = now);
      });
    });

  // A small flat wall, where the cylinder ends and the grooves with it.
  [0, length].forEach((z) => {
    normal.set(0, 0, z ? -1 : 1);
    let before: [number, number] | undefined;
    for (const column of columns) {
      const turn = turnAt(column.angle, z);
      const now: [number, number] = [
        point(column, crestAt(column, z), z, normal, Math.round(turn)),
        surfacePoint(column, z, normal),
      ];
      if (before) band(before, now);
      before = now;
    }
  });

  return new BufferGeometry()
    .setAttribute("position", new BufferAttribute(new Float32Array(places), 3))
    .setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3))
    .setAttribute("uv1", new BufferAttribute(new Float32Array(turns), 2))
    .setIndex(new BufferAttribute(new Uint32Array(triangles), 1));
}

const made = new Map<string, WeakRef<BufferGeometry>>();

/** The grooves of a thread, at its own place. Threads that are the same share them. */
export function groovesOf(thread: RoundThread): BufferGeometry {
  const known = made.get(thread.key)?.deref();
  if (known) return known;
  const grooves = makeGrooves(thread);
  made.set(thread.key, new WeakRef(grooves));
  return grooves;
}

/** From how many pixels for a turn on there are grooves. Going back takes a little less, so that it doesn't flicker. */
const [CLOSE, STILL_CLOSE] = [5, 4];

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
