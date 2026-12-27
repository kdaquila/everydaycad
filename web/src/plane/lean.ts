import { MathUtils, Vector3 } from "three";

import type { Position } from "@/format";
import type { Solid } from "@/server/shapes";
import { type Plane, planeOf, toSpace } from "@/sketch/plane";

/*
 * Where a plane lies while it is being made. The engine decides in the end, with the same rules, in
 * `places.py`. The schema says them in words, under `LeanPlace`.
 */

/** Closer together than this, in millimeters, two places are the same. */
const SAME = 1e-3;

const facing = (at: Vector3, along: Vector3, out: Vector3): Plane => {
  const x = along.clone().normalize();
  return { at, x, y: out.clone().cross(x), out };
};

/** Along a line of a sketch on this plane, with y to its left. */
export function linePlane(plane: Plane, start: Position, end: Position): Plane | undefined {
  const at = toSpace(plane, start);
  const along = toSpace(plane, end).sub(at);
  return along.length() > 1e-9 ? facing(at, along, plane.out) : undefined;
}

/** The two ends of an edge, or nothing if it isn't straight. */
export function endsOf({ line, closed }: Solid["edges"][number]) {
  const [start, end] = [0, line.length - 3].map((at) => new Vector3().fromArray(line, at));
  if (closed || !start || !end) return undefined;
  const way = end.clone().sub(start).normalize();
  const point = new Vector3();
  for (let i = 3; i < line.length - 3; i += 3) {
    const off = point.fromArray(line, i).sub(start);
    if (off.addScaledVector(way, -off.dot(way)).length() > SAME) return undefined;
  }
  return [start, end] as const;
}

/** Along a straight edge of a flat face, with that face on the left. */
export function edgePlane(solid: Solid, edge: number, face: number): Plane | undefined {
  const line = solid.edges[edge];
  const side = solid.faces[face];
  const ends = line && endsOf(line);
  if (!side?.plane || !ends) return undefined;
  const { out } = planeOf(side.plane);
  const [start, end] = ends;
  const along = end.clone().sub(start);
  const left = out.clone().cross(along).normalize();
  // The face lies on the side of the triangle that has part of this edge as one of its own.
  const corner = (index: number) =>
    new Vector3().fromArray(solid.positions, solid.triangles[index]! * 3);
  const length = along.length();
  const way = along.clone().divideScalar(length);
  const isOn = (point: Vector3) => {
    const off = point.clone().sub(start);
    const part = off.dot(way);
    return part > -SAME && part < length + SAME && off.addScaledVector(way, -part).length() < SAME;
  };
  for (let i = side.start * 3; i < (side.start + side.triangles) * 3; i += 3) {
    const corners = [corner(i), corner(i + 1), corner(i + 2)];
    const others = corners.filter((point) => !isOn(point));
    if (others.length !== 1) continue;
    return others[0]!.clone().sub(start).dot(left) > 0
      ? facing(start, along, out)
      : facing(end, along.negate(), out);
  }
  return undefined;
}

/** What is wrong with these angles, in the words of `lean_problem` in `format.py`, or nothing. */
export function leanProblem(towardX: number, towardY: number) {
  const furthest = Math.max(Math.abs(towardX), Math.abs(towardY));
  if (towardX && towardY && furthest >= 90)
    return "To lean both ways, each angle has to be between -90 and 90 degrees.";
  return furthest > 180 ? "This has to be from -180 to 180 degrees." : undefined;
}

/** A plane that leans away from another one by these angles, about this point. */
export function leaning(
  base: Plane,
  at: Position,
  towardX: number,
  towardY: number,
  offset = 0,
): Plane {
  const [a, b] = [MathUtils.degToRad(towardX), MathUtils.degToRad(towardY)];
  // If one of them is 0, the other can be a right angle or more.
  const out =
    towardX && towardY
      ? new Vector3(Math.tan(a), Math.tan(b), 1).normalize()
      : new Vector3(Math.sin(a), Math.sin(b), Math.cos(a) * Math.cos(b));
  const turned = ({ x, y, z }: Vector3) =>
    new Vector3()
      .addScaledVector(base.x, x)
      .addScaledVector(base.y, y)
      .addScaledVector(base.out, z);
  const middle = toSpace(base, at).addScaledVector(base.out, offset);
  return facing(middle, turned(new Vector3(Math.cos(a), 0, -Math.sin(a))), turned(out));
}
