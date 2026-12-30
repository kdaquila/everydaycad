import { Vector3 } from "three";

import type { Face, Solid } from "@/server/shapes";

/** A face at an end of a round one, where a thread can start. */
export interface End {
  name: string;
  /** Whether a screw can go in or out there. The other way, there is a head or a floor. */
  isFree: boolean;
}

/** Whether a cylinder is what this face is. */
export const isRound = (face: Face | undefined): face is Face & { axis: Place; center: Place } =>
  face?.radius !== undefined && face.axis !== undefined && face.center !== undefined;

type Place = [number, number, number];

/** The faces at the ends of a round one, those where a thread most likely starts first. */
export function endsOf(solid: Solid | undefined, face: Face | undefined): End[] {
  if (!solid || !isRound(face)) return [];
  const own = solid.faces.indexOf(face);
  const axis = new Vector3(...face.axis);
  const middle = axis.dot(new Vector3(...face.center));
  const point = new Vector3();
  /** How far along the axis some points are from the middle. */
  const heights = (line: ArrayLike<number>) =>
    Array.from(
      { length: line.length / 3 },
      (_, at) => point.fromArray(line, at * 3).dot(axis) - middle,
    );

  const around = new Map<number, number[]>();
  for (const { faces, line } of solid.edges) {
    const other = faces.includes(own) ? faces.find((each) => each !== own) : undefined;
    if (other !== undefined) around.set(other, [...(around.get(other) ?? []), ...heights(line)]);
  }
  const half = Math.max(...[...around.values()].flat().map(Math.abs), 0);
  const near = 0.02 * half + 1e-4;
  return [...around]
    .flatMap(([at, found]) => {
      const [low, high] = [Math.min(...found) < near - half, Math.max(...found) > half - near];
      const other = solid.faces[at];
      // One that goes along all of it, such as a flat, isn't at an end.
      if (low === high || !other) return [];
      const outward = facing(solid, other).dot(axis) * (high ? 1 : -1);
      return [{ name: other.name, isFree: outward > 1e-3 }];
    })
    .toSorted((a, b) => Number(b.isFree) - Number(a.isFree));
}

/** Which way a face looks, on the whole. */
function facing({ normals, triangles }: Solid, { start, triangles: count }: Face) {
  const sum = new Vector3();
  const one = new Vector3();
  for (let at = start * 3; at < (start + count) * 3; at++)
    sum.add(one.fromArray(normals, triangles[at]! * 3));
  return sum.normalize();
}
