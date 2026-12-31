import { Vector3 } from "three";

import { isWay, wordsFor } from "@/model/fits";
import { isOnlyCounted } from "@/model/selection";
import type { Edge, Face, Solid } from "@/server/shapes";

import type { Plane } from "./plane";

/*
 * The side lines of cylinders and cones: where they curve out of sight, as a sketch sees them. There is
 * no edge there, but a sketch always has the same direction to look in, so they can be worked out. The
 * name of one is that of the face, and which side of its axis it is on, by the axes of the document:
 * `head/o1[side x]`. `sides.py` in the engine does the same, and `sides.python.test.ts` compares them.
 */

/** The axis points straight at the sketch, in radians. The numbers of the page are rounded ones. */
const LOOKS_ALONG = 1e-5;
/** How far the two lines of a cone are apart at least, for how wide it is. As in the engine. */
const APART = 1e-3;
/**
 * How far beside the line the face still counts, in millimeters, as it can end right there. It has to
 * be more than drawn points can be off, which are 32-bit numbers.
 */
const BESIDE = 1e-4;
const DRAWN = 4e-7;
/** Gaps and pieces smaller than this only come from how a curve is drawn, in millimeters. */
const SHORTEST = 2e-3;

export const IN_PIECES =
  "This side line is in several pieces, so Project can't tell which one is meant. A constraint or a dimension to it does work.";

export type Stretch = [Vector3, Vector3];

export interface SideLine {
  name: string;
  /** What there is of it. Several if something was cut out of it. */
  stretches: Stretch[];
}

/** What a name says about a side line. */
export interface OnSide {
  face: string;
  toward: string;
}

const SIDE = /^(.+)\[side (-?[xyz](?: and -?[xyz])*)\]$/;

/** What this says about a side line, or nothing if it isn't the name of one. */
export function readSide(name: string): OnSide | undefined {
  const [, face, toward] = SIDE.exec(name) ?? [];
  const axes = toward?.match(/[xyz]/g);
  // Each axis goes in once: nothing is on the sides x and -x.
  return face && toward && axes?.length === new Set(axes).size ? { face, toward } : undefined;
}

/** Whether two names say the same side. The words change where the direction is halfway between two. */
export function isSameSide(a: string, b: string) {
  const [one, other] = [readSide(a), readSide(b)];
  if (!one || !other || one.face !== other.face) return false;
  const said = [0, 0, 0];
  for (const word of other.toward.split(" and "))
    said["xyz".indexOf(word.at(-1)!)] = word.startsWith("-") ? -1 : 1;
  return isWay(one.toward, said, 0);
}

/** A cylinder or a cone: its radius at a place on its axis, and how much that grows on the way. */
interface Turned {
  at: Vector3;
  axis: Vector3;
  radius: number;
  slope: number;
}

function turnedOf({ axis, center, radius, cone }: Face): Turned | undefined {
  if (cone)
    return {
      ...cone,
      at: new Vector3(...cone.at),
      axis: new Vector3(...cone.axis),
    };
  if (!axis || !center || radius === undefined) return undefined;
  return { at: new Vector3(...center), axis: new Vector3(...axis).normalize(), radius, slope: 0 };
}

/** Both sides, and which way from the axis the line on each is. */
function bothSides({ axis, slope }: Turned, plane: Plane) {
  const ahead = axis.dot(plane.out);
  const flat = plane.out.clone().addScaledVector(axis, -ahead);
  const size = flat.length();
  if (size <= LOOKS_ALONG) return [];
  flat.divideScalar(size);
  // On those lines the surface faces square to the way that the sketch looks.
  const part = (slope * ahead) / size;
  if (part ** 2 >= 1 - APART ** 2) return [];
  const toward = axis.clone().cross(flat);
  const aside = Math.sqrt(1 - part ** 2);
  return [toward, toward.clone().negate()].map((way) => ({
    way,
    out: flat.clone().multiplyScalar(part).addScaledVector(way, aside),
  }));
}

/**
 * How far along the axis the edges of a face cross a line on it, and so where the face starts and ends
 * there. `off` is how far beside the line to look.
 */
function reachOf(edges: Edge[], { at, axis }: Turned, out: Vector3, off: number) {
  const beside = axis.clone().cross(out);
  const found: number[] = [];
  const [here, there] = [new Vector3(), new Vector3()];
  for (const { line } of edges)
    for (let i = 3; i < line.length; i += 3) {
      here.fromArray(line, i - 3).sub(at);
      there.fromArray(line, i).sub(at);
      const [a, b] = [here.dot(beside) - off, there.dot(beside) - off];
      if (a >= 0 === b >= 0) continue;
      here.lerp(there, a / (a - b));
      // The other side of the axis is another line.
      if (here.dot(out) > 0) found.push(here.dot(axis));
    }
  return found.toSorted((a, b) => a - b);
}

function stretchesOf(edges: Edge[], thing: Turned, out: Vector3): Stretch[] {
  const { at, axis, radius, slope } = thing;
  const off = Math.max(BESIDE, DRAWN * (at.length() + radius));
  // A face can end right at this line, so what is on either side of it counts.
  const spans = [off, -off].flatMap((each) => {
    const reach = reachOf(edges, thing, out, each);
    // A cone that comes to a point has no edge there.
    if (reach.length % 2 && slope) reach.push(-radius / slope);
    const sorted = reach.toSorted((a, b) => a - b);
    return Array.from({ length: Math.floor(sorted.length / 2) }, (_, pair) => ({
      low: sorted[pair * 2]!,
      high: sorted[pair * 2 + 1]!,
    }));
  });
  const joined: { low: number; high: number }[] = [];
  for (const span of spans.toSorted((a, b) => a.low - b.low)) {
    const last = joined.at(-1);
    if (last && span.low <= last.high + SHORTEST) last.high = Math.max(last.high, span.high);
    else joined.push({ ...span });
  }
  const place = (far: number) =>
    at
      .clone()
      .addScaledVector(axis, far)
      .addScaledVector(out, radius + slope * far);
  return joined
    .filter(({ low, high }) => high - low > SHORTEST)
    .map(({ low, high }): Stretch => [place(low), place(high)]);
}

/** The edges around each face. A part can have many holes, and every one of them asks this. */
const around = new WeakMap<Solid, Edge[][]>();

export function edgesOf(solid: Solid, face: Face) {
  let known = around.get(solid);
  if (!known) {
    known = solid.faces.map(() => []);
    for (const edge of solid.edges) for (const at of new Set(edge.faces)) known[at]?.push(edge);
    around.set(solid, known);
  }
  return known[solid.faces.indexOf(face)] ?? [];
}

/** The side lines of a face that a sketch on this plane sees. */
export function sidesOf(plane: Plane, solid: Solid, face: Face): SideLine[] {
  const thing = turnedOf(face);
  if (!thing || isOnlyCounted(face.name)) return [];
  const both = bothSides(thing, plane);
  const edges = both.length ? edgesOf(solid, face) : [];
  return both.flatMap(({ way, out }) => {
    const stretches = stretchesOf(edges, thing, out);
    const name = `${face.name}[side ${wordsFor(way.toArray())}]`;
    return stretches.length ? [{ name, stretches }] : [];
  });
}

/** What there is of the side line that a name says, or nothing if a sketch on this plane has no such line. */
export function sideCalled(plane: Plane, parts: Solid[], { face: called, toward }: OnSide) {
  for (const solid of parts) {
    const face = solid.faces.find(({ name }) => name === called);
    const thing = face && turnedOf(face);
    if (!thing) continue;
    // They are opposite each other, so never two of them.
    const side = bothSides(thing, plane).find(({ way }) => isWay(toward, way.toArray()));
    const stretches = side ? stretchesOf(edgesOf(solid, face), thing, side.out) : [];
    return stretches.length ? stretches : undefined;
  }
  return undefined;
}
