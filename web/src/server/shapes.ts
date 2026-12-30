import type { EdgeShape, Exported, FaceShape, PartShape, Shapes } from "./messages";

export interface Face extends FaceShape {
  /** Where its triangles start in the part's list. */
  start: number;
}

export interface Edge extends EdgeShape {
  /** The points along it, three numbers each. */
  line: Float32Array;
}

/** A part as it is drawn. The points and normals of its faces have three numbers each. */
export interface Solid extends Pick<PartShape, "id" | "key" | "volume" | "middle" | "corners"> {
  positions: Float32Array;
  normals: Float32Array;
  /** Where each point is on a texture, in mm: how far right, and how far down. */
  uvs: Float32Array;
  triangles: Uint32Array;
  faces: Face[];
  edges: Edge[];
}

/** What the engine made of one version of a file. */
export interface Solids extends Omit<Shapes, "kind" | "parts"> {
  parts: Solid[];
}

/** The JSON that every binary message starts with, and where the rest of it begins. */
export function readHead(data: ArrayBuffer) {
  const length = new DataView(data).getUint32(0, true);
  const head: Shapes | Exported = JSON.parse(
    new TextDecoder().decode(new Uint8Array(data, 4, length)),
  );
  return { head, next: 4 + length };
}

/**
 * Reads the binary message. The schema says how it is laid out, under `Shapes`. A part that is the
 * same in every way as one of `before` is that same object, so nothing about it is worked out again.
 */
export function readShapes(
  data: ArrayBuffer,
  before: Solid[] = [],
  { head, next } = readHead(data),
): Solids {
  if (head.kind !== "shapes") throw new Error("These aren't shapes.");
  const { parts, kind: _kind, ...rest } = head;
  const known = new Map(before.map((solid) => [solid.key, solid]));

  return {
    ...rest,
    parts: parts.map(({ id, key, volume, middle, points, corners, faces, edges }) => {
      let count = 0;
      const placed = faces.map((face) => {
        const start = count;
        count += face.triangles;
        return { ...face, start };
      });
      const along = edges.reduce((sum, edge) => sum + edge.points, 0);
      const start = next;
      next += (2 * points + count + along) * 12 + points * 8;
      const same = known.get(key);
      if (same) return same;

      // Its own copy, as a part that stays would otherwise hold on to this whole message.
      const numbers = data.slice(start, next);
      let at = 0;
      const take = <Numbers>(
        kind: new (buffer: ArrayBuffer, offset: number, count: number) => Numbers,
        rows: number,
        wide = 3,
      ) => {
        const from = at;
        at += rows * wide * 4;
        return new kind(numbers, from, rows * wide);
      };
      return {
        id,
        key,
        volume,
        middle,
        corners,
        faces: placed,
        positions: take(Float32Array, points),
        normals: take(Float32Array, points),
        uvs: take(Float32Array, points, 2),
        triangles: take(Uint32Array, count),
        edges: edges.map((edge) => ({ ...edge, line: take(Float32Array, edge.points) })),
      };
    }),
  };
}
