import { MathUtils, Vector3 } from "three";

import type { Position } from "@/format";
import type { Solid } from "@/server/shapes";
import { type Plane, toSpace } from "@/sketch/plane";

import { endsOf } from "./lean";

/*
 * Where planes, axes, points and coordinate systems lie while they are being made. The engine
 * decides in the end, with the same rules, in `places.py`. The schema says them in words.
 */

/** A line that goes on forever and points one way. */
export interface Line {
  at: Vector3;
  way: Vector3;
  /** How far off the way can be, in radians, if it comes from the points of the view. */
  slack?: number;
}

/** How far apart two directions may be, in radians, and count as one. */
const PARALLEL = 1e-6;
/** The same for two lines that should meet, in millimeters. The view is only drawn this exactly. */
const APART = 1e-3;

/** Things that don't give a plane, axis or point, with the reason in plain words. */
export class NoPlace extends Error {}

export const facing = (at: Vector3, along: Vector3, out: Vector3): Plane => {
  const [x, z] = [along.clone().normalize(), out.clone().normalize()];
  return { at, x, y: z.clone().cross(x), out: z };
};

/** The x of something flat that faces this way, unless it says otherwise. */
export function across(out: Vector3) {
  const along = new Vector3(0, 0, 1).cross(out);
  return along.length() < 1e-9 ? new Vector3(1, 0, 0) : along.normalize();
}

/** Of the two ways a line can point, the one for a line without a start. */
export function upward(way: Vector3) {
  const { x, y, z } = way.clone().normalize();
  // Rounder than in the engine, as the points of the view are.
  const first = [z, x, y].find((size) => Math.abs(size) > 1e-5) ?? 1;
  return new Vector3(x, y, z).multiplyScalar(first > 0 ? 1 : -1);
}

/** The points of the view are only this exact, so a short edge far away points less exactly. */
const slackOf = (points: Vector3[], length: number) =>
  (2 ** -22 * Math.max(...points.map((point) => Math.max(...point.toArray().map(Math.abs))))) /
  length;

/** How close to parallel two things can be before nothing sure can be said about them. */
const limit = (...ways: (Plane | Line)[]) =>
  Math.max(PARALLEL, ...ways.map((way) => (isPlane(way) ? 0 : (way.slack ?? 0))));

/** Along a straight edge, or through the center of a round one. */
export function edgeLine(edge: Solid["edges"][number]): Line | undefined {
  const ends = endsOf(edge);
  if (ends) {
    const [start, end] = ends;
    const way = end.clone().sub(start);
    const slack = slackOf([start, end], way.length());
    return { at: start.clone().lerp(end, 0.5), way: upward(way), slack };
  }
  const { center, line } = edge;
  if (!center) return undefined;
  const points = Array.from({ length: line.length / 3 }, (_, index) =>
    new Vector3().fromArray(line, index * 3),
  );
  // Only from one of these to another. The center is more exact than they are, so a line from there
  // to a level circle isn't quite level.
  const [start] = points;
  const chords = points.map((point) => point.clone().sub(start!));
  const [longest] = chords.toSorted((a, b) => b.length() - a.length());
  const turned = chords.map((chord) => longest!.clone().cross(chord));
  const [way] = turned.toSorted((a, b) => b.length() - a.length());
  if (!way || way.length() === 0) return undefined;
  const slack = slackOf(points, way.length() / longest!.length());
  return { at: new Vector3(...center), way: upward(way), slack };
}

/** A direction, made square to another. Nothing if they are the same. */
function laid(way: Vector3, out: Vector3, least = PARALLEL) {
  const flat = way.clone().addScaledVector(out, -way.dot(out));
  return flat.length() > least ? flat.normalize() : undefined;
}

/** Where two planes meet. */
export function meeting(a: Plane, b: Plane): Line {
  const way = a.out.clone().cross(b.out);
  if (way.length() < PARALLEL) throw new NoPlace("These two are parallel, so they never meet.");
  way.normalize();
  const toward = way.clone().cross(a.out);
  const gap = b.at.clone().sub(a.at).dot(b.out) / toward.dot(b.out);
  return { at: a.at.clone().addScaledVector(toward, gap), way };
}

/** Halfway between two planes, or halfway in the smaller angle between them. */
export function middlePlane(a: Plane, b: Plane): Plane {
  if (a.out.clone().cross(b.out).length() < PARALLEL) {
    const gap = b.at.clone().sub(a.at).dot(a.out);
    return { ...a, at: a.at.clone().addScaledVector(a.out, gap / 2) };
  }
  const isSameWay = a.out.dot(b.out) > PARALLEL;
  const out = a.out
    .clone()
    .addScaledVector(b.out, isSameWay ? 1 : -1)
    .normalize();
  const on = meeting(a, b).at;
  const at = a.at.clone().addScaledVector(out, on.sub(a.at).dot(out));
  return facing(at, laid(a.x, out) ?? across(out), out);
}

export function planeThrough(a: Vector3, b: Vector3, c: Vector3): Plane {
  const [along, other] = [b.clone().sub(a), c.clone().sub(a)];
  const out = along.clone().cross(other);
  const longest = Math.max(along.length(), other.length(), c.distanceTo(b));
  if (longest < 1e-6 || out.length() <= PARALLEL * longest ** 2)
    throw new NoPlace("These three points are in one line, so any plane would do.");
  return facing(a, along, out);
}

export const squarePlane = ({ way }: Line, at: Vector3) => facing(at, across(way), way);

/** Touches a cylinder this many degrees around its axis. */
export function touchingPlane({ at, way }: Line, radius: number, angle: number): Plane {
  const start = across(way);
  const turned = MathUtils.degToRad(angle);
  const out = start
    .clone()
    .multiplyScalar(Math.cos(turned))
    .addScaledVector(way.clone().cross(start), Math.sin(turned));
  return facing(at.clone().addScaledVector(out, radius), way.clone().cross(out), out);
}

export function lineThrough(a: Vector3, b: Vector3): Line {
  const way = b.clone().sub(a);
  if (way.length() < 1e-6)
    throw new NoPlace("These two points are in the same place, so they give no line.");
  return { at: a, way: way.normalize() };
}

export const lifted = (plane: Plane, at: Position, offset: number) =>
  toSpace(plane, at).addScaledVector(plane.out, offset);

const isPlane = (thing: Plane | Line): thing is Plane => "out" in thing;
const wayOf = (thing: Plane | Line) => (isPlane(thing) ? thing.out : thing.way);

/** Where a line goes through a plane, or another line. */
export function crossing(line: Line, other: Plane | Line) {
  const { at, way } = line;
  if (isPlane(other)) {
    const slope = way.dot(other.out);
    if (Math.abs(slope) < limit(line))
      throw new NoPlace("This runs along it, so it never goes through.");
    return at.clone().addScaledVector(way, other.at.clone().sub(at).dot(other.out) / slope);
  }
  const square = way.clone().cross(other.way);
  if (square.length() < limit(line, other))
    throw new NoPlace("These two are parallel, so they never meet.");
  const gap = other.at.clone().sub(at);
  const size = square.lengthSq();
  const here = at.clone().addScaledVector(way, gap.clone().cross(other.way).dot(square) / size);
  const there = other.at
    .clone()
    .addScaledVector(other.way, gap.clone().cross(way).dot(square) / size);
  const apart = here.distanceTo(there);
  if (apart > APART)
    throw new NoPlace(
      `These two pass ${Number(apart.toPrecision(3))} mm apart, so they never meet.`,
    );
  return here.lerp(there, 0.5);
}

/** A point with its own directions, as the plane of its x and y. */
export function coordinateSystem(
  at: Vector3,
  { z, x }: { z?: Plane | Line; x?: Plane | Line },
  reverse: boolean,
  turn: number,
  offset: readonly number[],
): Plane {
  const out = z ? wayOf(z).clone() : new Vector3(0, 0, 1);
  let along = z && isPlane(z) ? z.x.clone() : across(out);
  if (x) {
    const flat = laid(wayOf(x), out, limit(x, ...(z ? [z] : [])));
    if (!flat) throw new NoPlace("x goes the same way as z here. Pick something else for one.");
    along = flat;
  }
  if (reverse) out.negate();
  along.applyAxisAngle(out, MathUtils.degToRad(turn));
  const made = facing(at.clone(), along, out);
  [made.x, made.y, made.out].forEach((way, axis) => made.at.addScaledVector(way, offset[axis]!));
  return made;
}
