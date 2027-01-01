import type { Face, Solid } from "@/server/shapes";

type Place = [number, number, number];
const CORNERS = 24;

/**
 * A rod of 6 mm that stands on a head, up to z = 20. With a thread, that is on its upper half, with a
 * pitch of 1 mm. The faces are the side of the rod, its top, and the head around its foot.
 */
export function rodForTest(id: string, step?: string, isLeft = false): Solid {
  const positions: number[] = [];
  const normals: number[] = [];
  const turns: number[] = [];
  const triangles: number[] = [];
  const around = (corner: number): [number, number] => {
    const angle = (corner / CORNERS) * 2 * Math.PI;
    return [3 * Math.cos(angle), 3 * Math.sin(angle)];
  };
  const point = ([x, y, z]: Place, normal: Place, turn: [number, number] = [0, 0]) => {
    positions.push(x, y, z);
    normals.push(...normal);
    turns.push(...turn);
    return positions.length / 3 - 1;
  };
  const band = (low: number, high: number, hasThread: boolean) => {
    const at = (corner: number, z: number) => {
      const [x, y] = around(corner);
      const [turn, hand] = [corner / CORNERS, isLeft ? -1 : 1];
      // As in `thread_pattern.py`: up along the thread, and square to that.
      const places: [number, number] = [
        2 + z - low - hand * turn,
        3 * turn * 2 * Math.PI + (hand * (z - low)) / (2 * Math.PI) / 3,
      ];
      return point([x, y, z], [x / 3, y / 3, 0], hasThread ? places : undefined);
    };
    // As from the engine, neighbors share their points, except where the face meets itself.
    const rows = Array.from({ length: CORNERS + 1 }, (_, corner) => [
      at(corner, low),
      at(corner, high),
    ]);
    for (let corner = 0; corner < CORNERS; corner++) {
      const [[a, d], [b, c]] = [rows[corner]!, rows[corner + 1]!];
      triangles.push(a!, b!, c!, a!, c!, d!);
    }
  };
  const disk = (z: number) => {
    const middle = point([0, 0, z], [0, 0, 1]);
    for (let corner = 0; corner < CORNERS; corner++)
      triangles.push(
        middle,
        point([...around(corner), z], [0, 0, 1]),
        point([...around(corner + 1), z], [0, 0, 1]),
      );
  };
  band(0, 10, false);
  band(10, 20, step !== undefined);
  disk(20);
  disk(0);

  const face = (name: string, start: number, beside: number[]): Face => ({
    name: `${id}/${name}`,
    names: [`${id}/${name}`],
    area: 1,
    start,
    triangles: name === "side" ? CORNERS * 4 : CORNERS,
    beside,
  });
  const ring = (name: string, z: number, other: number) => ({
    name: `${id}/side & ${id}/${name}`,
    length: 19,
    closed: true,
    radius: 3,
    names: [],
    faces: [0, other],
    beside: [],
    points: CORNERS + 1,
    line: new Float32Array(
      Array.from({ length: CORNERS + 1 }, (_, corner) => [...around(corner), z]).flat(),
    ),
  });
  return {
    id,
    key: `${id} ${step} ${isLeft}`,
    volume: 1,
    middle: [0, 0, 10],
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    ...(step !== undefined && { turns: new Float32Array(turns) }),
    triangles: new Uint32Array(triangles),
    faces: [
      {
        ...face("side", 0, [1, 2]),
        radius: 3,
        axis: [0, 0, 1],
        center: [0, 0, 10],
        ...(step !== undefined && { threads: [step] }),
      },
      face("top", CORNERS * 4, [0]),
      face("head", CORNERS * 5, [0]),
    ],
    edges: [ring("top", 20, 1), ring("head", 0, 2)],
    corners: [],
  };
}
