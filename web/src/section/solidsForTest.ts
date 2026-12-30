import { Vector3 } from "three";

import type { Face, Solid } from "@/server/shapes";

type Place = [number, number, number];

/** A box as the engine would send it, or the hollow in one if it is `insideOut`. */
function boxFaces(low: Place, high: Place, insideOut: boolean) {
  return [0, 1, 2].flatMap((axis) =>
    [low, high].map((end, side) => {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
      const out = [0, 0, 0].with(axis, (side ? 1 : -1) * (insideOut ? -1 : 1));
      const corner = (first: Place, second: Place) => {
        const place: Place = [0, 0, 0];
        [place[axis], place[u], place[v]] = [end[axis]!, first[u]!, second[v]!];
        return place;
      };
      const round = [corner(low, low), corner(high, low), corner(high, high), corner(low, high)];
      return { out, places: side === (insideOut ? 0 : 1) ? round : round.toReversed() };
    }),
  );
}

/** A box with every side drawn, and a hollow in it if there is one. */
export function boxForTest(
  id: string,
  low: Place,
  high: Place,
  hollow?: [low: Place, high: Place],
): Solid {
  const sides = [
    ...boxFaces(low, high, false).map((side, index) => ({ ...side, name: `${id}/s${index}` })),
    ...(hollow
      ? boxFaces(...hollow, true).map((side, index) => ({ ...side, name: `${id}/h${index}` }))
      : []),
  ];
  const faces = sides.map(({ name, places, out }, index): Face => {
    const [a, b] = [new Vector3(...places[0]!), new Vector3(...places[1]!)];
    const x = b.sub(a).normalize();
    const y = new Vector3(...out).cross(x);
    return {
      name,
      names: [name],
      area: 1,
      start: index * 2,
      triangles: 2,
      beside: [],
      plane: { at: places[0]!, x: [x.x, x.y, x.z], y: [y.x, y.y, y.z] },
    };
  });
  return {
    id,
    key: `${id} ${[low, high, hollow].join()}`,
    volume: 1,
    middle: [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2],
    corners: [],
    edges: [],
    faces,
    positions: new Float32Array(sides.flatMap(({ places }) => places.flat())),
    normals: new Float32Array(sides.flatMap(({ out }) => [out, out, out, out].flat())),
    // As if every side were lying at the same place.
    uvs: new Float32Array(sides.flatMap(() => [0, 0, 1, 0, 1, 1, 0, 1])),
    triangles: new Uint32Array(
      sides.flatMap((_, index) => [0, 1, 2, 0, 2, 3].map((corner) => corner + index * 4)),
    ),
  };
}
