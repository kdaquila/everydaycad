import { type Matrix4, Vector3 } from "three";

import type { PartPlace } from "@/format";
import type { Edge, Face, Mesh, Solid } from "@/server/shapes";

import { matrixOf, placingOf, writtenOf } from "./placing";

/* A solid where its part is now. The engine only ever sends it where its steps drew it. */

type Triple = [number, number, number];

/** What each solid came to the last time, as so much asks for it again and again. */
const known = new WeakMap<Solid, { key: string; placed: Solid }>();

/** The same solid in its place. For a part that was never moved, that is the very same one. */
export function placedSolid(solid: Solid, place: PartPlace | undefined): Solid {
  const written = place && writtenOf(placingOf(place));
  if (!written) return solid;
  const key = JSON.stringify(written);
  const last = known.get(solid);
  if (last?.key === key) return last.placed;
  const placed = new Placed(solid, matrixOf(placingOf(place)), key);
  known.set(solid, { key, placed });
  return placed;
}

/** Each of its lists is only worked out once something asks for it, as few do during a drag. */
class Placed implements Solid {
  readonly id: string;
  readonly key: string;
  readonly volume: number;
  readonly middle: Triple;
  readonly triangles: Uint32Array;
  readonly uvs: Float32Array;
  readonly turns?: Float32Array;
  readonly #from: Solid;
  readonly #move: Matrix4;
  #positions?: Float32Array;
  #normals?: Float32Array;
  #faces?: Face[];
  #edges?: Edge[];
  #corners?: Solid["corners"];
  #mesh?: Mesh;

  constructor(from: Solid, move: Matrix4, key: string) {
    this.id = from.id;
    this.key = `${from.key} ${key}`;
    this.volume = from.volume;
    this.middle = pointIn(move, from.middle);
    this.triangles = from.triangles;
    this.uvs = from.uvs;
    if (from.turns) this.turns = from.turns;
    this.#from = from;
    this.#move = move;
  }

  get positions() {
    return (this.#positions ??= pointsIn(this.#move, this.#from.positions));
  }

  get normals() {
    return (this.#normals ??= waysIn(this.#move, this.#from.normals));
  }

  get faces() {
    const at = (point: Triple) => pointIn(this.#move, point);
    const way = (direction: Triple) => wayIn(this.#move, direction);
    return (this.#faces ??= this.#from.faces.map(({ plane, axis, center, ...face }) => ({
      ...face,
      ...(plane && { plane: { at: at(plane.at), x: way(plane.x), y: way(plane.y) } }),
      ...(axis && { axis: way(axis) }),
      ...(center && { center: at(center) }),
    })));
  }

  get mesh() {
    const { mesh } = this.#from;
    return (
      mesh &&
      (this.#mesh ??= {
        ...mesh,
        lines: pointsIn(this.#move, mesh.lines),
        placed: (at) => pointIn(this.#move, at),
      })
    );
  }

  get edges() {
    return (this.#edges ??= this.#from.edges.map(({ line, center, poles, conic, ...edge }) => ({
      ...edge,
      ...(center && { center: pointIn(this.#move, center) }),
      ...(poles && { poles: fourIn(this.#move, poles) }),
      ...(conic && { conic: { ...conic, points: threeIn(this.#move, conic.points) } }),
      line: pointsIn(this.#move, line),
    })));
  }

  get corners() {
    return (this.#corners ??= this.#from.corners.map((corner) => ({
      ...corner,
      at: pointIn(this.#move, corner.at),
    })));
  }
}

const pointIn = (move: Matrix4, at: Triple) => new Vector3(...at).applyMatrix4(move).toArray();
const fourIn = (move: Matrix4, [a, b, c, d]: NonNullable<Edge["poles"]>): Edge["poles"] => [
  pointIn(move, a),
  pointIn(move, b),
  pointIn(move, c),
  pointIn(move, d),
];
const threeIn = (move: Matrix4, [a, b, c]: [Triple, Triple, Triple]): [Triple, Triple, Triple] => [
  pointIn(move, a),
  pointIn(move, b),
  pointIn(move, c),
];
const wayIn = (move: Matrix4, way: Triple) =>
  new Vector3(...way).applyMatrix4(move.clone().setPosition(0, 0, 0)).toArray();

/** Plain numbers instead of vectors, as a big part has hundreds of thousands. */
function pointsIn({ elements: m }: Matrix4, points: Float32Array) {
  const moved = new Float32Array(points.length);
  for (let i = 0; i < points.length; i += 3) {
    const [x, y, z] = [points[i]!, points[i + 1]!, points[i + 2]!];
    moved[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    moved[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    moved[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  return moved;
}

const waysIn = (move: Matrix4, ways: Float32Array) =>
  pointsIn(move.clone().setPosition(0, 0, 0), ways);
