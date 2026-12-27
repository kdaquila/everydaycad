import type { EdgeShape, FaceShape, PartShape, Shapes } from "./messages";

export interface Face extends FaceShape {
  /** Where its triangles start in the part's list. */
  start: number;
}

export interface Edge extends EdgeShape {
  /** The points along it, three numbers each. */
  line: Float32Array;
}

/** A part as it is drawn. The points and normals of its faces have three numbers each. */
export interface Solid extends Pick<PartShape, "id" | "volume" | "corners"> {
  positions: Float32Array;
  normals: Float32Array;
  triangles: Uint32Array;
  faces: Face[];
  edges: Edge[];
}

/** What the engine made of one version of a file. */
export interface Solids extends Omit<Shapes, "kind" | "parts"> {
  parts: Solid[];
}

/** Reads the binary message. The schema says how it is laid out, under `Shapes`. */
export function readShapes(data: ArrayBuffer): Solids {
  const length = new DataView(data).getUint32(0, true);
  const { parts, name, revision, sketches, problems }: Shapes = JSON.parse(
    new TextDecoder().decode(new Uint8Array(data, 4, length)),
  );
  let at = 4 + length;
  // These look straight into the message, so nothing is copied.
  const take = <Numbers>(
    kind: new (buffer: ArrayBuffer, offset: number, count: number) => Numbers,
    rows: number,
  ) => {
    const start = at;
    at += rows * 12;
    return new kind(data, start, rows * 3);
  };

  return {
    name,
    revision,
    sketches,
    problems,
    parts: parts.map(({ id, volume, points, corners, faces, edges }) => {
      let count = 0;
      const placed = faces.map((face) => {
        const start = count;
        count += face.triangles;
        return { ...face, start };
      });
      return {
        id,
        volume,
        corners,
        faces: placed,
        positions: take(Float32Array, points),
        normals: take(Float32Array, points),
        triangles: take(Uint32Array, count),
        edges: edges.map((edge) => ({ ...edge, line: take(Float32Array, edge.points) })),
      };
    }),
  };
}
