import type { PlaneShape, Problem, Shapes } from "@/server/messages";
import type { Solid } from "@/server/shapes";

type Place = [number, number, number];

const square = (z: number): Place[] => [
  [0, 0, z],
  [10, 0, z],
  [10, 10, z],
  [0, 10, z],
];

/**
 * The top (at z = 10) and bottom of a 10 mm cube, with an edge and a corner of each. Two of its sides
 * are there by name only.
 */
export function solidForTest(id = "plate"): Solid {
  const [TOP, BOTTOM, L1, L2] = [0, 1, 2, 3];
  const face = (side: string, start: number, triangles: number, beside: number[]) => ({
    name: `${id}/${side}`,
    names: [`${id}/${side}`],
    lasting: true,
    area: 100,
    triangles,
    start,
    beside,
  });
  const edge = (side: string, z: number) => ({
    name: `${id}/l1 & ${id}/${side}`,
    lasting: true,
    length: 10,
    closed: false,
    names: [],
    faces: [L1, side === "top" ? TOP : BOTTOM],
    beside: [L2],
    points: 2,
    line: new Float32Array([0, 0, z, 10, 0, z]),
  });
  const corner = (side: string, at: Place) => ({
    name: `${id}/l1 & ${id}/l2 & ${id}/${side}`,
    lasting: true,
    at,
    faces: [L1, L2, side === "top" ? TOP : BOTTOM],
    beside: [],
  });
  return {
    id,
    key: `${id} 1`,
    volume: 1000,
    middle: [5, 5, 5],
    positions: new Float32Array([...square(10), ...square(0)].flat()),
    normals: new Float32Array(24),
    uvs: new Float32Array([...square(10), ...square(0)].flatMap(([x, y]) => [x, -y])),
    triangles: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
    faces: [
      face("top", 0, 2, [L1, L2]),
      face("bottom", 2, 2, [L1, L2]),
      face("l1", 4, 0, [TOP, BOTTOM, L2]),
      face("l2", 4, 0, [TOP, BOTTOM, L1]),
    ],
    edges: [edge("top", 10), edge("bottom", 0)],
    corners: [corner("top", [10, 0, 10]), corner("bottom", [10, 0, 0])],
  };
}

/** A 10 mm cube that is a mesh, with a line along each of its sides. */
export function meshForTest(id = "scan"): Solid {
  const positions = new Float32Array([...square(0), ...square(10)].flat());
  const round = [0, 1, 2, 3].map((at) => [at, (at + 1) % 4] as const);
  const sides = round.flatMap(([a, b]) => [a, b, b + 4, a, b + 4, a + 4]);
  const at = (corner: number) => positions.subarray(corner * 3, corner * 3 + 3);
  const lines = round.flatMap(([a, b]) =>
    [a, b, a + 4, b + 4, a, a + 4].flatMap((corner) => [...at(corner)]),
  );
  return {
    id,
    key: `${id} 1`,
    volume: 1000,
    middle: [5, 5, 5],
    positions,
    normals: new Float32Array(24),
    uvs: new Float32Array([...square(0), ...square(10)].flatMap(([x, y]) => [x, -y])),
    triangles: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, ...sides]),
    faces: [
      {
        name: `${id}/mesh`,
        names: [`${id}/mesh`],
        area: 600,
        triangles: 12,
        start: 0,
        beside: [],
      },
    ],
    edges: [],
    corners: [],
    mesh: {
      closed: true,
      lines: new Float32Array(lines),
      drawn: positions,
      placed: (place) => place,
    },
  };
}

/** The message the server sends for it. */
export function messageForTest(
  solid: Solid,
  problems: Problem[] = [],
  planes?: PlaneShape[],
  replyTo?: number,
): ArrayBuffer {
  const {
    id,
    key,
    volume,
    middle,
    positions,
    normals,
    uvs,
    triangles,
    faces,
    edges,
    corners,
    mesh,
    turns,
  } = solid;
  const shapes: Shapes = {
    kind: "shapes",
    name: "a.ecad.json",
    revision: "r1",
    problems,
    sketches: [],
    ...(planes && { planes }),
    ...(replyTo !== undefined && { reply_to: replyTo }),
    parts: [
      {
        id,
        key,
        volume,
        middle,
        points: positions.length / 3,
        corners,
        faces: faces.map(({ start: _start, ...face }) => face),
        edges: edges.map(({ line: _line, ...edge }) => edge),
        ...(mesh && { mesh: { closed: mesh.closed, lines: mesh.lines.length / 6 } }),
        ...(turns && { threaded: true }),
      },
    ],
  };
  const text = new TextEncoder().encode(JSON.stringify(shapes));
  const length = Math.ceil(text.length / 4) * 4;
  const numbers = [
    positions,
    normals,
    uvs,
    triangles,
    ...edges.map(({ line }) => line),
    ...(mesh ? [mesh.lines] : []),
    ...(turns ? [turns] : []),
  ];
  const total = numbers.reduce((sum, { byteLength }) => sum + byteLength, 0);
  const message = new Uint8Array(4 + length + total).fill(32);
  new DataView(message.buffer).setUint32(0, length, true);
  message.set(text, 4);
  let at = 4 + length;
  for (const { buffer, byteOffset, byteLength } of numbers) {
    message.set(new Uint8Array(buffer, byteOffset, byteLength), at);
    at += byteLength;
  }
  return message.buffer;
}
